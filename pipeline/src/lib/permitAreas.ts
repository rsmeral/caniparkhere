/**
 * The parking areas of each zone section, from the API behind the city's parking payment
 * app (platba.parkujvpraze.cz): each district's area ("5") and, in some districts, its
 * smaller sub-areas ("5.1"). A resident's or business's parking permit is issued for one of
 * them and covers its blue and purple sections. A section on the border between areas
 * counts for each of them.
 */
const SECTIONS_URL = "https://platba.parkujvpraze.cz/api/v1/StreetParking/sections/geoJson";

// The API's ids for blue and purple sections, the ones permits cover.
const PERMIT_SECTION_CATEGORIES = [1, 2];

// The whole city, for the city-wide permit for zero-emission cars, which the app doesn't offer.
const CITY_WIDE = "P0";

const AREA = /^P(\d+(\.\d+)?)$/;
const SECTION_DISTRICT = /^P(\d+)-/;

/** A section as the API sends it, leaving out what the build doesn't use. */
export interface ApiSection {
  sectionCode: string;
  /** The districts the section is in, e.g. "P0;P5". */
  raLevel2: string | null;
  /** The sub-areas the section is in, e.g. "P5.1;P5.2", or null where a district has none. */
  raLevel3: string | null;
}

/** Each section's areas, by section code, e.g. "P5-1334" -> ["5", "5.1"]. */
export type AreasByCode = Map<string, string[]>;

/**
 * The areas of each section in the API's answer. Throws on anything unexpected, so a change
 * on the API's side stops the build rather than quietly dropping permits.
 *
 * @example parseSectionAreas([{ sectionCode: "P5-1334", raLevel2: "P0;P5", raLevel3: "P5.1" }])
 *   -> Map { "P5-1334" => ["5", "5.1"] }
 */
export function parseSectionAreas(json: unknown): AreasByCode {
  if (!Array.isArray(json)) throw new Error("Permit areas: expected a list");
  const areas: AreasByCode = new Map();
  for (const section of json as ApiSection[]) {
    const names = [section.raLevel2, section.raLevel3]
      .flatMap((level) => (level ? level.split(";") : []))
      .filter((name) => name !== CITY_WIDE)
      .map((name) => {
        const area = AREA.exec(name)?.[1];
        if (!area)
          throw new Error(`Permit areas: ${section.sectionCode} has an unexpected area "${name}"`);
        return area;
      });
    areas.set(section.sectionCode, [...new Set(names)].sort(compareAreas));
  }
  if (areas.size === 0) throw new Error("Permit areas: no sections");
  return areas;
}

/** Districts in number order, each followed by its own sub-areas. */
export function compareAreas(a: string, b: string): number {
  const [da, sa = 0] = a.split(".").map(Number);
  const [db, sb = 0] = b.split(".").map(Number);
  return da - db || sa - sb;
}

/** The parts of a published zps.json that say which parking areas each section is in. */
export interface PublishedZones {
  areaSets: string[][];
  features: { properties: { code: string; areasId?: number | null } }[];
}

/**
 * Each section's areas as the published zones have them, leaving out sections without any.
 *
 * @example publishedAreas({ areaSets: [["5", "5.1"]], features: [{ properties: { code: "P5-1334", areasId: 0 } }] })
 *   -> Map { "P5-1334" => ["5", "5.1"] }
 */
export function publishedAreas(zones: PublishedZones): AreasByCode {
  const areas: AreasByCode = new Map();
  for (const { properties } of zones.features) {
    if (properties.areasId != null) areas.set(properties.code, zones.areaSets[properties.areasId]);
  }
  return areas;
}

/**
 * A section's areas from the first of `sources` that has it, or else the district its code
 * names. `onFallback` hears which source answered for each section the first one doesn't
 * have: the index of a later source, or "district".
 *
 * @example areasOfSection("P5-1334", [fromApi, published]) -> ["5", "5.1"]
 * @example areasOfSection("P7-9001", [fromApi, published]) -> ["7"], when neither has it
 * @example areasOfSection("BUS-0001", [fromApi, published]) -> [], when neither has it
 */
export function areasOfSection(
  code: string,
  sources: AreasByCode[],
  onFallback: (code: string, source: number | "district") => void = () => {},
): string[] {
  for (const [i, source] of sources.entries()) {
    const areas = source.get(code);
    if (!areas) continue;
    if (i > 0) onFallback(code, i);
    return areas;
  }
  const district = SECTION_DISTRICT.exec(code)?.[1];
  if (!district) return [];
  onFallback(code, "district");
  return [district];
}

/** Every blue and purple section's areas, one request per category. */
export async function fetchSectionAreas(): Promise<AreasByCode> {
  const pages = await Promise.all(
    PERMIT_SECTION_CATEGORIES.map(async (category) => {
      const url = `${SECTIONS_URL}?sectionCategoryID=${category}`;
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`Permit areas fetch failed (${res.status}): ${url}`);
      return parseSectionAreas(await res.json());
    }),
  );
  return new Map(pages.flatMap((page) => [...page]));
}
