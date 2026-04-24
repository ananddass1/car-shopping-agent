/**
 * Car Shopping Agent — Main Orchestrator
 *
 * This is the brain of the operation. It:
 * 1. Scrapes all marketplaces for qualifying Toyota SUVs
 * 2. Stores new listings to the database
 * 3. Sends initial outreach emails to dealers (as the buyer)
 * 4. Sends Telegram alerts to buyer for hot leads
 * 5. Handles negotiation logic (counter-offers, stalls, walk-aways)
 * 6. NEVER confirms a deal without Buyer's explicit approval
 */

import {
  upsertVehicle,
  getNewVehicles,
  updateVehicleStatus,
  insertOutreachEmail,
  updateEmailStatus,
  hasBeenContacted,
  insertNegotiation,
  insertTelegramAlert,
  updateAlertStatus,
  startSearchRun,
  completeSearchRun,
  getVehicleById,
  getEmailsByVehicle,
} from "./db";
import { scrapeAllMarketplaces } from "./scrapers";
import {
  sendInitialOutreach,
  sendCounterOffer,
  sendStallResponse,
  buildInitialOutreach,
  buildGroupedOutreach,
  sendGroupedOutreach,
} from "./email";
import {
  alertNewListing,
  alertCounterOffer,
  alertApprovalNeeded,
  alertDailySummary,
  alertError,
  alertDealerReply,
} from "./telegram";
import { analyzeReply, generateReply } from "./emailAnalyzer";
import { Vehicle } from "../drizzle/schema";

// ─── Config ───────────────────────────────────────────────────────────────────

const BUDGET_MAX = 40000;
const BUDGET_TARGET_HIGH = 38000;
const BUDGET_TARGET_LOW = 35000;
const ALERT_THRESHOLD = 38000; // WhatsApp alert if under this price

// Negotiation strategy:
// Round 1: offer 10-15% below asking
// Round 2: offer 5-7% below asking
// Round 3: final offer or walk away
function calculateOurOffer(askingPrice: number, round: number): number {
  const discounts = [0.88, 0.93, 0.95]; // 12%, 7%, 5% below asking
  const discount = discounts[Math.min(round - 1, 2)];
  const offer = Math.round((askingPrice * discount) / 500) * 500; // round to nearest $500
  return Math.min(offer, BUDGET_MAX);
}

// ─── Daily Search Run ─────────────────────────────────────────────────────────

export async function runDailySearch(): Promise<void> {
  console.log("\n🚗 ========================================");
  console.log("🚗 CAR SHOPPING AGENT — DAILY RUN STARTING");
  console.log("🚗 ========================================\n");

  const runId = await startSearchRun();
  const stats = {
    listingsFound: 0,
    newListings: 0,
    emailsSent: 0,
    alertsSent: 0,
    sourcesChecked: [] as string[],
    errors: [] as string[],
  };

  try {
    // ── Step 1: Scrape all marketplaces ──────────────────────────────────────
    console.log("[Agent] Step 1: Scraping marketplaces...");
    const scraperResults = await scrapeAllMarketplaces();

    for (const result of scraperResults) {
      stats.sourcesChecked.push(result.source);
      if (result.error) stats.errors.push(`${result.source}: ${result.error}`);

      for (const listing of result.listings) {
        stats.listingsFound++;
        const vehicleId = await upsertVehicle(listing);

        if (vehicleId) {
          // Check if this is truly new (not previously seen)
          const vehicle = await getVehicleById(vehicleId);
          if (vehicle && vehicle.status === "new") {
            stats.newListings++;
            console.log(`[Agent] New listing: ${vehicle.year} ${vehicle.model} @ $${(vehicle.price ?? 0).toLocaleString()} — ${vehicle.source}`);
          }
        }
      }
    }

    console.log(`[Agent] Scraping complete: ${stats.listingsFound} found, ${stats.newListings} new`);

    // ── Step 2: Contact new listings (grouped by dealer) ──────────────────────
    console.log("[Agent] Step 2: Processing new listings for outreach (grouped by dealer)...");
    const newVehicles = await getNewVehicles();

    // Group vehicles by dealer email so we send one email per dealer listing all vehicles
    const byDealerEmail = new Map<string, Vehicle[]>();
    const noEmailVehicles: Vehicle[] = [];

    for (const vehicle of newVehicles) {
      const alreadyContacted = await hasBeenContacted(vehicle.id);
      if (alreadyContacted) continue;

      if (vehicle.dealerEmail) {
        const key = vehicle.dealerEmail.toLowerCase();
        if (!byDealerEmail.has(key)) byDealerEmail.set(key, []);
        byDealerEmail.get(key)!.push(vehicle);
      } else {
        noEmailVehicles.push(vehicle);
      }
    }

    // Send one grouped email per dealer
    for (const [dealerEmail, dealerVehicles] of Array.from(byDealerEmail.entries())) {
      await processGroupedDealerOutreach(dealerEmail, dealerVehicles, stats);
      // Delay between dealers to avoid spam flags
      await new Promise((r) => setTimeout(r, 2000));
    }

    // Handle vehicles without dealer email
    for (const vehicle of noEmailVehicles) {
      await processNewVehicle(vehicle, stats);
    }
    // ── Step 3: Send daily summary to buyer ──────────────────────────────────────────────────────────────────
    console.log("[Agent] Step 3: Sending daily summary...");
    const summaryResult = await alertDailySummary({
      listingsFound: stats.listingsFound,
      newListings: stats.newListings,
      emailsSent: stats.emailsSent,
      sources: stats.sourcesChecked,
    });

    if (summaryResult.success) {
      stats.alertsSent++;
      await insertTelegramAlert({
        message: `Daily summary: ${stats.newListings} new listings, ${stats.emailsSent} emails sent`,
        alertType: "daily_summary",
        status: "sent",
        sentAt: new Date(),
        telegramMessageId: summaryResult.messageId,
      });
    }

    // ── Complete run ──────────────────────────────────────────────────────────
    if (runId) {
      await completeSearchRun(runId, {
        listingsFound: stats.listingsFound,
        newListings: stats.newListings,
        emailsSent: stats.emailsSent,
        alertsSent: stats.alertsSent,
        sourcesChecked: stats.sourcesChecked,
        errorLog: stats.errors.length > 0 ? stats.errors.join("; ") : undefined,
      });
    }

    console.log("\n✅ ========================================");
    console.log(`✅ DAILY RUN COMPLETE`);
    console.log(`✅ Found: ${stats.listingsFound} | New: ${stats.newListings} | Emails: ${stats.emailsSent} | Alerts: ${stats.alertsSent}`);
    console.log("✅ ========================================\n");
  } catch (err: any) {
    console.error("[Agent] FATAL ERROR:", err);
    await alertError("Daily search run", err?.message ?? String(err));
    if (runId) {
      await completeSearchRun(runId, {
        ...stats,
        errorLog: err?.message ?? String(err),
      });
    }
  }
}

