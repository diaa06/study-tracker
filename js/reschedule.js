// Spreads overdue tasks over the coming days. Pure: nothing is saved here.
import { h } from './html.js';
import * as T from './time.js';

const H = 3600e3, EPS = 1e-9;

export const overdue = v => v.tasks.filter(t => t.date && t.date < v.today && !t.done && !t.isExam);

const remaining = (v, t) => Math.max(0, t.est - (v.work(t).ms || 0) / H);

export function spread(v, { cap = 8, days = 14 } = {}) {
  const load = new Map(), add = (day, n) => load.set(day, (load.get(day) || 0) + n);
  const exams = v.tasks.filter(t => t.isExam && !t.done && t.date);
  const examDays = new Set(exams.map(t => t.date));
  for (const t of v.tasks) if (!t.done && !t.isExam && t.date && t.est != null) add(t.date, remaining(v, t));
  add(v.today, v.workedOn(v.today) / H);

  const window = Array.from({ length: days }, (_, i) => T.addDays(v.today, i));
  const from = new Map(), moves = [], left = [];
  for (const t of overdue(v)) {
    const c = t.course || '';
    const exam = exams.filter(x => (x.course || '') === c && x.date >= v.today).map(x => x.date).sort()[0];
    const allowed = window.filter(d => !examDays.has(d) && (!exam || d < exam) && d >= (from.get(c) || v.today));
    if (!allowed.length) { left.push(t); continue; }
    const size = t.est != null ? remaining(v, t) : 1, at = d => load.get(d) || 0;
    let to = allowed.find(d => at(d) + size <= cap + EPS || (size > cap && at(d) <= EPS));
    const over = !to;
    if (over) to = allowed.reduce((a, d) => at(d) < at(a) ? d : a);
    add(to, size);
    from.set(c, to);
    moves.push({ t, to, over });
  }
  return { moves, left };
}

const patch = (id, date, order, now) => ({ t: 'patch', c: 'tasks', id, v: { date, order, updatedAt: now } });

/** New tasks go to the end of their day, as in act.move. */
export function moveOps(v, moves, now) {
  const last = new Map();
  return moves.map(({ t, to }) => {
    if (!last.has(to)) last.set(to, Math.max(0, ...v.tasks.filter(x => x.date === to).map(x => x.order ?? 0)));
    const order = last.get(to) + 1;
    last.set(to, order);
    return patch(t.id, to, order, now);
  });
}

export const undoOps = (moves, now) => moves.map(({ t }) => patch(t.id, t.date, t.order ?? null, now));

export function spreadHtml(v, result, { course, hours }) {
  const row = (t, over) => h`<li class="rs-task"><span class="rs-title">${t.title}</span><span class="rs-meta">${course(t.course)} ${t.est != null ? hours(t.est) : 'no estimate'} <span class="muted">was ${T.dayName(t.date)}</span>${over ? h` <span class="tag">Over the limit</span>` : ''}</span></li>`;
  const days = [...new Set(result.moves.map(m => m.to))].sort();
  return h`<div class="rs-preview">${days.map(d => h`<section class="rs-day"><h3 class="rs-head">${T.dayName(d, v.today)}</h3><ul class="rs-list">${result.moves.filter(m => m.to === d).map(m => row(m.t, m.over))}</ul></section>`)}${result.left.length ? h`<section class="rs-day rs-left"><h3 class="rs-head">Not moved</h3><p class="muted small">No free day before the exam.</p><ul class="rs-list">${result.left.map(t => row(t))}</ul></section>` : ''}</div>`;
}
