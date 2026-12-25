// Search box and course filter for the Plan screen. A filter is { q, course, open }; course '-' means no course.
import { h } from './html.js';

const fold = s => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export const active = f => !!(f.q.trim() || f.course || f.open);

export function matches(t, f) {
  if (f.open && t.done) return false;
  if (f.course && (f.course === '-' ? !!t.course : f.course !== t.course)) return false;
  const text = fold([t.title, t.course, t.notes].map(x => x ?? '').join(' '));
  return fold(f.q).split(/\s+/).every(w => text.includes(w));
}

export function searchHtml(v, f, { slot, found, total }) {
  const chip = (c, cls, label) => h`<button type="button" class="chip ${cls}" data-a="find" data-c="${c}" aria-pressed="${String(f.course === c)}"><span class="dot"></span>${label}</button>`;
  return h`<search class="find" aria-label="Find tasks">
    <input type="search" id="find-q" data-f="q" placeholder="Search tasks" aria-label="Search tasks" autocomplete="off" enterkeyhint="search" value="${f.q}">
    <div class="chips">
      <button type="button" class="chip" data-a="find" data-n="open" aria-pressed="${String(!!f.open)}">Not done</button>
      ${v.courses().filter(Boolean).map(c => chip(c, slot(c), c))}
      ${v.tasks.some(t => !t.course) ? chip('-', 'c0', 'No course') : ''}
    </div>
    ${active(f) ? h`<div class="find-sum"><span class="muted small" role="status">${found} of ${total} tasks</span><button type="button" class="btn sm" data-a="find" data-n="clear">Clear</button></div>` : ''}
  </search>`;
}
