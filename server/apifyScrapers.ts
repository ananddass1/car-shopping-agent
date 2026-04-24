/**
 * Apify-powered car listing scrapers
 * Uses Apify actors to scrape CarGurus, AutoTrader, Cars.com, Carvana, CarMax
 * These actors handle bot-detection and JS rendering — much more reliable than direct Playwright
 */

import { InsertVehicle } from "../drizzle/schema";

const APIFY_TOKEN = process.env.APIFY_API_KEY;
const APIFY_BASE = "https://api.apify.com/v2";

// Bay Area zip codes (prioritized) + broader CA coverage
const BAY_AREA_ZIPS = [
  "94105", "94103", "94107", "94110", "94117", "94122",
  "94609", "94611", "94618", "94702", "94704", "94706",
  "95112", "95128", "95054", "94025", "94301", "94403",
];
const CA_ZIPS = ["90210", "90001", "91601", "92101", "95814", "93721"];

const TARGET_MODELS = ["RAV4 Prime", "Highlander Hybrid", "Grand Highlander"];
const MIN_YEAR = 2019;
const MIN_PRICE = 28000;
const MAX_PRICE = 42000;

// ─── Apify Actor Runner ────────────────────────────────────────────────────────

async function runApifyActor(
  actorId: string,
  input: Record<string, unknown>,
  timeoutSecs = 180
): Promise<Record<string, unknown>[]> {
  if (!APIFY_TOKEN) {
    console.warn("[Apify] No APIFY_API_KEY set — skipping");
    return [];
  }

  try {
    // Start the actor run
    const runRes = await fetch(`${APIFY_BASE}/acts/${actorId}/runs?token=${APIFY_TOKEN}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });

    if (!runRes.ok) {
      const err = await runRes.text();
      console.error(`[Apify] Failed to start actor ${actorId}: ${runRes.status} ${err.substring(0, 200)}`);
      return [];
    }

    const runData = (await runRes.json()) as { data: { id: string; defaultDatasetId: string } };
    const runId = runData.data.id;
    const datasetId = runData.data.defaultDatasetId;

    console.log(`[Apify] Started actor ${actorId} — run ${runId}`);

    // Poll for completion
    const deadline = Date.now() + timeoutSecs * 1000;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 6000));

      const statusRes = await fetch(`${APIFY_BASE}/actor-runs/${runId}?token=${APIFY_TOKEN}`);
      const statusData = (await statusRes.json()) as { data: { status: string } };
      const status = statusData.data.status;

      if (status === "SUCCEEDED") {
        const itemsRes = await fetch(
          `${APIFY_BASE}/datasets/${datasetId}/items?token=${APIFY_TOKEN}&limit=200`
        );
        const items = (await itemsRes.json()) as Record<string, unknown>[];
        console.log(`[Apify] Actor ${actorId} succeeded — ${items.length} items`);
        return items;
      } else if (["FAILED", "ABORTED", "TIMED-OUT"].includes(status)) {
        console.error(`[Apify] Actor ${actorId} ended with status: ${status}`);
        return [];
      }
    }

    console.warn(`[Apify] Actor ${actorId} timed out after ${timeoutSecs}s`);
    return [];
  } catch (err) {
    console.error(`[Apify] Error running actor ${actorId}:`, err);
    return [];
  }
}

// ─── Filter Helpers ────────────────────────────────────────────────────────────

function isTargetModel(make: string, model: string): boolean {
  const m = (make || "").toLowerCase();
  const mo = (model || "").toLowerCase();
  if (!m.includes("toyota")) return false;
  return TARGET_MODELS.some(t => mo.includes(t.toLowerCase()));
}

function isInBudget(price: number): boolean {
  return price >= MIN_PRICE && price <= MAX_PRICE;
}

function isRecentEnough(year: number): boolean {
  return year >= MIN_YEAR;
}

function isBayArea(zip: string, city: string): boolean {
  if (BAY_AREA_ZIPS.includes(zip)) return true;
  const BAY_KEYWORDS = [
    "san francisco", " sf ", "oakland", "berkeley", "san jose",
    "fremont", "hayward", "palo alto", "menlo park", "redwood city",
    "sunnyvale", "santa clara", "mountain view", "cupertino",
    "milpitas", "san mateo", "daly city", "south san francisco",
    "emeryville", "alameda", "pleasanton", "livermore", "dublin",
    "walnut creek", "concord", "richmond", "vallejo",
  ];
  const c = (" " + (city || "").toLowerCase() + " ");
  return BAY_KEYWORDS.some(kw => c.includes(kw));
}

function geoNote(zip: string, city: string): string {
  return isBayArea(zip, city) ? "geo_priority:bay_area" : "geo_priority:other_ca";
}

function detectModel(title: string): string {
  for (const m of TARGET_MODELS) {
    if (title.toLowerCase().includes(m.toLowerCase())) return m;
  }
  return "Unknown";
}

// ─── CarGurus Scraper ──────────────────────────────────────────────────────────

export async function scrapeCarGurusApify(): Promise<InsertVehicle[]> {
  console.log("[Apify/CarGurus] Starting scrape...");

  const allZips = [...BAY_AREA_ZIPS.slice(0, 6), ...CA_ZIPS.slice(0, 3)];

  const items = await runApifyActor("tri_angle~cargurus-zipcode-search-scraper", {
    zips: allZips,
    carBrands: ["Toyota"],
    radius: "200 miles",
  }, 240);

  const results: InsertVehicle[] = [];

  for (const item of items) {
    try {
      const make = String(item.makeName || "Toyota");
      const model = String(item.modelName || "");
      const year = Number(item.carYear || 0);
      const price = Number(item.price || 0);
      const mileage = Number(item.mileage || 0);
      const city = String(item.sellerCity || "");
      const zip = String(item.sellerPostalCode || "");
      const vin = String(item.vin || "");
      const listingId = String(item.id || "");
      const dealRating = String(item.dealRating || "");
      const detailUrl = String(item.detailUrl || `https://www.cargurus.com/Cars/inventorylisting/viewDetailsFilterViewInventoryListing.action#listing=${listingId}`);

      if (!isTargetModel(make, model)) continue;
      if (!isInBudget(price)) continue;
      if (!isRecentEnough(year)) continue;

      results.push({
        source: "cargurus",
        sourceUrl: detailUrl,
        externalId: listingId || vin || undefined,
        vin: vin || null,
        year,
        make,
        model,
        trim: String(item.trimName || null),
        mileage,
        price,
        drivetrain: "AWD",
        fuelType: model.toLowerCase().includes("prime") ? "phev" : "hybrid",
        titleStatus: "clean",
        dealerName: String(item.serviceProviderName || null),
        dealerEmail: null,
        dealerPhone: String(item.phoneNumber || null),
        dealerCity: city,
        dealerState: "CA",
        dealerZip: zip,
        meetsAllCriteria: true,
        isUnder38k: price <= 38000,
        notes: `Deal: ${dealRating} | ${geoNote(zip, city)}`,
        status: "new",
      });
    } catch {
      // skip malformed items
    }
  }

  console.log(`[Apify/CarGurus] Found ${results.length} qualifying listings`);
  return results;
}

