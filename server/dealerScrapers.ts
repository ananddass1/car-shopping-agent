/**
 * Toyota Dealer Scrapers — CDK/VinSolutions Inventory API
 *
 * Most Toyota dealers (and many other franchise dealers) use the CDK/VinSolutions
 * platform, which exposes a consistent JSON inventory API at:
 *   https://{dealer-host}/api/vhcliaa/vehicle-pages/cosmos/srp/vehicles/{dealerId}/{pageId}
 *
 * HOW TO ADD YOUR LOCAL DEALERS:
 * 1. Visit the dealer's used-car search page (e.g. https://www.example-toyota.com/searchused.aspx)
 * 2. Open DevTools → Network tab → look for a request to /api/vhcliaa/...
 * 3. Copy the dealerId and pageId from the URL
 * 4. Add an entry to CDK_DEALERS below with the dealer's contact email
 *
 * FINDING CONTACT EMAILS:
 * - Check the dealer's "Staff" or "Meet Our Team" page for a fleet/internet sales manager
 * - Avoid generic "internet@" addresses — they often bounce
 * - Fleet managers and internet sales managers respond fastest
 *
 * NOTE: Many dealers use Cloudflare bot protection on their main pages but their
 * CDK inventory API endpoints are typically unprotected.
 */

import axios from "axios";
import type { InsertVehicle } from "../drizzle/schema";

// ─── Dealer Configuration ─────────────────────────────────────────────────────
// Add your local dealers here. Find dealerId and pageId by inspecting
// the network requests on the dealer's used car search page.

const CDK_DEALERS = [
  // Replace these examples with real dealers near you.
  // To find IDs: open dealer's searchused.aspx → DevTools → Network →
  // look for /api/vhcliaa/vehicle-pages/cosmos/srp/vehicles/{dealerId}/{pageId}
  {
    name: "Example Toyota Dealer 1",
    host: "www.example-toyota-dealer1.com",
    dealerId: "00000",       // replace with real dealerId
    pageId: "0000000",       // replace with real pageId
    phone: "555-000-0001",
    email: "fleet@example-toyota-dealer1.com",  // use fleet/internet sales manager email
    city: "Your City",
    state: "CA",
  },
  {
    name: "Example Toyota Dealer 2",
    host: "www.example-toyota-dealer2.com",
    dealerId: "00001",
    pageId: "0000001",
    phone: "555-000-0002",
    email: "fleet@example-toyota-dealer2.com",
    city: "Your City",
    state: "CA",
  },
];

// Dealers to probe for CDK IDs dynamically (for dealers where you know the
// hostname but haven't yet extracted the dealerId/pageId manually).
const DISCOVER_DEALERS: Array<{
  name: string; host: string; phone: string; email: string; city: string; state: string;
}> = [
  // Uncomment and add dealers here to have the agent attempt to auto-discover their CDK IDs.
  // {
  //   name: "Another Toyota Dealer",
  //   host: "www.another-toyota.com",
  //   phone: "555-000-0003",
  //   email: "internet@another-toyota.com",
  //   city: "Another City",
  //   state: "CA",
  // },
];

// ─── Types ────────────────────────────────────────────────────────────────────

interface CDKVehicleCard {
  VehicleMake?: string;
  VehicleName?: string;
  VehicleModel?: string;
  VehicleTrim?: string;
  VehicleYear?: string | number;
  VehicleVin?: string;
  VehicleInternetPrice?: number | string;
  VehicleMsrp?: number | string;
  TaggingPrice?: string | number;
  Mileage?: string;
  VehicleFuelType?: string;
  VehicleDetailUrl?: string;
  VehicleStockNumber?: string;
  Features?: string[];
  VehicleHighlightsModel?: { Highlights?: string[] };
  VehicleTransmission?: string;
  VehicleEngine?: string;
  VehicleComments?: string;
}

type DealerConfig = {
  name: string; host: string; dealerId: string; pageId: string;
  phone: string; email: string; city: string; state: string;
};

// ─── Target Vehicle Filter ────────────────────────────────────────────────────

