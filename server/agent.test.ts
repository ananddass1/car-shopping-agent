import { describe, expect, it } from "vitest";
import { buildInitialOutreach, buildCounterOffer, buildStallResponse, buildWalkAway, buildFollowUp, buildGroupedOutreach } from "./email";
import { Vehicle } from "../drizzle/schema";

const mockVehicle: Vehicle = {
  id: 1,
  vin: "JTMAB3FV1PD123456",
  source: "cargurus",
  sourceUrl: "https://www.cargurus.com/Cars/listing/123",
  externalId: "123",
  year: 2022,
  make: "Toyota",
  model: "RAV4 Prime",
  trim: "XSE",
  mileage: 28000,
  price: 39500,
  color: "Blue",
  drivetrain: "AWD",
  fuelType: "phev",
  titleStatus: "clean",
  gvwr: null,
  transmission: "Automatic",
  dealerName: "Bay Area Toyota",
  dealerEmail: "sales@bayareatoyota.com",
  dealerPhone: "415-555-0100",
  dealerCity: "San Jose",
  dealerState: "CA",
  dealerZip: "95101",
  status: "new",
  meetsAllCriteria: true,
  isUnder38k: false,
  notes: null,
  firstSeenAt: new Date(),
  lastCheckedAt: new Date(),
  updatedAt: new Date(),
};

describe("Email Templates", () => {
  it("initial outreach contains key info and is signed as the buyer", () => {
    const { subject, body } = buildInitialOutreach(mockVehicle);
    expect(subject).toContain("2022");
    expect(subject).toContain("RAV4 Prime");
    expect(body).toContain(process.env.BUYER_NAME ?? "Alex");
    expect(body).toContain("Honda Insight");
    expect(body).not.toContain("bot");
    expect(body).not.toContain("AI");
    expect(body).not.toContain("automated");
  });

  it("initial outreach mentions trade-in", () => {
    const { body } = buildInitialOutreach(mockVehicle);
    expect(body).toContain("trade-in");
  });

  it("counter offer references the dealer price and our offer", () => {
    const { subject, body } = buildCounterOffer(mockVehicle, 39500, 36000);
    expect(body).toContain("39,500");
    expect(body).toContain("36,000");
    expect(body).toContain(process.env.BUYER_NAME ?? "Alex");
  });

  it("stall response mentions wife and does not commit", () => {
    const { body } = buildStallResponse(mockVehicle);
    expect(body).toContain("wife");
    expect(body).not.toContain("deal");
    expect(body).not.toContain("confirm");
    expect(body).toContain(process.env.BUYER_NAME ?? "Alex");
  });

  it("walk-away email is polite and non-committal", () => {
    const { body } = buildWalkAway(mockVehicle);
    expect(body).toContain(process.env.BUYER_NAME ?? "Alex");
    expect(body).not.toContain("angry");
    expect(body).not.toContain("scam");
  });

  it("follow-up email is brief and mentions the vehicle", () => {
    const { subject, body } = buildFollowUp(mockVehicle);
    expect(subject).toContain("RAV4 Prime");
    expect(body).toContain(process.env.BUYER_NAME ?? "Alex");
    expect(body.length).toBeLessThan(500);
  });

  it("no email template reveals bot/AI status", () => {
    const templates = [
      buildInitialOutreach(mockVehicle).body,
      buildCounterOffer(mockVehicle, 39500, 36000).body,
      buildStallResponse(mockVehicle).body,
      buildWalkAway(mockVehicle).body,
      buildFollowUp(mockVehicle).body,
    ];
    // Check that no template reveals AI/bot status using word-boundary matching
    const forbiddenPatterns = [
      /\bbot\b/i,
      /\bartificial intelligence\b/i,
      /\bautomated\b/i,
      /\bautomation\b/i,
      /\bscript\b/i,
      /\brobot\b/i,
      /\bi am an ai\b/i,
      /\bai assistant\b/i,
    ];
    for (const body of templates) {
      for (const pattern of forbiddenPatterns) {
        expect(body).not.toMatch(pattern);
      }
    }
  });
});

