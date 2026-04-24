import { chromium, Browser, Page } from "playwright";
import { InsertVehicle } from "../drizzle/schema";
import axios from "axios";
import { scrapeAllApifySources } from "./apifyScrapers";
import { scrapeBayAreaDealers } from "./dealerScrapers";

// ─── Search Criteria ──────────────────────────────────────────────────────────

const SEARCH_PARAMS = {
  makes: ["Toyota"],
  models: ["RAV4 Prime", "Highlander Hybrid", "Grand Highlander"],
  minYear: 2019,
  maxYear: 2026,
  minPrice: 28000,
  maxPrice: 42000,
  state: "CA",
  zip: "94105",
  drivetrain: "AWD",
  fuelTypes: ["hybrid", "phev", "plug-in hybrid"],
};

// ─── Browser Helpers ──────────────────────────────────────────────────────────

async function launchBrowser(): Promise<Browser> {
  return chromium.launch({
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-blink-features=AutomationControlled",
    ],
  });
}

async function newStealthPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    viewport: { width: 1280, height: 800 },
    locale: "en-US",
    extraHTTPHeaders: {
      "Accept-Language": "en-US,en;q=0.9",
    },
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => false });
  });
  return page;
}

function normalizeModel(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes("rav4 prime") || lower.includes("rav-4 prime")) return "RAV4 Prime";
  if (lower.includes("grand highlander")) return "Grand Highlander";
  if (lower.includes("highlander hybrid") || (lower.includes("highlander") && lower.includes("hybrid"))) return "Highlander Hybrid";
  if (lower.includes("highlander")) return "Highlander Hybrid";
  return raw;
}

function meetsBasicCriteria(v: Partial<InsertVehicle>): boolean {
  if (!v.year || v.year < SEARCH_PARAMS.minYear) return false;
  if (!v.price || v.price < SEARCH_PARAMS.minPrice || v.price > SEARCH_PARAMS.maxPrice) return false;
  return true;
}

function makeVehicle(
  source: string,
  url: string,
  year: number,
  model: string,
  price: number,
  extras: Partial<InsertVehicle> = {}
): InsertVehicle {
  return {
    source,
    sourceUrl: url,
    year,
    make: "Toyota",
    model: normalizeModel(model),
    price,
    dealerState: "CA",
    drivetrain: "AWD",
    fuelType: model.toLowerCase().includes("prime") ? "phev" : "hybrid",
    titleStatus: "clean",
    status: "new",
    meetsAllCriteria: meetsBasicCriteria({ year, price }),
    isUnder38k: price <= 38000,
    ...extras,
  };
}

// ─── CarGurus Scraper ─────────────────────────────────────────────────────────

