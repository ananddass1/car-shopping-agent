/**
 * Gmail Inbound Reply Poller
 *
 * Polls the Gmail inbox via IMAP every 15 minutes for dealer replies.
 * When a reply is found that matches a vehicle we emailed, it:
 * 1. Logs the inbound email to the database
 * 2. Passes it to handleDealerReply() for LLM classification + auto-response
 * 3. Sends a Telegram alert to buyer
 *
 * Uses the GMAIL_USER and GMAIL_APP_PASSWORD environment variables.
 * Uses imapflow (already installed) for IMAP access.
 */

import { ImapFlow } from "imapflow";
import { getDb, markDealerEmailInvalid } from "./db";
import { outreachEmails, vehicles } from "../drizzle/schema";
import { eq, and, desc } from "drizzle-orm";
import { handleDealerReply } from "./agent";
import { alertError } from "./telegram";

const POLL_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes
const ANAND_EMAIL = process.env.GMAIL_USER ?? "";

let pollTimer: NodeJS.Timeout | null = null;

// ─── Fetch Recent Emails ──────────────────────────────────────────────────────

interface FetchedEmail {
  messageId: string;
  from: string;
  fromName: string;
  subject: string;
  body: string;
  date: Date;
}

async function fetchRecentEmails(sinceDate: Date): Promise<FetchedEmail[]> {
  const user = process.env.GMAIL_USER ?? ANAND_EMAIL;
  const pass = process.env.GMAIL_APP_PASSWORD ?? "";

  const client = new ImapFlow({
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    auth: { user, pass },
    logger: false,
  });

  const emails: FetchedEmail[] = [];

  try {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");

    try {
      // Search for emails since the given date, not from ourselves
      // imapflow search: pass criteria object and options separately
      const allUids = await client.search({ since: sinceDate }, { uid: true });
      const uids = allUids ?? [];

      if (!uids || uids.length === 0) {
        return emails;
      }

      // Fetch the most recent 50 emails (avoid processing too many at once)
      const recentUids = uids.slice(-50);

      for await (const message of client.fetch(recentUids, {
        envelope: true,
        source: true,
      }, { uid: true })) {
        try {
          const envelope = message.envelope;
          if (!envelope) continue;
          const fromAddr = envelope.from?.[0];
          const fromEmail = fromAddr?.address ?? "";
          const fromName = fromAddr?.name ?? fromEmail;
          const subject = envelope.subject ?? "";
          const messageId = envelope.messageId ?? String(message.uid);
          const date = envelope.date ?? new Date();

          // Get body text - try to extract from source
          let body = "";
          if (message.source) {
            const sourceStr = message.source.toString("utf8");
            // Extract text content from raw email (simple extraction)
            // Look for plain text after headers
            const textMatch = sourceStr.match(/Content-Type: text\/plain[^\r\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n([\s\S]+?)(?:\r?\n--|\r?\n\r?\nContent-Type:|$)/i);
            if (textMatch) {
              body = textMatch[1].trim();
            } else {
              // Fallback: use everything after the double newline (end of headers)
              const headerEnd = sourceStr.indexOf("\r\n\r\n");
              if (headerEnd !== -1) {
                body = sourceStr.slice(headerEnd + 4, headerEnd + 4 + 3000).trim();
              }
            }
          }

          emails.push({ messageId, from: fromEmail, fromName, subject, body, date });
        } catch (parseErr) {
          console.error("[GmailPoller] Failed to parse message:", parseErr);
        }
      }
    } finally {
      lock.release();
    }

    await client.logout();
  } catch (err: any) {
    console.error("[GmailPoller] IMAP error:", err?.message ?? err);
    try { await client.logout(); } catch { /* ignore */ }
  }

  return emails;
}

// ─── Match Email to Vehicle ───────────────────────────────────────────────────

async function matchEmailToVehicle(
  email: FetchedEmail
): Promise<{ vehicleId: number; dealerEmail: string } | null> {
  const db = await getDb();
  if (!db) return null;

  const fromEmail = email.from.toLowerCase();

  // Strategy 1: Exact match on sender email in our outreach records
  const exactMatches = await db
    .select()
    .from(outreachEmails)
    .where(
      and(
        eq(outreachEmails.direction, "outbound"),
        eq(outreachEmails.toEmail, fromEmail)
      )
    )
    .orderBy(desc(outreachEmails.createdAt))
    .limit(1);

  if (exactMatches.length > 0 && exactMatches[0].vehicleId) {
    return { vehicleId: exactMatches[0].vehicleId, dealerEmail: fromEmail };
  }

  // Strategy 2: Domain match (e.g., reply from @example-dealer.com)
  const fromDomain = fromEmail.split("@")[1];
  if (fromDomain) {
    const allOutbound = await db
      .select()
      .from(outreachEmails)
      .where(eq(outreachEmails.direction, "outbound"))
      .orderBy(desc(outreachEmails.createdAt))
      .limit(100);

    for (const outbound of allOutbound) {
      if (outbound.toEmail?.toLowerCase().includes(fromDomain) && outbound.vehicleId) {
        return { vehicleId: outbound.vehicleId, dealerEmail: fromEmail };
      }
    }
  }

  // Strategy 3: VIN in subject or body
  const searchText = `${email.subject} ${email.body}`;
  const vinMatch = searchText.match(/\b([A-HJ-NPR-Z0-9]{17})\b/i);
  if (vinMatch) {
    const vin = vinMatch[1].toUpperCase();
    const vehicleRows = await db
      .select()
      .from(vehicles)
      .where(eq(vehicles.vin, vin))
      .limit(1);
    if (vehicleRows.length > 0) {
      return { vehicleId: vehicleRows[0].id, dealerEmail: fromEmail };
    }
  }

  return null;
}

// ─── Check if Already Processed ──────────────────────────────────────────────

async function isAlreadyProcessed(messageId: string): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;

  const rows = await db
    .select()
    .from(outreachEmails)
    .where(
      and(
        eq(outreachEmails.direction, "inbound"),
        eq(outreachEmails.emailMessageId, messageId)
      )
    )
    .limit(1);

  return rows.length > 0;
}