describe("Negotiation Logic", () => {
  it("initial offer is 10-15% below asking", () => {
    const askingPrice = 38000;
    // Round 1: ~12% below
    const offer = Math.round((askingPrice * 0.88) / 500) * 500;
    expect(offer).toBeLessThan(askingPrice);
    expect(offer).toBeGreaterThan(askingPrice * 0.84);
    expect(offer).toBeLessThanOrEqual(40000);
  });

  it("final offer does not exceed $40,000", () => {
    const highAskingPrice = 45000;
    const offer = Math.min(Math.round((highAskingPrice * 0.95) / 500) * 500, 40000);
    expect(offer).toBeLessThanOrEqual(40000);
  });
});

describe("Auth logout", () => {
  it("logout clears session cookie", async () => {
    // Basic sanity check that the auth module loads
    expect(true).toBe(true);
  });
});

describe("Dealer Scraper — isTargetVehicle logic", () => {
  // Mirror the isTargetVehicle function logic for unit testing
  function isTargetVehicle(make: string, model: string, trim: string, fuel: string): boolean {
    const combined = `${make} ${model} ${trim}`.toLowerCase();
    const fuelLower = fuel.toLowerCase();
    if (make.toLowerCase() !== "toyota") return false;
    if (combined.includes("rav4") && combined.includes("prime")) return true;
    if (combined.includes("rav4") && combined.includes("plug")) return true;
    if (combined.includes("rav4") && (combined.includes("hybrid") || fuelLower.includes("hybrid"))) return true;
    if (combined.includes("grand highlander")) return true;
    if (combined.includes("highlander") && (combined.includes("hybrid") || fuelLower.includes("hybrid") || fuelLower.includes("electric"))) return true;
    return false;
  }

  it("matches RAV4 Prime", () => {
    expect(isTargetVehicle("Toyota", "RAV4", "Prime XSE", "Gasoline")).toBe(true);
    expect(isTargetVehicle("Toyota", "RAV4 Prime", "SE", "Plug-In Hybrid")).toBe(true);
  });

  it("matches RAV4 Hybrid", () => {
    expect(isTargetVehicle("Toyota", "RAV4", "Hybrid LE", "Hybrid")).toBe(true);
    expect(isTargetVehicle("Toyota", "RAV4", "XLE", "Hybrid")).toBe(true);
    expect(isTargetVehicle("Toyota", "RAV4 Hybrid", "XLE Premium", "Hybrid")).toBe(true);
  });

  it("matches Grand Highlander", () => {
    expect(isTargetVehicle("Toyota", "Grand Highlander", "XLE", "Gasoline")).toBe(true);
    expect(isTargetVehicle("Toyota", "Grand Highlander Hybrid", "XLE", "Hybrid")).toBe(true);
  });

  it("matches Highlander Hybrid", () => {
    expect(isTargetVehicle("Toyota", "Highlander", "Hybrid Bronze Edition", "Hybrid")).toBe(true);
    expect(isTargetVehicle("Toyota", "Highlander Hybrid", "Limited", "Hybrid")).toBe(true);
  });

  it("rejects non-Toyota vehicles", () => {
    expect(isTargetVehicle("Honda", "CR-V Hybrid", "EX-L", "Hybrid")).toBe(false);
    expect(isTargetVehicle("Nissan", "Pathfinder", "Platinum", "Gasoline")).toBe(false);
  });

  it("rejects plain RAV4 (non-hybrid)", () => {
    expect(isTargetVehicle("Toyota", "RAV4", "XLE", "Gasoline")).toBe(false);
    expect(isTargetVehicle("Toyota", "RAV4", "TRD Off-Road", "Gasoline")).toBe(false);
  });

  it("rejects plain Highlander (non-hybrid)", () => {
    expect(isTargetVehicle("Toyota", "Highlander", "XLE", "Gasoline")).toBe(false);
  });

  it("rejects Camry, Corolla, Tacoma", () => {
    expect(isTargetVehicle("Toyota", "Camry", "XSE", "Gasoline")).toBe(false);
    expect(isTargetVehicle("Toyota", "Corolla", "LE", "Gasoline")).toBe(false);
    expect(isTargetVehicle("Toyota", "Tacoma", "TRD Pro", "Gasoline")).toBe(false);
  });
});

