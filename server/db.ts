import { eq, and, desc, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import {
  InsertUser, users,
  vehicles, InsertVehicle, Vehicle,
  outreachEmails, InsertOutreachEmail,
  negotiations, InsertNegotiation,
  telegramAlerts, InsertTelegramAlert,
  searchRuns, InsertSearchRun,
} from "../drizzle/schema";
import { ENV } from "./_core/env";

let _db: ReturnType<typeof drizzle> | null = null;

export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      _db = drizzle(process.env.DATABASE_URL);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

// ─── Users ────────────────────────────────────────────────────────────────────

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) throw new Error("User openId is required for upsert");
  const db = await getDb();
  if (!db) return;

  const values: InsertUser = { openId: user.openId };
  const updateSet: Record<string, unknown> = {};
  const textFields = ["name", "email", "loginMethod"] as const;
  textFields.forEach((field) => {
    const value = user[field];
    if (value === undefined) return;
    const normalized = value ?? null;
    values[field] = normalized;
    updateSet[field] = normalized;
  });
  if (user.lastSignedIn !== undefined) {
    values.lastSignedIn = user.lastSignedIn;
    updateSet.lastSignedIn = user.lastSignedIn;
  }
  if (user.role !== undefined) {
    values.role = user.role;
    updateSet.role = user.role;
  } else if (user.openId === ENV.ownerOpenId) {
    values.role = "admin";
    updateSet.role = "admin";
  }
  if (!values.lastSignedIn) values.lastSignedIn = new Date();
  if (Object.keys(updateSet).length === 0) updateSet.lastSignedIn = new Date();

  await db.insert(users).values(values).onDuplicateKeyUpdate({ set: updateSet });
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

// ─── Vehicles ─────────────────────────────────────────────────────────────────

export async function upsertVehicle(v: InsertVehicle): Promise<number | null> {
  const db = await getDb();
  if (!db) return null;

  let existing: Vehicle | undefined;
  if (v.vin) {
    const rows = await db.select().from(vehicles).where(eq(vehicles.vin, v.vin)).limit(1);
    existing = rows[0];
  }
  if (!existing && v.sourceUrl) {
    const rows = await db.select().from(vehicles).where(eq(vehicles.sourceUrl, v.sourceUrl)).limit(1);
    existing = rows[0];
  }

  if (existing) {
    await db.update(vehicles)
      .set({ price: v.price, lastCheckedAt: new Date(), updatedAt: new Date() })
      .where(eq(vehicles.id, existing.id));
    return existing.id;
  }

  const result = await db.insert(vehicles).values({
    ...v,
    firstSeenAt: new Date(),
    lastCheckedAt: new Date(),
  });
  return (result as any)[0]?.insertId ?? null;
}

export async function getVehicleById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(vehicles).where(eq(vehicles.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function getNewVehicles() {
  const db = await getDb();
  if (!db) return [];
  // Fetch all new vehicles, then sort: Bay Area first (geo_priority:1), then by price ascending
  const rows = await db.select().from(vehicles).where(eq(vehicles.status, "new"));
  return rows.sort((a, b) => {
    const getPriority = (v: Vehicle) => {
      const match = v.notes?.match(/geo_priority:(\d+)/);
      return match ? parseInt(match[1]) : 99;
    };
    const pa = getPriority(a);
    const pb = getPriority(b);
    if (pa !== pb) return pa - pb; // lower priority number = higher priority
    return (a.price ?? 0) - (b.price ?? 0); // within same region, cheaper first
  });
}

export async function getAllVehicles() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(vehicles).orderBy(desc(vehicles.firstSeenAt));
}

export async function updateVehicleStatus(id: number, status: Vehicle["status"]) {
  const db = await getDb();
  if (!db) return;
  await db.update(vehicles).set({ status, updatedAt: new Date() }).where(eq(vehicles.id, id));
}

export async function getVehiclesByStatus(status: Vehicle["status"]) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(vehicles).where(eq(vehicles.status, status)).orderBy(desc(vehicles.firstSeenAt));
}

// ─── Outreach Emails ──────────────────────────────────────────────────────────

export async function insertOutreachEmail(email: InsertOutreachEmail): Promise<number | null> {
  const db = await getDb();
  if (!db) return null;
  const result = await db.insert(outreachEmails).values(email);
  return (result as any)[0]?.insertId ?? null;
}

export async function getEmailsByVehicle(vehicleId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(outreachEmails)
    .where(eq(outreachEmails.vehicleId, vehicleId))
    .orderBy(desc(outreachEmails.createdAt));
}

export async function updateEmailStatus(id: number, status: "sent" | "delivered" | "failed", messageId?: string) {
  const db = await getDb();
  if (!db) return;
  await db.update(outreachEmails)
    .set({ status, emailMessageId: messageId, sentAt: new Date() })
    .where(eq(outreachEmails.id, id));
}

export async function hasBeenContacted(vehicleId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const rows = await db.select().from(outreachEmails)
    .where(and(eq(outreachEmails.vehicleId, vehicleId), eq(outreachEmails.direction, "outbound")))
    .limit(1);
  return rows.length > 0;
}

