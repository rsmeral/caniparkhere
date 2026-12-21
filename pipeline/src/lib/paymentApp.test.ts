import { describe, expect, it } from "vitest";
import {
  bindingCap,
  checkTariff,
  type PaymentTariff,
  type PaymentTariffGroup,
  type PaymentTariffWindow,
  tariffRules,
} from "./paymentApp";

const window = (
  timeFrom: string,
  timeTo: string,
  pricePerHour: number,
  extra: Partial<PaymentTariffWindow> = {},
): PaymentTariffWindow => ({
  pricePerHour: pricePerHour.toFixed(8),
  priceFlat: null,
  maxPriceItem: null,
  timeFrom,
  timeTo,
  minuteFrom: 0,
  minuteTo: 1440,
  ...extra,
});

const DAY_NAMES = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

const group = (days: number[], windows: PaymentTariffWindow[]): PaymentTariffGroup =>
  ({
    ...Object.fromEntries(DAY_NAMES.map((name, day) => [name, days.includes(day)])),
    holiday: null,
    activeTariffDefinitions: windows,
  }) as PaymentTariffGroup;

const tariff = (
  maxHour: number,
  maxPrice: number | null,
  groups: PaymentTariffGroup[],
): PaymentTariff => ({
  tariffID: "t",
  maxHour,
  maxPrice,
  maxPriceHoliday: null,
  activeTariffGroups: groups,
});

describe("tariffRules", () => {
  it("turns each window into a rule ending a minute before the next starts", () => {
    expect(
      tariffRules(tariff(3, 120, [group([0, 1, 2, 3, 4], [window("08:00:00", "20:00:00", 40)])])),
    ).toEqual([
      { days: [0, 1, 2, 3, 4], start: "08:00", end: "19:59", pricePerHour: 40, dailyCapCzk: null },
    ]);
  });

  it("reads a window to 00:00:00 as one to midnight", () => {
    // Prague 4: Monday to Thursday all day, Friday until 17:00, Sunday from 17:00.
    expect(
      tariffRules(
        tariff(3, 120, [
          group([0, 1, 2, 3], [window("00:00:00", "00:00:00", 40)]),
          group([4], [window("00:00:00", "17:00:00", 40)]),
          group([6], [window("17:00:00", "00:00:00", 40)]),
        ]),
      ),
    ).toEqual([
      { days: [0, 1, 2, 3], start: "00:00", end: "23:59", pricePerHour: 40, dailyCapCzk: null },
      { days: [4], start: "00:00", end: "16:59", pricePerHour: 40, dailyCapCzk: null },
      { days: [6], start: "17:00", end: "23:59", pricePerHour: 40, dailyCapCzk: null },
    ]);
  });

  it("caps a window by its own maximum and the day by the tariff's", () => {
    // Prague 6: 50 Kč/h, the night at most 50 Kč, a whole day at most 650 Kč.
    const night = { maxPriceItem: "50.00000000" };
    const rules = tariffRules(
      tariff(22, 650, [
        group(
          [0, 1, 2, 3, 4],
          [
            window("00:00:00", "06:00:00", 50, night),
            window("08:00:00", "20:00:00", 50),
            window("20:00:00", "00:00:00", 50, night),
          ],
        ),
      ]),
    );
    expect(rules.map((r) => [r.start, r.dailyCapCzk])).toEqual([
      ["00:00", 50],
      ["08:00", 650],
      ["20:00", 50],
    ]);
  });

  it("leaves out a cap that's no less than the stay could cost anyway", () => {
    // 3 hours at 40 Kč/h is 120 Kč, so a 120 Kč maximum caps nothing.
    expect(
      tariffRules(tariff(3, 120, [group([0], [window("08:00:00", "20:00:00", 40)])]))[0]
        .dailyCapCzk,
    ).toBeNull();
  });

  it("prices a time of day by the rate for the rest of the stay, not a free first hour", () => {
    const rules = tariffRules(
      tariff(3, 90, [
        group(
          [0],
          [
            window("07:00:00", "18:00:00", 0, { minuteTo: 60 }),
            window("07:00:00", "18:00:00", 30, { minuteFrom: 60 }),
          ],
        ),
      ]),
    );
    expect(rules).toEqual([
      { days: [0], start: "07:00", end: "17:59", pricePerHour: 30, dailyCapCzk: null },
    ]);
  });
});

describe("bindingCap", () => {
  it("keeps a maximum below what the stay could cost", () => {
    expect(bindingCap("75.00000000", 300)).toBe(75);
  });

  it("drops a maximum equal to or above it, and the API's 0 for none", () => {
    expect(bindingCap(120, 120)).toBeNull();
    expect(bindingCap(200, 120)).toBeNull();
    expect(bindingCap("0E-8", 500)).toBeNull();
    expect(bindingCap(null, 500)).toBeNull();
  });
});

describe("checkTariff", () => {
  const ok = tariff(3, 120, [group([0], [window("08:00:00", "20:00:00", 40)])]);

  it("passes a tariff it can read", () => {
    expect(() => checkTariff("P1-0001", ok)).not.toThrow();
  });

  it("stops on what the conversion doesn't know how to read", () => {
    expect(() => checkTariff("P1-0001", { ...ok, maxHour: 0 })).toThrow("no longest ticket");
    expect(() =>
      checkTariff(
        "P1-0001",
        tariff(3, 120, [{ ...group([0], [window("08:00:00", "20:00:00", 40)]), holiday: true }]),
      ),
    ).toThrow("holiday-only group");
    expect(() =>
      checkTariff(
        "P1-0001",
        tariff(3, 120, [group([0], [window("08:00:00", "20:00:00", 40, { priceFlat: "20" })])]),
      ),
    ).toThrow("flat price");
    expect(() =>
      checkTariff("P1-0001", tariff(3, 120, [group([0], [window("20:00:00", "06:00:00", 40)])])),
    ).toThrow("past midnight");
  });
});
