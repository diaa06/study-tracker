// The Week screen: seven study days (Saturday to Friday), each a 6 am to 6 am track of the work done.
import * as M from './model.js';
import * as T from './time.js';
import { h, Raw } from './html.js';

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
  const open = counted.filter(t => !t.done);
  // Unfinished work from before this week is only carried into the week that holds today.
  const overdue = start === weekStart(v.today) ? v.tasks.filter(t => t.date && t.date < start && !t.done && !t.isExam) : [];
  return {
    overdue, left: open.length, hoursLeft: sum(open, t => t.est || 0),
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

const doneLast = l => [...l.filter(t => !t.done), ...l.filter(t => t.done)];
const counts = d => {
  const l = d.tasks.filter(t => !t.isExam);
  return l.length ? `${l.filter(t => t.done).length} of ${l.length} done` : '';
};

function dueRow(v, t, { slot, hours }, dated) {
  const w = v.work(t), meta = [dated ? T.dayName(t.date, v.today) : '', t.est != null ? hours(t.est) : '', w.ms ? `worked ${T.dur(w.ms)}` : ''].filter(Boolean).join(', ');
  return h`<div class="row ${t.isExam ? 'exam' : ''} ${t.done ? 'done' : ''}" data-flip="${t.id}"><input type="checkbox" class="check" data-a="tick" data-id="${t.id}" ${t.done ? new Raw('checked') : ''} aria-label="Done: ${t.title}">
    <div class="grow"><button class="title" data-a="edit" data-id="${t.id}"><span>${t.title}</span></button><span class="small"><span class="course ${slot(t.course)}"><span class="dot"></span>${t.course || 'No course'}</span> <span class="muted">${meta}</span></span></div></div>`;
}

function dueGroup(v, day, tasks, o) {
  const open = tasks.filter(t => !t.done), left = sum(open, t => t.isExam ? 0 : t.est || 0);
  return h`<h3 class="wk-due-head"><span class="${day < v.today && open.length ? 'red' : ''}">${T.dayName(day, v.today)}</span><span class="muted small">${!open.length ? 'all done' : left ? `${o.hours(left)} left` : ''}</span></h3>
    <div class="list" data-list="wk-${day}">${doneLast(tasks).map(t => dueRow(v, t, o))}</div>`;
}

function dueSection(v, w, o) {
  const days = w.days.filter(d => d.tasks.length), old = days.filter(d => d.day < v.today && d.tasks.every(t => t.done)), rest = days.filter(d => !old.includes(d));
  const group = d => dueGroup(v, d.day, d.tasks, o);
  if (!days.length && !w.overdue.length) return h`<h2>Tasks due</h2><p class="muted">No tasks due in this week.</p>`;
  return h`<h2>Tasks due</h2><p class="muted">${w.left} left, ${w.done} done, ${o.hours(w.hoursLeft)} to go</p>
    ${w.overdue.length ? h`<h3 class="wk-due-head"><span class="red">Overdue from before</span></h3><div class="list" data-list="wk-overdue">${w.overdue.map(t => dueRow(v, t, o, true))}</div>` : ''}
    ${rest.map(group)}
    ${old.length ? h`<details id="wk-old"><summary>${old.length} finished ${old.length === 1 ? 'day' : 'days'}</summary>${old.map(group)}</details>` : ''}`;
}

function dayRow(v, d, slot, hours) {
  const at = Date.parse(d.day), when = d.day === v.today ? ' today' : d.day < v.today ? ' past' : '';
  return h`<details class="wk-day${when}" id="wk-${d.day}"><summary><span class="wk-label">${WEEKDAY.format(at)} <span class="wk-dom num">${+d.day.slice(8)}</span>${d.exams.length ? h` <span class="exam-tag">Exam</span>` : ''}</span>${track(v, d, slot)}<span class="wk-val num">${value(v, d, hours)}${counts(d) ? h` <small class="muted">${counts(d)}</small>` : ''}</span></summary>
    <div class="wk-body">${d.segs.length ? h`<ul class="wk-times small">${d.segs.map(s => h`<li><span class="num">${span(s)}</span>, ${s.course}, ${s.title}</li>`)}</ul>` : h`<p class="muted">No work recorded.</p>`}</div></details>`;
}

export function weekHtml(v, start, { slot, hours }) {
  const w = weekOf(v, start);
  return h`<div class="head"><h1>Week</h1><button class="icon" data-a="week" data-n="-1" aria-label="Previous week">${chevron('M15 6l-6 6 6 6')}</button>${start === weekStart(v.today) ? '' : h`<button class="btn sm" data-a="week" data-n="0">This week</button>`}<button class="icon" data-a="week" data-n="1" aria-label="Next week">${chevron('M9 6l6 6-6 6')}</button></div>
    <p class="muted">${range(w.start, w.end)}</p>
    <p class="wk-sum"><strong class="num">${T.dur(w.ms)}</strong> worked${w.planned ? ` of ${hours(w.planned)} planned` : ''}${w.total ? h` <span class="muted">${w.done} of ${w.total} tasks done</span>` : ''}</p>
    ${w.courses.length ? h`<ul class="wk-legend">${w.courses.map(c => h`<li>${dot(slot(c.course))}${c.course} <span class="muted num">${T.dur(c.ms)}</span></li>`)}</ul>` : ''}
    <div class="card wk"><div class="wk-axis" aria-hidden="true"><span class="wk-hours"><span>6 am</span><span>noon</span><span>6 pm</span><span>midnight</span></span></div>${w.days.map(d => dayRow(v, d, slot, hours))}</div>
    ${dueSection(v, w, { slot, hours })}`;
}
