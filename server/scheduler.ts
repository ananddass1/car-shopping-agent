import cron from "node-cron";
import { runDailySearch } from "./agent";
import {
  getContactedVehiclesWithNoReply,
  insertOutreachEmail,
  updateEmailStatus,
} from "./db";
import { buildFollowUp, sendFollowUp } from "./email";
import { startGmailPoller } from "./gmailPoller";

let isRunning = false;

/**
 * Schedule the car shopping agent to run daily at 8:00 AM Pacific Time.
 * Uses cron expression: 0 8 * * * (8am every day)
 * Pacific Time is UTC-8 (standard) / UTC-7 (daylight saving)
 * We run at 15:00 UTC to cover both PST and PDT
 */
export function startScheduler(): void {
  console.log("[Scheduler] Car Shopping Agent scheduler starting...");
  console.log("[Scheduler] Daily search scheduled for 8:00 AM Pacific Time");

  // ── Daily search: 8am PT ───────────────────────────────────────────────────
  cron.schedule(
    "0 15 * * *", // 15:00 UTC = 8:00 AM PST / 7:00 AM PDT
    async () => {
      if (isRunning) {
        console.log("[Scheduler] Previous run still in progress — skipping");
        return;
      }
      isRunning = true;
      try {
        await runDailySearch();
      } catch (err) {
        console.error("[Scheduler] Unhandled error in daily search:", err);
      } finally {
        isRunning = false;
      }
    },
    {
      timezone: "America/Los_Angeles",
    }
  );

  console.log("[Scheduler] ✅ Daily search active — next run at 8:00 AM PT");

  // ── Follow-up scheduler: 9am PT (1 hour after daily search) ───────────────
  // Checks for vehicles contacted 3+ days ago with no reply and sends follow-up
  cron.schedule(
    "0 16 * * *", // 16:00 UTC = 9:00 AM PST / 8:00 AM PDT
    async () => {
      console.log("[Scheduler] Running follow-up check...");
      try {
        await runFollowUpCheck();
      } catch (err) {
        console.error("[Scheduler] Follow-up check error:", err);
      }
    },
    { timezone: "America/Los_Angeles" }
  );

  console.log("[Scheduler] ✅ Follow-up scheduler active — runs at 9:00 AM PT");

  // ── Gmail reply poller: every 15 minutes ──────────────────────────────────
  startGmailPoller();
}

/**
 * Trigger an immediate search run (for manual testing or on-demand)
 */
export async function triggerImmediateSearch(): Promise<void> {
  if (isRunning) {
    throw new Error("Search is already running");
  }
  isRunning = true;
  try {
    await runDailySearch();
  } finally {
    isRunning = false;
  }
}

export function isAgentRunning(): boolean {
  return isRunning;
}

// ─── Follow-up Check ──────────────────────────────────────────────────────────

/**
 * Check for vehicles contacted 3+ days ago with no reply and send follow-up emails.
 * Called by the daily cron at 9am PT.
 */
export async function runFollowUpCheck(): Promise<void> {
  console.log("[FollowUp] Checking for vehicles needing follow-up...");

  const vehicleList = await getContactedVehiclesWithNoReply(3);
  console.log(`[FollowUp] Found ${vehicleList.length} vehicles needing follow-up`);

  let sent = 0;
  let failed = 0;

  for (const vehicle of vehicleList) {
    if (!vehicle.dealerEmail) {
      console.log(`[FollowUp] Vehicle ${vehicle.id} has no dealer email — skipping`);
      continue;
    }

    console.log(`[FollowUp] Sending follow-up for ${vehicle.year} ${vehicle.model} to ${vehicle.dealerEmail}`);

    const { subject, body } = buildFollowUp(vehicle);

    // Log the follow-up email
    const emailId = await insertOutreachEmail({
      vehicleId: vehicle.id,
      direction: "outbound",
      toEmail: vehicle.dealerEmail,
      fromEmail: process.env.GMAIL_USER ?? "",
      subject,
      body,
      templateType: "followup",
      status: "queued",
    });

    const result = await sendFollowUp(vehicle);

    if (emailId) {
      await updateEmailStatus(emailId, result.success ? "sent" : "failed", result.messageId);
    }

    if (result.success) {
      sent++;
      console.log(`[FollowUp] ✅ Follow-up sent to ${vehicle.dealerEmail}`);
    } else {
      failed++;
      console.error(`[FollowUp] ❌ Follow-up failed: ${result.error}`);
    }

    // Delay between emails to avoid spam flags
    await new Promise((r) => setTimeout(r, 2000));
  }

  console.log(`[FollowUp] Complete: ${sent} sent, ${failed} failed`);
}