// ─── AutoTrader Scraper ────────────────────────────────────────────────────────

export async function scrapeAutoTraderApify(): Promise<InsertVehicle[]> {
  console.log("[Apify/AutoTrader] Starting scrape...");

  const searchUrls = [
    `https://www.autotrader.com/cars-for-sale/used-cars/toyota/rav4-prime?zip=94105&searchRadius=200&minPrice=${MIN_PRICE}&maxPrice=${MAX_PRICE}&startYear=${MIN_YEAR}&drivingRange=AWD_4WD`,
    `https://www.autotrader.com/cars-for-sale/used-cars/toyota/highlander?zip=94105&searchRadius=200&minPrice=${MIN_PRICE}&maxPrice=${MAX_PRICE}&startYear=${MIN_YEAR}&drivingRange=AWD_4WD&trimCodeList=HYBRID`,
    `https://www.autotrader.com/cars-for-sale/used-cars/toyota/grand-highlander?zip=94105&searchRadius=200&minPrice=${MIN_PRICE}&maxPrice=${MAX_PRICE}&startYear=${MIN_YEAR}&drivingRange=AWD_4WD`,
  ];

  const items = await runApifyActor("epctex~autotrader-scraper", {
    startUrls: searchUrls.map(url => ({ url })),
    maxItems: 50,
  }, 240);

  const results: InsertVehicle[] = [];

  for (const item of items) {
    try {
      const make = String(item.make || "Toyota");
      const model = String(item.model || "");
      const year = Number(item.year || 0);
      const price = Number(item.price || 0);
      const mileage = Number(item.mileage || 0);
      const city = String(item.city || item.location || "");
      const vin = String(item.vin || "");
      const url = String(item.url || item.listingUrl || "");

      if (!isTargetModel(make, model)) continue;
      if (!isInBudget(price)) continue;
      if (!isRecentEnough(year)) continue;

      results.push({
        source: "autotrader",
        sourceUrl: url,
        externalId: String(item.id || item.listingId || vin || undefined),
        vin: vin || null,
        year,
        make,
        model,
        trim: String(item.trim || null),
        mileage,
        price,
        drivetrain: "AWD",
        fuelType: model.toLowerCase().includes("prime") ? "phev" : "hybrid",
        titleStatus: "clean",
        dealerName: String(item.dealerName || item.sellerName || null),
        dealerEmail: null,
        dealerPhone: String(item.phone || item.dealerPhone || null),
        dealerCity: city,
        dealerState: "CA",
        dealerZip: null,
        meetsAllCriteria: true,
        isUnder38k: price <= 38000,
        notes: geoNote("", city),
        status: "new",
      });
    } catch {
      // skip
    }
  }

  console.log(`[Apify/AutoTrader] Found ${results.length} qualifying listings`);
  return results;
}

