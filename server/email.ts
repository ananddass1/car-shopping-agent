import nodemailer from "nodemailer";
import { Vehicle } from "../drizzle/schema";

// ─── Config ───────────────────────────────────────────────────────────────────
// Set BUYER_NAME and BUYER_EMAIL in your .env file.
// BUYER_NAME: the name that will appear in email signatures (e.g. "Alex")
// BUYER_EMAIL: your Gmail address used for sending outreach
const BUYER_EMAIL = process.env.GMAIL_USER || "";
const BUYER_NAME = process.env.BUYER_NAME || "Alex";

// Optional: describe your trade-in vehicle (leave blank if none)
const TRADE_IN_DESCRIPTION = process.env.TRADE_IN_DESCRIPTION || "";

function createTransport() {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;

  if (!user || !pass) {
    console.warn("[Email] GMAIL_USER or GMAIL_APP_PASSWORD not set — emails will be logged only");
    return null;
  }

  return nodemailer.createTransport({
    service: "gmail",
    auth: { user, pass },
  });
}

export interface EmailResult {
  success: boolean;
  messageId?: string;
  error?: string;
  dryRun?: boolean;
}

async function sendEmail(to: string, subject: string, body: string): Promise<EmailResult> {
  const transport = createTransport();

  if (!transport) {
    console.log(`\n[Email DRY RUN]\nTo: ${to}\nSubject: ${subject}\n\n${body}\n`);
    return { success: true, dryRun: true };
  }

  try {
    const info = await transport.sendMail({
      from: `"${BUYER_NAME}" <${BUYER_EMAIL}>`,
      to,
      subject,
      text: body,
      html: body.replace(/\n/g, "<br>"),
    });
    console.log(`[Email] ✅ Sent to ${to} — messageId: ${info.messageId}`);
    return { success: true, messageId: info.messageId };
  } catch (err: any) {
    console.error("[Email] ❌ Send failed:", err?.message ?? err);
    return { success: false, error: String(err?.message ?? err) };
  }
}

// ─── Templates ────────────────────────────────────────────────────────────────

export function buildInitialOutreach(vehicle: Vehicle): { subject: string; body: string } {
  const subject = `Interested in your ${vehicle.year} ${vehicle.model} — quick question`;

  const tradeInLine = TRADE_IN_DESCRIPTION
    ? `\nI've got a ${TRADE_IN_DESCRIPTION} as a potential trade-in, but I'm flexible on that — happy to do a straight purchase too if that's easier.\n`
    : "";

  const body = `Hey,

Saw your ${vehicle.year} ${vehicle.make} ${vehicle.model}${vehicle.trim ? ` ${vehicle.trim}` : ""} listed${vehicle.dealerCity ? ` in ${vehicle.dealerCity}` : ""} — looks like exactly what I've been hunting for.

Quick questions before I make the drive out:

- Is the price negotiable? I'm seeing similar ones in the $${Math.round(((vehicle.price ?? 0) * 0.88) / 1000) * 1000}–$${Math.round(((vehicle.price ?? 0) * 0.93) / 1000) * 1000} range and want to make sure we're in the same ballpark before I waste your time or mine.
- Title clean? Any accidents on the Carfax?
- What's the current mileage? (listing says ${vehicle.mileage ? vehicle.mileage.toLocaleString() : "not listed"})
- Any service records available?
${tradeInLine}
I'm ready to move within the next couple weeks if we can agree on a number. What's the best out-the-door price you can do?

Thanks,
${BUYER_NAME}`;

  return { subject, body };
}

export function buildCounterOffer(vehicle: Vehicle, dealerPrice: number, ourOffer: number): { subject: string; body: string } {
  const subject = `Re: ${vehicle.year} ${vehicle.model} — counter offer`;

  const body = `Hey,

Thanks for getting back to me. I appreciate it.

Honestly, $${dealerPrice.toLocaleString()} is a bit more than I was hoping to spend. I've been doing my homework and similar ${vehicle.year} ${vehicle.model}s with comparable mileage are moving in the $${Math.round(ourOffer / 1000) * 1000}–$${Math.round((ourOffer * 1.03) / 1000) * 1000} range in California right now.

Would you be able to do $${ourOffer.toLocaleString()} out the door? That's where I need to land to make this work. I can move quickly — cash/financing ready to go.

Let me know what you think.

${BUYER_NAME}`;

  return { subject, body };
}

export function buildStallResponse(vehicle: Vehicle): { subject: string; body: string } {
  const subject = `Re: ${vehicle.year} ${vehicle.model}`;

  const body = `Hey,

Appreciate the follow-up! I need to loop in my partner before we go any further — they're the co-decision-maker on this one and I don't want to commit to anything without their sign-off.

I'll get back to you in a day or two once we've had a chance to talk it over.

Thanks for your patience,
${BUYER_NAME}`;

  return { subject, body };
}

export function buildWalkAway(vehicle: Vehicle): { subject: string; body: string } {
  const subject = `Re: ${vehicle.year} ${vehicle.model} — passing for now`;

  const body = `Hey,

Thanks for working with me on this. Unfortunately we're just too far apart on price — I can't get to that number and stay within what we agreed on.

I'll keep an eye on the listing. If anything changes on your end, feel free to reach out.

Good luck with the sale,
${BUYER_NAME}`;

  return { subject, body };
}