/**
 * Returns true if the vehicle matches the target makes/models.
 * Customize this for your own search criteria.
 */
export function isTargetVehicle(make: string, model: string, trim: string, fuel: string): boolean {
  const combined = `${make} ${model} ${trim}`.toLowerCase();
  const fuelLower = fuel.toLowerCase();

  if (make.toLowerCase() !== "toyota") return false;

  if (combined.includes("rav4") && combined.includes("prime")) return true;
  if (combined.includes("rav4") && combined.includes("plug")) return true;
  if (combined.includes("rav4") && (combined.includes("hybrid") || fuelLower.includes("hybrid"))) return true;
  if (combined.includes("grand highlander")) return true;
  if (combined.includes("highlander") && (combined.includes("hybrid") || fuelLower.includes("hybrid"))) return true;

  return false;
}

// ─── CDK API Scraper ──────────────────────────────────────────────────────────

async function fetchCDKDealerInventory(dealer: DealerConfig): Promise<InsertVehicle[]> {
  const baseFilter = Buffer.from("type='u'").toString("base64");
  const url = `https://${dealer.host}/api/vhcliaa/vehicle-pages/cosmos/srp/vehicles/${dealer.dealerId}/${dealer.pageId}?host=${dealer.host}&baseFilter=${encodeURIComponent(baseFilter)}&pn=96`;

  const headers = {
    Accept: "application/json",
    Referer: `https://${dealer.host}/searchused.aspx`,
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  };

  const results: InsertVehicle[] = [];
  const seenVins = new Set<string>();

  try {
    const resp = await axios.get(url, { headers, timeout: 20000 });
    const data = resp.data;

    const paging = data?.Paging?.PaginationDataModel;
    const totalPages = Math.min(paging?.TotalPages || 1, 5);
    console.log(`[${dealer.name}] Found ${paging?.TotalCount || 0} total used vehicles`);

    const allCards: CDKVehicleCard[] = [
      ...(data?.DisplayCards || []).map((c: { VehicleCard: CDKVehicleCard }) => c.VehicleCard).filter(Boolean),
    ];

    for (let page = 2; page <= totalPages; page++) {
      try {
        const pageResp = await axios.get(`${url}&pg=${page}`, { headers, timeout: 20000 });
        const pageCards = (pageResp.data?.DisplayCards || [])
          .map((c: { VehicleCard: CDKVehicleCard }) => c.VehicleCard).filter(Boolean);
        allCards.push(...pageCards);
        await new Promise(r => setTimeout(r, 500));
      } catch { break; }
    }

    for (const vc of allCards) {
      if (!vc) continue;

      const vehicleName = vc.VehicleName || "";
      const nameMatch = vehicleName.match(/^(\d{4})\s+(\S+)\s+(.+)$/);
      const year = nameMatch ? parseInt(nameMatch[1], 10) : parseInt(String(vc.VehicleYear || "0"), 10);
      const make = nameMatch ? nameMatch[2] : (vc.VehicleMake || "");
      const fullModelTrim = nameMatch ? nameMatch[3] : (vc.VehicleModel || "");

      const knownModels = [
        "Grand Highlander Hybrid", "Grand Highlander",
        "RAV4 Prime", "RAV4 Plug-In Hybrid", "RAV4 Hybrid", "RAV4",
        "Highlander Hybrid", "Highlander",
        "Tacoma Hybrid", "Tacoma", "Camry", "Corolla", "4Runner", "Tundra",
        "Sienna", "Prius", "Venza", "bZ4X", "Mirai", "Avalon", "Sequoia", "Land Cruiser",
      ];
      let model = fullModelTrim;
      let trim = vc.VehicleTrim || "";
      for (const km of knownModels) {
        if (fullModelTrim.toLowerCase().startsWith(km.toLowerCase())) {
          model = km;
          trim = trim || fullModelTrim.slice(km.length).trim();
          break;
        }
      }

      const fuel = vc.VehicleFuelType || "";
      const vin = vc.VehicleVin || "";
      if (!vin || seenVins.has(vin)) continue;
      seenVins.add(vin);

      const features = [
        ...(vc.Features || []),
        ...(vc.VehicleHighlightsModel?.Highlights || []),
      ];
      const isAwd =
        features.some(f => /awd|4wd|4x4|all.wheel/i.test(f)) ||
        vehicleName.toLowerCase().includes("awd") ||
        (vc.VehicleComments || "").toLowerCase().includes("awd");

      if (!isTargetVehicle(make, model, trim, fuel)) continue;
      if (year < 2019) continue;

      const rawPrice =
        Number(vc.VehicleInternetPrice) || Number(vc.VehicleMsrp) || Number(vc.TaggingPrice) || 0;
      if (rawPrice > 0 && rawPrice > 55000) continue;

      const mileage = parseInt((vc.Mileage || "").replace(/[^0-9]/g, ""), 10) || null;
      const detailUrl = vc.VehicleDetailUrl
        ? vc.VehicleDetailUrl.startsWith("http") ? vc.VehicleDetailUrl : `https://${dealer.host}${vc.VehicleDetailUrl}`
        : `https://${dealer.host}/searchused.aspx`;

      results.push({
        vin, year, make, model, trim,
        price: rawPrice > 0 ? rawPrice : undefined,
        mileage,
        source: dealer.name,
        sourceUrl: detailUrl,
        externalId: vc.VehicleStockNumber || vin,
        dealerName: dealer.name,
        dealerEmail: dealer.email,
        dealerPhone: dealer.phone,
        dealerCity: dealer.city,
        dealerState: dealer.state,
        dealerZip: undefined,
        drivetrain: isAwd ? "AWD" : null,
        fuelType: fuel || null,
        titleStatus: "clean",
        notes: `Transmission: ${vc.VehicleTransmission || "N/A"} | Engine: ${vc.VehicleEngine || "N/A"} | Features: ${features.slice(0, 8).join(", ")}`,
      });
    }

    console.log(`[${dealer.name}] ${results.length} matching vehicles found`);
  } catch (err: unknown) {
    console.error(`[${dealer.name}] Error: ${err instanceof Error ? err.message : String(err)}`);
  }

  return results;
}

