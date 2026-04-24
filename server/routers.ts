import { z } from "zod";
import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, protectedProcedure, router } from "./_core/trpc";
import { TRPCError } from "@trpc/server";
import {
  getAllVehicles,
  getVehicleById,
  getVehiclesByStatus,
  updateVehicleStatus,
  getEmailsByVehicle,
  getNegotiationsByVehicle,
  getRecentSearchRuns,
  insertOutreachEmail,
  insertNegotiation,
  getLastContactedMap,
} from "./db";
import { triggerImmediateSearch, isAgentRunning } from "./scheduler";
import { handleDealerReply } from "./agent";
import { sendInitialOutreach, sendCounterOffer, sendWalkAway, sendFollowUp, sendCustomReply } from "./email";
import { alertApprovalNeeded } from "./telegram";

export const appRouter = router({
  system: systemRouter,

  auth: router({
    me: publicProcedure.query((opts) => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),

  // ─── Agent Control ────────────────────────────────────────────────────────

  agent: router({
    /**
     * Trigger an immediate search run
     */
    runNow: protectedProcedure.mutation(async () => {
      if (isAgentRunning()) {
        throw new TRPCError({ code: "CONFLICT", message: "Agent is already running" });
      }
      // Run in background — don't await
      triggerImmediateSearch().catch((err) => {
        console.error("[Router] Background search error:", err);
      });
      return { started: true, message: "Search started in background" };
    }),

    isRunning: publicProcedure.query(() => {
      return { running: isAgentRunning() };
    }),

    recentRuns: publicProcedure.query(async () => {
      return getRecentSearchRuns(10);
    }),
  }),

  // ─── Vehicles ─────────────────────────────────────────────────────────────

  vehicles: router({
    list: publicProcedure.query(async () => {
      const [vehicleList, lastContactedMap] = await Promise.all([
        getAllVehicles(),
        getLastContactedMap(),
      ]);
      return vehicleList.map((v) => ({
        ...v,
        lastContactedAt: lastContactedMap.get(v.id) ?? null,
      }));
    }),

    byStatus: publicProcedure
      .input(z.object({
        status: z.enum(["new", "contacted", "negotiating", "pending_approval", "approved", "closed", "walked_away", "stale"]),
      }))
      .query(async ({ input }) => {
        return getVehiclesByStatus(input.status);
      }),

    detail: publicProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => {
        const vehicle = await getVehicleById(input.id);
        if (!vehicle) throw new TRPCError({ code: "NOT_FOUND" });
        const emails = await getEmailsByVehicle(input.id);
        const negotiations = await getNegotiationsByVehicle(input.id);
        return { vehicle, emails, negotiations };
      }),

    updateStatus: protectedProcedure
      .input(z.object({
        id: z.number(),
        status: z.enum(["new", "contacted", "negotiating", "pending_approval", "approved", "closed", "walked_away", "stale"]),
      }))
      .mutation(async ({ input }) => {
        await updateVehicleStatus(input.id, input.status);
        return { success: true };
      }),

    approve: protectedProcedure
      .input(z.object({ id: z.number(), finalPrice: z.number() }))
      .mutation(async ({ input }) => {
        const vehicle = await getVehicleById(input.id);
        if (!vehicle) throw new TRPCError({ code: "NOT_FOUND" });
        await updateVehicleStatus(input.id, "approved");
        await insertNegotiation({
          vehicleId: input.id,
          askingPrice: vehicle.price ?? 0,
          ourOffer: input.finalPrice,
          targetPrice: input.finalPrice,
          outcome: "accepted",
          notes: "Approved by buyer",
        });
        return { success: true };
      }),
  }),

  // ─── Outreach ─────────────────────────────────────────────────────────────

  outreach: router({
    sendInitial: protectedProcedure
      .input(z.object({ vehicleId: z.number() }))
      .mutation(async ({ input }) => {
        const vehicle = await getVehicleById(input.vehicleId);
        if (!vehicle) throw new TRPCError({ code: "NOT_FOUND" });
        if (!vehicle.dealerEmail) throw new TRPCError({ code: "BAD_REQUEST", message: "No dealer email" });
        const result = await sendInitialOutreach(vehicle);
        return result;
      }),

    sendCounter: protectedProcedure
      .input(z.object({ vehicleId: z.number(), dealerPrice: z.number(), ourOffer: z.number() }))
      .mutation(async ({ input }) => {
        const vehicle = await getVehicleById(input.vehicleId);
        if (!vehicle) throw new TRPCError({ code: "NOT_FOUND" });
        const result = await sendCounterOffer(vehicle, input.dealerPrice, input.ourOffer);
        return result;
      }),

    sendWalkAway: protectedProcedure
      .input(z.object({ vehicleId: z.number() }))
      .mutation(async ({ input }) => {
        const vehicle = await getVehicleById(input.vehicleId);
        if (!vehicle) throw new TRPCError({ code: "NOT_FOUND" });
        const result = await sendWalkAway(vehicle);
        if (result.success) await updateVehicleStatus(input.vehicleId, "walked_away");
        return result;
      }),

    sendFollowUp: protectedProcedure
      .input(z.object({ vehicleId: z.number() }))
      .mutation(async ({ input }) => {
        const vehicle = await getVehicleById(input.vehicleId);
        if (!vehicle) throw new TRPCError({ code: "NOT_FOUND" });
        const result = await sendFollowUp(vehicle);
        return result;
      }),

    /**
     * Send a custom reply from the dashboard.
     * Logs the email to the outreach_emails table.
     */
    sendCustomReply: protectedProcedure
      .input(z.object({
        vehicleId: z.number(),
        subject: z.string().min(1),
        body: z.string().min(1),
      }))
      .mutation(async ({ input }) => {
        const vehicle = await getVehicleById(input.vehicleId);
        if (!vehicle) throw new TRPCError({ code: "NOT_FOUND" });
        if (!vehicle.dealerEmail) throw new TRPCError({ code: "BAD_REQUEST", message: "No dealer email on file" });

        // Log the email before sending
        const emailId = await insertOutreachEmail({
          vehicleId: input.vehicleId,
          direction: "outbound",
          toEmail: vehicle.dealerEmail,
          fromEmail: process.env.GMAIL_USER ?? "",
          subject: input.subject,
          body: input.body,
          templateType: "custom",
          status: "queued",
        });

        const result = await sendCustomReply(vehicle.dealerEmail, input.subject, input.body);

        if (emailId) {
          const { updateEmailStatus } = await import("./db");
          await updateEmailStatus(emailId, result.success ? "sent" : "failed", result.messageId);
        }

        return result;
      }),

    /**
     * Webhook endpoint for inbound dealer replies (via SendGrid Inbound Parse)
     */
    inboundWebhook: publicProcedure
      .input(z.object({
        vehicleId: z.number(),
        fromEmail: z.string(),
        body: z.string(),
      }))
      .mutation(async ({ input }) => {
        await handleDealerReply(input.vehicleId, input.fromEmail, input.body);
        return { success: true };
      }),
  }),

  // ─── Stats ────────────────────────────────────────────────────────────────

  stats: router({
    summary: publicProcedure.query(async () => {
      const [all, contacted, negotiating, pending, approved, walked] = await Promise.all([
        getAllVehicles(),
        getVehiclesByStatus("contacted"),
        getVehiclesByStatus("negotiating"),
        getVehiclesByStatus("pending_approval"),
        getVehiclesByStatus("approved"),
        getVehiclesByStatus("walked_away"),
      ]);

      const under38k = all.filter((v) => (v.price ?? 0) <= 38000);
      const under40k = all.filter((v) => (v.price ?? 0) <= 40000);

      return {
        total: all.length,
        contacted: contacted.length,
        negotiating: negotiating.length,
        pendingApproval: pending.length,
        approved: approved.length,
        walkedAway: walked.length,
        under38k: under38k.length,
        under40k: under40k.length,
        byModel: {
          rav4Prime: all.filter((v) => v.model.toLowerCase().includes("rav4") && (v.model.toLowerCase().includes("prime") || v.fuelType?.toLowerCase().includes("phev") || v.fuelType?.toLowerCase().includes("plug"))).length,
          rav4Hybrid: all.filter((v) => v.model.toLowerCase().includes("rav4") && !v.model.toLowerCase().includes("prime") && (v.model.toLowerCase().includes("hybrid") || v.fuelType?.toLowerCase().includes("hybrid"))).length,
          highlanderHybrid: all.filter((v) => v.model.toLowerCase().includes("highlander") && !v.model.toLowerCase().includes("grand")).length,
          grandHighlander: all.filter((v) => v.model.toLowerCase().includes("grand")).length,
        },
        recentRuns: await getRecentSearchRuns(5),
      };
    }),
  }),
});

export type AppRouter = typeof appRouter;