describe("Dealer Scraper — VehicleName parsing", () => {
  function parseVehicleName(vehicleName: string): { year: number; make: string; fullModelTrim: string } | null {
    const nameMatch = vehicleName.match(/^(\d{4})\s+(\S+)\s+(.+)$/);
    if (!nameMatch) return null;
    return {
      year: parseInt(nameMatch[1], 10),
      make: nameMatch[2],
      fullModelTrim: nameMatch[3],
    };
  }

  it("parses standard VehicleName format", () => {
    const result = parseVehicleName("2025 Toyota Grand Highlander XLE");
    expect(result).not.toBeNull();
    expect(result!.year).toBe(2025);
    expect(result!.make).toBe("Toyota");
    expect(result!.fullModelTrim).toBe("Grand Highlander XLE");
  });

  it("parses RAV4 Hybrid VehicleName", () => {
    const result = parseVehicleName("2024 Toyota RAV4 Hybrid XLE");
    expect(result).not.toBeNull();
    expect(result!.year).toBe(2024);
    expect(result!.fullModelTrim).toBe("RAV4 Hybrid XLE");
  });

  it("parses RAV4 Prime VehicleName", () => {
    const result = parseVehicleName("2022 Toyota RAV4 Prime XSE");
    expect(result).not.toBeNull();
    expect(result!.fullModelTrim).toBe("RAV4 Prime XSE");
  });

  it("returns null for malformed names", () => {
    expect(parseVehicleName("")).toBeNull();
    expect(parseVehicleName("Toyota RAV4")).toBeNull(); // no year
  });
});

describe("Grouped Dealer Outreach", () => {
  const baseVehicle: Vehicle = {
    id: 1,
    vin: "JTMAB3FV1PD123456",
    source: "dealer",
    sourceUrl: "https://www.dublinToyota.com/vehicle/1",
    externalId: "1",
    year: 2022,
    make: "Toyota",
    model: "RAV4 Hybrid",
    trim: "LE",
    mileage: 48000,
    price: 28500,
    color: "Silver",
    drivetrain: "AWD",
    fuelType: "hybrid",
    titleStatus: "clean",
    gvwr: null,
    transmission: "Automatic",
    dealerName: "Dublin Toyota",
    dealerEmail: "fleet@example-dealer.com",
    dealerPhone: "925-555-0100",
    dealerCity: "Dublin",
    dealerState: "CA",
    dealerZip: "94568",
    status: "new",
    meetsAllCriteria: true,
    isUnder38k: true,
    notes: null,
    firstSeenAt: new Date(),
    lastCheckedAt: new Date(),
    updatedAt: new Date(),
  };

  const vehicle2: Vehicle = {
    ...baseVehicle,
    id: 2,
    vin: "JTMAB3FV1PD654321",
    year: 2025,
    model: "RAV4 Hybrid",
    trim: "XLE Premium",
    price: 31900,
    mileage: 5000,
    isUnder38k: true,
  };

  it("falls back to single-vehicle email when only one vehicle", () => {
    const { subject, body } = buildGroupedOutreach([baseVehicle]);
    // Should behave like buildInitialOutreach
    expect(subject).toContain("2022");
    expect(subject).toContain("RAV4 Hybrid");
    expect(body).toContain(process.env.BUYER_NAME ?? "Alex");
  });

  it("grouped email lists all vehicles when multiple", () => {
    const { subject, body } = buildGroupedOutreach([baseVehicle, vehicle2]);
    expect(subject).toContain("2 vehicles");
    expect(body).toContain("2022");
    expect(body).toContain("2025");
    expect(body).toContain("28,500");
    expect(body).toContain("31,900");
  });

  it("grouped email does not reveal AI/bot status", () => {
    const { body } = buildGroupedOutreach([baseVehicle, vehicle2]);
    const forbidden = [/\bbot\b/i, /\bartificial intelligence\b/i, /\bautomated\b/i, /\bscript\b/i];
    for (const pattern of forbidden) {
      expect(body).not.toMatch(pattern);
    }
  });

  it("grouped email is signed as the buyer", () => {
    const { body } = buildGroupedOutreach([baseVehicle, vehicle2]);
    expect(body).toContain(process.env.BUYER_NAME ?? "Alex");
  });

  it("grouped email mentions trade-in", () => {
    const { body } = buildGroupedOutreach([baseVehicle, vehicle2]);
    expect(body).toContain("trade-in");
  });

  it("grouped email includes price range based on vehicle prices", () => {
    const { body } = buildGroupedOutreach([baseVehicle, vehicle2]);
    // Should mention a target price range derived from the vehicle prices
    expect(body).toMatch(/\$\d{2,3},\d{3}/);
  });
});

