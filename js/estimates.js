// Learns from finished tasks how long work really takes, compared with the estimate.
import { h } from './html.js';

/** True when the estimate came from a suggestion here (estFit keeps that number), so it must not be raised again. */
export const fitted = t => t.est != null && t.estFit === t.est;

const courseKey = c => String(c ?? '').trim().toLowerCase();

export function kindOf(title) {
  // The first run between spaces or punctuation that is all letters ("3b" is not a word).
  const word = String(title ?? '').split(/[^\p{L}\p{M}\p{N}]+/u).find(w => /^[\p{L}\p{M}]+$/u.test(w));
  if (!word) return '';
  const w = word.toLowerCase();
  return w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
}

function samples(v, course, skipId) {
  const out = [];
  for (const t of v.tasks) {
    if (!t.done || t.isExam || !(t.est > 0) || t.id === skipId || fitted(t) || courseKey(t.course) !== course) continue;
    const w = v.work(t);
    if (w.incomplete || !(w.ms >= 60e3)) continue;
    out.push({ kind: kindOf(t.title), ratio: w.ms / 3600e3 / t.est, course: String(t.course).trim() });
  }
  return out;
}

function median(list) {
  const r = list.map(s => s.ratio).sort((a, b) => a - b), m = r.length >> 1;
  return r.length % 2 ? r[m] : (r[m - 1] + r[m]) / 2;
}

function pick(all, kind) {
  let group = kind ? all.filter(s => s.kind === kind) : [];
  const used = group.length >= 3 ? kind : '';
  if (!used) group = all;
  if (group.length < 3) return null;
  return { ratio: Math.round(median(group) * 100) / 100, n: group.length, kind: used, course: group[0].course };
}

export function usual(v, { course, title, skipId }) {
  const c = courseKey(course);
  return c ? pick(samples(v, c, skipId), kindOf(title)) : null;
}

export function suggest(v, { course, title, est, skipId }) {
  const u = usual(v, { course, title, skipId });
  if (!u || typeof est !== 'number' || !(est > 0) || (u.ratio >= 0.9 && u.ratio <= 1.1)) return null;
  const hours = Math.max(0.25, Math.round(est * u.ratio * 4) / 4);
  return hours === est ? null : { ...u, hours };
}

export function suggestHtml(s) {
  if (!s) return '';
  const what = s.kind ? `${s.course} ${s.kind}` : s.course;
  const text = `Your ${what} tasks usually take about ${Math.round(s.ratio * 10) / 10} times your estimate.`;
  return h`<p class="est-tip small"><span>${text}</span> <button type="button" class="btn sm" data-fill="${s.hours}">Use ${s.hours} h</button></p>`;
}

export function planned(v) {
  const cache = new Map();
  let hours = 0, adjusted = 0, n = 0;
  for (const t of v.tasks) {
    if (t.done || t.isExam || !(t.est > 0)) continue;
    const c = courseKey(t.course), key = JSON.stringify([c, kindOf(t.title)]);
    // Unfinished tasks are never samples, so no skipId is needed and results can be shared.
    if (!cache.has(key)) cache.set(key, usual(v, { course: t.course, title: t.title }));
    const u = fitted(t) ? null : cache.get(key), worked = (v.work(t).ms || 0) / 3600e3;
    hours += Math.max(0, t.est - worked);
    adjusted += Math.max(0, t.est * (u ? u.ratio : 1) - worked);
    if (u) n++;
  }
  return { hours, adjusted, n };
}