// ─── Cars.com Scraper ──────────────────────────────────────────────────────────

export async function scrapeCarsComApify(): Promise<InsertVehicle[]> {
  console.log("[Apify/Cars.com] Starting scrape...");

  const searchUrls = [
    `https://www.cars.com/shopping/results/?stock_type=used&makes[]=toyota&models[]=toyota-rav4_prime&zip=94105&maximum_distance=200&price_min=${MIN_PRICE}&price_max=${MAX_PRICE}&year_min=${MIN_YEAR}`,
    `https://www.cars.com/shopping/results/?stock_type=used&makes[]=toyota&models[]=toyota-highlander&zip=94105&maximum_distance=200&price_min=${MIN_PRICE}&price_max=${MAX_PRICE}&year_min=${MIN_YEAR}`,
    `https://www.cars.com/shopping/results/?stock_type=used&makes[]=toyota&models[]=toyota-grand_highlander&zip=94105&maximum_distance=200&price_min=${MIN_PRICE}&price_max=${MAX_PRICE}&year_min=${MIN_YEAR}`,
  ];

  const items = await runApifyActor("sovereigntaylor~cars-scraper", {
    startUrls: searchUrls.map(url => ({ url })),
    maxItems: 50,
  }, 240);

  const results: InsertVehicle[] = [];

  for (const item of items) {
    try {
      const make = String(item.make || "Toyota");
      const model = String(item.model || "");
      const year = Number(item.year || 0);
      const price = Number(item.price || 0);
      const mileage = Number(item.mileage || 0);
      const city = String(item.city || item.location || "");
      const vin = String(item.vin || "");

      if (!isTargetModel(make, model)) continue;
      if (!isInBudget(price)) continue;
      if (!isRecentEnough(year)) continue;

      results.push({
        source: "cars.com",
        sourceUrl: String(item.url || item.listingUrl || ""),
        externalId: String(item.id || item.listingId || vin || undefined),
        vin: vin || null,
        year,
        make,
        model,
        trim: String(item.trim || null),
        mileage,
        price,
        drivetrain: "AWD",
        fuelType: model.toLowerCase().includes("prime") ? "phev" : "hybrid",
        titleStatus: "clean",
        dealerName: String(item.dealerName || null),
        dealerEmail: null,
        dealerPhone: String(item.phone || null),
        dealerCity: city,
        dealerState: "CA",
        dealerZip: null,
        meetsAllCriteria: true,
        isUnder38k: price <= 38000,
        notes: geoNote("", city),
        status: "new",
      });
    } catch {
      // skip
    }
  }

  console.log(`[Apify/Cars.com] Found ${results.length} qualifying listings`);
  return results;
}

