import type { SiteConfig } from "@/lib/config/types";
import { latestEvent } from "@/lib/tracking/derive/events";
import type { TimedEvent } from "@/lib/tracking/derive/events";
import type { DataGuideKey } from "@/lib/tracking/derive/keys";
import { isoToKey } from "@/lib/tracking/derive/worry";
import { fillSlots } from "@/lib/tracking/template";
import { addCalendarDays, calendarDaysBetween, formatKstDate, holidayPeriodBetween, isBusinessDay, kstDateKey, weekdayLabel } from "@/lib/tracking/time";
import type { KstDateKey } from "@/lib/tracking/time";
import type { CustomsEstimateView, EtaDate, EtaOdds, EtaView } from "@/lib/tracking/types";
import type { TrackResponseData } from "@/lib/types";

const CUSTOMS_ESTIMATE_KEYS: ReadonlySet<DataGuideKey> = new Set<DataGuideKey>(["customsArrived", "customsWaiting"]);
// Once the driver picked the parcel up, customs is old news (11월 30일 요청): no customs line for pickedUp.
const CUSTOMS_DONE_KEYS: ReadonlySet<DataGuideKey> = new Set<DataGuideKey>(["customsCleared", "handedToCarrier"]);

export interface EtaInput {
  readonly data: TrackResponseData;
  readonly key: DataGuideKey;
  readonly overdue: boolean;
  readonly now: Date;
  readonly events: readonly TimedEvent[];
  readonly config: SiteConfig;
}

export function etaDate(key: KstDateKey): EtaDate {
  const [, month, day] = key.split("-").map(Number);
  return { key, label: formatKstDate(key), month, day, weekday: weekdayLabel(key) };
}

/** Secondary line: '통관 완료 예상 9월 26일 (토)' (normalizer value as it is) or '통관 완료 9월 23일 (수)'. */
function captionFor(input: EtaInput): string | null {
  const { data, key, events, config } = input;
  if (CUSTOMS_ESTIMATE_KEYS.has(key)) {
    const estimate = isoToKey(data.estimatedCustomsClearanceDate);
    return estimate === null ? null : fillSlots(config.resultCopy.customsEstimateCaption, { date: formatKstDate(estimate) });
  }
  if (CUSTOMS_DONE_KEYS.has(key)) {
    const cleared = latestEvent(events, (item) => item.event.statusCode === 4);
    if (cleared !== null) return fillSlots(config.resultCopy.customsDoneCaption, { date: formatKstDate(cleared.at) });
    // No code-4 event (a domestic lookup without customs data): the normalizer's clearance date, the same fallback
    // the worry-date base uses (contract addition 8).
    const clearedOn = isoToKey(data.estimatedCustomsClearanceDate);
    return clearedOn === null ? null : fillSlots(config.resultCopy.customsDoneCaption, { date: formatKstDate(clearedOn) });
  }
  return null;
}

const ODDS_STAGE: Partial<Record<DataGuideKey, keyof SiteConfig["durations"]["arrivalOdds"]>> = {
  customsArrived: "customs", customsWaiting: "customs", customsCleared: "cleared", handedToCarrier: "cleared",
  pickedUp: "pickedUp", inTransit: "inTransit"
};

/** The stage's share for the shown day, plus the server's next delivery day with its share (when it is later). */
function oddsFor(input: EtaInput, shownKey: KstDateKey): { readonly odds?: EtaOdds } {
  const stage = ODDS_STAGE[input.key];
  if (stage === undefined) return {};
  const [percent, nextPercent] = input.config.durations.arrivalOdds[stage];
  const nextKey = isoToKey(input.data.estimatedDeliveryLatest);
  const next = nextKey === null || nextKey <= shownKey || nextPercent === 0 ? null : { date: etaDate(nextKey), percent: nextPercent };
  return { odds: { percent, next } };
}