// ─── Process a Single New Vehicle ────────────────────────────────────────────

async function processNewVehicle(
  vehicle: Vehicle,
  stats: { emailsSent: number; alertsSent: number }
): Promise<void> {
  console.log(`[Agent] Processing: ${vehicle.year} ${vehicle.model} @ $${(vehicle.price ?? 0).toLocaleString()} (${vehicle.source})`);

  // Skip if already contacted
  const alreadyContacted = await hasBeenContacted(vehicle.id);
  if (alreadyContacted) {
    console.log(`[Agent] Already contacted — skipping`);
    return;
  }

  // ── Telegram alert: always for Craigslist (private sellers need manual contact), or under $38k for dealers ──
  const isCraigslist = vehicle.source === "craigslist";
  const shouldAlert = isCraigslist || (vehicle.price ?? 0) <= ALERT_THRESHOLD;
  if (shouldAlert) {
    const logMsg = isCraigslist
      ? `[Agent] 📋 Craigslist listing — alerting buyer to contact seller directly`
      : `[Agent] 🔥 Hot lead under $${ALERT_THRESHOLD.toLocaleString()} — alerting buyer`;
    console.log(logMsg);
    const alertResult = await alertNewListing(vehicle);
    if (alertResult.success) {
      stats.alertsSent++;
      await insertTelegramAlert({
        vehicleId: vehicle.id,
        message: `New listing: ${vehicle.year} ${vehicle.model} @ $${(vehicle.price ?? 0).toLocaleString()}`,
        alertType: "new_listing",
        status: alertResult.dryRun ? "queued" : "sent",
        sentAt: new Date(),
        telegramMessageId: alertResult.messageId,
      });
    }
  }

  // ── Send initial outreach email ───────────────────────────────────────────
  if (vehicle.dealerEmail) {
    console.log(`[Agent] Sending initial outreach to ${vehicle.dealerEmail}`);
    const { subject, body } = buildInitialOutreach(vehicle);

    // Log email first
    const emailId = await insertOutreachEmail({
      vehicleId: vehicle.id,
      direction: "outbound",
      toEmail: vehicle.dealerEmail,
      fromEmail: process.env.GMAIL_USER ?? "",
      subject,
      body,
      templateType: "initial",
      status: "queued",
    });

    const result = await sendInitialOutreach(vehicle);

    if (emailId) {
      await updateEmailStatus(emailId, result.success ? "sent" : "failed", result.messageId);
    }

    if (result.success) {
      stats.emailsSent++;
      await updateVehicleStatus(vehicle.id, "contacted");
      console.log(`[Agent] ✅ Email sent to ${vehicle.dealerEmail}`);
    } else {
      console.error(`[Agent] ❌ Email failed: ${result.error}`);
    }
  } else {
    // No email — mark as contacted anyway (manual follow-up needed)
    console.log(`[Agent] No dealer email — marking for manual follow-up`);
    await updateVehicleStatus(vehicle.id, "contacted");

    // Alert buyer if it's a good listing without dealer email
    if ((vehicle.price ?? 0) <= ALERT_THRESHOLD) {
      await insertTelegramAlert({
        vehicleId: vehicle.id,
        message: `Found ${vehicle.year} ${vehicle.model} @ $${(vehicle.price ?? 0).toLocaleString()} but no dealer email. Check listing: ${vehicle.sourceUrl}`,
        alertType: "new_listing",
        status: "queued",
      });
    }
  }
}


