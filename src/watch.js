// -----------------------------------------------------------------------------
// What a watched stop area sees: its departures in a Planera Resa answer
// (its line filter; the platforms are filtered by Planera Resa itself), the
// minutes to wait counted against the time of the answer, the situations in
// effect, and the texts of the device. Pure functions, no clock read.
// -----------------------------------------------------------------------------

import {
  HORIZON,
  LEAVING_GRACE,
  MINUTE,
  SITUATION_TEXT_MAX,
  SUMMARY_MAX,
  WINDOW_MINUTES,
} from './constants.js';
import { lineKey } from './config.js';
import { formatClock, t } from './i18n.js';

function place(at, time) {
  const ahead = time - at;
  if (ahead < -LEAVING_GRACE || ahead > HORIZON) return null;
  return Math.max(0, Math.floor(ahead / MINUTE));
}

const byTime = (a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Whether a departure or a situation is on a line of the filter (empty: every line). */
const onLines = (lines, names) =>
  lines.length === 0 || names.some((name) => lines.includes(lineKey(name)));

/**
 * The departures of a stop in a Planera Resa answer read at `at` (the `Date`
 * of the answer): `{ departures, name, cancelled }`. A cancelled departure is
 * left out (nobody boards it) and counted apart.
 */
export function stopDepartures(stop, read, at) {
  const departures = [];
  let name = null;
  let cancelled = 0;
  for (const d of read.departures) {
    name = name ?? (d.stopName || null);
    if (!onLines(stop.lines, [d.label, d.designation])) continue;
    const minutes = place(at, d.time);
    if (minutes === null) continue;
    if (d.cancelled) {
      cancelled += 1;
      continue;
    }
    departures.push({
      id: d.id,
      at: d.time,
      minutes,
      due: minutes === 0,
      label: d.label,
      headsign: d.headsign,
      platform: d.platform,
      // Late by a minute or more on the real-time estimate; no estimate: planned time.
      late: d.estimated !== null ? Math.floor((d.estimated - d.planned) / MINUTE) : null,
      scheduled: d.estimated === null,
      partCancelled: d.partCancelled,
    });
  }
  departures.sort(byTime);
  return { departures, name, cancelled };
}

/**
 * The situations of a stop in effect at `at` (started, not ended), on its
 * lines when it has a filter (a situation naming no line concerns the stop).
 */
export function inEffect(stop, situations, at) {
  return situations.filter(
    (s) =>
      s.start <= at &&
      (s.end === null || s.end > at) &&
      (s.lines.length === 0 || onLines(stop.lines, s.lines)),
  );
}

/** The departures counted on the counter: within the next 30 minutes. */
export const countWithin = (departures) =>
  departures.filter((d) => d.minutes < WINDOW_MINUTES).length;

const bound = (text, max) => {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
};

const groupLabel = (d) => (d.headsign ? `${d.label} → ${d.headsign}` : d.label);

/**
 * The summary text: the read time (so that a summary left behind by a
 * failed read shows its age), then the departures by line and destination:
 * `"08:14 · 6 → Kortedala 3, 9 min · 11 → Saltholmen 12 min"`.
 */
export function summary(departures, at, language) {
  const head = formatClock(at);
  if (departures.length === 0) return `${head} · ${t(language, 'noDeparture')}`;
  const shown = departures.filter((d) => d.minutes < WINDOW_MINUTES);
  if (shown.length === 0) {
    const first = departures[0];
    return bound(
      `${head} · ${t(language, 'nextIn', { label: groupLabel(first), minutes: first.minutes })}`,
      SUMMARY_MAX,
    );
  }
  const groups = new Map();
  for (const d of shown) {
    const key = `${d.label}\u0000${d.headsign}`;
    if (!groups.has(key)) groups.set(key, { label: groupLabel(d), minutes: [] });
    const group = groups.get(key);
    if (group.minutes.length < 3) group.minutes.push(d.minutes);
  }
  const parts = [...groups.values()].map((g) => `${g.label} ${g.minutes.join(', ')} min`);
  return bound(`${head} · ${parts.join(' · ')}`, SUMMARY_MAX);
}

/**
 * The text of the next or the following departure, with its clock time (so
 * that a text left behind by a failed read still tells the truth):
 * `"6 → Kortedala in 4 min (08:18, platform C, 2 min late)"`. Without that
 * departure: `"No following departure (read 08:14)"`, never a number.
 */
export function departureText(d, at, language, which = 'next') {
  if (!d) {
    return t(language, which === 'next' ? 'noNext' : 'noSecond', { clock: formatClock(at) });
  }
  const label = groupLabel(d);
  const notes = [formatClock(d.at)];
  if (d.platform) notes.push(t(language, 'platform', { platform: d.platform }));
  if (d.late !== null && d.late >= 1) notes.push(t(language, 'late', { minutes: d.late }));
  if (d.scheduled) notes.push(t(language, 'scheduled'));
  if (d.partCancelled) notes.push(t(language, 'partCancelled'));
  const clock = notes.join(', ');
  return bound(
    d.due
      ? t(language, 'due', { label, clock })
      : t(language, 'departsIn', { label, minutes: d.minutes, clock }),
    SUMMARY_MAX,
  );
}

const RANK = { severe: 3, normal: 2, unknown: 1, slight: 0 };

/** The situations sorted: the most severe first, then the latest start, then the number. */
export function sortSituations(situations) {
  return [...situations].sort(
    (a, b) =>
      RANK[b.severity] - RANK[a.severity] ||
      b.start - a.start ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** The situation text of the device: the first situation, and how many more. */
export function situationText(situations, language) {
  if (situations.length === 0) return t(language, 'noSituation');
  const [top] = sortSituations(situations);
  const more =
    situations.length > 1
      ? ` (${t(language, 'moreSituations', { count: situations.length - 1 })})`
      : '';
  return bound(`${top.title}${more}`, SITUATION_TEXT_MAX);
}
