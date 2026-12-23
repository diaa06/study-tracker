// The Week screen: seven study days (Saturday to Friday), each a 6 am to 6 am track of the work done.
import * as M from './model.js';
import * as T from './time.js';
import { h } from './html.js';

export function weekStart(day) {
  return T.addDays(day, -((new Date(Date.parse(day)).getUTCDay() + 1) % 7));
}

const sixAm = day => { const [y, m, d] = day.split('-').map(Number); return T.fromWall(y, m, d, T.DAY_START).ms; };
/** Where a moment falls in a study day, 0..1. */
const frac = (day, ms) => {
  const from = sixAm(day), to = sixAm(T.addDays(day, 1));
  return Math.min(1, Math.max(0, (ms - from) / (to - from)));
};
const courseOf = t => t.course || '(no course)';
const largest = map => [...map].map(([course, ms]) => ({ course, ms })).sort((a, b) => b.ms - a.ms);
const sum = (l, f) => l.reduce((a, x) => a + f(x), 0);

export function weekOf(v, start) {
  const worked = v.days(), total = new Map();
  const days = Array.from({ length: 7 }, (_, i) => {
    const day = T.addDays(start, i), w = worked.get(day), tasks = v.tasks.filter(t => t.date === day);
    for (const [c, ms] of w?.courses || []) total.set(c, (total.get(c) || 0) + ms);
    return { day, ms: w?.ms || 0, courses: largest(w?.courses || []), planned: sum(tasks.filter(t => !t.isExam), t => t.est || 0), tasks, exams: tasks.filter(t => t.isExam), segs: [] };
  });
  const byDay = new Map(days.map(d => [d.day, d]));
  const put = (day, t, from, to, open) => {
    const d = byDay.get(day);
    if (!d) return;
    const a = frac(day, from), b = frac(day, to);
    if (b > a) d.segs.push({ course: courseOf(t), title: t.title, from, to, a, b, open });
  };
  for (const t of v.tasks) {
    if (!v.ivs(t.id).length) {
      if (v.work(t).ms != null) put(T.studyDay(t.started), t, t.started, M.finOf(t), false);
      continue;
    }
    for (const s of v.sessions(t.id)) for (const iv of s.list) {
      const st = M.endState(iv), to = st === 'closed' ? M.endOf(iv) : st === 'open' ? v.now : null;
      if (to != null) put(s.day, t, iv.start, to, st === 'open');
    }
  }
  for (const d of days) d.segs.sort((x, y) => x.from - y.from);
  const counted = days.flatMap(d => d.tasks).filter(t => !t.isExam);
  return {
    start, end: days[6].day, days, ms: sum(days, d => d.ms), planned: sum(days, d => d.planned),
    courses: largest(total), done: counted.filter(t => t.done).length, total: counted.length,
  };
}

// ---------- screen ----------
const fmt = o => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o });
const DAY_MONTH = fmt({ day: 'numeric', month: 'short' }), WEEKDAY = fmt({ weekday: 'short' });
const range = (a, b) => `${a.slice(0, 7) === b.slice(0, 7) ? +a.slice(8) : DAY_MONTH.format(Date.parse(a))} to ${DAY_MONTH.format(Date.parse(b))}`;
const pct = x => `${+(x * 100).toFixed(3)}%`;
const span = s => `${T.hm(s.from)} to ${s.open ? 'now' : T.hm(s.to)}`;
const chevron = d => h`<svg class="ic" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const dot = cls => h`<i class="wk-dot ${cls}" aria-hidden="true"></i>`;

function track(v, d, slot) {
  const label = d.ms ? `Worked ${T.dur(d.ms)}: ${d.courses.map(c => `${c.course} ${T.dur(c.ms)}`).join(', ')}` : 'No work recorded';
  return h`<span class="wk-track" role="img" aria-label="${label}">${d.segs.map(s => h`<i class="wk-seg ${slot(s.course)}${s.open ? ' open' : ''}" style="left:${pct(s.a)};width:${pct(s.b - s.a)}" title="${s.title}, ${span(s)}"></i>`)}${d.day === v.today ? h`<i class="wk-now" style="left:${pct(frac(d.day, v.now))}"></i>` : ''}</span>`;
}

function value(v, d, hours) {
  if (d.day > v.today) return d.planned ? h`${hours(d.planned)} <small class="muted">planned</small>` : '';
  return h`${T.dur(d.ms)}${d.planned ? h` <small class="muted">of ${hours(d.planned)}</small>` : ''}`;
}

function taskLine(v, t, slot, hours) {
  const w = v.work(t), c = courseOf(t);
  return h`<button class="title${t.done ? ' done' : ''}${t.isExam ? ' exam' : ''}" data-a="edit" data-id="${t.id}">${dot(slot(c))}<span class="wk-name">${t.title}</span> <span class="small muted">${c}${t.est != null ? `, ${hours(t.est)}` : ''}${w.ms ? `, worked ${T.dur(w.ms)}` : ''}</span></button>`;
}

function dayRow(v, d, slot, hours) {
  const at = Date.parse(d.day), when = d.day === v.today ? ' today' : d.day < v.today ? ' past' : '';
  return h`<details class="wk-day${when}" id="wk-${d.day}"><summary><span class="wk-label">${WEEKDAY.format(at)} <span class="wk-dom num">${+d.day.slice(8)}</span>${d.exams.length ? h` <span class="exam-tag">Exam</span>` : ''}</span>${track(v, d, slot)}<span class="wk-val num">${value(v, d, hours)}</span></summary>
    <div class="wk-body">${d.tasks.length ? d.tasks.map(t => taskLine(v, t, slot, hours)) : h`<p class="muted">Nothing planned.</p>`}${d.segs.length ? h`<ul class="wk-times small">${d.segs.map(s => h`<li><span class="num">${span(s)}</span>, ${s.course}, ${s.title}</li>`)}</ul>` : ''}</div></details>`;
}

export function weekHtml(v, start, { slot, hours }) {
  const w = weekOf(v, start);
  return h`<div class="head"><h1>Week</h1><button class="icon" data-a="week" data-n="-1" aria-label="Previous week">${chevron('M15 6l-6 6 6 6')}</button>${start === weekStart(v.today) ? '' : h`<button class="btn sm" data-a="week" data-n="0">This week</button>`}<button class="icon" data-a="week" data-n="1" aria-label="Next week">${chevron('M9 6l6 6-6 6')}</button></div>
    <p class="muted">${range(w.start, w.end)}</p>
    <p class="wk-sum"><strong class="num">${T.dur(w.ms)}</strong> worked${w.planned ? ` of ${hours(w.planned)} planned` : ''}${w.total ? h` <span class="muted">${w.done} of ${w.total} tasks done</span>` : ''}</p>
    ${w.courses.length ? h`<ul class="wk-legend">${w.courses.map(c => h`<li>${dot(slot(c.course))}${c.course} <span class="muted num">${T.dur(c.ms)}</span></li>`)}</ul>` : ''}
    <div class="card wk"><div class="wk-axis" aria-hidden="true"><span class="wk-hours"><span>6 am</span><span>noon</span><span>6 pm</span><span>midnight</span></span></div>${w.days.map(d => dayRow(v, d, slot, hours))}</div>`;
}
