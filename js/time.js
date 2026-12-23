// All wall-clock reading and writing is Africa/Cairo, whatever the device is set to.
export const TZ = 'Africa/Cairo';
const F = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});
const p2 = n => String(n).padStart(2, '0');

function parts(ms) {
  const o = {};
  for (const p of F.formatToParts(ms)) if (p.type !== 'literal') o[p.type] = +p.value;
  return o;
}
function wallUTC(ms) {
  const p = parts(ms);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/** Cairo wall time -> {ms, ambiguous}, or null when that time does not exist. */
export function fromWall(y, m, d, h = 0, mi = 0, s = 0) {
  const w = Date.UTC(y, m - 1, d, h, mi, s);
  const c = new Date(w);
  if (c.getUTCFullYear() !== y || c.getUTCMonth() !== m - 1 || c.getUTCDate() !== d ||
      c.getUTCHours() !== h || c.getUTCMinutes() !== mi) return null;
  const offs = new Set([w - 864e5, w + 864e5].map(t => wallUTC(t) - t));
  const hits = [...offs].map(o => w - o).filter(t => wallUTC(t) === w).sort((a, b) => a - b);
  return hits.length ? { ms: hits[0], ambiguous: hits.length > 1 } : null;
}

export function dayOf(ms) { const p = parts(ms); return `${p.year}-${p2(p.month)}-${p2(p.day)}`; }
/** A study day runs from 6 am to 6 am, so late-night work belongs to the evening before. */
export const DAY_START = 6;
export function studyDay(ms) { const p = parts(ms), d = `${p.year}-${p2(p.month)}-${p2(p.day)}`; return p.hour < DAY_START ? addDays(d, -1) : d; }
export function hm(ms) { const p = parts(ms); return `${p2(p.hour)}:${p2(p.minute)}`; }
export function stamp(ms) { return ms == null ? '' : `${dayOf(ms)} ${hm(ms)}`; }
/** "2026-12-23 14:05" or "2026-12-23T14:05" -> {ms, ambiguous} | null */
export function parseStamp(str) {
  const m = /^(\d{4})-(\d\d)-(\d\d)[T ]+(\d{1,2}):(\d\d)(?::(\d\d)(?:\.\d+)?)?$/.exec(String(str).trim());
  return m ? fromWall(+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] || 0)) : null;
}
export function validDay(s) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s || '');
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], m[2] - 1, +m[3]));
  return d.getUTCMonth() === m[2] - 1 && d.getUTCDate() === +m[3];
}
export function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export function daysBetween(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 864e5); }

const DN = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
export function dayName(day, today) {
  if (!day) return 'No date';
  const n = today ? daysBetween(today, day) : null;
  const base = DN.format(Date.parse(day));
  if (n === 0) return `Today, ${base}`;
  if (n === 1) return `Tomorrow, ${base}`;
  if (n === -1) return `Yesterday, ${base}`;
  return day.slice(0, 4) !== (today || day).slice(0, 4) ? `${base} ${day.slice(0, 4)}` : base;
}
/** 5025000 -> "1:23:45" */
export function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 3600)}:${p2(Math.floor(s / 60) % 60)}:${p2(s % 60)}`;
}
/** 5025000 -> "1 h 24 m" */
export function dur(ms) {
  if (ms == null) return '';
  const neg = ms < 0, t = Math.round(Math.abs(ms) / 60000), h = Math.floor(t / 60), m = t % 60;
  return (neg && t ? '−' : '') + (h ? `${h} h${m ? ` ${m} m` : ''}` : `${m} m`);
}
