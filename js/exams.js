// Exam countdown for the Today screen.
import { h, Raw } from './html.js';
import * as T from './time.js';

const H = 3600e3, SHOWN = 3;

/** Upcoming exams, soonest first, each with the unfinished work of its course due by then. */
export function upcomingExams(v) {
  return v.tasks // already sorted by date, then order
    .filter(t => t.isExam && !t.done && t.date && t.date >= v.today)
    .map(t => {
      const left = !t.course ? [] : v.tasks.filter(x =>
        !x.isExam && !x.done && x.course === t.course && (!x.date || x.date <= t.date));
      const hoursLeft = left.reduce((a, x) =>
        a + (x.est == null ? 0 : Math.max(0, x.est * H - (v.work(x).ms || 0)) / H), 0);
      return { t, days: T.daysBetween(v.today, t.date), hoursLeft, open: left.length };
    });
}

export function examsHtml(v, { course, hours }) {
  const list = upcomingExams(v);
  if (!list.length) return '';

  const row = ({ t, days, hoursLeft, open }) => {
    const name = t.course ? course(t.course) : null;
    const work = !open ? 'nothing left to do'
      : h`${hours(Math.round(hoursLeft * 10) / 10)} of work left in ${open} ${open === 1 ? 'task' : 'tasks'}`;
    const count = days > 1
      ? h`<strong>${days}</strong><span class="small muted">days</span>`
      : h`<strong class="word">${days ? 'Tomorrow' : 'Today'}</strong>`;
    return h`<button class="exam-row" data-a="edit" data-id="${t.id}">
      <span class="exam-count">${count}</span>
      <span class="exam-info">
        <span class="exam-title">${t.title}</span>
        <span class="small muted">${name == null ? '' : h`${typeof name === 'string' ? new Raw(name) : name}, `}${T.dayName(t.date)}, ${work}</span>
      </span>
    </button>`;
  };

  const rest = list.slice(SHOWN);
  return h`<section class="exams" aria-label="Exams">
    ${list.slice(0, SHOWN).map(row)}
    ${rest.length ? h`<details id="more-exams"><summary>${rest.length} more ${rest.length === 1 ? 'exam' : 'exams'}</summary>${rest.map(row)}</details>` : ''}
  </section>`;
}