// ─── Dynamic ID Discovery ─────────────────────────────────────────────────────

async function discoverDealerIds(host: string): Promise<{ dealerId: string; pageId: string } | null> {
  try {
    const resp = await axios.get(`https://${host}/searchused.aspx`, {
      headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36" },
      timeout: 15000,
    });
    const html = resp.data as string;
    const dm = html.match(/"dealerId":\s*(\d+)/);
    const pm = html.match(/"pageId":\s*(\d+)/);
    if (dm && pm) return { dealerId: dm[1], pageId: pm[1] };
    const um = html.match(/\/api\/vhcliaa\/vehicle-pages\/cosmos\/srp\/vehicles\/(\d+)\/(\d+)/);
    if (um) return { dealerId: um[1], pageId: um[2] };
  } catch { /* many dealers return 403 — expected */ }
  return null;
}

// ─── Main Export ──────────────────────────────────────────────────────────────

export async function scrapeBayAreaDealers(): Promise<InsertVehicle[]> {
  const allResults: InsertVehicle[] = [];

  for (const dealer of CDK_DEALERS) {
    const results = await fetchCDKDealerInventory(dealer);
    allResults.push(...results);
    await new Promise(r => setTimeout(r, 800));
  }

  for (const dealer of DISCOVER_DEALERS) {
    console.log(`[Dealer Discovery] Checking ${dealer.name}...`);
    const ids = await discoverDealerIds(dealer.host);
    if (ids) {
      const fullDealer: DealerConfig = { ...dealer, ...ids };
      const results = await fetchCDKDealerInventory(fullDealer);
      allResults.push(...results);
    } else {
      console.log(`[${dealer.name}] Could not discover API IDs — likely Cloudflare-protected`);
    }
    await new Promise(r => setTimeout(r, 1000));
  }

  console.log(`[Dealers] Total: ${allResults.length} matching vehicles across all dealers`);
  return allResults;
}
