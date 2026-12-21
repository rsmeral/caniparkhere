import type { TariffRule } from "./tariff";

/**
 * Every zone section from the API behind the city's parking payment app
 * (platba.parkujvpraze.cz): its parking areas and the tariff the app charges, as its price
 * list ("Ceník") shows it.
 */
const SECTIONS_URL = "https://platba.parkujvpraze.cz/api/v1/StreetParking/sections/1";

// The API's ids for blue, purple and orange sections.
const SECTION_CATEGORIES = [1, 2, 3];

const WEEKDAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;

/** A section as the API sends it, leaving out what the build doesn't use. */
export interface PaymentSection {
  sectionCode: string;
  /** The districts the section is in, e.g. "P0;P5". */
  raLevel2: string | null;
  /** The sub-areas the section is in, e.g. "P5.1;P5.2", or null where a district has none. */
  raLevel3: string | null;
  tariffInfo: PaymentTariff;
}

export interface PaymentTariff {
  tariffID: string;
  /** The longest one ticket may be for, in hours. */
  maxHour: number;
  /** The most one ticket costs, in Kč. */
  maxPrice: number | null;
  /** The most one ticket costs on a public holiday, in Kč, or null when that's no different. */
  maxPriceHoliday: number | null;
  activeTariffGroups: PaymentTariffGroup[];
}

/** The paid windows on the days whose flags are set. */
export type PaymentTariffGroup = Record<(typeof WEEKDAYS)[number], boolean> & {
  holiday: boolean | null;
  activeTariffDefinitions: PaymentTariffWindow[];
};

export interface PaymentTariffWindow {
  pricePerHour: number | string;
  priceFlat: number | string | null;
  /** The most a stay costs within this window, in Kč. */
  maxPriceItem: number | string | null;
  /** "HH:MM:SS"; a window to midnight ends at "00:00:00". */
  timeFrom: string;
  timeTo: string;
  /** The minutes of a stay this price is for: 0 to 1440 for the whole stay. */
  minuteFrom: number;
  minuteTo: number;
}

/** @example toMinutes("08:30:00") -> 510 */
function toMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

/** A window's end in minutes, with "00:00:00" as midnight at the end of the day. */
const endMinutes = (window: PaymentTariffWindow) =>
  window.timeTo.startsWith("00:00") ? 24 * 60 : toMinutes(window.timeTo);

/** @example clock(1199) -> "19:59" */
function clock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/**
 * The windows that set a day's prices. Where a few windows split one time of day by how long
 * the stay has lasted, like a first free hour, the one for the rest of the stay counts.
 */
function windowsOn(tariff: PaymentTariff, day: number): PaymentTariffWindow[] {
  const byTime = new Map<string, PaymentTariffWindow>();
  for (const group of tariff.activeTariffGroups) {
    if (!group[WEEKDAYS[day]]) continue;
    for (const window of group.activeTariffDefinitions) {
      const key = `${window.timeFrom}-${window.timeTo}`;
      const current = byTime.get(key);
      if (!current || window.minuteTo > current.minuteTo) byTime.set(key, window);
    }
  }
  return [...byTime.values()];
}

/**
 * Turns a payment-app tariff into the app's rules: one per paid window, with its days,
 * hours, hourly price and cap, as on any day that isn't a public holiday.
 *
 * A cap counts only when it's less than a stay could cost anyway, within the longest ticket:
 * a window's own maximum against that window, and the tariff's maximum against all the paid
 * time of the day. Most maximums are just that natural total, which isn't a cap worth
 * showing.
 *
 * @example tariffRules({ maxHour: 3, maxPrice: 120, activeTariffGroups: [{ monday: true, …, activeTariffDefinitions: [{ pricePerHour: "40", timeFrom: "08:00:00", timeTo: "20:00:00", minuteFrom: 0, minuteTo: 1440, … }] }], … })
 *   -> [{ days: [0], start: "08:00", end: "19:59", pricePerHour: 40, dailyCapCzk: null }]
 */
export function tariffRules(tariff: PaymentTariff): TariffRule[] {
  const rules = new Map<string, TariffRule>();
  for (let day = 0; day < 7; day++) {
    const windows = windowsOn(tariff, day);
    const highestRate = Math.max(0, ...windows.map((w) => Number(w.pricePerHour)));
    const paidHours = windows.reduce((h, w) => h + (endMinutes(w) - toMinutes(w.timeFrom)) / 60, 0);
    const dayCap = bindingCap(tariff.maxPrice, highestRate * Math.min(paidHours, tariff.maxHour));
    for (const window of windows) {
      const pricePerHour = Math.round(Number(window.pricePerHour) * 100) / 100;
      const hours = (endMinutes(window) - toMinutes(window.timeFrom)) / 60;
      const windowCap = bindingCap(
        window.maxPriceItem,
        pricePerHour * Math.min(hours, tariff.maxHour),
      );
      const caps = [windowCap, dayCap].filter((c): c is number => c !== null);
      const rule: TariffRule = {
        days: [],
        start: clock(toMinutes(window.timeFrom)),
        end: clock(endMinutes(window) - 1),
        pricePerHour,
        dailyCapCzk: caps.length > 0 ? Math.min(...caps) : null,
      };
      const key = JSON.stringify({ ...rule, days: undefined });
      const existing = rules.get(key) ?? rule;
      existing.days.push(day);
      rules.set(key, existing);
    }
  }
  return [...rules.values()].sort(
    (a, b) => a.days[0] - b.days[0] || a.start.localeCompare(b.start),
  );
}

/**
 * A maximum, when it's less than the stay it covers could cost without it.
 *
 * @example bindingCap("75", 300) -> 75
 * @example bindingCap(120, 120) -> null
 * @example bindingCap(0, 500) -> null, as the API sends 0 for no maximum
 */
export function bindingCap(maximum: number | string | null, mostWithout: number): number | null {
  const amount = maximum === null ? 0 : Number(maximum);
  return amount > 0 && amount < mostWithout ? amount : null;
}

/**
 * Stops on a tariff the conversion doesn't know how to read, so a change on the API's side
 * stops the build rather than publishing wrong prices.
 */
export function checkTariff(code: string, tariff: PaymentTariff): void {
  const problem = (what: string) => new Error(`Payment app: ${code} has ${what}`);
  if (!(tariff.maxHour > 0)) throw problem(`no longest ticket (maxHour ${tariff.maxHour})`);
  for (const group of tariff.activeTariffGroups) {
    if (group.holiday !== null) throw problem("a holiday-only group");
    for (const window of group.activeTariffDefinitions) {
      if (window.priceFlat !== null) throw problem("a flat price");
      if (!/^\d\d:\d\d:00$/.test(window.timeFrom) || !/^\d\d:\d\d:00$/.test(window.timeTo)) {
        throw problem(`a window from ${window.timeFrom} to ${window.timeTo}`);
      }
      if (endMinutes(window) <= toMinutes(window.timeFrom)) {
        throw problem(`a window from ${window.timeFrom} to ${window.timeTo} past midnight`);
      }
    }
  }
}

/** Every section of every category, one request per category. */
export async function fetchPaymentSections(): Promise<PaymentSection[]> {
  const pages = await Promise.all(
    SECTION_CATEGORIES.map(async (category) => {
      const url = `${SECTIONS_URL}?sectionCategoryID=${category}`;
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`Payment app fetch failed (${res.status}): ${url}`);
      const sections = await res.json();
      if (!Array.isArray(sections) || sections.length === 0) {
        throw new Error(`Payment app: no sections in category ${category}`);
      }
      return sections as PaymentSection[];
    }),
  );
  return pages.flat();
}
