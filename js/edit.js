// Fixing recorded times by hand. Works on a draft; nothing is saved until toOps().
// A draft is a sorted list of stretches: {key, iv, sid, start, end, open, breakMin}
//   iv = saved interval id or null; end = null means still running (open) or not known (!open)
import { endState, endOf, finOf, newId } from './model.js';
import { stamp, hm, dayOf, studyDay, addDays, fromWall } from './time.js';

let n = 0;
const key = () => 'k' + ++n;
const sort = d => d.sort((a, b) => a.start - b.start);

export function toDraft(v, t) {
  const l = v.ivs(t.id);
  if (l.length) return sort(l.map(iv => ({ key: key(), iv: iv.id, sid: iv.sessionId, start: iv.start, end: endOf(iv), open: endState(iv) === 'open', breakMin: iv.breakMin || 0 })));
  if (t.started == null) return [];
  return [{ key: key(), iv: null, plain: true, sid: newId('s'), start: t.started, end: finOf(t), open: false, breakMin: t.breakMin || 0 }];
}

/** Typed "HH:MM": keep the day that puts it closest to the time it replaces. */
export function retime(ms, text) {
  const m = /^(\d{1,2}):(\d\d)$/.exec(text || '');
  if (!m) return null;
  const [h0, m0] = hm(ms).split(':').map(Number), jump = +m[1] * 60 + +m[2] - h0 * 60 - m0;
  return at(addDays(dayOf(ms), jump > 720 ? -1 : jump < -720 ? 1 : 0), +m[1], +m[2]); // null if a clock change skips it
}
export function redate(ms, day) { const [h, m] = hm(ms).split(':').map(Number); return at(day, h, m); }
function at(day, h, m) { const [y, mo, d] = day.split('-').map(Number); return fromWall(y, mo, d, h, m)?.ms ?? null; }

export const length = (s, now) => { const e = s.end ?? (s.open ? now : null); return e == null ? null : Math.max(0, e - s.start - s.breakMin * 60e3); };
export const total = (d, now) => d.reduce((a, s) => a + (length(s, now) || 0), 0);

/** Take [from, to] out of the recorded work. */
export function addBreak(d, from, to, now) {
  if (to <= from) throw new Error('The break has to end after it starts.');
  const out = cut(d, from, to, now);
  if (!out) throw new Error('No recorded work falls inside that break.');
  return out;
}
function cut(d, from, to, now) {
  const out = []; let hit = false;
  for (const s of d) {
    const e = s.end ?? (s.open ? now : null);
    if (e == null || to <= s.start || from >= e) { out.push(s); continue; }
    hit = true;
    const left = from > s.start, right = to < e || (s.open && to <= now);
    const onRight = right && (!left || e - to > from - s.start); // breaks already noted stay with the longer part
    if (left) out.push({ ...s, end: from, open: false, breakMin: onRight ? 0 : s.breakMin });
    if (right) out.push({ ...s, key: left ? key() : s.key, iv: left ? null : s.iv, plain: left ? false : s.plain, start: to, breakMin: onRight ? s.breakMin : 0 });
  }
  return hit ? sort(out) : null;
}
/** Work stopped at this time: anything recorded after it goes. */
export function stopAt(d, ms) {
  if (!d.length || ms <= d[0].start) throw new Error('That is before this task was started.');
  const out = d.filter(s => s.start < ms).map(s => ({ ...s }));
  const last = out.at(-1);
  if (last.end == null || last.end > ms || out.length === d.length) { last.end = ms; last.open = false; }
  return out;
}
export function change(d, k, start, end) {
  return sort(d.map(s => s.key === k ? { ...s, start, end, open: end == null && s.open } : s));
}
export const remove = (d, k) => d.filter(s => s.key !== k);
/** Remove the break after stretch k by joining it to the next one. */
export function join(d, k) {
  const i = d.findIndex(s => s.key === k), a = d[i], b = d[i + 1];
  return [...d.slice(0, i), { ...a, end: b.end, open: b.open, breakMin: a.breakMin + b.breakMin }, ...d.slice(i + 2)];
}
/** end null = still working on it now */
export function add(d, start, end) {
  const near = d.find(s => studyDay(s.start) === studyDay(start));
  return sort([...d, { key: key(), iv: null, sid: near ? near.sid : newId('s'), start, end, open: end == null, breakMin: 0 }]);
}