function estimateEta(input: EtaInput): EtaView {
  const { data, overdue, now, events, config } = input;
  const copy = config.resultCopy;
  const estimateKey = isoToKey(data.estimatedDeliveryDate);
  if (estimateKey === null) return { kind: "unknown", label: copy.etaLabel, text: copy.etaUnknownText };
  if (overdue) return { kind: "overdue", label: copy.etaOverdueLabel, date: etaDate(estimateKey) };
  const today = kstDateKey(now);
  const shownKey = estimateKey < today ? today : estimateKey;
  const date = etaDate(shownKey);
  const caption = captionFor(input);
  const odds = oddsFor(input, shownKey);
  const last = latestEvent(events);
  const dday = calendarDaysBetween(today, shownKey);
  const holiday = holidayPeriodBetween(last === null ? today : kstDateKey(last.at), shownKey, config.calendar);
  if (holiday !== null) {
    // The server's estimate already skips the days off (10월 4일 요청), so the D-day stays next to the holiday badge.
    return { kind: "holidayAffected", label: copy.etaLabel, date, dday, badge: holiday.badge, holidayName: holiday.name, caption, ...odds };
  }
  if (dday === 0) return { kind: "today", label: copy.etaTodayLabel, date, caption, ...odds };
  return { kind: "date", label: dday === 1 ? copy.etaTomorrowLabel : copy.etaLabel, date, dday, caption, ...odds };
}

export function etaFor(input: EtaInput): EtaView {
  const { data, key, events, config } = input;
  const copy = config.resultCopy;
  switch (config.stateGuide[key].etaMode) {
    case "none":
      return { kind: "none" };
    case "pendingInfo":
      return { kind: "pendingInfo", label: copy.etaLabel, text: copy.etaPendingText };
    case "withheld":
      return { kind: "withheld", label: copy.etaLabel, text: copy.etaWithheldText };
    case "deliveredOn": {
      const delivered = latestEvent(events, (item) => item.event.statusCode === 7) ?? latestEvent(events);
      const deliveredKey = delivered === null ? isoToKey(data.estimatedDeliveryDate) : kstDateKey(delivered.at);
      return deliveredKey === null
        ? { kind: "unknown", label: copy.etaDeliveredLabel, text: copy.etaUnknownText }
        : { kind: "deliveredOn", label: copy.etaDeliveredLabel, date: etaDate(deliveredKey) };
    }
    case "estimate":
      return estimateEta(input);
  }
}

/**
 * The '통관 완료 예상일' card (10월 2일 요청): the normalizer's clearance estimate (the same date as the caption), its D-day,
 * and — from the arrival (입항, code 1) day — how many customs working days and days off lie up to it. Customs waiting
 * states only and never once overdue, so it never contradicts the status card.
 */
export function customsEstimateFor(input: EtaInput): CustomsEstimateView | undefined {
  const { data, key, overdue, now, events, config } = input;
  if (overdue || !CUSTOMS_ESTIMATE_KEYS.has(key)) return undefined;
  const estimate = isoToKey(data.estimatedCustomsClearanceDate);
  if (estimate === null) return undefined;
  const today = kstDateKey(now);
  const latest = isoToKey(data.estimatedCustomsClearanceLatest);
  const arrivalKey = isoToKey(data.customs.arrivalDate) ?? earliestArrivalEvent(events);
  let businessDays = 0;
  let offDays = 0;
  if (arrivalKey !== null) {
    for (let day = addCalendarDays(arrivalKey, 1); day <= (latest ?? estimate); day = addCalendarDays(day, 1)) {
      if (isBusinessDay(day, config.calendar, "customs")) businessDays += 1;
      else offDays += 1;
    }
  }
  const batch = data.customs.batch;
  return {
    date: etaDate(estimate),
    dday: Math.max(0, calendarDaysBetween(today, estimate)),
    latest: latest === null ? null : etaDate(latest),
    latestDday: latest === null ? null : Math.max(0, calendarDaysBetween(today, latest)),
    arrival: arrivalKey === null ? null : etaDate(arrivalKey),
    businessDays,
    offDays,
    batch:
      batch === undefined || batch.sampled === 0
        ? null
        : {
            percent: Math.round((batch.cleared / batch.sampled) * 100),
            todayPercent: Math.round((batch.clearedToday / batch.sampled) * 100),
            sampled: batch.sampled
          }
  };
}

/** Without the official 입항일 (customstrack answers): the earliest arrival-type event's day. */
function earliestArrivalEvent(events: readonly TimedEvent[]): KstDateKey | null {
  const first = events
    .filter((item) => item.source === "customs" && item.event.statusCode === 1)
    .reduce<TimedEvent | null>((earliest, item) => (earliest === null || item.at < earliest.at ? item : earliest), null);
  return first === null ? null : kstDateKey(first.at);
}
