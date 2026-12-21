import type { FeatureCollection } from "geojson";

/** Features per request. IPR's layers answer at most 2000 at a time. */
const PAGE_SIZE = 2000;

/** One page of a layer query in GeoJSON, as ArcGIS sends it. */
export interface LayerPage extends FeatureCollection {
  /** Set when the layer holds more features than the page did. */
  properties?: { exceededTransferLimit?: boolean };
}

/**
 * The query URL for one page of an ArcGIS feature layer, in GeoJSON and WGS84.
 *
 * @example layerPageUrl("https://…/FeatureServer/0", ["code"], 2000)
 *   -> "https://…/FeatureServer/0/query?where=1%3D1&outFields=code&outSR=4326&f=geojson&resultOffset=2000&resultRecordCount=2000"
 */
export function layerPageUrl(layerUrl: string, fields: string[], offset: number): string {
  const query = new URLSearchParams({
    where: "1=1",
    outFields: fields.join(","),
    outSR: "4326",
    f: "geojson",
    resultOffset: String(offset),
    resultRecordCount: String(PAGE_SIZE),
  });
  return `${layerUrl}/query?${query}`;
}

/**
 * Every feature of an ArcGIS feature layer, reading it page by page until a page says
 * there are no more.
 */
export async function fetchLayer(
  layerUrl: string,
  fields: string[],
  fetchPage: (url: string) => Promise<LayerPage> = getPage,
): Promise<FeatureCollection> {
  const features: FeatureCollection["features"] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await fetchPage(layerPageUrl(layerUrl, fields, offset));
    if (!Array.isArray(page.features))
      throw new Error(`Layer query returned no features: ${layerUrl}`);
    features.push(...page.features);
    if (!page.properties?.exceededTransferLimit) break;
  }
  return { type: "FeatureCollection", features };
}

async function getPage(url: string): Promise<LayerPage> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Fetch failed (${res.status}): ${url}`);
  return (await res.json()) as LayerPage;
}