// ─── Carvana Scraper ───────────────────────────────────────────────────────────

export async function scrapeCarvanaApify(): Promise<InsertVehicle[]> {
  console.log("[Apify/Carvana] Starting scrape...");

  const items = await runApifyActor("ecomscrape~carvana-vehicle-search-scraper", {
    search: "Toyota RAV4 Prime",
    maxItems: 30,
  }, 240);

  const results: InsertVehicle[] = [];

  for (const item of items) {
    try {
      const title = String(item.title || item.name || "");
      const year = Number(item.year || 0);
      const price = Number(item.price || 0);
      const mileage = Number(item.mileage || 0);
      const vin = String(item.vin || "");

      const isToyota = title.toLowerCase().includes("toyota");
      const isTarget = TARGET_MODELS.some(m => title.toLowerCase().includes(m.toLowerCase()));

      if (!isToyota || !isTarget) continue;
      if (!isInBudget(price)) continue;
      if (!isRecentEnough(year)) continue;

      const model = detectModel(title);

      results.push({
        source: "carvana",
        sourceUrl: String(item.url || item.listingUrl || "https://www.carvana.com"),
        externalId: String(item.id || vin || undefined),
        vin: vin || null,
        year,
        make: "Toyota",
        model,
        trim: null,
        mileage,
        price,
        drivetrain: "AWD",
        fuelType: title.toLowerCase().includes("prime") ? "phev" : "hybrid",
        titleStatus: "clean",
        dealerName: "Carvana",
        dealerEmail: "help@carvana.com",
        dealerPhone: "1-800-333-4554",
        dealerCity: "Online",
        dealerState: "CA",
        dealerZip: null,
        meetsAllCriteria: true,
        isUnder38k: price <= 38000,
        notes: "geo_priority:online",
        status: "new",
      });
    } catch {
      // skip
    }
  }

  console.log(`[Apify/Carvana] Found ${results.length} qualifying listings`);
  return results;
}

// ─── CarMax Scraper ────────────────────────────────────────────────────────────

export async function scrapeCarMaxApify(): Promise<InsertVehicle[]> {
  console.log("[Apify/CarMax] Starting scrape...");

  const items = await runApifyActor("tri_angle~carmax-zipcode-search-scraper", {
    zips: [...BAY_AREA_ZIPS.slice(0, 4), ...CA_ZIPS.slice(0, 2)],
    carBrands: ["Toyota"],
    radius: "200 miles",
  }, 240);

  const results: InsertVehicle[] = [];

  for (const item of items) {
    try {
      const make = String(item.make || "Toyota");
      const model = String(item.model || "");
      const year = Number(item.year || 0);
      const price = Number(item.price || 0);
      const mileage = Number(item.mileage || 0);
      const city = String(item.city || item.location || "");
      const zip = String(item.zip || "");
      const vin = String(item.vin || "");

      if (!isTargetModel(make, model)) continue;
      if (!isInBudget(price)) continue;
      if (!isRecentEnough(year)) continue;

      results.push({
        source: "carmax",
        sourceUrl: String(item.url || item.listingUrl || "https://www.carmax.com"),
        externalId: String(item.id || item.stockNumber || vin || undefined),
        vin: vin || null,
        year,
        make,
        model,
        trim: String(item.trim || null),
        mileage,
        price,
        drivetrain: "AWD",
        fuelType: model.toLowerCase().includes("prime") ? "phev" : "hybrid",
        titleStatus: "clean",
        dealerName: "CarMax",
        dealerEmail: null,
        dealerPhone: String(item.phone || null),
        dealerCity: city,
        dealerState: "CA",
        dealerZip: zip,
        meetsAllCriteria: true,
        isUnder38k: price <= 38000,
        notes: geoNote(zip, city),
        status: "new",
      });
    } catch {
      // skip
    }
  }

  console.log(`[Apify/CarMax] Found ${results.length} qualifying listings`);
  return results;
}

