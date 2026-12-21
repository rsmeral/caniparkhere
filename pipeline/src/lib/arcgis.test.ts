import type { Feature } from "geojson";
import { describe, expect, it } from "vitest";
import { fetchLayer, layerPageUrl, type LayerPage } from "./arcgis";

const feature = (code: string): Feature => ({
  type: "Feature",
  properties: { code },
  geometry: { type: "Point", coordinates: [14.4, 50.1] },
});

const page = (codes: string[], more: boolean): LayerPage => ({
  type: "FeatureCollection",
  features: codes.map(feature),
  ...(more ? { properties: { exceededTransferLimit: true } } : {}),
});

describe("layerPageUrl", () => {
  it("asks for one page of the given fields, in GeoJSON and WGS84", () => {
    const url = new URL(
      layerPageUrl("https://example.com/FeatureServer/0", ["code", "tariftext"], 2000),
    );
    expect(url.pathname).toBe("/FeatureServer/0/query");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      where: "1=1",
      outFields: "code,tariftext",
      outSR: "4326",
      f: "geojson",
      resultOffset: "2000",
      resultRecordCount: "2000",
    });
  });
});

describe("fetchLayer", () => {
  it("reads pages until one says there are no more", async () => {
    const offsets: string[] = [];
    const pages = [page(["A", "B"], true), page(["C"], false)];
    const layer = await fetchLayer("https://example.com/FeatureServer/0", ["code"], async (url) => {
      offsets.push(new URL(url).searchParams.get("resultOffset")!);
      return pages.shift()!;
    });
    expect(layer.features.map((f) => f.properties!.code)).toEqual(["A", "B", "C"]);
    expect(offsets).toEqual(["0", "2000"]);
  });

  it("stops on an answer without features", async () => {
    await expect(
      fetchLayer(
        "https://example.com/FeatureServer/0",
        ["code"],
        async () => ({ error: {} }) as any,
      ),
    ).rejects.toThrow("returned no features");
  });
});
