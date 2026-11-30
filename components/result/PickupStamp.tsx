import type { LastEventView } from "@/lib/tracking/types";

/** '11월 30일 (월) 10:58 · 서울동역삼에서 인수': the time part of the last-event line plus the pickup place. */
function whenAndWhere(lastEvent: LastEventView): string {
  const when = lastEvent.text.split(" · ")[0] ?? lastEvent.text;
  return lastEvent.place === null ? when : `${when} · ${lastEvent.place}에서 인수`;
}

/**
 * '집하 완료' stamp (11월 30일 요청): once the carrier's driver has the parcel, say so with a picture and the pickup
 * time and place, so nobody reads the result as still waiting for customs.
 */
export function PickupStamp({ carrier, lastEvent }: { readonly carrier: string; readonly lastEvent: LastEventView }): React.JSX.Element {
  return (
    <div
      data-pickup-stamp="true"
      className="flex items-center gap-3 rounded-tt-card border-2 border-dashed border-tt-done-ink bg-tt-surface px-3 py-2 text-tt-ink"
    >
      {/* A parcel with a check badge (public/art/pickup.svg): an image file, so it costs the result bundle nothing. */}
      {/* eslint-disable-next-line @next/next/no-img-element -- a 0.6 KB SVG needs no image optimizer */}
      <img src="/art/pickup.svg" alt="" width={56} height={56} className="shrink-0" />
      <p className="m-0 flex flex-col gap-0.5 [word-break:keep-all]">
        <span className="text-tt-md font-bold text-tt-done-ink">집하 완료 · {carrier}</span>
        <span className="text-tt-sm">{whenAndWhere(lastEvent)}</span>
      </p>
    </div>
  );
}