// ─── Process Grouped Dealer Outreach (one email per dealer) ──────────────────

async function processGroupedDealerOutreach(
  dealerEmail: string,
  vehicles: Vehicle[],
  stats: { emailsSent: number; alertsSent: number }
): Promise<void> {
  const dealerName = vehicles[0].dealerName ?? dealerEmail;
  console.log(`[Agent] Grouped outreach to ${dealerName} (${dealerEmail}) — ${vehicles.length} vehicle(s)`);

  // Send Telegram alerts for hot leads (under $38k)
  for (const vehicle of vehicles) {
    if ((vehicle.price ?? 0) <= ALERT_THRESHOLD && (vehicle.price ?? 0) > 0) {
      const alertResult = await alertNewListing(vehicle);
      if (alertResult.success) {
        stats.alertsSent++;
        await insertTelegramAlert({
          vehicleId: vehicle.id,
          message: `New listing: ${vehicle.year} ${vehicle.model} @ $${(vehicle.price ?? 0).toLocaleString()} (${dealerName})`,
          alertType: "new_listing",
          status: alertResult.dryRun ? "queued" : "sent",
          sentAt: new Date(),
          telegramMessageId: alertResult.messageId,
        });
      }
    }
  }

  // Build and send one grouped email for all vehicles at this dealer
  const { subject, body } = buildGroupedOutreach(vehicles);

  // Log the email once (associated with the first vehicle)
  const emailId = await insertOutreachEmail({
    vehicleId: vehicles[0].id,
    direction: "outbound",
    toEmail: dealerEmail,
    fromEmail: process.env.GMAIL_USER ?? "",
    subject,
    body,
    templateType: "initial",
    status: "queued",
  });

  const result = await sendGroupedOutreach(vehicles, dealerEmail);

  if (emailId) {
    await updateEmailStatus(emailId, result.success ? "sent" : "failed", result.messageId);
  }

  if (result.success) {
    stats.emailsSent++;
    // Mark all vehicles at this dealer as contacted
    for (const vehicle of vehicles) {
      await updateVehicleStatus(vehicle.id, "contacted");
    }
    console.log(`[Agent] ✅ Grouped email sent to ${dealerEmail} covering ${vehicles.length} vehicle(s)`);
  } else {
    console.error(`[Agent] ❌ Grouped email failed: ${result.error}`);
  }
}

// ─── Handle Inbound Dealer Reply ──────────────────────────────────────────────

