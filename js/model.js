// Pure rules: no storage and no screen code. Every change is a list of ops:
//   {t:'set',c,id,v}  {t:'patch',c,id,v}  {t:'del',c,id}     (patch keys may be 'a.b')
import { studyDay, addDays, daysBetween } from './time.js';

export const DATA = ['tasks', 'intervals', 'problems', 'settings'];
export const COLLS = [...DATA, 'backups', 'chunks'];
const H = 3600e3;
/** A pause longer than this that also crosses 6 am begins a new session. */
export const NEW_SESSION_GAP = 3 * H;
/** A start/finish pair with no sessions and a longer span than this is not counted; the app asks. */
export const MAX_PLAIN_SPAN = 12 * H;
export const BREAK_AFTER = 4 * H;

export const emptyDb = () => Object.fromEntries(COLLS.map(c => [c, new Map()]));
export const newId = p => p + Array.from(crypto.getRandomValues(new Uint8Array(8)), b => (b % 36).toString(36)).join('') + Date.now().toString(36).slice(-4);

export function applyTo(db, op) {
  const m = db[op.c];
  if (op.t === 'del') m.delete(op.id);
  else if (op.t === 'set') m.set(op.id, { ...structuredClone(op.v), id: op.id });
  else {
    if (!m.has(op.id)) return;
    const d = structuredClone(m.get(op.id));
    for (const [k, v] of Object.entries(op.v)) {
      const i = k.indexOf('.');
      if (i < 0) d[k] = structuredClone(v);
      else { const a = k.slice(0, i); d[a] = { ...(d[a] || {}), [k.slice(i + 1)]: v }; }
    }
    m.set(op.id, d);
  }
}
export function cloneDb(db) { return Object.fromEntries(COLLS.map(c => [c, new Map(db[c])])); }

// A finish or pause is stored per device, so two offline devices never overwrite each other.
const vals = m => [...new Set(Object.values(m || {}).filter(x => x != null))];
export function endState(iv) {
  const e = vals(iv.ends);
  return e.length > 1 ? 'conflict' : e.length === 1 ? 'closed' : iv.unknownEnd ? 'unknown' : 'open';
}
export const endOf = iv => { const e = vals(iv.ends); return e.length === 1 ? e[0] : null; };
/** Worked ms inside one stretch, or null when its end is not known. */
export function ivMs(iv, at) {
  const st = endState(iv);
  const e = st === 'closed' ? endOf(iv) : st === 'open' ? at : null;
  return e == null ? null : Math.max(0, e - iv.start - (iv.breakMin || 0) * 60e3);
}
export const finOf = r => { const e = vals(r.fins); return e.length === 1 ? e[0] : null; };
export const finConflict = r => vals(r.fins).length > 1;
export const deviceName = key => key.startsWith('phone') ? 'Phone' : key.startsWith('laptop') ? 'Laptop' : 'Entered by hand';