export function check(d, now) {
  for (const [i, s] of d.entries()) {
    const e = s.end ?? (s.open ? now : null);
    if (s.start > now + 60e3 || (s.end != null && s.end > now + 60e3)) return `${stamp(s.start > now ? s.start : s.end)} is in the future.`;
    if (e != null && e < s.start) return `The work from ${hm(s.start)} ends before it starts.`;
    if (e != null && s.breakMin * 60e3 > e - s.start) return `The breaks in the work from ${hm(s.start)} are longer than the work itself.`;
    const b = d[i + 1];
    if (b && s.open) return `You already have work recorded from ${stamp(b.start)}, which is after that start time.`;
    if (b && e != null && b.start < e) return `${stamp(b.start)} falls inside the work from ${hm(s.start)} to ${hm(e)}.`;
  }
  return null;
}

const say = s => `${stamp(s.start)} to ${s.end != null ? (dayOf(s.end) === dayOf(s.start) ? hm(s.end) : stamp(s.end)) : s.open ? 'now (running)' : 'not known'}${s.breakMin ? `, minus ${s.breakMin} min of breaks` : ''}`;
const differ = (a, b) => a.start !== b.start || a.end !== b.end || a.open !== b.open || a.breakMin !== b.breakMin;
/** What saving would change, in words: {replaced: [[before, after|null]], added: [text]} */
export function diff(v, t, d) {
  const old = toDraft(v, t), replaced = [], added = [];
  const twin = o => d.find(s => o.iv ? s.iv === o.iv : s.plain);
  for (const o of old) { const s = twin(o); if (!s) replaced.push([say(o), null]); else if (differ(o, s)) replaced.push([say(o), say(s)]); }
  for (const s of d) if (!s.iv && !s.plain) added.push(say(s));
  return { replaced, added };
}
export function toOps(v, t, d, now, dev) {
  const { replaced, added } = diff(v, t, d);
  if (!replaced.length && !added.length) return [];
  const old = v.ivs(t.id), ops = [], last = d.at(-1);
  const endPart = s => s.end != null ? { ends: { hand: s.end }, unknownEnd: false } : { ends: {}, unknownEnd: !s.open };
  for (const iv of old) if (!d.some(s => s.iv === iv.id)) ops.push({ t: 'del', c: 'intervals', id: iv.id });
  for (const s of d) {
    const iv = s.iv && old.find(x => x.id === s.iv);
    if (!iv) { ops.push({ t: 'set', c: 'intervals', id: newId('i'), v: { taskId: t.id, sessionId: s.sid, start: s.start, ...endPart(s), breakMin: s.breakMin, dev } }); continue; }
    const p = {};
    if (s.start !== iv.start) p.start = s.start;
    if (s.end !== endOf(iv) || s.open !== (endState(iv) === 'open')) Object.assign(p, endPart(s));
    if (s.breakMin !== (iv.breakMin || 0)) p.breakMin = s.breakMin;
    if (Object.keys(p).length) ops.push({ t: 'patch', c: 'intervals', id: iv.id, v: p });
  }
  const patch = { started: null, leaveEmpty: false, updatedAt: now }; // the stretches now hold the start
  const fin = finOf(t), end = last && last.end;
  if (!d.length) patch.fins = {};
  else if (last.open) { if (t.done) patch.done = false; }
  else if (end != null && (t.done || fin != null) && end !== fin) patch.fins = { hand: end };
  ops.push({ t: 'patch', c: 'tasks', id: t.id, v: patch });
  return ops;
}