export function buildFollowUp(vehicle: Vehicle): { subject: string; body: string } {
  const subject = `Following up — ${vehicle.year} ${vehicle.model}`;

  const body = `Hey,

Just circling back on the ${vehicle.year} ${vehicle.make} ${vehicle.model}. Still interested if it's available — wanted to make sure my earlier message didn't get buried.

Happy to chat by phone too if that's easier. What's the best way to connect?

Thanks,
${BUYER_NAME}`;

  return { subject, body };
}

// ─── Grouped Outreach (multiple vehicles at same dealer) ─────────────────────

export function buildGroupedOutreach(vehicles: Vehicle[]): { subject: string; body: string } {
  if (vehicles.length === 0) throw new Error("No vehicles provided");
  if (vehicles.length === 1) return buildInitialOutreach(vehicles[0]);

  const dealerName = vehicles[0].dealerName ?? "there";
  const dealerCity = vehicles[0].dealerCity ?? "";

  const vehicleLines = vehicles.map((v) => {
    const priceStr = v.price ? `$${v.price.toLocaleString()}` : "price not listed";
    const mileageStr = v.mileage ? `${v.mileage.toLocaleString()} mi` : "mileage not listed";
    const trimStr = v.trim ? ` ${v.trim}` : "";
    return `  - ${v.year} ${v.make} ${v.model}${trimStr} (${mileageStr}, ${priceStr})`;
  });

  const pricesWithValues = vehicles.filter((v) => v.price).map((v) => v.price!);
  const minPrice = pricesWithValues.length > 0 ? Math.min(...pricesWithValues) : 0;
  const maxPrice = pricesWithValues.length > 0 ? Math.max(...pricesWithValues) : 0;
  const targetMin = Math.round((minPrice * 0.88) / 1000) * 1000;
  const targetMax = Math.round((maxPrice * 0.93) / 1000) * 1000;

  const tradeInLine = TRADE_IN_DESCRIPTION
    ? `\nI've got a ${TRADE_IN_DESCRIPTION} as a potential trade-in, but happy to do a straight purchase too if that's easier.\n`
    : "";

  const subject = `Interested in ${vehicles.length} vehicles at your dealership — quick questions`;

  const body = `Hey${dealerName && dealerName !== 'there' ? ` ${dealerName}` : ''},

I've been shopping for a hybrid SUV and noticed you have a few listings that caught my eye${dealerCity ? ` in ${dealerCity}` : ''}:

${vehicleLines.join("\n")}

Before I make the drive out, a few quick questions:

- Are the prices negotiable? I'm looking to land somewhere in the $${targetMin.toLocaleString()}–$${targetMax.toLocaleString()} range depending on the vehicle.
- Are all of these still available?
- Any accidents on the Carfax for any of them?
- Service records available?
${tradeInLine}
I'm ready to move within the next couple weeks if we can agree on a number. What's the best out-the-door price you can do on any of these?

Thanks,
${BUYER_NAME}`;

  return { subject, body };
}

export async function sendGroupedOutreach(vehicles: Vehicle[], dealerEmail: string): Promise<EmailResult> {
  if (!dealerEmail) return { success: false, error: "No dealer email provided" };
  const { subject, body } = buildGroupedOutreach(vehicles);
  return sendEmail(dealerEmail, subject, body);
}

// ─── Public Send API ──────────────────────────────────────────────────────────

export async function sendInitialOutreach(vehicle: Vehicle): Promise<EmailResult> {
  if (!vehicle.dealerEmail) return { success: false, error: "No dealer email on file" };
  const { subject, body } = buildInitialOutreach(vehicle);
  return sendEmail(vehicle.dealerEmail, subject, body);
}

export async function sendCounterOffer(vehicle: Vehicle, dealerPrice: number, ourOffer: number): Promise<EmailResult> {
  if (!vehicle.dealerEmail) return { success: false, error: "No dealer email on file" };
  const { subject, body } = buildCounterOffer(vehicle, dealerPrice, ourOffer);
  return sendEmail(vehicle.dealerEmail, subject, body);
}

export async function sendStallResponse(vehicle: Vehicle): Promise<EmailResult> {
  if (!vehicle.dealerEmail) return { success: false, error: "No dealer email on file" };
  const { subject, body } = buildStallResponse(vehicle);
  return sendEmail(vehicle.dealerEmail, subject, body);
}

export async function sendWalkAway(vehicle: Vehicle): Promise<EmailResult> {
  if (!vehicle.dealerEmail) return { success: false, error: "No dealer email on file" };
  const { subject, body } = buildWalkAway(vehicle);
  return sendEmail(vehicle.dealerEmail, subject, body);
}

export async function sendFollowUp(vehicle: Vehicle): Promise<EmailResult> {
  if (!vehicle.dealerEmail) return { success: false, error: "No dealer email on file" };
  const { subject, body } = buildFollowUp(vehicle);
  return sendEmail(vehicle.dealerEmail, subject, body);
}

/**
 * Send a custom reply composed manually from the dashboard.
 */
export async function sendCustomReply(to: string, subject: string, body: string): Promise<EmailResult> {
  if (!to) return { success: false, error: "No recipient email provided" };
  return sendEmail(to, subject, body);
}
