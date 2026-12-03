// -----------------------------------------------------------------------------
// Times of the Västtrafik APIs: RFC 3339 with an offset or `Z`
// ("2026-12-03T08:14:00+01:00", "2018-01-03T10:31:42.108+01:00", up to 7
// decimals from .NET). A time without an offset is refused: the APIs always
// send one, a different format is a change to look at, not a guess. Pure
// functions, no clock read.
// -----------------------------------------------------------------------------

const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?([Zz]|[+-](\d{2}):(\d{2}))$/;

/** An RFC 3339 time in UTC ms, or `null` when it cannot be read. */
export function readTime(value) {
  if (typeof value !== 'string') return null;
  const m = RFC3339.exec(value.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1, 6).map(Number);
  const s = m[6] === undefined ? 0 : Number(m[6]);
  const ms = m[7] === undefined ? 0 : Math.floor(Number(`0.${m[7]}`) * 1000);
  if (y < 2000 || y > 2200 || mo < 1 || mo > 12 || h > 23 || mi > 59 || s > 59) return null;
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return null;
  let offset = 0;
  if (m[8] !== 'Z' && m[8] !== 'z') {
    const oh = Number(m[9]);
    const om = Number(m[10]);
    if (oh > 14 || om > 59) return null;
    offset = (m[8].startsWith('-') ? -1 : 1) * (oh * 60 + om) * 60 * 1000;
  }
  return Date.UTC(y, mo - 1, d, h, mi, s, ms) - offset;
}
