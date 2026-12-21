import { describe, expect, it } from "vitest";
import type { GolemioTariff } from "./golemio";
import { compareWithGolemio, describeComparison } from "./golemioReport";
import type { PaymentSection } from "./paymentApp";

/** A payment-app section paid Monday 08:00-19:59 at `perHour`. */
const section = (code: string, perHour: number): PaymentSection => ({
  sectionCode: code,
  raLevel2: null,
  raLevel3: null,
  tariffInfo: {
    tariffID: "t",
    maxHour: 3,
    maxPrice: null,
    maxPriceHoliday: null,
    activeTariffGroups: [
      {
        monday: true,
        tuesday: false,
        wednesday: false,
        thursday: false,
        friday: false,
        saturday: false,
        sunday: false,
        holiday: null,
        activeTariffDefinitions: [
          {
            pricePerHour: String(perHour),
            priceFlat: null,
            maxPriceItem: null,
            timeFrom: "08:00:00",
            timeTo: "20:00:00",
            minuteFrom: 0,
            minuteTo: 1440,
          },
        ],
      },
    ],
  },
});

/** A Golemio tariff paid Monday 08:00-19:59 at `perHour`, charged by the minute. */
const golemioTariff = (id: string, perHour: number): GolemioTariff => ({
  id,
  charge_bands: [
    {
      maximum_duration: 10800,
      charges: [
        {
          charge: String(perHour / 60),
          charge_type: "other",
          charge_interval: 60,
          periods_of_time: [
            { day_in_week: "Mo", start: "08:00:00", end: "19:59:00", ph: "PH_off" },
          ],
        },
      ],
    },
  ],
});

describe("compareWithGolemio", () => {
  it("counts sections with the same tariff, and lists those that differ or Golemio lacks", () => {
    const comparison = compareWithGolemio(
      [section("P1-0001", 40), section("P4-0001", 40), section("P9-0001", 40)],
      {
        parkings: [
          { id: "tsk2-P1-0001", tariff: "a" },
          { id: "tsk2-P4-0001", tariff: "b" },
        ],
        tariffs: [golemioTariff("a", 40), golemioTariff("b", 30)],
      },
    );
    expect(comparison).toEqual({ same: 1, different: ["P4-0001"], notInGolemio: ["P9-0001"] });
  });
});

describe("describeComparison", () => {
  it("gives the counts, the districts that differ and their codes", () => {
    expect(
      describeComparison({
        same: 5414,
        different: ["P4-1235", "P4-1236", "P6-2830"],
        notInGolemio: [],
      }),
    ).toEqual([
      "Golemio: 5414 same, 3 different (P4 2, P6 1), 0 not in Golemio",
      "Golemio differs: P4-1235, P4-1236, P6-2830",
    ]);
  });

  it("lists only the first codes of a long list", () => {
    const lines = describeComparison(
      { same: 0, different: ["P4-1", "P4-2", "P4-3"], notInGolemio: [] },
      2,
    );
    expect(lines[1]).toBe("Golemio differs: P4-1, P4-2, and 1 more");
  });

  it("says only the counts when nothing differs", () => {
    expect(describeComparison({ same: 10, different: [], notInGolemio: ["P1-9"] })).toEqual([
      "Golemio: 10 same, 0 different, 1 not in Golemio",
    ]);
  });
});
