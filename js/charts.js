// Stats screen: hours per day as stacked bars, and estimate against actual for each course.
import { h } from './html.js';
import * as T from './time.js';

const H = 3600e3;

export function daysChart(v, { slot, hours }) {
  const days = v.days(), first = [...days.keys()].sort()[0];
  if (!first) return h`<p class="muted">No recorded work yet.</p>`;
  const n = Math.max(1, Math.min(14, T.daysBetween(first, v.today) + 1));
  const list = Array.from({ length: n }, (_, i) => {
    const day = T.addDays(v.today, i - n + 1), x = days.get(day);
    return { day, ms: x?.ms || 0, courses: [...(x?.courses || [])].sort((a, b) => b[1] - a[1]) };
  });
  const total = new Map();
  for (const d of list) for (const [c, ms] of d.courses) total.set(c, (total.get(c) || 0) + ms);
  const names = [...total.keys()].sort((a, b) => total.get(b) - total.get(a));
  const name = c => c || 'No course';
  const split = d => d.courses.map(([c, ms]) => `${name(c)} ${T.dur(ms)}`).join(', ');

  const max = Math.max(...list.map(d => d.ms));
  const step = [0.5, 1, 2, 4, 5].find(s => max / H / s <= 4) || Math.ceil(max / H / 20) * 5;
  const lines = Math.max(1, Math.ceil(max / H / step)), top = lines * step * H;
  const tallest = max ? list.findIndex(d => d.ms === max) : -1;

  const column = (d, i) => {
    const today = d.day === v.today, at = Date.parse(d.day);
    const label = `${T.dayName(d.day)}: ${T.dur(d.ms)}${d.courses.length ? `. ${split(d)}` : ''}`;
    const tag = d.ms && (today || i === tallest);
    // The tallest day's total moves up a line when it sits right beside today's.
    const raise = i === tallest && i === n - 2 && list[n - 1].ms;
    return h`<div class="ch-col${today ? ' ch-today' : ''}" role="img" tabindex="0" aria-label="${label}">
      <span class="ch-stack">${d.ms ? h`<span class="ch-bar" style="height:${d.ms / top * 100}%">${names.map(c => [c, d.courses.find(x => x[0] === c)?.[1]]).filter(x => x[1]).map(([c, ms]) => h`<i class="${slot(c)}" style="flex:${ms} 1 0"></i>`)}</span>` : ''}${tag ? h`<span class="ch-total num${raise ? ' ch-raise' : ''}" style="bottom:${d.ms / top * 100}%">${hours(Math.round(d.ms / H * 10) / 10)}</span>` : ''}</span>
      <span class="ch-x">${new Date(at).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short' }).slice(0, 2)}<br>${+d.day.slice(8)}</span>
      <span class="ch-tip" aria-hidden="true">${label}</span></div>`;
  };

  return h`<div class="card ch-days">
    <div class="ch-chart">
      <div class="ch-grid" aria-hidden="true">${Array.from({ length: lines + 1 }, (_, i) => h`<span style="bottom:${i / lines * 100}%"><b class="num">${i * step}${i === lines ? ' h' : ''}</b></span>`)}</div>
      <div class="ch-plot">${list.map(column)}</div>
    </div>
    ${names.length ? h`<ul class="ch-legend">${names.map(c => h`<li class="${slot(c)}"><span class="dot"></span>${name(c)}</li>`)}</ul>` : ''}
  </div>
  <details id="day-table"><summary>Show as a table</summary>
    <div class="card wrap"><table><tr><th>Day<th>Courses<th class="n">Worked</tr>${[...list].reverse().map(d => h`<tr><td>${T.dayName(d.day, v.today)}</td><td class="small">${split(d)}</td><td class="n">${T.dur(d.ms)}</td></tr>`)}</table></div>
  </details>`;
}

export function courseCompare(courses, { course, hours, diff }) {
  if (!courses.length) return h`<p class="muted">No courses yet.</p>`;
  return h`<div class="card ch-courses">${courses.map(c => h`<div class="ch-course">
    <div class="ch-head">${course(c.course)}<span class="num">${hours(c.left)} left</span></div>
    <p class="small muted num">Worked ${T.dur(c.act)}${c.compared > 0 ? h`<br>Finished tasks: ${T.dur(c.actDone)} for ${hours(c.estDone)} estimated, ${diff(c.estDone, c.actDone)}` : ''}</p>
  </div>`)}</div>`;
}