export async function scrapeCarGurus(): Promise<InsertVehicle[]> {
  const results: InsertVehicle[] = [];
  const browser = await launchBrowser();
  const queries = [
    { model: "RAV4+Prime", slug: "Toyota/RAV4_Prime", label: "RAV4 Prime" },
    { model: "Highlander+Hybrid", slug: "Toyota/Highlander_Hybrid", label: "Highlander Hybrid" },
    { model: "Grand+Highlander", slug: "Toyota/Grand_Highlander", label: "Grand Highlander" },
  ];
  try {
    for (const q of queries) {
      const page = await newStealthPage(browser);
      const url = `https://www.cargurus.com/Cars/new/nl_Toyota_${q.slug}.html#listing=listingType%3DUSED%3Bzip%3D94105%3BmaxPrice%3D42000%3BminPrice%3D28000%3BminYear%3D2019%3BdistanceToSearch%3D500`;
      console.log(`[CarGurus] Scraping: ${q.label}`);
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForTimeout(3000);
        const listings = await page.evaluate(() => {
          const cards = document.querySelectorAll('[data-testid="listing-card"], .cg-listing-card, [class*="listing"]');
          const items: any[] = [];
          cards.forEach((card) => {
            const priceEl = card.querySelector('[data-testid="listing-price"], .price, [class*="price"]');
            const titleEl = card.querySelector('[data-testid="listing-title"], h4, h3, [class*="title"]');
            const mileageEl = card.querySelector('[data-testid="listing-mileage"], [class*="mileage"]');
            const dealerEl = card.querySelector('[data-testid="listing-dealer"], [class*="dealer"]');
            const linkEl = card.querySelector("a[href]");
            const price = parseInt(priceEl?.textContent?.replace(/[^0-9]/g, "") ?? "");
            const title = titleEl?.textContent?.trim() ?? "";
            const href = linkEl?.getAttribute("href") ?? "";
            if (price > 0 && title) {
              items.push({ price, title, mileage: parseInt(mileageEl?.textContent?.replace(/[^0-9]/g, "") ?? "0") || null, dealer: dealerEl?.textContent?.trim(), href });
            }
          });
          return items;
        });
        for (const item of listings) {
          const yearMatch = item.title.match(/\b(201[9-9]|202[0-6])\b/);
          const year = yearMatch ? parseInt(yearMatch[1]) : 0;
          const fullUrl = item.href.startsWith("http") ? item.href : `https://www.cargurus.com${item.href}`;
          const v = makeVehicle("cargurus", fullUrl, year || 2022, q.label, item.price, { mileage: item.mileage, dealerName: item.dealer });
          if (meetsBasicCriteria(v)) results.push(v);
        }
      } catch (err) {
        console.error(`[CarGurus] Error scraping ${q.label}:`, err);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`[CarGurus] Found ${results.length} qualifying listings`);
  return results;
}

// ─── Cars.com Scraper ─────────────────────────────────────────────────────────

export async function scrapeCarscom(): Promise<InsertVehicle[]> {
  const results: InsertVehicle[] = [];
  const browser = await launchBrowser();
  const queries = [
    { model: "rav4-prime", label: "RAV4 Prime" },
    { model: "highlander-hybrid", label: "Highlander Hybrid" },
    { model: "grand-highlander", label: "Grand Highlander" },
  ];
  try {
    for (const q of queries) {
      const page = await newStealthPage(browser);
      const url = `https://www.cars.com/shopping/results/?dealer_id=&keyword=&list_price_max=42000&list_price_min=28000&makes[]=toyota&maximum_distance=500&mileage_max=&models[]=${q.model}&page=1&per_page=20&sort=best_match_desc&stock_type=used&year_max=&year_min=2019&zip=94105`;
      console.log(`[Cars.com] Scraping: ${q.label}`);
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForTimeout(2000);
        const listings = await page.evaluate(() => {
          const cards = document.querySelectorAll("cars-listing-card, .vehicle-card, [class*='vehicle-card']");
          const items: any[] = [];
          cards.forEach((card) => {
            const priceEl = card.querySelector(".primary-price, [class*='price']");
            const titleEl = card.querySelector(".title, h2, [class*='title']");
            const mileageEl = card.querySelector(".mileage, [class*='mileage']");
            const dealerEl = card.querySelector(".dealer-name, [class*='dealer']");
            const linkEl = card.querySelector("a.vehicle-card-link, a[href*='/vehicledetail/']");
            const price = parseInt(priceEl?.textContent?.replace(/[^0-9]/g, "") ?? "");
            const title = titleEl?.textContent?.trim() ?? "";
            const href = linkEl?.getAttribute("href") ?? "";
            if (price > 0 && title) {
              items.push({ price, title, mileage: parseInt(mileageEl?.textContent?.replace(/[^0-9]/g, "") ?? "0") || null, dealer: dealerEl?.textContent?.trim(), href: href.startsWith("http") ? href : `https://www.cars.com${href}` });
            }
          });
          return items;
        });
        for (const item of listings) {
          const yearMatch = item.title.match(/\b(201[9-9]|202[0-6])\b/);
          const year = yearMatch ? parseInt(yearMatch[1]) : 2022;
          const v = makeVehicle("cars.com", item.href, year, q.label, item.price, { mileage: item.mileage, dealerName: item.dealer });
          if (meetsBasicCriteria(v)) results.push(v);
        }
      } catch (err) {
        console.error(`[Cars.com] Error scraping ${q.label}:`, err);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`[Cars.com] Found ${results.length} qualifying listings`);
  return results;
}

// ─── AutoTrader Scraper ───────────────────────────────────────────────────────

export async function scrapeAutoTrader(): Promise<InsertVehicle[]> {
  const results: InsertVehicle[] = [];
  const browser = await launchBrowser();
  const queries = [
    { modelCode: "rav4-prime", label: "RAV4 Prime" },
    { modelCode: "highlander-hybrid", label: "Highlander Hybrid" },
    { modelCode: "grand-highlander", label: "Grand Highlander" },
  ];
  try {
    for (const q of queries) {
      const page = await newStealthPage(browser);
      const url = `https://www.autotrader.com/cars-for-sale/used-cars/toyota/${q.modelCode}/california?maxPrice=42000&minPrice=28000&startYear=2019&drivetype=awd&numRecords=25&zip=94105`;
      console.log(`[AutoTrader] Scraping: ${q.label}`);
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForTimeout(3000);
        const listings = await page.evaluate(() => {
          const cards = document.querySelectorAll('[data-cmp="listingCard"], .inventory-listing, [class*="listing-card"]');
          const items: any[] = [];
          cards.forEach((card) => {
            const priceEl = card.querySelector('[data-cmp="firstPrice"], .first-price, [class*="price"]');
            const titleEl = card.querySelector('[data-cmp="listingTitle"], h2, [class*="title"]');
            const mileageEl = card.querySelector('[data-cmp="mileage"], [class*="mileage"]');
            const dealerEl = card.querySelector('[data-cmp="dealerName"], [class*="dealer"]');
            const linkEl = card.querySelector("a[href]");
            const price = parseInt(priceEl?.textContent?.replace(/[^0-9]/g, "") ?? "");
            const title = titleEl?.textContent?.trim() ?? "";
            const href = linkEl?.getAttribute("href") ?? "";
            if (price > 0 && title) {
              items.push({ price, title, mileage: parseInt(mileageEl?.textContent?.replace(/[^0-9]/g, "") ?? "0") || null, dealer: dealerEl?.textContent?.trim(), href: href.startsWith("http") ? href : `https://www.autotrader.com${href}` });
            }
          });
          return items;
        });
        for (const item of listings) {
          const yearMatch = item.title.match(/\b(201[9-9]|202[0-6])\b/);
          const year = yearMatch ? parseInt(yearMatch[1]) : 2022;
          const v = makeVehicle("autotrader", item.href, year, q.label, item.price, { mileage: item.mileage, dealerName: item.dealer });
          if (meetsBasicCriteria(v)) results.push(v);
        }
      } catch (err) {
        console.error(`[AutoTrader] Error scraping ${q.label}:`, err);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`[AutoTrader] Found ${results.length} qualifying listings`);
  return results;
}

// ─── Edmunds Scraper ──────────────────────────────────────────────────────────

export async function scrapeEdmunds(): Promise<InsertVehicle[]> {
  const results: InsertVehicle[] = [];
  const browser = await launchBrowser();
  const queries = [
    { path: "toyota/rav4-prime", label: "RAV4 Prime" },
    { path: "toyota/highlander-hybrid", label: "Highlander Hybrid" },
    { path: "toyota/grand-highlander", label: "Grand Highlander" },
  ];
  try {
    for (const q of queries) {
      const page = await newStealthPage(browser);
      const url = `https://www.edmunds.com/${q.path}/used/california/?price=28000-42000&year=2019-2026&drivetrain=awd`;
      console.log(`[Edmunds] Scraping: ${q.label}`);
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForTimeout(3000);
        const listings = await page.evaluate(() => {
          const cards = document.querySelectorAll('[data-tracking-id="srp-vehicle-card"], .vehicle-card, [class*="vehicle-card"]');
          const items: any[] = [];
          cards.forEach((card) => {
            const priceEl = card.querySelector('[class*="price"], .price');
            const titleEl = card.querySelector("h2, h3, [class*='title']");
            const mileageEl = card.querySelector("[class*='mileage'], .mileage");
            const dealerEl = card.querySelector("[class*='dealer'], .dealer-name");
            const linkEl = card.querySelector("a[href]");
            const price = parseInt(priceEl?.textContent?.replace(/[^0-9]/g, "") ?? "");
            const title = titleEl?.textContent?.trim() ?? "";
            const href = linkEl?.getAttribute("href") ?? "";
            if (price > 0 && title) {
              items.push({ price, title, mileage: parseInt(mileageEl?.textContent?.replace(/[^0-9]/g, "") ?? "0") || null, dealer: dealerEl?.textContent?.trim(), href: href.startsWith("http") ? href : `https://www.edmunds.com${href}` });
            }
          });
          return items;
        });
        for (const item of listings) {
          const yearMatch = item.title.match(/\b(201[9-9]|202[0-6])\b/);
          const year = yearMatch ? parseInt(yearMatch[1]) : 2022;
          const v = makeVehicle("edmunds", item.href, year, q.label, item.price, { mileage: item.mileage, dealerName: item.dealer });
          if (meetsBasicCriteria(v)) results.push(v);
        }
      } catch (err) {
        console.error(`[Edmunds] Error scraping ${q.label}:`, err);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`[Edmunds] Found ${results.length} qualifying listings`);
  return results;
}

// ─── CarMax Scraper (JSON API) ────────────────────────────────────────────────

export async function scrapeCarMax(): Promise<InsertVehicle[]> {
  const results: InsertVehicle[] = [];
  const queries = [
    { term: "Toyota RAV4 Prime", label: "RAV4 Prime" },
    { term: "Toyota Highlander Hybrid", label: "Highlander Hybrid" },
    { term: "Toyota Grand Highlander", label: "Grand Highlander" },
  ];

  for (const q of queries) {
    try {
      console.log(`[CarMax] Searching: ${q.label}`);
      const url = `https://www.carmax.com/cars/api/search/run?query=${encodeURIComponent(q.term)}&zipCode=94105&radius=500&stockType=used&priceMin=28000&priceMax=42000&yearMin=2019`;
      const resp = await axios.get(url, {
        headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36", Accept: "application/json" },
        timeout: 15000,
      });
      const items = resp.data?.items ?? resp.data?.results ?? [];
      for (const item of items) {
        const price = item.price ?? item.askingPrice ?? 0;
        const year = item.year ?? 0;
        if (!meetsBasicCriteria({ year, price })) continue;
        const stockNo = item.stockNumber ?? item.id ?? "";
        results.push(makeVehicle(
          "carmax",
          `https://www.carmax.com/car/${stockNo}`,
          year,
          q.label,
          price,
          {
            mileage: item.mileage ?? item.miles,
            vin: item.vin,
            trim: item.trim,
            color: item.color ?? item.exteriorColor,
            dealerCity: item.storeCity ?? item.location?.city,
            dealerName: item.storeName ?? "CarMax",
          }
        ));
      }
    } catch (err: any) {
      console.error(`[CarMax] Error for ${q.label}:`, err?.message);
    }
    await new Promise(r => setTimeout(r, 1000));
  }
  console.log(`[CarMax] Found ${results.length} qualifying listings`);
  return results;
}

// ─── Carvana Scraper (JSON API) ───────────────────────────────────────────────

export async function scrapeCarvana(): Promise<InsertVehicle[]> {
  const results: InsertVehicle[] = [];
  const queries = [
    { make: "toyota", model: "rav4-prime", label: "RAV4 Prime" },
    { make: "toyota", model: "highlander-hybrid", label: "Highlander Hybrid" },
    { make: "toyota", model: "grand-highlander", label: "Grand Highlander" },
  ];

  for (const q of queries) {
    try {
      console.log(`[Carvana] Searching: ${q.label}`);
      const url = `https://www.carvana.com/cars/${q.make}/${q.model}?trim=&minYear=2019&maxYear=2026&minPrice=28000&maxPrice=42000&driveType=awd&zip=94105`;
      const resp = await axios.get(
        `https://apim.carvana.io/car-listing/api/v1/search?make=${q.make}&model=${q.model}&minYear=2019&maxYear=2026&minPrice=28000&maxPrice=42000&driveType=awd&zip=94105&pageSize=20`,
        {
          headers: {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
            Accept: "application/json",
            Referer: url,
          },
          timeout: 15000,
        }
      );
      const items = resp.data?.data ?? resp.data?.vehicles ?? resp.data?.results ?? [];
      for (const item of items) {
        const price = item.listingPrice ?? item.price ?? 0;
        const year = item.year ?? 0;
        if (!meetsBasicCriteria({ year, price })) continue;
        results.push(makeVehicle(
          "carvana",
          `https://www.carvana.com/vehicle/${item.stockNumber ?? item.vin ?? item.id}`,
          year,
          q.label,
          price,
          {
            mileage: item.mileage ?? item.miles,
            vin: item.vin,
            trim: item.trim,
            color: item.exteriorColor,
            dealerName: "Carvana",
          }
        ));
      }
    } catch (err: any) {
      console.error(`[Carvana] Error for ${q.label}:`, err?.message);
    }
    await new Promise(r => setTimeout(r, 1000));
  }
  console.log(`[Carvana] Found ${results.length} qualifying listings`);
  return results;
}

// ─── AutoNation Scraper ───────────────────────────────────────────────────────

export async function scrapeAutoNation(): Promise<InsertVehicle[]> {
  const results: InsertVehicle[] = [];
  const browser = await launchBrowser();
  const queries = [
    { model: "RAV4+Prime", label: "RAV4 Prime" },
    { model: "Highlander+Hybrid", label: "Highlander Hybrid" },
    { model: "Grand+Highlander", label: "Grand Highlander" },
  ];
  try {
    for (const q of queries) {
      const page = await newStealthPage(browser);
      const url = `https://www.autonation.com/cars-for-sale/used/toyota/${q.model.toLowerCase().replace("+", "-")}?maxPrice=42000&minPrice=28000&minYear=2019&state=CA&driveType=AWD`;
      console.log(`[AutoNation] Scraping: ${q.label}`);
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForTimeout(3000);
        const listings = await page.evaluate(() => {
          const cards = document.querySelectorAll(".vehicle-card, [class*='vehicle-card'], [class*='inventory-card']");
          const items: any[] = [];
          cards.forEach((card) => {
            const priceEl = card.querySelector("[class*='price']");
            const titleEl = card.querySelector("h2, h3, [class*='title'], [class*='name']");
            const mileageEl = card.querySelector("[class*='mileage'], [class*='miles']");
            const linkEl = card.querySelector("a[href]");
            const price = parseInt(priceEl?.textContent?.replace(/[^0-9]/g, "") ?? "");
            const title = titleEl?.textContent?.trim() ?? "";
            const href = linkEl?.getAttribute("href") ?? "";
            if (price > 0 && title) {
              items.push({ price, title, mileage: parseInt(mileageEl?.textContent?.replace(/[^0-9]/g, "") ?? "0") || null, href: href.startsWith("http") ? href : `https://www.autonation.com${href}` });
            }
          });
          return items;
        });
        for (const item of listings) {
          const yearMatch = item.title.match(/\b(201[9-9]|202[0-6])\b/);
          const year = yearMatch ? parseInt(yearMatch[1]) : 2022;
          const v = makeVehicle("autonation", item.href, year, q.label, item.price, { mileage: item.mileage, dealerName: "AutoNation" });
          if (meetsBasicCriteria(v)) results.push(v);
        }
      } catch (err) {
        console.error(`[AutoNation] Error scraping ${q.label}:`, err);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`[AutoNation] Found ${results.length} qualifying listings`);
  return results;
}

// ─── TrueCar Scraper ──────────────────────────────────────────────────────────

export async function scrapeTrueCar(): Promise<InsertVehicle[]> {
  const results: InsertVehicle[] = [];
  const browser = await launchBrowser();
  const queries = [
    { path: "toyota-rav4-prime", label: "RAV4 Prime" },
    { path: "toyota-highlander-hybrid", label: "Highlander Hybrid" },
    { path: "toyota-grand-highlander", label: "Grand Highlander" },
  ];
  try {
    for (const q of queries) {
      const page = await newStealthPage(browser);
      const url = `https://www.truecar.com/used-cars-for-sale/listings/${q.path}/?zip=94105&year[min]=2019&price[max]=42000&price[min]=28000&drivetrain[]=awd`;
      console.log(`[TrueCar] Scraping: ${q.label}`);
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForTimeout(3000);
        const listings = await page.evaluate(() => {
          const cards = document.querySelectorAll('[data-test="vehicle-card"], [class*="vehicle-card"], [class*="listing-card"]');
          const items: any[] = [];
          cards.forEach((card) => {
            const priceEl = card.querySelector('[data-test="vehicle-card-price"], [class*="price"]');
            const titleEl = card.querySelector('[data-test="vehicle-card-title"], h2, h3');
            const mileageEl = card.querySelector('[data-test="vehicle-card-mileage"], [class*="mileage"]');
            const dealerEl = card.querySelector('[data-test="vehicle-card-dealer"], [class*="dealer"]');
            const linkEl = card.querySelector("a[href]");
            const price = parseInt(priceEl?.textContent?.replace(/[^0-9]/g, "") ?? "");
            const title = titleEl?.textContent?.trim() ?? "";
            const href = linkEl?.getAttribute("href") ?? "";
            if (price > 0 && title) {
              items.push({ price, title, mileage: parseInt(mileageEl?.textContent?.replace(/[^0-9]/g, "") ?? "0") || null, dealer: dealerEl?.textContent?.trim(), href: href.startsWith("http") ? href : `https://www.truecar.com${href}` });
            }
          });
          return items;
        });
        for (const item of listings) {
          const yearMatch = item.title.match(/\b(201[9-9]|202[0-6])\b/);
          const year = yearMatch ? parseInt(yearMatch[1]) : 2022;
          const v = makeVehicle("truecar", item.href, year, q.label, item.price, { mileage: item.mileage, dealerName: item.dealer });
          if (meetsBasicCriteria(v)) results.push(v);
        }
      } catch (err) {
        console.error(`[TrueCar] Error scraping ${q.label}:`, err);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`[TrueCar] Found ${results.length} qualifying listings`);
  return results;
}

// ─── AutoTempest Scraper (aggregator) ────────────────────────────────────────

export async function scrapeAutoTempest(): Promise<InsertVehicle[]> {
  const results: InsertVehicle[] = [];
  const browser = await launchBrowser();
  const queries = [
    { q: "Toyota RAV4 Prime", label: "RAV4 Prime" },
    { q: "Toyota Highlander Hybrid", label: "Highlander Hybrid" },
    { q: "Toyota Grand Highlander", label: "Grand Highlander" },
  ];
  try {
    for (const q of queries) {
      const page = await newStealthPage(browser);
      const url = `https://www.autotempest.com/results?make=toyota&model=${encodeURIComponent(q.q.split(" ").slice(1).join("+"))}&zip=94105&radius=500&minyear=2019&minprice=28000&maxprice=42000`;
      console.log(`[AutoTempest] Scraping: ${q.label}`);
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForTimeout(4000);
        const listings = await page.evaluate(() => {
          const cards = document.querySelectorAll(".result-item, [class*='result'], [class*='listing']");
          const items: any[] = [];
          cards.forEach((card) => {
            const priceEl = card.querySelector("[class*='price']");
            const titleEl = card.querySelector("h2, h3, a[class*='title'], [class*='title']");
            const mileageEl = card.querySelector("[class*='mileage'], [class*='miles']");
            const linkEl = card.querySelector("a[href]");
            const price = parseInt(priceEl?.textContent?.replace(/[^0-9]/g, "") ?? "");
            const title = titleEl?.textContent?.trim() ?? "";
            const href = linkEl?.getAttribute("href") ?? "";
            if (price > 0 && title && href) {
              items.push({ price, title, mileage: parseInt(mileageEl?.textContent?.replace(/[^0-9]/g, "") ?? "0") || null, href });
            }
          });
          return items;
        });
        for (const item of listings) {
          const yearMatch = item.title.match(/\b(201[9-9]|202[0-6])\b/);
          const year = yearMatch ? parseInt(yearMatch[1]) : 2022;
          const fullUrl = item.href.startsWith("http") ? item.href : `https://www.autotempest.com${item.href}`;
          const v = makeVehicle("autotempest", fullUrl, year, q.label, item.price, { mileage: item.mileage });
          if (meetsBasicCriteria(v)) results.push(v);
        }
      } catch (err) {
        console.error(`[AutoTempest] Error scraping ${q.label}:`, err);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`[AutoTempest] Found ${results.length} qualifying listings`);
  return results;
}

// ─── CarsDirect Scraper ───────────────────────────────────────────────────────

export async function scrapeCarsDirect(): Promise<InsertVehicle[]> {
  const results: InsertVehicle[] = [];
  const browser = await launchBrowser();
  const queries = [
    { model: "rav4-prime", label: "RAV4 Prime" },
    { model: "highlander-hybrid", label: "Highlander Hybrid" },
    { model: "grand-highlander", label: "Grand Highlander" },
  ];
  try {
    for (const q of queries) {
      const page = await newStealthPage(browser);
      const url = `https://www.carsdirect.com/deals-articles/used-toyota-${q.model}-for-sale?zip=94105&radius=500&minYear=2019&minPrice=28000&maxPrice=42000`;
      console.log(`[CarsDirect] Scraping: ${q.label}`);
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForTimeout(3000);
        const listings = await page.evaluate(() => {
          const cards = document.querySelectorAll(".vehicle-card, [class*='vehicle'], [class*='listing']");
          const items: any[] = [];
          cards.forEach((card) => {
            const priceEl = card.querySelector("[class*='price']");
            const titleEl = card.querySelector("h2, h3, [class*='title']");
            const linkEl = card.querySelector("a[href]");
            const price = parseInt(priceEl?.textContent?.replace(/[^0-9]/g, "") ?? "");
            const title = titleEl?.textContent?.trim() ?? "";
            const href = linkEl?.getAttribute("href") ?? "";
            if (price > 0 && title) {
              items.push({ price, title, href: href.startsWith("http") ? href : `https://www.carsdirect.com${href}` });
            }
          });
          return items;
        });
        for (const item of listings) {
          const yearMatch = item.title.match(/\b(201[9-9]|202[0-6])\b/);
          const year = yearMatch ? parseInt(yearMatch[1]) : 2022;
          const v = makeVehicle("carsdirect", item.href, year, q.label, item.price);
          if (meetsBasicCriteria(v)) results.push(v);
        }
      } catch (err) {
        console.error(`[CarsDirect] Error scraping ${q.label}:`, err);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`[CarsDirect] Found ${results.length} qualifying listings`);
  return results;
}

// ─── Carfax Listings Scraper ──────────────────────────────────────────────────

export async function scrapeCarfax(): Promise<InsertVehicle[]> {
  const results: InsertVehicle[] = [];
  const browser = await launchBrowser();
  const queries = [
    { model: "Toyota+RAV4+Prime", label: "RAV4 Prime" },
    { model: "Toyota+Highlander+Hybrid", label: "Highlander Hybrid" },
    { model: "Toyota+Grand+Highlander", label: "Grand Highlander" },
  ];
  try {
    for (const q of queries) {
      const page = await newStealthPage(browser);
      const url = `https://www.carfax.com/Used-${q.model.replace(/\+/g, "-")}_z94105?zip=94105&radius=500&minYear=2019&maxPrice=42000&minPrice=28000&driveType=AWD`;
      console.log(`[Carfax] Scraping: ${q.label}`);
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForTimeout(3000);
        const listings = await page.evaluate(() => {
          const cards = document.querySelectorAll("[class*='srp-list-item'], [class*='vehicle-card'], [class*='listing']");
          const items: any[] = [];
          cards.forEach((card) => {
            const priceEl = card.querySelector("[class*='price']");
            const titleEl = card.querySelector("h2, h3, [class*='title']");
            const mileageEl = card.querySelector("[class*='mileage'], [class*='miles']");
            const dealerEl = card.querySelector("[class*='dealer'], [class*='seller']");
            const linkEl = card.querySelector("a[href]");
            const price = parseInt(priceEl?.textContent?.replace(/[^0-9]/g, "") ?? "");
            const title = titleEl?.textContent?.trim() ?? "";
            const href = linkEl?.getAttribute("href") ?? "";
            if (price > 0 && title) {
              items.push({ price, title, mileage: parseInt(mileageEl?.textContent?.replace(/[^0-9]/g, "") ?? "0") || null, dealer: dealerEl?.textContent?.trim(), href: href.startsWith("http") ? href : `https://www.carfax.com${href}` });
            }
          });
          return items;
        });
        for (const item of listings) {
          const yearMatch = item.title.match(/\b(201[9-9]|202[0-6])\b/);
          const year = yearMatch ? parseInt(yearMatch[1]) : 2022;
          // Carfax listings are clean-title by definition
          const v = makeVehicle("carfax", item.href, year, q.label, item.price, { mileage: item.mileage, dealerName: item.dealer, titleStatus: "clean" });
          if (meetsBasicCriteria(v)) results.push(v);
        }
      } catch (err) {
        console.error(`[Carfax] Error scraping ${q.label}:`, err);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`[Carfax] Found ${results.length} qualifying listings`);
  return results;
}

// ─── Facebook Marketplace Scraper ─────────────────────────────────────────────
// Note: FB Marketplace requires login. We scrape the public search endpoint.

export async function scrapeFacebookMarketplace(): Promise<InsertVehicle[]> {
  const results: InsertVehicle[] = [];
  const browser = await launchBrowser();
  const queries = [
    { q: "Toyota RAV4 Prime", label: "RAV4 Prime" },
    { q: "Toyota Highlander Hybrid", label: "Highlander Hybrid" },
    { q: "Toyota Grand Highlander", label: "Grand Highlander" },
  ];
  try {
    for (const q of queries) {
      const page = await newStealthPage(browser);
      // Use public marketplace search — works without login for initial results
      const url = `https://www.facebook.com/marketplace/sanfrancisco/search?query=${encodeURIComponent(q.q)}&minPrice=28000&maxPrice=42000&exact=false`;
      console.log(`[Facebook Marketplace] Scraping: ${q.label}`);
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForTimeout(4000);
        const listings = await page.evaluate(() => {
          const items: any[] = [];
          // FB Marketplace listing cards
          const cards = document.querySelectorAll('[aria-label*="Toyota"], [data-testid*="marketplace"], div[class*="x1i10hfl"]');
          cards.forEach((card) => {
            const priceEl = card.querySelector('[aria-label*="$"], span');
            const titleEl = card.querySelector('[aria-label], span[dir="auto"]');
            const linkEl = card.querySelector("a[href*='/marketplace/item/']");
            const priceText = priceEl?.textContent?.replace(/[^0-9]/g, "") ?? "";
            const price = parseInt(priceText);
            const title = titleEl?.textContent?.trim() ?? "";
            const href = linkEl?.getAttribute("href") ?? "";
            if (price > 0 && title && href) {
              items.push({ price, title, href: href.startsWith("http") ? href : `https://www.facebook.com${href}` });
            }
          });
          return items;
        });
        for (const item of listings) {
          const yearMatch = item.title.match(/\b(201[9-9]|202[0-6])\b/);
          const year = yearMatch ? parseInt(yearMatch[1]) : 0;
          if (!year) continue;
          const v = makeVehicle("facebook", item.href, year, q.label, item.price, { dealerCity: "San Francisco" });
          if (meetsBasicCriteria(v)) results.push(v);
        }
      } catch (err) {
        console.error(`[Facebook Marketplace] Error scraping ${q.label}:`, err);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`[Facebook Marketplace] Found ${results.length} qualifying listings`);
  return results;
}

// ─── Reddit r/carsforsale Scraper (JSON API — no auth needed) ─────────────────

export async function scrapeReddit(): Promise<InsertVehicle[]> {
  const results: InsertVehicle[] = [];
  const queries = [
    { q: "Toyota RAV4 Prime California", label: "RAV4 Prime" },
    { q: "Toyota Highlander Hybrid California", label: "Highlander Hybrid" },
    { q: "Toyota Grand Highlander California", label: "Grand Highlander" },
  ];

  for (const q of queries) {
    try {
      console.log(`[Reddit] Searching r/carsforsale: ${q.label}`);
      const url = `https://www.reddit.com/r/carsforsale/search.json?q=${encodeURIComponent(q.q)}&restrict_sr=1&sort=new&limit=25`;
      const resp = await axios.get(url, {
        headers: { "User-Agent": "CarShoppingAgent/1.0 (personal use)" },
        timeout: 15000,
      });
      const posts = resp.data?.data?.children ?? [];
      for (const post of posts) {
        const d = post.data;
        const title: string = d.title ?? "";
        const text: string = d.selftext ?? "";
        const combined = `${title} ${text}`;

        // Extract price from title/body
        const priceMatch = combined.match(/\$([0-9,]{4,6})\b/);
        const price = priceMatch ? parseInt(priceMatch[1].replace(/,/g, "")) : 0;
        if (!price || price < SEARCH_PARAMS.minPrice || price > SEARCH_PARAMS.maxPrice) continue;

        // Extract year
        const yearMatch = combined.match(/\b(201[9-9]|202[0-6])\b/);
        const year = yearMatch ? parseInt(yearMatch[1]) : 0;
        if (!year) continue;

        // Must mention California or CA
        if (!combined.match(/\b(california|CA|socal|norcal|bay area|los angeles|san diego|san francisco|sacramento)\b/i)) continue;

        results.push(makeVehicle(
          "reddit",
          `https://www.reddit.com${d.permalink}`,
          year,
          q.label,
          price,
          {
            dealerName: `Reddit u/${d.author}`,
            notes: title.slice(0, 200),
          }
        ));
      }
    } catch (err: any) {
      console.error(`[Reddit] Error for ${q.label}:`, err?.message);
    }
    await new Promise(r => setTimeout(r, 1000));
  }
  console.log(`[Reddit] Found ${results.length} qualifying listings`);
  return results;
}

// ─── Craigslist Scraper ───────────────────────────────────────────────────────

// Extract Craigslist relay email from a listing page
// New Craigslist UI (2024+): click "reply" → click "email" → relay address appears
async function extractCraigslistRelayEmail(browser: Browser, listingUrl: string): Promise<string | null> {
  const page = await newStealthPage(browser);
  try {
    await page.goto(listingUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForTimeout(1500);

    // Step 1: Click the "reply" button
    const replyBtn = page.locator('button[role="button"]:has-text("reply"), button.reply-button').first();
    if (await replyBtn.count() > 0) {
      await replyBtn.click();
      await page.waitForTimeout(1000);
    }

    // Step 2: Click the "email" sub-button that appears
    const emailBtn = page.locator('button:has-text("email")').first();
    if (await emailBtn.count() > 0) {
      await emailBtn.click();
      await page.waitForTimeout(1000);
    }

    // Step 3: Look for the relay address link (e.g. abc123@sale.craigslist.org)
    const emailLink = page.locator('a[href^="mailto:"]').first();
    if (await emailLink.count() > 0) {
      const href = await emailLink.getAttribute("href");
      const email = href?.replace("mailto:", "").split("?")[0].trim();
      if (email && email.includes("@")) {
        console.log(`[Craigslist] Found relay email: ${email}`);
        return email;
      }
    }

    // Fallback: scan page HTML for @craigslist.org or @sale.craigslist.org addresses
    const pageText = await page.content();
    const match = pageText.match(/[a-zA-Z0-9]+@(?:sale\.)?craigslist\.org/);
    if (match) {
      console.log(`[Craigslist] Found relay email (HTML scan): ${match[0]}`);
      return match[0];
    }

    // Also check visible text for the relay address pattern shown in the UI
    const visibleText = await page.evaluate(() => document.body.innerText);
    const textMatch = visibleText.match(/[a-f0-9]{32}@sale\.craigslist\.org/);
    if (textMatch) {
      console.log(`[Craigslist] Found relay email (text scan): ${textMatch[0]}`);
      return textMatch[0];
    }

    return null;
  } catch (err) {
    console.warn(`[Craigslist] Could not extract relay email from ${listingUrl}:`, err);
    return null;
  } finally {
    await page.close();
  }
}

export async function scrapeCraigslist(): Promise<InsertVehicle[]> {
  const results: InsertVehicle[] = [];
  const browser = await launchBrowser();
  // Bay Area cities listed FIRST — highest priority
  const cities = [
    { subdomain: "sfbay", label: "Bay Area", priority: 1 },
    { subdomain: "sacramento", label: "Sacramento", priority: 2 },
    { subdomain: "fresno", label: "Fresno", priority: 3 },
    { subdomain: "losangeles", label: "Los Angeles", priority: 4 },
    { subdomain: "sandiego", label: "San Diego", priority: 5 },
  ];
  const queries = [
    "toyota rav4 prime",
    "toyota highlander hybrid",
    "toyota grand highlander",
  ];
  try {
    for (const city of cities) {
      for (const query of queries) {
        const page = await newStealthPage(browser);
        const url = `https://${city.subdomain}.craigslist.org/search/cto?query=${encodeURIComponent(query)}&min_price=28000&max_price=42000&auto_drivetrain_type=4&min_auto_year=2019&srchType=T`;
        console.log(`[Craigslist] Scraping ${city.label}: ${query}`);
        try {
          await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
          await page.waitForTimeout(2000);
          const listings = await page.evaluate((cityLabel: string) => {
            const items: any[] = [];
            // New Craigslist gallery UI (2024+)
            const newCards = document.querySelectorAll("div.cl-search-result[data-pid]");
            newCards.forEach((card) => {
              const priceEl = card.querySelector(".priceinfo, [class*='price']");
              const titleEl = card.querySelector("a.posting-title, a[class*='title'], .titlestring");
              const linkEl = card.querySelector("a[href]");
              const price = parseInt(priceEl?.textContent?.replace(/[^0-9]/g, "") ?? "");
              const title = titleEl?.textContent?.trim() ?? "";
              const href = linkEl?.getAttribute("href") ?? "";
              if (price > 0 && title) items.push({ price, title, href, city: cityLabel });
            });
            // Fallback: old list UI
            if (items.length === 0) {
              const oldCards = document.querySelectorAll("li.result-row, .result-row");
              oldCards.forEach((card) => {
                const priceEl = card.querySelector(".result-price");
                const titleEl = card.querySelector(".result-title");
                const linkEl = card.querySelector("a[href]");
                const price = parseInt(priceEl?.textContent?.replace(/[^0-9]/g, "") ?? "");
                const title = titleEl?.textContent?.trim() ?? "";
                const href = linkEl?.getAttribute("href") ?? "";
                if (price > 0 && title) items.push({ price, title, href, city: cityLabel });
              });
            }
            return items;
          }, city.label);
          for (const item of listings) {
            const yearMatch = item.title.match(/\b(201[9-9]|202[0-6])\b/);
            const year = yearMatch ? parseInt(yearMatch[1]) : 0;
            if (!year) continue;
            const modelLabel = query.replace("toyota ", "").split(" ").map((w: string) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
            const listingUrl = item.href.startsWith("http") ? item.href : `https://${city.subdomain}.craigslist.org${item.href}`;

            // Extract relay email using authenticated session
            let relayEmail: string | null = null;
            try {
              const { extractRelayEmailWithAuth } = await import("./craigslistAuth");
              relayEmail = await extractRelayEmailWithAuth(listingUrl);
            } catch (e) {
              // Non-fatal — we'll still save the listing, just without email
            }

            const v = makeVehicle(
              "craigslist",
              listingUrl,
              year,
              modelLabel,
              item.price,
              {
                dealerCity: item.city,
                dealerEmail: relayEmail ?? undefined,
                // Bay Area gets priority score 1 (lowest = highest priority)
                notes: `geo_priority:${city.priority}`,
              }
            );
            if (meetsBasicCriteria(v)) results.push(v);
          }
        } catch (err) {
          console.error(`[Craigslist] Error scraping ${city.label} - ${query}:`, err);
        } finally {
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`[Craigslist] Found ${results.length} qualifying listings`);
  return results;
}

// ─── Run All Scrapers ─────────────────────────────────────────────────────────

export async function scrapeAllMarketplaces(): Promise<{ source: string; listings: InsertVehicle[]; error?: string }[]> {
  const results: { source: string; listings: InsertVehicle[]; error?: string }[] = [];

  // ── Apify scrapers (CarGurus, AutoTrader, Cars.com, Carvana, CarMax) ──────────
  // Run all Apify actors in parallel — they handle bot-detection internally
  try {
    console.log("\n[Scraper] ▶ Starting Apify scrapers (CarGurus, AutoTrader, Cars.com, Carvana, CarMax)...");
    const apifyListings = await scrapeAllApifySources();
    // Split back by source for reporting
    const apifySources = ["cargurus", "autotrader", "cars.com", "carvana", "carmax"];
    for (const src of apifySources) {
      const srcListings = apifyListings.filter(l => l.source === src);
      results.push({ source: src, listings: srcListings });
      console.log(`[Scraper] ✅ Apify/${src} — ${srcListings.length} listings`);
    }
  } catch (err: any) {
    console.error("[Scraper] ❌ Apify scrapers FAILED:", err?.message);
    for (const src of ["cargurus", "autotrader", "cars.com", "carvana", "carmax"]) {
      results.push({ source: src, listings: [], error: err?.message });
    }
  }

  // ── Bay Area Toyota Dealer scrapers (CDK/VinSolutions JSON API) ───────────────
  try {
    console.log("\n[Scraper] ▶ Starting Bay Area Toyota dealer scrapers...");
    const dealerListings = await scrapeBayAreaDealers();
    results.push({ source: "Bay Area Dealers", listings: dealerListings });
    console.log(`[Scraper] ✅ Bay Area Dealers — ${dealerListings.length} listings`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Scraper] ❌ Bay Area Dealers FAILED:", msg);
    results.push({ source: "Bay Area Dealers", listings: [], error: msg });
  }

  // ── Remaining scrapers (Reddit, Craigslist) ──────────────────────────────────
  const scrapers = [
    { name: "Reddit", fn: scrapeReddit },
    { name: "Craigslist", fn: scrapeCraigslist },
    // These Playwright scrapers are kept as fallback but typically blocked by Cloudflare:
    // { name: "Edmunds", fn: scrapeEdmunds },
    // { name: "TrueCar", fn: scrapeTrueCar },
    // { name: "AutoNation", fn: scrapeAutoNation },
    // { name: "AutoTempest", fn: scrapeAutoTempest },
    // { name: "Facebook Marketplace", fn: scrapeFacebookMarketplace },
  ];

  for (const scraper of scrapers) {
    try {
      console.log(`\n[Scraper] ▶ Starting ${scraper.name}...`);
      const listings = await scraper.fn();
      results.push({ source: scraper.name, listings });
      console.log(`[Scraper] ✅ ${scraper.name} — ${listings.length} listings`);
    } catch (err: any) {
      console.error(`[Scraper] ❌ ${scraper.name} FAILED:`, err?.message);
      results.push({ source: scraper.name, listings: [], error: err?.message });
    }
    await new Promise((r) => setTimeout(r, 2000));
  }

  return results;
}
