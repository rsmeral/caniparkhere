import { describe, expect, it } from "vitest";
import {
  areasOfSection,
  compareAreas,
  parseSectionAreas,
  publishedAreas,
  type ApiSection,
} from "./permitAreas";

const section = (
  sectionCode: string,
  raLevel2: string | null,
  raLevel3: string | null,
): ApiSection => ({
  sectionCode,
  raLevel2,
  raLevel3,
});

describe("parseSectionAreas", () => {
  it("gives a section its district and sub-area, and leaves out the whole city", () => {
    expect(parseSectionAreas([section("P5-1334", "P0;P5", "P5.1")])).toEqual(
      new Map([["P5-1334", ["5", "5.1"]]]),
    );
  });

  it("gives a section on a border every area it's in, in order", () => {
    expect(parseSectionAreas([section("P3-0101", "P0;P3;P10", "P10.2;P10.1")])).toEqual(
      new Map([["P3-0101", ["3", "10", "10.1", "10.2"]]]),
    );
  });

  it("gives a section in a district without sub-areas only its district", () => {
    expect(parseSectionAreas([section("P6-0001", "P0;P6", null)])).toEqual(
      new Map([["P6-0001", ["6"]]]),
    );
  });

  it("stops on an area it doesn't recognise", () => {
    expect(() => parseSectionAreas([section("P5-0001", "P0;Praha 5", null)])).toThrow(
      'P5-0001 has an unexpected area "Praha 5"',
    );
  });

  it("stops on an answer that isn't a list, or an empty one", () => {
    expect(() => parseSectionAreas({ errCode: 1000 })).toThrow("expected a list");
    expect(() => parseSectionAreas([])).toThrow("no sections");
  });
});

describe("compareAreas", () => {
  it("orders by district number, not as text", () => {
    expect(["10", "9", "18.2", "18.10"].sort(compareAreas)).toEqual(["9", "10", "18.2", "18.10"]);
  });
});

describe("publishedAreas", () => {
  it("gives each published section its areas, leaving out sections without any", () => {
    expect(
      publishedAreas({
        areaSets: [["5", "5.1"], ["6"]],
        features: [
          { properties: { code: "P5-0001", areasId: 0 } },
          { properties: { code: "P6-0001", areasId: 1 } },
          { properties: { code: "P6-0002", areasId: null } },
          { properties: { code: "BUS-0001" } },
        ],
      }),
    ).toEqual(
      new Map([
        ["P5-0001", ["5", "5.1"]],
        ["P6-0001", ["6"]],
      ]),
    );
  });
});

describe("areasOfSection", () => {
  const fromApi = new Map([["P5-0001", ["5", "5.1"]]]);
  const published = new Map([
    ["P5-0001", ["5"]],
    ["P7-0001", ["7"]],
  ]);

  it("takes a section's areas from the first source that has it", () => {
    const fallbacks: [string, number | "district"][] = [];
    expect(areasOfSection("P5-0001", [fromApi, published], (...f) => fallbacks.push(f))).toEqual([
      "5",
      "5.1",
    ]);
    expect(areasOfSection("P7-0001", [fromApi, published], (...f) => fallbacks.push(f))).toEqual([
      "7",
    ]);
    expect(fallbacks).toEqual([["P7-0001", 1]]);
  });

  it("falls back to the district in the code for a section no source has", () => {
    const fallbacks: [string, number | "district"][] = [];
    expect(areasOfSection("P8-9001", [fromApi, published], (...f) => fallbacks.push(f))).toEqual([
      "8",
    ]);
    expect(fallbacks).toEqual([["P8-9001", "district"]]);
  });

  it("gives a section with no district in its code no areas", () => {
    expect(areasOfSection("BUS-0001", [fromApi, published])).toEqual([]);
  });
});
