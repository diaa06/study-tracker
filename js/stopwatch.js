// A free stopwatch with laps, kept on this device only. Its time becomes study time only when it is added to a course.
import { h } from './html.js';
import { clock, studyDay } from './time.js';
import { newId, endState, endOf, finOf, NEW_SESSION_GAP } from './model.js';

const KEY = 'stopwatch';
/** acc: ms counted before the last start. start: when it was last started, or null. laps: total ms at each lap. segs: [from, to] of each run. */
export const ZERO = { acc: 0, start: null, laps: [], segs: [] };
export const elapsed = (s, now) => s.acc + (s.start == null ? 0 : Math.max(0, now - s.start));
export const toggle = (s, now) => s.start == null ? { ...s, start: now } : { ...s, acc: elapsed(s, now), start: null, segs: [...s.segs, [s.start, Math.max(s.start, now)]] };
export const lap = (s, now) => s.start == null ? s : { ...s, laps: [...s.laps, elapsed(s, now)] };
/** Newest first. ms is the lap itself, total is the whole time when it ended. */
export const lapRows = s => s.laps.map((total, i) => ({ n: i + 1, ms: total - (s.laps[i - 1] || 0), total })).reverse();
/** 754500 -> "12:34.5", and past an hour "1:12:34" */
export const swText = ms => ms >= 3600e3 ? clock(ms) : `${Math.floor(ms / 60e3)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${Math.floor(ms / 100) % 10}`;

/** Reads what was saved, ignoring anything that is not a stopwatch. */
export function parse(text) {
  try {
    const s = JSON.parse(text), ok = Number.isFinite;
    if (s && ok(s.acc) && (s.start === null || ok(s.start)) && Array.isArray(s.laps) && s.laps.every(ok))
      return { acc: s.acc, start: s.start, laps: s.laps, segs: Array.isArray(s.segs) && s.segs.every(x => Array.isArray(x) && x.length === 2 && x.every(ok)) ? s.segs : [] };
  } catch { }
  return ZERO;
}
let mem = ZERO;
try { mem = parse(localStorage.getItem(KEY)); } catch { }
export const get = () => mem;
export function put(s) { mem = s; try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { } }
/** Another tab changed it. */
export const onOther = fn => addEventListener('storage', e => { if (e.key === KEY || e.key === null) { mem = parse(e.newValue); fn(); } });

// ---------- adding it to a course ----------
/** When it ran, as [from, to] pairs. Time from before runs were kept is put right before the first known one. */
export function runs(s, now) {
  const l = s.segs.slice(); if (s.start != null && now > s.start) l.push([s.start, now]);
  const lost = elapsed(s, now) - l.reduce((a, [x, y]) => a + y - x, 0), first = l[0]?.[0] ?? now;
  return lost >= 1000 ? [[first - lost, first], ...l] : l;
}
/** Everything already recorded on tasks, as [from, to] pairs. */
export function recorded(v) {
  const l = [];
  for (const t of v.tasks) {
    if (!v.ivs(t.id).length) { if (v.work(t).ms) l.push([t.started, finOf(t)]); continue; }
    for (const iv of v.ivs(t.id)) { const st = endState(iv), e = st === 'closed' ? endOf(iv) : st === 'open' ? v.now : null; if (e != null) l.push([iv.start, e]); }
  }
  return l;
}
/** The parts of l that are outside every pair in taken. */
export function without(l, taken) {
  for (const [a, b] of taken) l = l.flatMap(([x, y]) => b <= x || a >= y ? [[x, y]] : [[x, a], [b, y]].filter(([p, q]) => q > p));
  return l;
}
export const total = l => l.reduce((a, [x, y]) => a + y - x, 0);
/** A finished task that holds the time, so every total, the Week screen and the export count it like any other work. */
export function saveOps(l, { course, title }, order, now, dev) {
  const id = newId('t'); let sid = newId('s');
  const ivs = l.map(([start, end], i) => {
    const gap = i && start - l[i - 1][1];
    if (gap > NEW_SESSION_GAP && studyDay(start) !== studyDay(l[i - 1][1])) sid = newId('s');
    return { t: 'set', c: 'intervals', id: newId('i'), v: { taskId: id, sessionId: sid, start, ends: { [dev]: end }, dev } };
  });
  return [{ t: 'set', c: 'tasks', id, v: { date: studyDay(l[0][0]), course, title, est: null, isExam: false, notes: '', done: true, started: null, fins: { [dev]: l.at(-1)[1] }, breakMin: null, order, updatedAt: now } }, ...ivs];
}

const SHOWN = 5;
export function stopwatchHtml(now) {
  const s = mem, run = s.start != null, used = run || s.acc > 0, rows = lapRows(s);
  const row = r => h`<div class="lap num" data-flip="lap${r.n}"><span class="muted">Lap ${r.n}</span><b>${swText(r.ms)}</b><span class="muted">${swText(r.total)}</span></div>`;
  const more = rows.length - SHOWN;
  return h`<section class="card sw" aria-label="Stopwatch"><div class="sw-top"><div class="grow"><span class="small muted">${used ? 'Stopwatch' : 'Stopwatch, for anything not in your plan'}</span>
    <div class="sw-time num ${run ? '' : 'muted'}" data-live="sw" role="timer">${swText(elapsed(s, now))}</div></div>
    <div class="sw-btns">${run ? h`<button class="btn" data-a="sw" data-n="lap">Lap</button>` : used ? h`<button class="btn" data-a="sw" data-n="reset">Reset</button>` : ''}
    <button class="btn main" data-a="sw" data-n="toggle" aria-label="${run ? 'Pause' : used ? 'Resume' : 'Start'} stopwatch">${run ? 'Pause' : used ? 'Resume' : 'Start'}</button></div></div>
    ${used ? h`<button class="btn sw-add" data-a="swsave">Count toward a course</button>` : ''}
    ${rows.length ? h`<div class="laps" data-list="laps">${rows.slice(0, SHOWN).map(row)}${more > 0 ? h`<details id="laps"><summary>${more} earlier ${more === 1 ? 'lap' : 'laps'}</summary>${rows.slice(SHOWN).map(row)}</details>` : ''}</div>` : ''}</section>`;
}
