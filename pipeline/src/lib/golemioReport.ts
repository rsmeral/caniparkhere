import {
  type GolemioParking,
  type GolemioTariff,
  holidayCap,
  tariffIdByCode,
  tariffRules as golemioRules,
} from "./golemio";
import { type PaymentSection, tariffRules } from "./paymentApp";

/** How Golemio's tariffs compare with the payment app's, by zone code. */
export interface GolemioComparison {
  /** Sections with the same paid hours, prices, caps and holiday cap in both. */
  same: number;
  /** Sections whose tariff differs. */
  different: string[];
  /** Sections the payment app has and Golemio doesn't. */
  notInGolemio: string[];
}

/**
 * Compares each payment-app section's tariff with Golemio's for the same zone code. The
 * build takes its tariffs from the payment app; this is only for keeping an eye on Golemio.
 */
export function compareWithGolemio(
  sections: PaymentSection[],
  tsk: { parkings: GolemioParking[]; tariffs: GolemioTariff[] },
): GolemioComparison {
  const tariffIdOf = tariffIdByCode(tsk.parkings);
  const tariffById = new Map(tsk.tariffs.map((t) => [t.id, t]));
  const result: GolemioComparison = { same: 0, different: [], notInGolemio: [] };
  for (const section of sections) {
    const golemio = tariffById.get(tariffIdOf.get(section.sectionCode) ?? "");
    if (!golemio) {
      result.notInGolemio.push(section.sectionCode);
      continue;
    }
    const ours = [
      tariffRules(section.tariffInfo),
      numberOrNull(section.tariffInfo.maxPriceHoliday),
    ];
    const theirs = [golemioRules(golemio), holidayCap(golemio)];
    if (JSON.stringify(ours) === JSON.stringify(theirs)) result.same++;
    else result.different.push(section.sectionCode);
  }
  return result;
}

const numberOrNull = (value: number | string | null) => (value === null ? null : Number(value));

/**
 * The comparison as log lines: the counts, then the differing sections by district and the
 * first of their codes.
 *
 * @example describeComparison({ same: 5414, different: ["P4-1235", "P4-1236", "P6-2830"], notInGolemio: [] })
 *   -> ["Golemio: 5414 same, 3 different (P4 2, P6 1), 0 not in Golemio",
 *       "Golemio differs: P4-1235, P4-1236, P6-2830"]
 */
export function describeComparison(comparison: GolemioComparison, listed = 20): string[] {
  const { same, different, notInGolemio } = comparison;
  const byDistrict = new Map<string, number>();
  for (const code of different) {
    const district = code.split("-")[0];
    byDistrict.set(district, (byDistrict.get(district) ?? 0) + 1);
  }
  const districts = [...byDistrict].map(([district, count]) => `${district} ${count}`).join(", ");
  const lines = [
    `Golemio: ${same} same, ${different.length} different${districts ? ` (${districts})` : ""}, ${notInGolemio.length} not in Golemio`,
  ];
  if (different.length > 0) {
    const more = different.length > listed ? `, and ${different.length - listed} more` : "";
    lines.push(`Golemio differs: ${different.slice(0, listed).join(", ")}${more}`);
  }
  return lines;
}
