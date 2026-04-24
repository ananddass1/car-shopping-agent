import {
  int,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  varchar,
  boolean,
  decimal,
  bigint,
} from "drizzle-orm/mysql-core";

// ─── Core Auth ───────────────────────────────────────────────────────────────

export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

// ─── Vehicle Listings ─────────────────────────────────────────────────────────

export const vehicles = mysqlTable("vehicles", {
  id: int("id").autoincrement().primaryKey(),
  vin: varchar("vin", { length: 20 }).unique(),
  source: varchar("source", { length: 64 }).notNull(), // cargurus, cars.com, autotrader, edmunds, craigslist
  sourceUrl: text("sourceUrl").notNull(),
  externalId: varchar("externalId", { length: 128 }), // listing ID on source site

  // Vehicle details
  year: int("year").notNull(),
  make: varchar("make", { length: 64 }).notNull(),
  model: varchar("model", { length: 128 }).notNull(),
  trim: varchar("trim", { length: 128 }),
  mileage: int("mileage"),
  price: int("price"), // asking price in dollars
  color: varchar("color", { length: 64 }),
  drivetrain: varchar("drivetrain", { length: 32 }), // AWD, FWD, etc.
  fuelType: varchar("fuelType", { length: 32 }), // hybrid, phev, gas
  titleStatus: varchar("titleStatus", { length: 32 }), // clean, salvage, etc.
  gvwr: int("gvwr"), // lbs
  transmission: varchar("transmission", { length: 32 }),

  // Dealer/seller info
  dealerName: text("dealerName"),
  dealerEmail: varchar("dealerEmail", { length: 320 }),
  dealerPhone: varchar("dealerPhone", { length: 32 }),
  dealerCity: varchar("dealerCity", { length: 128 }),
  dealerState: varchar("dealerState", { length: 8 }),
  dealerZip: varchar("dealerZip", { length: 16 }),

  // Status
  status: mysqlEnum("status", [
    "new",        // just found, not yet contacted
    "contacted",  // initial email sent
    "negotiating",// back-and-forth in progress
    "pending_approval", // good deal, waiting for buyer to approve
    "approved",   // Buyer approved
    "closed",     // deal done
    "walked_away",// we walked away
    "stale",      // no response, archived
  ]).default("new").notNull(),

  meetsAllCriteria: boolean("meetsAllCriteria").default(false),
  isUnder38k: boolean("isUnder38k").default(false),
  notes: text("notes"),

  firstSeenAt: timestamp("firstSeenAt").defaultNow().notNull(),
  lastCheckedAt: timestamp("lastCheckedAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Vehicle = typeof vehicles.$inferSelect;
export type InsertVehicle = typeof vehicles.$inferInsert;

// ─── Outreach Emails ──────────────────────────────────────────────────────────

export const outreachEmails = mysqlTable("outreach_emails", {
  id: int("id").autoincrement().primaryKey(),
  vehicleId: int("vehicleId").notNull(),

  direction: mysqlEnum("direction", ["outbound", "inbound"]).notNull(),
  toEmail: varchar("toEmail", { length: 320 }),
  fromEmail: varchar("fromEmail", { length: 320 }),
  subject: text("subject"),
  body: text("body").notNull(),

  templateType: varchar("templateType", { length: 64 }), // initial, counter, stall, walkaway, followup
  emailMessageId: varchar("emailMessageId", { length: 256 }),
  status: mysqlEnum("status", ["queued", "sent", "delivered", "failed", "received"]).default("queued"),

  sentAt: timestamp("sentAt"),
  receivedAt: timestamp("receivedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type OutreachEmail = typeof outreachEmails.$inferSelect;
export type InsertOutreachEmail = typeof outreachEmails.$inferInsert;

// ─── Negotiations ─────────────────────────────────────────────────────────────

export const negotiations = mysqlTable("negotiations", {
  id: int("id").autoincrement().primaryKey(),
  vehicleId: int("vehicleId").notNull(),

  askingPrice: int("askingPrice").notNull(),
  ourOffer: int("ourOffer"),         // what we offered
  dealerCounter: int("dealerCounter"), // what they countered
  targetPrice: int("targetPrice"),   // our target for this vehicle
  tradeInOffered: boolean("tradeInOffered").default(false),
  tradeInValue: int("tradeInValue"), // estimated trade-in value

  round: int("round").default(1),    // negotiation round number
  outcome: mysqlEnum("outcome", [
    "in_progress",
    "accepted",
    "rejected",
    "stalled",
    "walked_away",
  ]).default("in_progress"),

  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Negotiation = typeof negotiations.$inferSelect;
export type InsertNegotiation = typeof negotiations.$inferInsert;

// ─── Telegram Alerts ─────────────────────────────────────────────────────────

export const telegramAlerts = mysqlTable("telegram_alerts", {
  id: int("id").autoincrement().primaryKey(),
  vehicleId: int("vehicleId"),

  message: text("message").notNull(),
  alertType: varchar("alertType", { length: 64 }), // new_listing, dealer_reply, counter_offer, approval_needed, daily_summary
  telegramMessageId: int("telegramMessageId"),
  status: mysqlEnum("status", ["queued", "sent", "delivered", "failed"]).default("queued"),

  sentAt: timestamp("sentAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type TelegramAlert = typeof telegramAlerts.$inferSelect;
export type InsertTelegramAlert = typeof telegramAlerts.$inferInsert;

// ─── Search Runs ──────────────────────────────────────────────────────────────

export const searchRuns = mysqlTable("search_runs", {
  id: int("id").autoincrement().primaryKey(),
  startedAt: timestamp("startedAt").defaultNow().notNull(),
  completedAt: timestamp("completedAt"),
  status: mysqlEnum("status", ["running", "completed", "failed"]).default("running"),
  sourcesChecked: text("sourcesChecked"), // JSON array of sources
  listingsFound: int("listingsFound").default(0),
  newListings: int("newListings").default(0),
  emailsSent: int("emailsSent").default(0),
  alertsSent: int("alertsSent").default(0),
  errorLog: text("errorLog"),
});

export type SearchRun = typeof searchRuns.$inferSelect;
export type InsertSearchRun = typeof searchRuns.$inferInsert;

// ─── Agent Settings (key-value store for session cookies, config) ──────────────────────────────

export const agentSettings = mysqlTable("agent_settings", {
  id: int("id").autoincrement().primaryKey(),
  key: varchar("key", { length: 128 }).notNull().unique(),
  value: text("value").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type AgentSetting = typeof agentSettings.$inferSelect;
export type InsertAgentSetting = typeof agentSettings.$inferInsert;