// ─── Negotiations ─────────────────────────────────────────────────────────────

export async function insertNegotiation(n: InsertNegotiation): Promise<number | null> {
  const db = await getDb();
  if (!db) return null;
  const result = await db.insert(negotiations).values(n);
  return (result as any)[0]?.insertId ?? null;
}

export async function getNegotiationsByVehicle(vehicleId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(negotiations)
    .where(eq(negotiations.vehicleId, vehicleId))
    .orderBy(desc(negotiations.createdAt));
}

// ─── Telegram Alerts ──────────────────────────────────────────────────────────

export async function insertTelegramAlert(alert: InsertTelegramAlert): Promise<number | null> {
  const db = await getDb();
  if (!db) return null;
  const result = await db.insert(telegramAlerts).values(alert);
  return (result as any)[0]?.insertId ?? null;
}

export async function updateAlertStatus(id: number, status: "sent" | "delivered" | "failed", messageId?: number) {
  const db = await getDb();
  if (!db) return;
  await db.update(telegramAlerts)
    .set({ status, telegramMessageId: messageId, sentAt: new Date() })
    .where(eq(telegramAlerts.id, id));
}

// ─── Search Runs ──────────────────────────────────────────────────────────────

export async function startSearchRun(): Promise<number | null> {
  const db = await getDb();
  if (!db) return null;
  const result = await db.insert(searchRuns).values({ startedAt: new Date(), status: "running" });
  return (result as any)[0]?.insertId ?? null;
}

export async function completeSearchRun(
  id: number,
  data: { listingsFound: number; newListings: number; emailsSent: number; alertsSent: number; sourcesChecked: string[]; errorLog?: string }
) {
  const db = await getDb();
  if (!db) return;
  await db.update(searchRuns).set({
    completedAt: new Date(),
    status: data.errorLog ? "failed" : "completed",
    sourcesChecked: JSON.stringify(data.sourcesChecked),
    listingsFound: data.listingsFound,
    newListings: data.newListings,
    emailsSent: data.emailsSent,
    alertsSent: data.alertsSent,
    errorLog: data.errorLog ?? null,
  }).where(eq(searchRuns.id, id));
}

/**
 * Get vehicles that were contacted N+ days ago but have received no inbound reply.
 * Used by the follow-up scheduler.
 */
export async function getContactedVehiclesWithNoReply(daysAgo: number) {
  const db = await getDb();
  if (!db) return [];

  const cutoff = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);

  // Get all contacted vehicles
  const contactedVehicles = await db
    .select()
    .from(vehicles)
    .where(eq(vehicles.status, "contacted"));

  const result: Vehicle[] = [];

  for (const vehicle of contactedVehicles) {
    const emails = await db
      .select()
      .from(outreachEmails)
      .where(eq(outreachEmails.vehicleId, vehicle.id))
      .orderBy(desc(outreachEmails.createdAt));

    // Check if there's any inbound reply
    const hasReply = emails.some((e) => e.direction === "inbound");
    if (hasReply) continue;

    // Check if we already sent a follow-up
    const hasFollowUp = emails.some((e) => e.templateType === "followup" && e.direction === "outbound");
    if (hasFollowUp) continue;

    // Find the most recent outbound email
    const lastOutbound = emails.find((e) => e.direction === "outbound");
    if (!lastOutbound) continue;

    // Check if it was sent more than daysAgo days ago
    const sentAt = lastOutbound.sentAt ?? lastOutbound.createdAt;
    if (sentAt && new Date(sentAt) <= cutoff) {
      result.push(vehicle);
    }
  }

  return result;
}

/**
 * Get the last outbound email timestamp for each vehicle (for the dashboard).
 * Returns a map of vehicleId -> sentAt timestamp.
 */
export async function getLastContactedMap(): Promise<Map<number, Date>> {
  const db = await getDb();
  if (!db) return new Map();

  const rows = await db
    .select()
    .from(outreachEmails)
    .where(eq(outreachEmails.direction, "outbound"))
    .orderBy(desc(outreachEmails.createdAt));

  const map = new Map<number, Date>();
  for (const row of rows) {
    if (row.vehicleId && !map.has(row.vehicleId)) {
      const ts = row.sentAt ?? row.createdAt;
      if (ts) map.set(row.vehicleId, new Date(ts));
    }
  }
  return map;
}

/**
 * Mark a vehicle's dealer email as invalid (bounced).
 */
export async function markDealerEmailInvalid(vehicleId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  // Append a note to the vehicle record
  const rows = await db.select().from(vehicles).where(eq(vehicles.id, vehicleId)).limit(1);
  if (rows.length === 0) return;
  const existing = rows[0];
  const note = `[BOUNCED ${new Date().toISOString().split('T')[0]}] dealer email invalid`;
  const newNotes = existing.notes ? `${existing.notes}; ${note}` : note;
  await db.update(vehicles)
    .set({ notes: newNotes, status: "stale", updatedAt: new Date() })
    .where(eq(vehicles.id, vehicleId));
}

export async function getRecentSearchRuns(limit = 10) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(searchRuns).orderBy(desc(searchRuns.startedAt)).limit(limit);
}
