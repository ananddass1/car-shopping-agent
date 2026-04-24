import TelegramBot from "node-telegram-bot-api";
import { Vehicle } from "../drizzle/schema";

// Buyer's Telegram chat ID — set via TELEGRAM_CHAT_ID env var
// To get your chat ID: message @userinfobot on Telegram
const ANAND_CHAT_ID = process.env.TELEGRAM_CHAT_ID ?? "";

let _bot: TelegramBot | null = null;

function getBot(): TelegramBot | null {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.warn("[Telegram] TELEGRAM_BOT_TOKEN not set — messages will be logged only");
    return null;
  }
  if (!_bot) {
    _bot = new TelegramBot(token, { polling: false });
  }
  return _bot;
}

export interface TelegramResult {
  success: boolean;
  messageId?: number;
  error?: string;
  dryRun?: boolean;
}

// Escape special HTML characters for Telegram HTML parse mode
function esc(s: string | number | null | undefined): string {
  return String(s ?? "N/A")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function sendMessage(message: string): Promise<TelegramResult> {
  const bot = getBot();
  const chatId = ANAND_CHAT_ID;

  if (!bot || !chatId) {
    console.log(`\n[Telegram DRY RUN]\n${message}\n`);
    return { success: true, dryRun: true };
  }

  try {
    const result = await bot.sendMessage(chatId, message, { parse_mode: "HTML" });
    console.log(`[Telegram] ✅ Sent to ${chatId} — messageId: ${result.message_id}`);
    return { success: true, messageId: result.message_id };
  } catch (err: any) {
    console.error("[Telegram] ❌ Send failed:", err?.message ?? err);
    // Fallback: send without formatting
    try {
      const plain = message.replace(/<[^>]+>/g, "");
      const result = await bot.sendMessage(chatId, plain);
      console.log(`[Telegram] ✅ Sent (plain) — messageId: ${result.message_id}`);
      return { success: true, messageId: result.message_id };
    } catch (err2: any) {
      return { success: false, error: String(err2?.message ?? err2) };
    }
  }
}

// ─── Alert Templates ──────────────────────────────────────────────────────────

export async function alertNewListing(vehicle: Vehicle): Promise<TelegramResult> {
  const priceTag = (vehicle.price ?? 0) <= 38000 ? "🔥 UNDER $38K" : `$${(vehicle.price ?? 0).toLocaleString()}`;
  const isCraigslist = vehicle.source === "craigslist";
  const isPrivateSeller = !vehicle.dealerEmail || isCraigslist;
  const actionLine = isPrivateSeller
    ? `👆 <b>Private seller — tap the link above to contact them directly (click Reply on the listing).</b>`
    : `📧 Sending initial outreach email to ${esc(vehicle.dealerName ?? "dealer")} now. Will keep you posted!`;

  const msg = `🚗 <b>New Listing Found!</b>

${esc(priceTag)} — ${esc(vehicle.year)} ${esc(vehicle.make)} ${esc(vehicle.model)}${vehicle.trim ? ` ${esc(vehicle.trim)}` : ""}
📍 ${esc(vehicle.dealerCity ?? "CA")}, ${esc(vehicle.dealerState ?? "CA")}
💰 Asking: <b>$${esc((vehicle.price ?? 0).toLocaleString())}</b>
🛣️ Mileage: ${esc(vehicle.mileage ? vehicle.mileage.toLocaleString() + " mi" : "N/A")}
⛽ Fuel: ${esc(vehicle.fuelType)}
🔑 Drive: ${esc(vehicle.drivetrain)}
📋 Title: ${esc(vehicle.titleStatus)}
🏪 ${isPrivateSeller ? "Private seller" : esc(vehicle.dealerName ?? "Dealer")}

🔗 <a href="${esc(vehicle.sourceUrl)}">View Listing</a>

${actionLine}`;

  return sendMessage(msg);
}

export async function alertDealerReply(vehicle: Vehicle, replySnippet: string): Promise<TelegramResult> {
  const snippet = esc(replySnippet.slice(0, 300)) + (replySnippet.length > 300 ? "..." : "");
  const msg = `📬 <b>Dealer Replied!</b>

${esc(vehicle.year)} ${esc(vehicle.make)} ${esc(vehicle.model)} — $${esc((vehicle.price ?? 0).toLocaleString())}
📍 ${esc(vehicle.dealerCity ?? "CA")}
🏪 ${esc(vehicle.dealerName ?? "Seller")}

Their reply:
<i>"${snippet}"</i>

Drafting a response now. If they're pushing for a decision, I'll tell them I need to think it over 😄`;

  return sendMessage(msg);
}

export async function alertCounterOffer(vehicle: Vehicle, dealerPrice: number, ourCounter: number): Promise<TelegramResult> {
  const gap = dealerPrice - ourCounter;
  const msg = `💬 <b>Counter Offer Situation</b>

${esc(vehicle.year)} ${esc(vehicle.make)} ${esc(vehicle.model)}
📍 ${esc(vehicle.dealerCity ?? "CA")}

Their price: <b>$${esc(dealerPrice.toLocaleString())}</b>
My counter: <b>$${esc(ourCounter.toLocaleString())}</b>
Gap: $${esc(gap.toLocaleString())}

${dealerPrice <= 40000 ? "✅ Still within your $40k budget!" : "⚠️ Above your $40k limit — I'll walk away unless you say otherwise."}

Reply with your decision if you want to override.`;

  return sendMessage(msg);
}

export async function alertApprovalNeeded(vehicle: Vehicle, finalPrice: number): Promise<TelegramResult> {
  const msg = `🎯 <b>APPROVAL NEEDED — Good Deal!</b>

${esc(vehicle.year)} ${esc(vehicle.make)} ${esc(vehicle.model)}${vehicle.trim ? ` ${esc(vehicle.trim)}` : ""}
📍 ${esc(vehicle.dealerCity ?? "CA")}
🏪 ${esc(vehicle.dealerName ?? "Seller")}

💰 Agreed price: <b>$${esc(finalPrice.toLocaleString())}</b>
🛣️ Mileage: ${esc(vehicle.mileage ? vehicle.mileage.toLocaleString() + " mi" : "N/A")}
🔗 <a href="${esc(vehicle.sourceUrl)}">View Listing</a>

⚠️ <b>I have NOT confirmed anything.</b> Waiting for your go-ahead before I respond.

Just reply here to let me know — approve or pass.`;

  return sendMessage(msg);
}

export async function alertDailySummary(stats: {
  listingsFound: number;
  newListings: number;
  emailsSent: number;
  sources: string[];
}): Promise<TelegramResult> {
  const msg = `📊 <b>Daily Search Summary</b>

Checked: ${esc(stats.sources.join(", "))}
Listings found: <b>${stats.listingsFound}</b>
New listings: <b>${stats.newListings}</b>
Emails sent: <b>${stats.emailsSent}</b>

${stats.newListings === 0 ? "Nothing new today — I'll keep looking 👀" : `Found ${stats.newListings} new leads — emails sent! 📧`}`;

  return sendMessage(msg);
}

export async function alertError(context: string, error: string): Promise<TelegramResult> {
  const msg = `⚠️ <b>Agent Error</b>

Context: ${esc(context)}
Error: ${esc(error.slice(0, 300))}

The agent will retry on the next scheduled run.`;

  return sendMessage(msg);
}
