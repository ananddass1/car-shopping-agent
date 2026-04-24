/**
 * Craigslist Magic-Link Login Module
 *
 * Flow:
 *   1. craigslistTriggerLoginEmail()  — submits the CL login form (email only)
 *   2. waitForCraigslistMagicLink()   — polls Gmail IMAP for the magic link email
 *   3. craigslistClickMagicLink()     — opens the link in Playwright, captures session
 *   4. saveCraigslistCookies()        — persists cookies to DB
 *   5. extractRelayEmailWithAuth()    — uses saved session to get relay email from listing
 */

import { chromium, type Browser, type BrowserContext } from "playwright";
import { ImapFlow } from "imapflow";
import { getDb } from "./db";
import { agentSettings } from "../drizzle/schema";
import { eq } from "drizzle-orm";

const CL_LOGIN_URL = "https://accounts.craigslist.org/login/home";
const CL_COOKIE_KEY = "craigslist_session_cookies";
const GMAIL_USER = process.env.GMAIL_USER!;
const GMAIL_APP_PASSWORD = process.env.GMAIL_APP_PASSWORD!;
const CL_EMAIL = process.env.CRAIGSLIST_EMAIL!;

// ─── Session Persistence ──────────────────────────────────────────────────────

export async function saveCraigslistCookies(cookies: object[]): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const value = JSON.stringify(cookies);
  await db
    .insert(agentSettings)
    .values({ key: CL_COOKIE_KEY, value })
    .onDuplicateKeyUpdate({ set: { value, updatedAt: new Date() } });
  console.log(`[CL Auth] Saved ${cookies.length} session cookies to DB`);
}

export async function loadCraigslistCookies(): Promise<object[] | null> {
  const db = await getDb();
  if (!db) return null;
  const rows = await db
    .select()
    .from(agentSettings)
    .where(eq(agentSettings.key, CL_COOKIE_KEY))
    .limit(1);
  if (rows.length === 0) return null;
  try {
    const cookies = JSON.parse(rows[0].value);
    console.log(`[CL Auth] Loaded ${cookies.length} session cookies from DB`);
    return cookies;
  } catch {
    return null;
  }
}

// ─── Browser Helpers ──────────────────────────────────────────────────────────

function stealthArgs() {
  return [
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-blink-features=AutomationControlled",
  ];
}

async function newStealthContext(browser: Browser, cookies?: object[]): Promise<BrowserContext> {
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    viewport: { width: 1280, height: 800 },
  });
  if (cookies && cookies.length > 0) {
    await context.addCookies(cookies as any);
  }
  return context;
}

// ─── Step 1: Trigger Magic Link Email ─────────────────────────────────────────