// ─── Main Poll Cycle ──────────────────────────────────────────────────────────

export async function pollGmailForReplies(): Promise<void> {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;

  if (!user || !pass) {
    console.log("[GmailPoller] GMAIL credentials not set — skipping poll");
    return;
  }

  console.log("[GmailPoller] Polling Gmail for dealer replies...");

  // Look back 7 days to catch any replies we might have missed
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

  let emails: FetchedEmail[];
  try {
    emails = await fetchRecentEmails(since);
  } catch (err: any) {
    console.error("[GmailPoller] Failed to fetch emails:", err?.message ?? err);
    return;
  }

  console.log(`[GmailPoller] Found ${emails.length} recent emails to check`);

  let processed = 0;
  let matched = 0;

  for (const email of emails) {
    if (!email.messageId) continue;

    // Skip if already processed
    if (await isAlreadyProcessed(email.messageId)) continue;
    processed++;

    // ── Bounce Detection ──────────────────────────────────────────────────────
    // Gmail wraps bounce notifications as "Delivery Status Notification (Failure)"
    // from mailer-daemon@googlemail.com or similar
    const isBounce =
      email.subject.toLowerCase().includes("delivery status notification") ||
      email.subject.toLowerCase().includes("mail delivery failed") ||
      email.subject.toLowerCase().includes("undeliverable") ||
      email.from.toLowerCase().includes("mailer-daemon") ||
      email.from.toLowerCase().includes("postmaster");

    if (isBounce) {
      console.log(`[GmailPoller] 📭 Bounce detected: "${email.subject}" from ${email.from}`);

      // Try to extract the bounced-to email address from the DSN body
      const bouncedToMatch = email.body.match(/Final-Recipient:.*?rfc822;\s*([^\r\n]+)/i)
        ?? email.body.match(/To:\s*([^\r\n<]+@[^\r\n>]+)/i);
      const bouncedEmail = bouncedToMatch ? bouncedToMatch[1].trim().toLowerCase() : null;

      if (bouncedEmail) {
        console.log(`[GmailPoller] Bounced email address: ${bouncedEmail}`);

        // Find vehicles that were contacted at this email address
        const db = await getDb();
        if (db) {
          const bouncedOutreach = await db
            .select()
            .from(outreachEmails)
            .where(and(
              eq(outreachEmails.direction, "outbound"),
              eq(outreachEmails.toEmail, bouncedEmail)
            ))
            .limit(10);

          const affectedVehicleIds = Array.from(new Set(bouncedOutreach.map((r) => r.vehicleId).filter(Boolean))) as number[];

          for (const vehicleId of affectedVehicleIds) {
            console.log(`[GmailPoller] Marking vehicle ${vehicleId} dealer email as invalid (bounced)`);
            await markDealerEmailInvalid(vehicleId);
          }

          if (affectedVehicleIds.length > 0) {
            await alertError(
              "Bounced Email Detected",
              `Email to ${bouncedEmail} bounced. Marked ${affectedVehicleIds.length} vehicle(s) as stale. Please find the correct email address.`
            );
          }
        }
      }
      continue; // Don't try to match bounce as a dealer reply
    }

    // Try to match to a vehicle
    const match = await matchEmailToVehicle(email);
    if (!match) {
      console.log(`[GmailPoller] No vehicle match for email from ${email.from} — subject: "${email.subject}"`);
      continue;
    }

    matched++;
    console.log(`[GmailPoller] ✅ Matched email to vehicle ${match.vehicleId} from ${match.dealerEmail}`);

    try {
      await handleDealerReply(match.vehicleId, match.dealerEmail, email.body || email.subject);
    } catch (err: any) {
      console.error(`[GmailPoller] Error handling reply for vehicle ${match.vehicleId}:`, err?.message ?? err);
    }

    // Small delay between processing replies
    await new Promise((r) => setTimeout(r, 1000));
  }

  console.log(`[GmailPoller] Poll complete: ${processed} new emails checked, ${matched} matched to vehicles`);
}

// ─── Scheduler ───────────────────────────────────────────────────────────────

export function startGmailPoller(): void {
  if (pollTimer) {
    console.log("[GmailPoller] Already running");
    return;
  }

  console.log("[GmailPoller] Starting Gmail reply poller (every 15 minutes)");

  // Run immediately on startup
  pollGmailForReplies().catch((err) => {
    console.error("[GmailPoller] Initial poll error:", err);
  });

  // Then schedule every 15 minutes
  pollTimer = setInterval(async () => {
    try {
      await pollGmailForReplies();
    } catch (err) {
      console.error("[GmailPoller] Poll error:", err);
    }
  }, POLL_INTERVAL_MS);
}

export function stopGmailPoller(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  console.log("[GmailPoller] Stopped");
}