export async function handleDealerReply(
  vehicleId: number,
  dealerEmail: string,
  emailBody: string
): Promise<void> {
  console.log(`[Agent] Handling dealer reply for vehicle ${vehicleId}`);

  const vehicle = await getVehicleById(vehicleId);
  if (!vehicle) {
    console.error(`[Agent] Vehicle ${vehicleId} not found`);
    return;
  }

  // Log inbound email
  await insertOutreachEmail({
    vehicleId,
    direction: "inbound",
    fromEmail: dealerEmail,
    toEmail: process.env.GMAIL_USER ?? "",
    body: emailBody,
    status: "received",
    receivedAt: new Date(),
  });

  // Analyze the reply
  const analysis = await analyzeReply(emailBody, vehicle);
  console.log(`[Agent] Reply analysis: ${analysis.intent} — ${analysis.summary}`);

  // Get negotiation history
  const emailHistory = await getEmailsByVehicle(vehicleId);
  const round = Math.ceil(emailHistory.filter((e) => e.direction === "outbound").length / 1);

  // Alert buyer about the reply
  if (analysis.shouldAlertBuyer) {
    await alertDealerReply(vehicle, analysis.summary);
  }

  // Handle based on intent
  switch (analysis.intent) {
    case "counter_offer": {
      const dealerPrice = analysis.dealerPrice ?? vehicle.price ?? 0;
      const ourOffer = calculateOurOffer(dealerPrice ?? 0, round);

      // Update negotiation record
      await insertNegotiation({
        vehicleId,
        askingPrice: vehicle.price ?? 0,
        ourOffer,
        dealerCounter: dealerPrice,
        targetPrice: BUDGET_TARGET_LOW,
        round,
        outcome: "in_progress",
      });

      if ((dealerPrice ?? 0) <= BUDGET_MAX) {
        // Within budget — alert buyer and counter
        await alertCounterOffer(vehicle, dealerPrice ?? 0, ourOffer);

        // Send counter-offer email
        const { subject, body } = await buildCounterOfferEmail(vehicle, dealerPrice ?? 0, ourOffer);
        const emailId = await insertOutreachEmail({
          vehicleId,
          direction: "outbound",
          toEmail: vehicle.dealerEmail ?? dealerEmail,
          fromEmail: process.env.GMAIL_USER ?? "",
          subject,
          body,
          templateType: "counter",
          status: "queued",
        });

        await updateVehicleStatus(vehicleId, "negotiating");
      } else {
        // Above budget — walk away
        console.log(`[Agent] Dealer price $${(dealerPrice ?? 0).toLocaleString()} above $40k — walking away`);
        await updateVehicleStatus(vehicleId, "walked_away");
      }
      break;
    }

    case "acceptance": {
      // Dealer accepted our offer — MUST alert buyer for approval
      const agreedPrice = analysis.dealerPrice ?? vehicle.price ?? 0;
      await alertApprovalNeeded(vehicle, agreedPrice);
      await updateVehicleStatus(vehicleId, "pending_approval");

      await insertNegotiation({
        vehicleId,
        askingPrice: vehicle.price ?? 0,
        dealerCounter: agreedPrice,
        targetPrice: BUDGET_TARGET_LOW,
        round,
        outcome: "accepted",
        notes: "Dealer accepted — awaiting buyer approval",
      });
      break;
    }

    case "pressure": {
      // Dealer pushing for quick decision — stall with "wife" excuse
      const { subject, body } = buildStallEmail(vehicle);
      const emailId = await insertOutreachEmail({
        vehicleId,
        direction: "outbound",
        toEmail: vehicle.dealerEmail ?? dealerEmail,
        fromEmail: process.env.GMAIL_USER ?? "",
        subject,
        body,
        templateType: "stall",
        status: "queued",
      });
      break;
    }

    case "rejection": {
      await updateVehicleStatus(vehicleId, "stale");
      await insertNegotiation({
        vehicleId,
        askingPrice: vehicle.price ?? 0,
        round,
        outcome: "rejected",
      });
      break;
    }

    case "info_request":
    case "availability":
    case "scheduling": {
      // Generate a human reply using LLM
      const ourOffer = calculateOurOffer(vehicle.price ?? 0, round);
      const replyBody = await generateReply(vehicle, emailBody, analysis, round, ourOffer);
      const emailId = await insertOutreachEmail({
        vehicleId,
        direction: "outbound",
        toEmail: vehicle.dealerEmail ?? dealerEmail,
        fromEmail: process.env.GMAIL_USER ?? "",
        body: replyBody,
        templateType: "followup",
        status: "queued",
      });
      break;
    }

    default:
      console.log(`[Agent] Unknown intent — flagging for manual review`);
      await alertDealerReply(vehicle, `Unknown intent: ${emailBody.slice(0, 200)}`);
  }
}

// ─── Helper Email Builders ────────────────────────────────────────────────────

async function buildCounterOfferEmail(
  vehicle: Vehicle,
  dealerPrice: number,
  ourOffer: number
): Promise<{ subject: string; body: string }> {
  const subject = `Re: ${vehicle.year} ${vehicle.model} — counter offer`;
  const body = `Hey,

Thanks for getting back to me! I appreciate it.

Honestly $${dealerPrice.toLocaleString()} is a bit more than I was hoping to spend. I've been doing my homework and similar ${vehicle.year} ${vehicle.model}s are moving in the $${Math.round(ourOffer / 1000) * 1000}–$${Math.round((ourOffer * 1.03) / 1000) * 1000} range in California right now.

Would you be able to do $${ourOffer.toLocaleString()} out the door? That's where I need to land to make this work. I can move quickly — cash/financing ready to go.

Let me know what you think!

${process.env.BUYER_NAME ?? "Alex"}`;

  return { subject, body };
}

function buildStallEmail(vehicle: Vehicle): { subject: string; body: string } {
  return {
    subject: `Re: ${vehicle.year} ${vehicle.model}`,
    body: `Hey,

Appreciate the follow-up! I need to loop in my wife before we go any further — she's the co-decision-maker on this one and I don't want to commit to anything without her sign-off.

I'll get back to you in a day or two once we've had a chance to talk it over.

Thanks for your patience!
${process.env.BUYER_NAME ?? "Alex"}`,
  };
}