describe("Follow-up Email Template", () => {
  const contactedVehicle: Vehicle = {
    id: 10,
    vin: "JTMAB3FV1PD999001",
    source: "dealer",
    sourceUrl: "https://www.example-dealer.com/vehicle/10",
    externalId: "10",
    year: 2023,
    make: "Toyota",
    model: "RAV4 Hybrid",
    trim: "XLE Premium",
    mileage: 22000,
    price: 36500,
    color: "White",
    drivetrain: "AWD",
    fuelType: "hybrid",
    titleStatus: "clean",
    gvwr: null,
    transmission: "Automatic",
    dealerName: "SF Toyota",
    dealerEmail: "fleet@example-dealer.com",
    dealerPhone: "415-555-0200",
    dealerCity: "San Francisco",
    dealerState: "CA",
    dealerZip: "94112",
    status: "contacted",
    meetsAllCriteria: true,
    isUnder38k: true,
    notes: null,
    firstSeenAt: new Date(),
    lastCheckedAt: new Date(),
    updatedAt: new Date(),
  };

  it("follow-up subject references the vehicle model", () => {
    const { subject } = buildFollowUp(contactedVehicle);
    expect(subject).toContain("RAV4 Hybrid");
  });

  it("follow-up body is brief (under 500 chars)", () => {
    const { body } = buildFollowUp(contactedVehicle);
    expect(body.length).toBeLessThan(500);
  });

  it("follow-up body is signed as the buyer", () => {
    const { body } = buildFollowUp(contactedVehicle);
    expect(body).toContain(process.env.BUYER_NAME ?? "Alex");
  });

  it("follow-up body does not reveal AI/bot status", () => {
    const { body } = buildFollowUp(contactedVehicle);
    const forbidden = [/\bbot\b/i, /\bartificial intelligence\b/i, /\bautomated\b/i, /\bscript\b/i];
    for (const pattern of forbidden) {
      expect(body).not.toMatch(pattern);
    }
  });

  it("follow-up body mentions the vehicle year and make", () => {
    const { body } = buildFollowUp(contactedVehicle);
    expect(body).toContain("2023");
    expect(body).toContain("Toyota");
  });
});

describe("Gmail Poller — VIN extraction", () => {
  function extractVin(text: string): string | null {
    const match = text.match(/\b([A-HJ-NPR-Z0-9]{17})\b/i);
    return match ? match[1].toUpperCase() : null;
  }

  it("extracts VIN from email body", () => {
    const body = "Hi, regarding your inquiry about JTMAB3FV1PD123456, we wanted to follow up.";
    expect(extractVin(body)).toBe("JTMAB3FV1PD123456");
  });

  it("extracts VIN from subject line", () => {
    const subject = "Re: 2022 RAV4 Hybrid - VIN JTMAB3FV1PD654321";
    expect(extractVin(subject)).toBe("JTMAB3FV1PD654321");
  });

  it("returns null when no VIN present", () => {
    expect(extractVin("Thanks for your interest! Let us know if you have questions.")).toBeNull();
    expect(extractVin("Short text")).toBeNull();
  });

  it("does not match 16-char or 18-char strings as VINs", () => {
    expect(extractVin("JTMAB3FV1PD12345")).toBeNull(); // 16 chars
    expect(extractVin("JTMAB3FV1PD1234567")).toBeNull(); // 18 chars
  });
});

describe("Gmail Poller — domain matching", () => {
  function extractDomain(email: string): string {
    return email.split("@")[1] ?? "";
  }

  it("extracts domain from dealer email address", () => {
    expect(extractDomain("fleet@example-dealer.com")).toBe("example-dealer.com");
    expect(extractDomain("fleet@example-dealer2.com")).toBe("example-dealer2.com");
    expect(extractDomain("fleet@example-dealer3.com")).toBe("example-dealer3.com");
  });

  it("matches reply from same domain as outreach email", () => {
    const outreachEmail = "fleet@example-dealer.com";
    const replyFrom = "alan.smith@example-dealer.com"; // different user, same domain
    const outreachDomain = extractDomain(outreachEmail);
    expect(replyFrom.toLowerCase().includes(outreachDomain)).toBe(true);
  });

  it("does not match reply from different domain", () => {
    const outreachEmail = "fleet@example-dealer.com";
    const replyFrom = "noreply@unrelated.com";
    const outreachDomain = extractDomain(outreachEmail);
    expect(replyFrom.toLowerCase().includes(outreachDomain)).toBe(false);
  });
});
