// Course colours, keeping keyboard focus over a redraw, and motion that shows what changed.

// ---------- course colours ----------
/** style.css defines .c1 to .c6, none of them red (exams) or teal. .c0 is grey, for anything beyond six. */
export const SLOTS = 6;
const wanted = c => { let n = 7; for (const x of c.toLowerCase()) n = (n * 31 + x.codePointAt(0)) % 99991; return n % SLOTS; };
/** Course -> class name. Each course keeps its own slot unless that is taken, so no two look alike. */
export function courseSlots(courses) {
  const out = new Map(), used = new Set();
  for (const c of courses) {
    if (used.size === SLOTS) { out.set(c, 'c0'); continue; }
    let i = wanted(c); while (used.has(i)) i = (i + 1) % SLOTS;
    used.add(i); out.set(c, `c${i + 1}`);
  }
  return out;
}

// ---------- focus ----------
const ATTRS = ['data-a', 'data-id', 'data-n', 'data-f', 'data-c', 'data-ms', 'data-other', 'data-imp', 'data-map', 'data-date'];
/** Remembers which control has the focus, in a way that survives replacing the HTML. */
export function focusMark(root) {
  const el = document.activeElement;
  if (!el || el === root || !root.contains(el)) return null;
  const holder = el.tagName === 'SUMMARY' && el.parentElement.id;
  const sel = holder ? `#${CSS.escape(holder)} > summary`
    : el.id ? `#${CSS.escape(el.id)}`
      : el.tagName.toLowerCase() + ATTRS.filter(a => el.hasAttribute(a)).map(a => `[${a}="${CSS.escape(el.getAttribute(a))}"]`).join('');
  // Start turns into Pause, and an arrow is switched off at the end of its list: then use the button that took over.
  const a = el.dataset.a, row = `[data-flip="${CSS.escape(el.closest('[data-flip]')?.dataset.flip || '')}"]`;
  const near = a === 'start' || a === 'pause' ? el.closest('.hero') ? '.hero .btn.main' : `${row} .go` : a === 'sw' ? '.sw .btn.main' : a === 'up' || a === 'down' ? `${row} .icon:not(:disabled)` : null;
  return { sel, near, i: [...root.querySelectorAll(sel)].indexOf(el) };
}
export function refocus(root, mark) {
  if (!mark) return;
  const l = [...root.querySelectorAll(mark.sel)].filter(x => !x.disabled);
  (l[mark.i] || l[0] || (mark.near && root.querySelector(mark.near)) || root).focus({ preventScroll: true });
}

// ---------- motion ----------
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const EASE = 'cubic-bezier(.2,.8,.2,1)';
const listOf = el => el.closest('[data-list]');

/** What the screen looked like before a redraw: where rows were, how long bars were, what was running. */
export function snapshot(root) {
  const rows = new Map(), bars = new Map();
  for (const el of root.querySelectorAll('[data-flip]')) {
    const l = listOf(el), r = el.getBoundingClientRect();
    if (r.height) rows.set(el.dataset.flip, { list: l.dataset.list, y: r.top - l.getBoundingClientRect().top, done: el.classList.contains('done') });
  }
  for (const el of root.querySelectorAll('[data-bar]')) bars.set(el.dataset.bar, el.style.width);
  return { rows, bars, run: root.querySelector('.hero.on')?.dataset.task };
}
/** After a redraw of the same screen: rows glide to their new place, and a new timer floods its card. */
export function settle(root, was) {
  if (calm.matches || document.hidden) return;
  for (const el of root.querySelectorAll('[data-flip]')) {
    const l = listOf(el), r = el.getBoundingClientRect(), old = was.rows.get(el.dataset.flip);
    if (!r.height) continue;
    if (!old || old.list !== l.dataset.list) { el.animate([{ opacity: 0, transform: 'scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: EASE }); continue; }
    const dy = old.y - (r.top - l.getBoundingClientRect().top);
    if (Math.abs(dy) > 1) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 380, easing: EASE });
    if (!old.done && el.classList.contains('done')) el.classList.add('just-done');
  }
  for (const el of root.querySelectorAll('[data-bar]')) {
    const from = was.bars.get(el.dataset.bar) ?? '0%';
    if (from !== el.style.width) el.animate([{ width: from }, { width: el.style.width }], { duration: 500, easing: EASE });
  }
  const hero = root.querySelector('.hero.on');
  if (hero && hero.dataset.task !== was.run) hero.classList.add('flood');
}
let entering;
/** Arriving on a screen: it slides in from the side it sits on, and its bars fill once. */
export function enter(root, dir) {
  if (calm.matches || document.hidden) return;
  root.animate([{ opacity: 0, transform: `translateX(${Math.sign(dir) * 28}px)` }, { opacity: 1, transform: 'none' }], { duration: 300, easing: EASE });
  for (const el of root.querySelectorAll('[data-bar]')) el.animate([{ width: '0%' }, { width: el.style.width }], { duration: 700, easing: EASE });
  root.classList.add('enter'); clearTimeout(entering); entering = setTimeout(() => root.classList.remove('enter'), 1000);
}