export function view(db, now = Date.now()) {
  const byTask = new Map();
  for (const iv of db.intervals.values()) {
    if (!byTask.has(iv.taskId)) byTask.set(iv.taskId, []);
    byTask.get(iv.taskId).push(iv);
  }
  for (const l of byTask.values()) l.sort((a, b) => a.start - b.start);
  const tasks = [...db.tasks.values()].sort((a, b) =>
    (a.date || '9999').localeCompare(b.date || '9999') || (a.order ?? 1e9) - (b.order ?? 1e9) || a.id.localeCompare(b.id));
  const ivs = id => byTask.get(id) || [];
  const open = [...db.intervals.values()].filter(i => endState(i) === 'open').sort((a, b) => a.start - b.start);

  const v = {
    db, now, tasks, ivs, open,
    today: studyDay(now),
    problems: [...db.problems.values()].sort((a, b) =>
      (b.date || '').localeCompare(a.date || '') || (b.started ?? 0) - (a.started ?? 0) || b.id.localeCompare(a.id)),
    running: open.length ? open[open.length - 1] : null,
    settings: db.settings.get('main') || {},
    startedOf(t) {
      const l = [t.started, ivs(t.id)[0]?.start].filter(x => x != null);
      return l.length ? Math.min(...l) : null;
    },
    sessions(id) {
      const g = new Map();
      for (const iv of ivs(id)) { if (!g.has(iv.sessionId)) g.set(iv.sessionId, []); g.get(iv.sessionId).push(iv); }
      return [...g].map(([sid, list]) => ({ sid, list, day: studyDay(list[0].start) }));
    },
    /** {ms, incomplete}: working time so far; ms is null when nothing usable is recorded */
    work(t, at = now) {
      const l = ivs(t.id);
      if (!l.length) {
        const s = t.started, f = finOf(t);
        if (s == null && f == null) return { ms: null, incomplete: false };
        if (s == null || f == null || f < s || f - s > MAX_PLAIN_SPAN) return { ms: null, incomplete: true };
        return { ms: Math.max(0, f - s - (t.breakMin || 0) * 60e3), incomplete: false };
      }
      let ms = 0, incomplete = false;
      for (const iv of l) {
        const m = ivMs(iv, at);
        if (m == null) incomplete = true; else ms += m;
      }
      return { ms, incomplete };
    },
    /** Study day -> {ms, courses: Map(course -> ms)}. A session belongs to the day it started. */
    days(at = now) {
      const days = new Map();
      const put = (day, c, ms) => {
        if (!ms) return;
        if (!days.has(day)) days.set(day, { ms: 0, courses: new Map() });
        const d = days.get(day); d.ms += ms; d.courses.set(c, (d.courses.get(c) || 0) + ms);
      };
      for (const t of tasks) {
        const c = t.course || '(no course)';
        if (!ivs(t.id).length) { const w = v.work(t); if (w.ms) put(studyDay(t.started), c, w.ms); continue; }
        for (const s of v.sessions(t.id)) for (const iv of s.list) put(s.day, c, ivMs(iv, at) || 0);
      }
      return days;
    },
    workedOn(day, at = now) { return v.days(at).get(day)?.ms || 0; },
    /** Break minutes entered as a plain number, on the task or on its stretches. */
    plainBreak(t) { const l = ivs(t.id); return l.length ? l.reduce((a, i) => a + (i.breakMin || 0), 0) || null : t.breakMin ?? null; },
    openProblem(taskId) {
      return v.problems.find(p => p.taskId === taskId && p.timed && p.started != null && !p.unknownFin && !vals(p.fins).length) || null;
    },
    /** Break ms of a problem. Timed problems use the task's pauses; null means not known. */
    breakOf(p, at = now) {
      if (p.breakMin != null) return p.breakMin * 60e3;
      if (!p.timed || p.started == null) return null;
      const f = finOf(p) ?? (vals(p.fins).length || p.unknownFin ? null : at);
      if (f == null) return null;
      const l = ivs(p.taskId);
      if (!l.length) return null;
      let worked = 0;
      for (const iv of l) {
        const st = endState(iv);
        const e = st === 'closed' ? endOf(iv) : st === 'open' ? at : null;
        if (e == null) { if (iv.start < f && iv.start >= p.started) return null; continue; }
        worked += Math.max(0, Math.min(e, f) - Math.max(iv.start, p.started));
      }
      return Math.max(0, f - p.started - worked);
    },
    problemWork(p, at = now) {
      const f = finOf(p) ?? (v.isOpen(p) ? at : null), b = v.breakOf(p, at);
      return p.started == null || f == null || b == null || f < p.started ? null : Math.max(0, f - p.started - b);
    },
    isOpen: p => !!p.timed && p.started != null && !p.unknownFin && !vals(p.fins).length,
    /** The running task, or else the unfinished one worked on most recently. */
    current() {
      if (v.running && db.tasks.has(v.running.taskId)) return db.tasks.get(v.running.taskId);
      let best = null, bt = 0;
      for (const t of tasks) if (!t.done && ivs(t.id).length) {
        const last = ivs(t.id).at(-1), e = endOf(last) ?? last.start;
        if (e > bt && now - e < 24 * H) { bt = e; best = t; }
      }
      return best;
    },
    courses() { return uniq([...tasks, ...db.problems.values()].map(x => x.course)); },
    sources(course) { return uniq([...db.problems.values()].filter(p => !course || p.course === course).map(p => p.source)); },
  };
  return v;
}
const uniq = l => [...new Set(l.filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

/** Reuse the spelling already in the data; otherwise keep what was typed. */
export function courseName(v, typed) {
  const s = (typed || '').trim();
  return v.courses().find(c => c.toLowerCase() === s.toLowerCase()) || s;
}

// ---------- timer ----------
export function lastEnd(v, taskId) {
  const last = v.ivs(taskId).at(-1);
  return last ? endOf(last) : null;
}
function sessionFor(v, t, now) {
  const s = v.sessions(t.id).at(-1);
  if (!s) return newId('s');
  const e = lastEnd(v, t.id), f = finOf(t);
  if (e == null || (f != null && f >= e)) return newId('s');
  return s.day === studyDay(now) || now - e <= NEW_SESSION_GAP ? s.sid : newId('s');
}
export function pauseOps(v, now, dev) {
  return v.open.map(iv => ({ t: 'patch', c: 'intervals', id: iv.id, v: { ['ends.' + dev]: Math.max(now, iv.start) } }));
}
/** A recorded start with no finish and no sessions: the app asks whether to count from it. */
export const looseStart = (v, t) => t.started != null && !v.ivs(t.id).length && !vals(t.fins).length && t.started < v.now ? t.started : null;
export function startOps(v, t, now, dev, from = now) {
  const mine = v.open.find(i => i.taskId === t.id);
  if (mine && v.open.length === 1) return [];
  const ops = pauseOps(v, now, dev);
  // Keep time that was entered as a plain start/finish pair before the first timed session.
  const plain = !v.ivs(t.id).length && v.work(t).ms;
  if (plain) ops.push({ t: 'set', c: 'intervals', id: newId('i'), v: { taskId: t.id, sessionId: newId('s'), start: t.started, ends: { hand: finOf(t) }, breakMin: t.breakMin || 0 } });
  ops.push({ t: 'set', c: 'intervals', id: newId('i'), v: { taskId: t.id, sessionId: sessionFor(v, t, now), start: from, ends: {}, dev } });
  if (t.done) ops.push({ t: 'patch', c: 'tasks', id: t.id, v: { done: false, updatedAt: now } });
  return ops;
}
/** When work on this task stopped: now if running, the last pause if paused, null if not known. */
export function stopTime(v, taskId, now) {
  if (v.open.some(i => i.taskId === taskId)) return now;
  return lastEnd(v, taskId);
}
export function doneOps(v, t, now, dev, { keepFinish = false } = {}) {
  const ops = [], at = stopTime(v, t.id, now);
  if (at === now) ops.push(...pauseOps(v, now, dev));
  const p = v.openProblem(t.id);
  if (p && at != null) ops.push(...finishProblemOps(p, Math.max(at, p.started), dev, now));
  const patch = { done: true, updatedAt: now };
  if (at != null && !keepFinish) {
    if (Object.keys(t.fins || {}).length) patch.fins = { [dev]: at }; else patch['fins.' + dev] = at;
  }
  ops.push({ t: 'patch', c: 'tasks', id: t.id, v: patch });
  return ops;
}

// ---------- problems ----------
export function finishProblemOps(p, at, dev, now) {
  return [{ t: 'patch', c: 'problems', id: p.id, v: { ['fins.' + dev]: at, updatedAt: now } }];
}
export function nextNumber(n) { return /^\d+$/.test(String(n ?? '').trim()) ? String(+n + 1) : ''; }
/** Finish the open problem (if any) and start another at the same moment. */
export function nextProblemOps(v, t, info, now, dev) {
  const ops = [], cur = v.openProblem(t.id);
  if (cur) { const at = stopTime(v, t.id, now); if (at != null) ops.push(...finishProblemOps(cur, Math.max(at, cur.started), dev, now)); }
  ops.push(...startOps(v, t, now, dev));
  const run = v.open.find(i => i.taskId === t.id);
  const sid = run ? run.sessionId : ops.findLast(o => o.c === 'intervals' && o.t === 'set')?.v.sessionId;
  const s = v.sessions(t.id).find(x => x.sid === sid);
  const id = newId('p');
  ops.push({ t: 'set', c: 'problems', id, v: {
    date: s ? s.day : studyDay(now), course: t.course, source: info.source || '', number: info.number || '',
    taskId: t.id, started: now, fins: {}, breakMin: null, where: '', timed: true, updatedAt: now } });
  return { ops, id };
}
export function deleteTaskOps(v, id) {
  const ops = v.ivs(id).map(i => ({ t: 'del', c: 'intervals', id: i.id }));
  for (const p of v.problems) if (p.taskId === id) {
    const b = v.breakOf(p), patch = { taskId: null, updatedAt: v.now };
    if (p.breakMin == null && b != null && !v.isOpen(p)) patch.breakMin = Math.round(b / 6e3) / 10;
    if (v.isOpen(p)) patch.unknownFin = true;
    ops.push({ t: 'patch', c: 'problems', id: p.id, v: patch });
  }
  ops.push({ t: 'del', c: 'tasks', id });
  return ops;
}

// ---------- things only the user can answer ----------
export function issues(v) {
  const out = [], T = id => v.db.tasks.get(id);
  if (v.open.length > 1) out.push({ kind: 'twoOpen', ivs: v.open });
  const spans = [];
  for (const iv of v.db.intervals.values()) {
    if (!T(iv.taskId)) continue;
    const st = endState(iv);
    if (st === 'conflict') out.push({ kind: 'endConflict', iv, options: Object.entries(iv.ends) });
    if (st === 'unknown') out.push({ kind: 'unknownEnd', iv });
    if (st === 'closed') spans.push({ c: 'intervals', r: iv, task: T(iv.taskId), s: iv.start, e: endOf(iv) });
    if (st === 'open' && v.open.length === 1) spans.push({ c: 'intervals', r: iv, task: T(iv.taskId), s: iv.start, e: v.now });
  }
  for (const t of v.tasks) if (!v.ivs(t.id).length && v.work(t).ms) spans.push({ c: 'tasks', r: t, task: t, s: t.started, e: finOf(t) });
  spans.sort((a, b) => a.s - b.s);
  let top = null;
  for (const x of spans) {
    if (top && Math.min(top.e, x.e) - x.s >= 60e3 && x.e > x.s && !(x.r.okWith || []).includes(top.r.id) && !(top.r.okWith || []).includes(x.r.id))
      out.push({ kind: 'overlap', a: top, b: x, ms: Math.min(top.e, x.e) - x.s });
    if (!top || x.e > top.e) top = x;
  }
  for (const [c, list] of [['tasks', v.tasks], ['problems', v.problems]]) for (const r of list) {
    if (finConflict(r)) { out.push({ kind: 'finConflict', c, r, options: Object.entries(r.fins) }); continue; }
    if (r.leaveEmpty) continue;
    const s = c === 'tasks' ? v.startedOf(r) : r.started, f = finOf(r);
    if (s != null && f != null && f < s) out.push({ kind: 'missing', c, r, what: 'finishes before it starts' });
    else if (s == null && f != null) out.push({ kind: 'missing', c, r, what: 'has no start time' });
    else if (s != null && f == null && (c === 'tasks' ? r.done : !v.isOpen(r))) out.push({ kind: 'missing', c, r, what: 'has no finish time' });
    else if (c === 'tasks' && s != null && f != null && !v.ivs(r.id).length && f - s > MAX_PLAIN_SPAN) out.push({ kind: 'missing', c, r, what: 'spans more than 12 hours with no sessions, so its working time is not counted' });
    else if (c === 'problems' && s != null && f != null && v.breakOf(r) == null) out.push({ kind: 'missing', c, r, what: 'has no break minutes, so its working time is empty' });
  }
  return out;
}

// ---------- stats ----------
export function stats(v) {
  const left = v.tasks.filter(t => !t.done);
  const hoursLeft = left.reduce((a, t) => a + (t.est || 0), 0);
  const target = v.settings.targetDate || null;
  const days = target ? daysBetween(v.today, target) + 1 : null; // today and the target day both count
  const by = new Map();
  for (const t of v.tasks) {
    const w = v.work(t), c = t.course || '(no course)';
    if (!by.has(c)) by.set(c, { course: c, left: 0, est: 0, act: 0, estDone: 0, actDone: 0, compared: 0, rows: [] });
    const g = by.get(c);
    if (!t.done) g.left += t.est || 0;
    g.act += w.ms || 0;
    g.est += t.est || 0;
    if (t.done && t.est != null && w.ms != null && !w.incomplete) { g.estDone += t.est; g.actDone += w.ms; g.compared++; }
    if (w.ms != null || w.incomplete) g.rows.push({ t, ...w });
  }
  return {
    hoursLeft, noEstimate: left.filter(t => t.est == null).length, target, days,
    perDay: days > 0 ? hoursLeft / days : null,
    today: v.workedOn(v.today),
    courses: [...by.values()].sort((a, b) => a.course.localeCompare(b.course)),
  };
}
/** Average over the last 7 full study days (fewer if recording began later). Days off count as zero. */
export const PACE_DAYS = 7;
export function pace(v) {
  const days = v.days(), first = [...days.keys()].sort()[0], s = stats(v);
  if (!first || first >= v.today) return null;
  const n = Math.min(PACE_DAYS, daysBetween(first, v.today));
  let ms = 0;
  for (let i = 1; i <= n; i++) ms += days.get(addDays(v.today, -i))?.ms || 0;
  const perDay = ms / n / H;
  // Today still offers whatever is left of an average day.
  const can = s.days > 0 ? perDay * (s.days - 1) + Math.max(0, perDay - s.today / H) : null;
  return { n, perDay, can, short: can == null ? null : s.hoursLeft - can };
}
/** After 4 hours: suggest a 1-2 hour break, then lighter work. */
export function advice(v) {
  const worked = v.workedOn(v.today);
  if (worked < BREAK_AFTER) return null;
  const light = v.tasks.filter(t => !t.done && !t.isExam && t.est != null && t.date && t.date <= v.today).sort((a, b) => a.est - b.est)[0] || null;
  if (v.running) return { stage: 'break', worked, light };
  let e = 0;
  for (const iv of v.db.intervals.values()) e = Math.max(e, endOf(iv) || 0);
  const rest = v.now - e;
  return { stage: rest < H ? 'resting' : 'light', worked, rest, light };
}
