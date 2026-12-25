// Reminds you to export a backup when none was made for a week. Pure rules and markup.
import { h } from './html.js';

export const EVERY = 7 * 864e5;
export const SNOOZE = 2 * 864e5;

/** The oldest and newest recorded times up to now, or null when nothing is recorded. */
function recorded(v) {
  let first = null, last = null;
  const see = x => {
    if (x == null || x > v.now) return;
    if (first == null || x < first) first = x;
    if (last == null || x > last) last = x;
  };
  for (const iv of v.db.intervals.values()) [iv.start, ...Object.values(iv.ends || {})].forEach(see);
  for (const r of [...v.tasks, ...v.db.problems.values()]) [r.updatedAt, r.started, ...Object.values(r.fins || {})].forEach(see);
  return first == null ? null : { first, last };
}

/** exported and snoozed are ms on this device, 0 for never. */
export function backupDue(v, { exported, snoozed }) {
  if (v.now - snoozed < SNOOZE || v.now - exported < EVERY) return null;
  const r = recorded(v);
  if (!r) return null;
  if (!exported) return v.now - r.first >= EVERY ? { days: null } : null;
  return r.last > exported ? { days: Math.floor((v.now - exported) / 864e5) } : null;
}

export function backupHtml(due) {
  if (!due) return '';
  const when = due.days == null ? 'You have not exported from this device yet.' : `Your last export from this device was ${due.days} days ago.`;
  return h`<div class="note" role="status"><b>Save a backup</b><p>${when} An Excel file keeps your plan and times safe if something goes wrong.</p><div class="bar"><button class="btn sm" data-a="export">Export Excel file</button><button class="btn sm" data-a="snooze">Later</button></div></div>`;
}