// ─── Carfax Scraper ───────────────────────────────────────────────────────────

export async function scrapeCarfaxApify(): Promise<InsertVehicle[]> {
  console.log("[Apify/Carfax] Starting scrape...");

  const results: InsertVehicle[] = [];

  // Run one search per target model for best filtering
  const searches = [
    { model: "RAV4 Prime", fuelType: "phev" as const },
    { model: "Highlander Hybrid", fuelType: "hybrid" as const },
    { model: "Grand Highlander", fuelType: "hybrid" as const },
  ];

  for (const search of searches) {
    console.log(`[Apify/Carfax] Searching for ${search.model}...`);

    const items = await runApifyActor("lexis-solutions~carfax-com", {
      searchFilters: {
        make: "Toyota",
        model: search.model,
        yearMin: MIN_YEAR,
        priceMin: MIN_PRICE,
        priceMax: MAX_PRICE,
        driveType: "AWD",
        zip: "94105",
        radius: 200,
      },
      maxItems: 100,
    }, 300);

    console.log(`[Apify/Carfax] Got ${items.length} raw items for ${search.model}`);

    for (const item of items) {
      try {
        const make = String(item.make || item.Make || "Toyota");
        const model = String(item.model || item.Model || search.model);
        const year = Number(item.year || item.Year || item.modelYear || 0);
        const price = Number(item.price || item.listingPrice || item.Price || 0);
        const mileage = Number(item.mileage || item.Mileage || 0);
        const vin = String(item.vin || item.VIN || "");
        const city = String(item.dealerCity || item.city || item.City || "");
        const state = String(item.dealerState || item.state || "CA");
        const zip = String(item.dealerZip || item.zip || "");
        const dealerName = String(item.dealerName || item.dealer || item.sellerName || "");
        const dealerPhone = String(item.dealerPhone || item.phone || "");
        const dealerEmail = String(item.dealerEmail || item.email || "") || null;
        const sourceUrl = String(item.url || item.listingUrl || item.detailUrl || "https://www.carfax.com/cars-for-sale");
        const externalId = String(item.id || item.listingId || vin || "");
        const titleStatus = String(item.titleStatus || item.title || "clean").toLowerCase();

        // Skip if not in CA (unless online)
        if (state && state.toUpperCase() !== "CA" && state.toLowerCase() !== "california") continue;
        // Skip if price out of range
        if (price > 0 && !isInBudget(price)) continue;
        // Skip if year too old
        if (year > 0 && !isRecentEnough(year)) continue;
        // Skip salvage/rebuilt titles
        if (titleStatus.includes("salvage") || titleStatus.includes("rebuilt")) continue;

        results.push({
          source: "carfax",
          sourceUrl,
          externalId: externalId || undefined,
          vin: vin || null,
          year,
          make,
          model: `${model} (${search.model})`,
          trim: String(item.trim || item.Trim || null),
          mileage,
          price,
          drivetrain: "AWD",
          fuelType: search.fuelType,
          titleStatus: "clean",
          dealerName: dealerName || null,
          dealerEmail: dealerEmail || null,
          dealerPhone: dealerPhone || null,
          dealerCity: city,
          dealerState: state || "CA",
          dealerZip: zip || null,
          meetsAllCriteria: true,
          isUnder38k: price <= 38000,
          notes: `carfax_verified | ${geoNote(zip, city)}`,
          status: "new",
        });
      } catch {
        // skip malformed items
      }
    }
  }

  console.log(`[Apify/Carfax] Found ${results.length} qualifying listings`);
  return results;
}

