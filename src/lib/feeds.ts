/* ------------------------------------------------------------------ *
 * ICS subscriptions.
 *
 * Read-only mirrors of somebody else's calendar. This is deliberately the
 * cheapest possible version of "my real life is on the dial": one URL, one
 * fetch, no account, no token, no write path — and therefore no conflict
 * resolution, which is the part that turns a calendar into a sync product.
 *
 * The fetch goes through the Worker at `/api/feed` because no calendar host
 * sends CORS headers. The direct attempt afterwards is not a fallback so much
 * as a courtesy to `astro dev`, which serves the assets without the Worker.
 * ------------------------------------------------------------------ */

import { fromIcs } from "./ics";
import { store } from "./store";
import { recurrenceOf, type CalEvent, type Calendar } from "./events";

/** Feeds older than this are pulled again at the next opportunity. */
export const STALE_AFTER_MS = 30 * 60_000;

/**
 * How often the shell asks whether anything has gone stale. Cheaper than it
 * looks: `refreshStaleFeeds` filters on `fetchedAt` and a check with nothing
 * due costs one array scan, so this only has to be finer than `STALE_AFTER_MS`
 * rather than equal to it — which is what stops a tab that was hidden over the
 * boundary waiting most of another half hour for the tick it slept through.
 */
export const FEED_CHECK_MS = 5 * 60_000;

const TIMEOUT_MS = 15_000;

/** Past this, a refusal is not a sentence anybody wrote for a reader. */
const REASON_MAX = 120;

/** How much of the body to look at before deciding it is not a calendar. RFC
 *  5545 puts `BEGIN:VCALENDAR` on the first line; the slack is for a BOM, a
 *  blank line or a proxy's own preamble. */
const SNIFF_BYTES = 1024;

function looksLikeCalendar(body: string): boolean {
  return body.slice(0, SNIFF_BYTES).toUpperCase().includes("BEGIN:VCALENDAR");
}

/**
 * What a 200 that is not a calendar is: a sign-in page, a share link that
 * renders HTML, or a host's own error document. The subscription row prints
 * this, so it has to read as a sentence — it used to print the body, which is
 * how `<!DOCTYPE HTML>` ended up in red under a calendar's name.
 */
export function notCalendarReason(body: string): string {
  return body.trimStart().startsWith("<")
    ? "That address returned a web page, not a calendar"
    : "That address did not return a calendar";
}

/**
 * The proxy's refusal, as something worth printing. `/api/feed` answers 4xx
 * with one plain line and that line is the best explanation anybody has. An
 * answer in markup is nobody's explanation: either a host's error page or, in
 * `astro dev`, the 404 standing in for a route the dev server does not have.
 * Empty means "no reason here", and the caller goes on to the direct attempt.
 */
export function feedReason(body: string, status: number): string {
  const text = body.trim();
  if (text.startsWith("<")) return "";
  if (!text || text.length > REASON_MAX) return `Feed returned ${status}`;
  return text;
}

async function fetchText(url: string): Promise<string> {
  const viaProxy = `/api/feed?url=${encodeURIComponent(url)}`;
  /** The best thing either route said, kept for the throw at the end. */
  let reason = "";
  for (const target of [viaProxy, url]) {
    let response: Response;
    try {
      response = await fetch(target, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      continue; // Network error or CORS refusal — try the other route.
    }
    if (response.ok) {
      const body = await response.text();
      if (looksLikeCalendar(body)) return body;
      // The other route may still answer with the real thing: a dev server
      // with no `/api/feed` serves its own HTML page at 200 as readily as a
      // host serves a sign-in form.
      reason = notCalendarReason(body);
      continue;
    }
    // The proxy answers 4xx with a reason worth surfacing; a bad upstream URL
    // is not going to fetch any better without it.
    if (target === viaProxy && response.status >= 400 && response.status < 500) {
      const said = feedReason(await response.text(), response.status);
      if (said) throw new Error(said);
    }
  }
  throw new Error(reason || "Could not reach the feed");
}

/**
 * Pull one feed and replace its cached events. Errors are recorded on the
 * calendar rather than thrown: a subscription that 404s must not take the
 * dial down with it, and the settings panel is where the user can see it.
 */
export async function refreshFeed(calendar: Calendar): Promise<void> {
  if (!calendar.feed) return;
  try {
    const text = await fetchText(calendar.feed.url);
    const { name, events } = fromIcs(text);
    const cached: CalEvent[] = events.map((e) => {
      // An override VEVENT shares its parent's uid — that is what makes it
      // an override — so the parent's id alone would collide between the
      // two; the RECURRENCE-ID joins the key to keep both stable and apart.
      const isOverride = e.recurrenceId !== "";
      // `fromIcs` guarantees a uid, deriving a stable one when the feed
      // omitted it — see `derivedUid` there.
      const parentId = `${calendar.id}:${e.uid}`;
      return {
        id: isOverride ? `${parentId}:${e.recurrenceId}` : parentId,
        title: e.title,
        calendarId: calendar.id,
        start: e.start,
        end: e.end,
        allDay: e.allDay,
        // `fromIcs`'s DTSTART reader is `tzid`'s one writer; this mirror
        // just carries what it read across, same as every other field here.
        tzid: e.tzid,
        location: e.location,
        url: e.url,
        notes: e.notes,
        ...recurrenceOf(e),
        seriesId: isOverride ? parentId : "",
        seriesKey: isOverride ? e.recurrenceId : "",
        color: "",
        icon: "",
        // The whole of the `TRANSP` fix, seen from the side it matters on: a
        // subscription is where an event marked free somewhere else arrives,
        // and until this line it arrived booking the hour.
        free: e.free,
        // A subscribed event keeps the travel its publisher declared, and it
        // books the run-up here for the same reason `free` is mirrored: the
        // day's arithmetic must agree with the calendar it came from.
        travel: e.travel,
        // A subscription's own alarm, mirrored like everything else here: a
        // shared calendar that asks for an hour's warning gets one, and one
        // that asks for nothing falls back to the setting rather than to
        // silence.
        remindLead: e.remindLead,
        // A shared calendar names its guests too, and a subscription is the
        // one place they arrive without anybody importing a file. Read-only
        // like everything else here — which this feature already is on every
        // path, since there is nothing to answer with.
        organizer: e.organizer,
        attendees: e.attendees,
        attendeeCount: e.attendeeCount,
        // A mirrored event is never merged and never stamped: `merge.ts`'s
        // rule 6 says a feed is a read model each machine pulls for itself, so
        // the `0` these keep through `hydrateEvents` costs nothing and is the
        // honest answer — nobody wrote this record here.
        updatedAt: 0,
      };
    });
    store.setFeedEvents(calendar.id, cached, name);
  } catch (error) {
    store.setFeedError(calendar.id, error instanceof Error ? error.message : "Refresh failed");
  }
}

/** Every feed that has not been pulled inside `maxAge`, in parallel. */
export async function refreshStaleFeeds(
  calendars: Calendar[],
  maxAge = STALE_AFTER_MS,
): Promise<void> {
  const due = calendars.filter((c) => c.feed && Date.now() - c.feed.fetchedAt > maxAge);
  await Promise.all(due.map(refreshFeed));
}
