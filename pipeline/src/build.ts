import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Feature, FeatureCollection, Geometry, MultiLineString, MultiPolygon } from "geojson";

import { buildDictionary } from "./lib/dictionary";
import {
  bboxOfGeometry,
  mergeBbox,
  padBbox,
  roundGeometry,
  simplifyGeometry,
  toMultiPolygon,
  type Bbox,
} from "./lib/geo";
import { fetchTskParking } from "./lib/golemio";
import { compareWithGolemio, describeComparison } from "./lib/golemioReport";
import { parseLetniDates } from "./lib/letniDates";
import { fetchLayer } from "./lib/arcgis";
import { LAYERS, STREETS_URL } from "./sources";
import { parseTariffText, type TariffRule } from "./lib/tariff";
import {
  checkTariff,
  fetchPaymentSections,
  type PaymentSection,
  tariffRules,
} from "./lib/paymentApp";
import {
  type AreasByCode,
  areasOfSection,
  parseSectionAreas,
  publishedAreas,
  type PublishedZones,
} from "./lib/permitAreas";

const OUT_DIR = path.resolve(import.meta.dirname, "../../web/public/data");
// Local runs read the Golemio key from the repo's .env; CI sets it in the environment.
const ENV_FILE = path.resolve(import.meta.dirname, "../../.env");