// ─── Main Export ───────────────────────────────────────────────────────────────

// ─── Facebook Marketplace Scraper ────────────────────────────────────────────

export async function scrapeFacebookMarketplaceApify(): Promise<InsertVehicle[]> {
  console.log("[Apify/Facebook] Starting Facebook Marketplace scrape...");

  // Facebook Marketplace search URLs for Bay Area Toyota hybrids
  // Using sfbay region with price/year filters and sorted by newest first
  const searchUrls = [
    `https://www.facebook.com/marketplace/sfbay/vehicles?query=RAV4%20Hybrid&minPrice=${MIN_PRICE}&maxPrice=${MAX_PRICE}&minYear=${MIN_YEAR}&sortBy=creation_time_descend`,
    `https://www.facebook.com/marketplace/sfbay/vehicles?query=RAV4%20Prime&minPrice=${MIN_PRICE}&maxPrice=${MAX_PRICE}&minYear=${MIN_YEAR}&sortBy=creation_time_descend`,
    `https://www.facebook.com/marketplace/sfbay/vehicles?query=Highlander%20Hybrid&minPrice=${MIN_PRICE}&maxPrice=${MAX_PRICE}&minYear=${MIN_YEAR}&sortBy=creation_time_descend`,
    `https://www.facebook.com/marketplace/sfbay/vehicles?query=Grand%20Highlander&minPrice=${MIN_PRICE}&maxPrice=${MAX_PRICE}&minYear=${MIN_YEAR}&sortBy=creation_time_descend`,
    // Broader CA coverage for deals worth driving to
    `https://www.facebook.com/marketplace/sacramento/vehicles?query=RAV4%20Hybrid&minPrice=${MIN_PRICE}&maxPrice=${MAX_PRICE}&minYear=${MIN_YEAR}&sortBy=creation_time_descend`,
    `https://www.facebook.com/marketplace/sacramento/vehicles?query=RAV4%20Prime&minPrice=${MIN_PRICE}&maxPrice=${MAX_PRICE}&minYear=${MIN_YEAR}&sortBy=creation_time_descend`,
    `https://www.facebook.com/marketplace/monterey/vehicles?query=RAV4%20Hybrid&minPrice=${MIN_PRICE}&maxPrice=${MAX_PRICE}&minYear=${MIN_YEAR}&sortBy=creation_time_descend`,
    `https://www.facebook.com/marketplace/monterey/vehicles?query=RAV4%20Prime&minPrice=${MIN_PRICE}&maxPrice=${MAX_PRICE}&minYear=${MIN_YEAR}&sortBy=creation_time_descend`,
  ];

  const items = await runApifyActor("curious_coder~facebook-marketplace", {
    urls: searchUrls,
    getListingDetails: true,
    getAllListingPhotos: false,
    strictFiltering: true,
    maxPagesPerUrl: 3,
    proxy: { useApifyProxy: true, apifyProxyCountry: "US" },
  }, 300);

  const results: InsertVehicle[] = [];

  for (const item of items) {
    try {
      const title = String(item.title || item.name || "");
      const price = Number(
        String(item.price || "0").replace(/[^0-9]/g, "")
      );
      const location = String(item.location || item.city || "");
      const url = String(item.url || item.listingUrl || item.id
        ? `https://www.facebook.com/marketplace/item/${item.id}/`
        : "");
      const mileage = Number(
        String(item.mileage || item.odometer || "0").replace(/[^0-9]/g, "")
      );
      const description = String(item.description || item.body || "");

      // Extract year from title (e.g. "2022 Toyota RAV4 Hybrid")
      const yearMatch = title.match(/(20[12][0-9])/);
      const year = yearMatch ? Number(yearMatch[1]) : 0;

      // Detect model from title
      const titleLower = title.toLowerCase();
      let model = "";
      if (titleLower.includes("rav4 prime") || titleLower.includes("rav-4 prime")) {
        model = "RAV4 Prime";
      } else if (titleLower.includes("grand highlander")) {
        model = "Grand Highlander";
      } else if (titleLower.includes("highlander hybrid") || (titleLower.includes("highlander") && titleLower.includes("hybrid"))) {
        model = "Highlander Hybrid";
      } else if (titleLower.includes("rav4 hybrid") || titleLower.includes("rav-4 hybrid")) {
        model = "RAV4 Hybrid";
      } else {
        // Not a target model
        continue;
      }

      // Must be Toyota
      if (!titleLower.includes("toyota") && !titleLower.includes("rav4") && !titleLower.includes("highlander")) continue;

      if (!isInBudget(price)) continue;
      if (!isRecentEnough(year)) continue;

      // Extract VIN from description if present
      const vinMatch = description.match(/\b([A-HJ-NPR-Z0-9]{17})\b/);
      const vin = vinMatch ? vinMatch[1] : null;

      // Determine if AWD from title/description
      const isAwd = titleLower.includes("awd") || titleLower.includes("4wd") ||
        description.toLowerCase().includes("awd") || description.toLowerCase().includes("all-wheel") ||
        model === "RAV4 Prime" || model === "RAV4 Hybrid" || model === "Grand Highlander";

      const listingId = String(item.id || "");

      results.push({
        source: "facebook",
        sourceUrl: url || `https://www.facebook.com/marketplace/item/${listingId}/`,
        externalId: listingId || vin || undefined,
        vin: vin || null,
        year,
        make: "Toyota",
        model,
        trim: null,
        mileage: mileage || null,
        price,
        drivetrain: isAwd ? "AWD" : null,
        fuelType: model === "RAV4 Prime" ? "phev" : "hybrid",
        titleStatus: "clean",
        dealerName: String(item.sellerName || (item.seller as Record<string, unknown>)?.name || null),
        dealerEmail: null,
        dealerPhone: null,
        dealerCity: location,
        dealerState: "CA",
        dealerZip: null,
        meetsAllCriteria: true,
        isUnder38k: price <= 38000,
        notes: `FB Marketplace | ${location} | ${isBayArea("", location) ? "geo_priority:bay_area" : "geo_priority:other_ca"}`,
        status: "new",
      });
    } catch {
      // skip malformed items
    }
  }

  console.log(`[Apify/Facebook] Found ${results.length} qualifying Facebook Marketplace listings`);
  return results;
}