export async function craigslistTriggerLoginEmail(): Promise<boolean> {
  console.log(`[CL Auth] Triggering magic link email to ${CL_EMAIL}...`);
  const browser = await chromium.launch({ headless: true, args: stealthArgs() });
  const context = await newStealthContext(browser);
  const page = await context.newPage();

  try {
    await page.goto(CL_LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForTimeout(1500);

    // Fill in email
    const emailInput = page.locator('#inputEmailHandle, input[name="inputEmailHandle"]').first();
    if (await emailInput.count() === 0) {
      console.warn("[CL Auth] Email input not found on login page");
      return false;
    }
    await emailInput.fill(CL_EMAIL);
    await page.waitForTimeout(500);

    // Click "E-mail a login link" button (the magic link option)
    const magicLinkBtn = page.locator('button:has-text("E-mail a login link"), button:has-text("email a login link"), button:has-text("login link")').first();
    if (await magicLinkBtn.count() > 0) {
      await magicLinkBtn.click();
    } else {
      // Fall back to the regular submit button which triggers magic link for passwordless accounts
      const submitBtn = page.locator('button[type="submit"]').first();
      await submitBtn.click();
    }

    await page.waitForTimeout(2000);
    const bodyText = await page.evaluate(() => document.body.innerText);
    const success = bodyText.toLowerCase().includes("login link") || bodyText.toLowerCase().includes("link sent") || bodyText.toLowerCase().includes("check your");
    console.log(`[CL Auth] Magic link triggered: ${success}`);
    return success;
  } catch (err) {
    console.error("[CL Auth] Error triggering magic link:", err);
    return false;
  } finally {
    await context.close();
    await browser.close();
  }
}

// ─── Step 2: Poll Gmail for Magic Link ───────────────────────────────────────

export async function waitForCraigslistMagicLink(timeoutMs = 120000): Promise<string | null> {
  console.log("[CL Auth] Polling Gmail for Craigslist magic link...");
  const startTime = Date.now();
  const pollInterval = 5000; // check every 5 seconds

  while (Date.now() - startTime < timeoutMs) {
    const link = await checkGmailForMagicLink();
    if (link) {
      console.log(`[CL Auth] ✅ Magic link found: ${link.substring(0, 80)}...`);
      return link;
    }
    console.log(`[CL Auth] No magic link yet, waiting ${pollInterval / 1000}s...`);
    await new Promise(resolve => setTimeout(resolve, pollInterval));
  }

  console.warn("[CL Auth] Timed out waiting for magic link email");
  return null;
}

async function checkGmailForMagicLink(): Promise<string | null> {
  const client = new ImapFlow({
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    auth: {
      user: GMAIL_USER,
      pass: GMAIL_APP_PASSWORD,
    },
    logger: false,
  });

  try {
    await client.connect();
    await client.mailboxOpen("INBOX");

    // Search for recent emails from Craigslist (last 5 minutes)
    const since = new Date(Date.now() - 5 * 60 * 1000);
    const messages = await client.search({
      from: "craigslist.org",
      since,
    });

    if (!messages || messages.length === 0) {
      await client.logout();
      return null;
    }

    // Get the most recent matching message
    const uid = messages[messages.length - 1];
    let magicLink: string | null = null;

    for await (const msg of client.fetch([uid], { source: true })) {
      if (!msg.source) continue;
      const raw = msg.source.toString();

      // Extract the magic link URL from the email body
      // Craigslist magic links look like: https://accounts.craigslist.org/login/onetime?...
      const patterns = [
        /https:\/\/accounts\.craigslist\.org\/login\/onetime[^\s"<>]+/g,
        /https:\/\/accounts\.craigslist\.org\/login\/[^\s"<>]+token[^\s"<>]+/g,
        /https:\/\/accounts\.craigslist\.org\/[^\s"<>]*login[^\s"<>]+/g,
      ];

      for (const pattern of patterns) {
        const matches = raw.match(pattern);
        if (matches && matches.length > 0) {
          // Clean up any URL encoding artifacts
          magicLink = matches[0]
            .replace(/=\r?\n/g, "")  // remove quoted-printable line breaks
            .replace(/=3D/g, "=")    // decode =3D → =
            .replace(/=26/g, "&")    // decode =26 → &
            .replace(/=\s/g, "")     // remove soft line breaks
            .trim();
          break;
        }
      }

      if (magicLink) break;
    }

    await client.logout();
    return magicLink;
  } catch (err) {
    console.error("[CL Auth] Gmail IMAP error:", err);
    try { await client.logout(); } catch {}
    return null;
  }
}

// ─── Step 3: Click Magic Link & Capture Session ───────────────────────────────

export async function craigslistClickMagicLink(magicLink: string): Promise<object[] | null> {
  console.log("[CL Auth] Clicking magic link to establish session...");
  const browser = await chromium.launch({ headless: true, args: stealthArgs() });
  const context = await newStealthContext(browser);
  const page = await context.newPage();

  try {
    await page.goto(magicLink, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForTimeout(3000);

    const finalUrl = page.url();
    const bodyText = await page.evaluate(() => document.body.innerText?.substring(0, 300));
    console.log(`[CL Auth] After magic link — URL: ${finalUrl}`);
    console.log(`[CL Auth] Body: ${bodyText?.substring(0, 150)}`);

    const cookies = await context.cookies();
    const clCookies = cookies.filter(c => c.domain.includes("craigslist"));

    if (clCookies.length > 0) {
      console.log(`[CL Auth] ✅ Session established — ${clCookies.length} Craigslist cookies`);
      await saveCraigslistCookies(cookies); // save all cookies for full context
      return cookies;
    } else {
      console.warn("[CL Auth] No Craigslist cookies found after clicking magic link");
      return null;
    }
  } catch (err) {
    console.error("[CL Auth] Error clicking magic link:", err);
    return null;
  } finally {
    await context.close();
    await browser.close();
  }
}

// ─── Full Login Flow ──────────────────────────────────────────────────────────

export async function craigslistLogin(): Promise<object[] | null> {
  // Step 1: Trigger the magic link email
  const triggered = await craigslistTriggerLoginEmail();
  if (!triggered) {
    console.warn("[CL Auth] Failed to trigger magic link email");
    return null;
  }

  // Step 2: Wait for the email to arrive in Gmail
  const magicLink = await waitForCraigslistMagicLink(120000);
  if (!magicLink) {
    console.warn("[CL Auth] Magic link email never arrived");
    return null;
  }

  // Step 3: Click the link and capture session
  const cookies = await craigslistClickMagicLink(magicLink);
  return cookies;
}

// ─── Relay Email Extraction (with auth) ──────────────────────────────────────

export async function extractRelayEmailWithAuth(listingUrl: string): Promise<string | null> {
  // Load saved session cookies
  let cookies = await loadCraigslistCookies();

  // If no cookies, do the full login flow
  if (!cookies || cookies.length === 0) {
    console.log("[CL Auth] No saved session — running full magic-link login...");
    cookies = await craigslistLogin();
    if (!cookies) {
      console.warn("[CL Auth] Could not establish session — relay email extraction skipped");
      return null;
    }
  }

  const browser = await chromium.launch({ headless: true, args: stealthArgs() });
  const context = await newStealthContext(browser, cookies);
  const page = await context.newPage();

  try {
    await page.goto(listingUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForTimeout(1500);

    // Check if session expired (redirected to login)
    const currentUrl = page.url();
    if (currentUrl.includes("/login")) {
      console.log("[CL Auth] Session expired — re-running magic-link login...");
      await context.close();
      await browser.close();

      // Clear saved cookies and retry
      const db = await getDb();
      if (db) {
        await db.delete(agentSettings).where(eq(agentSettings.key, CL_COOKIE_KEY));
      }
      const newCookies = await craigslistLogin();
      if (!newCookies) return null;
      return extractRelayEmailWithAuth(listingUrl); // retry once with fresh session
    }

    // Step 1: Click "reply" button
    const replyBtn = page.locator('button.reply-button, button[role="button"]:has-text("reply"), .reply-button').first();
    if (await replyBtn.count() > 0) {
      await replyBtn.click();
      await page.waitForTimeout(1200);
    }

    // Step 2: Click "email" sub-button
    const emailBtn = page.locator('button:has-text("email"), a:has-text("email")').first();
    if (await emailBtn.count() > 0) {
      await emailBtn.click();
      await page.waitForTimeout(1200);
    }

    // Step 3: Find mailto link
    const emailLink = page.locator('a[href^="mailto:"]').first();
    if (await emailLink.count() > 0) {
      const href = await emailLink.getAttribute("href");
      const email = href?.replace("mailto:", "").split("?")[0].trim();
      if (email && email.includes("@")) {
        console.log(`[CL Auth] ✅ Relay email: ${email}`);
        return email;
      }
    }

    // Fallback: scan visible text for relay address pattern
    const visibleText = await page.evaluate(() => document.body.innerText);
    const textMatch = visibleText.match(/[a-f0-9]{32}@(?:sale\.)?craigslist\.org/);
    if (textMatch) {
      console.log(`[CL Auth] ✅ Relay email (text scan): ${textMatch[0]}`);
      return textMatch[0];
    }

    // Fallback: scan HTML
    const html = await page.content();
    const htmlMatch = html.match(/[a-zA-Z0-9]+@(?:sale\.)?craigslist\.org/);
    if (htmlMatch) {
      console.log(`[CL Auth] ✅ Relay email (HTML scan): ${htmlMatch[0]}`);
      return htmlMatch[0];
    }

    console.warn(`[CL Auth] No relay email found for ${listingUrl}`);
    return null;
  } catch (err) {
    console.error(`[CL Auth] Error extracting relay email from ${listingUrl}:`, err);
    return null;
  } finally {
    await page.close();
    await context.close();
    await browser.close();
  }
}