async function fetchGeoJSON(url: string): Promise<FeatureCollection> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Fetch failed (${res.status}): ${url}`);
  return res.json() as Promise<FeatureCollection>;
}

function cleanGeometry(geometry: Geometry, simplifyTolerance: number): Geometry {
  return simplifyGeometry(roundGeometry(geometry), simplifyTolerance);
}

interface ZpsFeatureProps {
  code: string;
  category: string;
  tariffId: number | null;
  /** Resident zones only: the longest a visitor may stay, in minutes, when the payment app
   * has the zone. */
  maxStayMinutes?: number | null;
  /** Blue and purple zones only: the parking areas whose permits cover it, in `areaSets`. */
  areasId?: number | null;
}

// Parking permits only cover blue and purple zones.
const PERMIT_CATEGORIES = new Set(["RES", "MIX"]);

// More blue and purple sections than this without an area means the permit areas or the
// zones' codes have changed shape, so the build stops rather than publish permits that don't
// work.
const MAX_SECTIONS_WITHOUT_AREA = 10;

/**
 * A zone section's tariff: where it came from (a payment-app tariff id, or the LKOD
 * tariftext it was parsed from) and its rules.
 */
interface ZoneTariff {
  source: string;
  rules: TariffRule[];
  holidayCapCzk: number | null;
}

/**
 * Builds the zones, taking each section's tariff from the payment app and falling back to
 * the LKOD tariftext for a section the payment app doesn't have.
 */
function buildZps(fc: FeatureCollection, sections: PaymentSection[], areaSources: AreasByCode[]) {
  const sectionByCode = new Map(sections.map((s) => [s.sectionCode, s]));
  const counts = { paymentApp: 0, tariftext: 0, none: 0 };

  // A section with no tariff at all must dictionary-encode to a null tariffId, not a
  // table entry with no rules.
  const zoneTariffs = fc.features.map((f): ZoneTariff | null => {
    const tariff = sectionByCode.get((f.properties as any).code)?.tariffInfo;
    if (tariff) {
      counts.paymentApp++;
      return {
        source: `payment:${tariff.tariffID}`,
        rules: tariffRules(tariff),
        holidayCapCzk: tariff.maxPriceHoliday === null ? null : Number(tariff.maxPriceHoliday),
      };
    }
    const text = (f.properties as any).tariftext as string;
    const rules = parseTariffText(text);
    if (rules) {
      counts.tariftext++;
      return { source: text, rules, holidayCapCzk: null };
    }
    counts.none++;
    return null;
  });
  console.log(
    `  zps: tariffs from the payment app ${counts.paymentApp}, from tariftext ${counts.tariftext}, none ${counts.none}`,
  );
  const { table, indexes } = buildDictionary(zoneTariffs);
  const tariffs = table.map((t, id) => ({ id, ...t }));

  const kept: string[] = [];
  const byDistrict: string[] = [];
  const sectionAreas = fc.features.map((f) => {
    const { code, category } = f.properties as any;
    if (!PERMIT_CATEGORIES.has(category)) return null;
    return areasOfSection(code, areaSources, (c, source) =>
      (source === "district" ? byDistrict : kept).push(c),
    );
  });
  if (kept.length > 0) {
    console.warn(`  zps: ${kept.length} sections keep the parking areas they were published with`);
  }
  if (byDistrict.length > 0) {
    console.warn(`  zps: placed by the district in their code: ${byDistrict.join(", ")}`);
  }
  const withoutArea = fc.features.filter((_, i) => sectionAreas[i]?.length === 0);
  if (withoutArea.length > MAX_SECTIONS_WITHOUT_AREA) {
    throw new Error(`zps: ${withoutArea.length} blue and purple sections have no parking area`);
  }
  const { table: areaSets, indexes: areasIds } = buildDictionary(
    sectionAreas.map((a) => (a && a.length > 0 ? a : null)),
  );

  const features: Feature<MultiPolygon, ZpsFeatureProps>[] = fc.features.map((f, i) => {
    const code = (f.properties as any).code as string;
    const category = (f.properties as any).category as string;
    return {
      type: "Feature",
      geometry: cleanGeometry(toMultiPolygon(f.geometry), 0.00002) as MultiPolygon,
      properties: {
        code,
        category,
        tariffId: indexes[i],
        ...(category === "RES" ? { maxStayMinutes: maxStayOf(sectionByCode.get(code)) } : {}),
        ...(PERMIT_CATEGORIES.has(category) ? { areasId: areasIds[i] } : {}),
      },
    };
  });

  const unmatched = features.filter((f) => f.properties.maxStayMinutes === null).length;
  if (unmatched > 0) {
    console.warn(`  zps: ${unmatched} resident zone sections have no max stay in the payment app`);
  }

  return { tariffs, areaSets, features };
}

/** The longest one ticket may be for, in minutes, as the most a visitor may stay. */
function maxStayOf(section: PaymentSection | undefined): number | null {
  return section ? section.tariffInfo.maxHour * 60 : null;
}

interface LetniFeatureProps {
  name: string | null;
  datesId: number | null;
}

function buildLetni(fc: FeatureCollection) {
  const dateArrays = fc.features.map((f) => parseLetniDates((f.properties as any).day as string));
  const { table: dates, indexes: datesIndexes } = buildDictionary(dateArrays);

  const names = fc.features.map((f) => ((f.properties as any).nazev as string) ?? null);
  const { table: nameTable, indexes: nameIndexes } = buildDictionary(names);

  const features: Feature<MultiPolygon, LetniFeatureProps>[] = fc.features.map((f, i) => ({
    type: "Feature",
    geometry: cleanGeometry(toMultiPolygon(f.geometry), 0.00003) as MultiPolygon,
    properties: {
      name: nameIndexes[i] === null ? null : nameTable[nameIndexes[i]!],
      datesId: datesIndexes[i],
    },
  }));

  return { dates, features };
}

// The RÚIAN query returns a mix of LineString (single stretch) and MultiLineString
// (a street with multiple disjoint stretches) - normalized to one shape for the index.
function toMultiLineString(geometry: Geometry): MultiLineString {
  if (geometry.type === "MultiLineString") return geometry;
  if (geometry.type === "LineString") {
    return { type: "MultiLineString", coordinates: [geometry.coordinates] };
  }
  throw new Error(`Unexpected street geometry type: ${geometry.type}`);
}

interface StreetFeatureProps {
  nameId: number | null;
}

function buildStreets(fc: FeatureCollection) {
  const names = fc.features.map((f) => ((f.properties as any).nazev as string) ?? null);
  const { table: nameTable, indexes: nameIndexes } = buildDictionary(names);

  const features: Feature<MultiLineString, StreetFeatureProps>[] = fc.features.map((f, i) => ({
    type: "Feature",
    geometry: cleanGeometry(toMultiLineString(f.geometry), 0.00002) as MultiLineString,
    properties: {
      nameId: nameIndexes[i],
    },
  }));

  return { names: nameTable, features };
}

function bboxOfFeatures(features: Feature<Geometry, unknown>[]): Bbox {
  return features.map((f) => bboxOfGeometry(f.geometry)).reduce(mergeBbox);
}

async function writeJSON(name: string, data: unknown): Promise<{ name: string; bytes: number }> {
  const json = JSON.stringify(data);
  await writeFile(path.join(OUT_DIR, `${name}.json`), json);
  return { name, bytes: Buffer.byteLength(json) };
}

/** Runs a fetch up to `attempts` times. Its errors carry the source's name. */
async function withRetries<T>(source: string, task: () => Promise<T>, attempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await task();
    } catch (err) {
      lastErr = err;
      console.warn(`  ${source}: attempt ${i}/${attempts} failed: ${(err as Error).message}`);
    }
  }
  throw new Error(`${source}: ${(lastErr as Error).message}`, { cause: lastErr });
}

function fetchAndBuild<T>(
  source: string,
  fetchSource: () => Promise<FeatureCollection>,
  build: (fc: FeatureCollection) => T,
): Promise<T> {
  return withRetries(source, async () => build(await fetchSource()));
}

/**
 * Where each section's parking areas come from, in order: the payment app, then the zones
 * published last time, for a section the payment app doesn't have.
 */
async function areaSources(sections: PaymentSection[]): Promise<AreasByCode[]> {
  const published = publishedAreas(
    JSON.parse(await readFile(path.join(OUT_DIR, "zps.json"), "utf8")) as PublishedZones,
  );
  return [parseSectionAreas(sections), published];
}

/** Every section from the payment app, each tariff checked before it's converted. */
async function paymentSections(): Promise<PaymentSection[]> {
  const sections = await fetchPaymentSections();
  for (const s of sections) checkTariff(s.sectionCode, s.tariffInfo);
  return sections;
}

/**
 * Golemio's TSK tariffs, for comparing with the payment app's, or null when there's no key
 * or Golemio can't be reached: the data doesn't depend on them.
 */
async function golemioTariffs(): Promise<Awaited<ReturnType<typeof fetchTskParking>> | null> {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const key = process.env.GOLEMIO_API_KEY;
  if (!key) {
    console.warn("  Golemio: GOLEMIO_API_KEY is not set, so there's no comparison");
    return null;
  }
  try {
    return await withRetries("Golemio", () => fetchTskParking(key));
  } catch (err) {
    console.warn(`  ${(err as Error).message}`);
    return null;
  }
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  console.log("Fetching + cleaning source datasets...");
  const [sections, golemio, zpsSource, letni, streets] = await Promise.all([
    withRetries("Payment app", paymentSections),
    golemioTariffs(),
    withRetries("zps", () => fetchLayer(LAYERS.zps.url, [...LAYERS.zps.fields])),
    fetchAndBuild(
      "letni",
      () => fetchLayer(LAYERS.letni.url, [...LAYERS.letni.fields]),
      buildLetni,
    ),
    fetchAndBuild("streets", () => fetchGeoJSON(STREETS_URL), buildStreets),
  ]);
  const zps = buildZps(zpsSource, sections, await areaSources(sections));
  if (golemio) {
    for (const line of describeComparison(compareWithGolemio(sections, golemio))) {
      console.log(`  ${line}`);
    }
  }

  console.log("Writing output...");
  const written = await Promise.all([
    writeJSON("zps", zps),
    writeJSON("letni", letni),
    writeJSON("streets", streets),
  ]);

  const bounds = padBbox(
    [zps, letni, streets].map((d) => bboxOfFeatures(d.features)).reduce(mergeBbox),
  );

  const manifest = {
    generatedAt: new Date().toISOString(),
    version: createHash("sha256")
      .update(written.map((w) => `${w.name}:${w.bytes}`).join("|"))
      .digest("hex")
      .slice(0, 16),
    datasets: Object.fromEntries(written.map((w) => [w.name, { bytes: w.bytes }])),
    bounds,
  };
  await writeJSON("manifest", manifest);

  for (const w of written) {
    console.log(`  ${w.name}.json: ${(w.bytes / 1024).toFixed(1)} KB`);
  }
  console.log(`manifest version: ${manifest.version}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