export async function scrapeAllApifySources(): Promise<InsertVehicle[]> {
  console.log("[Apify] Starting all Apify scrapers in parallel...");

  // Run Carfax first (most reliable, rented actor), others in parallel
  const [carfax, carvana, carMax] = await Promise.allSettled([
    scrapeCarfaxApify(),
    scrapeCarvanaApify(),
    scrapeCarMaxApify(),
  ]);

  // Run CarGurus, AutoTrader, Cars.com, and Facebook Marketplace in parallel
  const [carGurus, autoTrader, carsCom, facebook] = await Promise.allSettled([
    scrapeCarGurusApify(),
    scrapeAutoTraderApify(),
    scrapeCarsComApify(),
    scrapeFacebookMarketplaceApify(),
  ]);

  const all: InsertVehicle[] = [
    ...(carfax.status === "fulfilled" ? carfax.value : []),
    ...(carvana.status === "fulfilled" ? carvana.value : []),
    ...(carMax.status === "fulfilled" ? carMax.value : []),
    ...(carGurus.status === "fulfilled" ? carGurus.value : []),
    ...(autoTrader.status === "fulfilled" ? autoTrader.value : []),
    ...(carsCom.status === "fulfilled" ? carsCom.value : []),
    ...(facebook.status === "fulfilled" ? facebook.value : []),
  ];

  // Deduplicate by VIN first, then by externalId
  const seen = new Set<string>();
  const deduped = all.filter(v => {
    const key = v.vin || `${v.source}-${v.externalId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  console.log(`[Apify] Total unique listings from all Apify sources: ${deduped.length}`);
  return deduped;
}
