// A time picker for dialog forms. The value lives in a hidden input as ms (or ''), so it is read with FormData.
import * as T from './time.js';
import * as E from './edit.js';
import { h } from './html.js';

export function pickerHtml(name, ms, { label, optional = false, emptyText = 'Not set' } = {}) {
  const none = ms == null, off = x => x ? h`hidden` : '';
  const step = (n, text, aria) => h`<button type="button" class="btn" data-pick-do="min" data-n="${n}" aria-label="${aria}">${text}</button>`;
  return h`<div class="pick" data-pick role="group" aria-label="${label}">
    <div class="pick-label">${label}</div>
    <input type="hidden" name="${name}" value="${none ? '' : ms}">
    <div class="pick-empty" data-pick-empty ${off(!none)}>
      <span class="muted">${emptyText}</span>
      <button type="button" class="btn" data-pick-do="set" aria-label="Set a time for ${label}">Set a time</button>
    </div>
    <div data-pick-full ${off(none)}>
      <div class="pick-row">
        ${step(-5, '−5', '5 minutes earlier')}${step(-1, '−1', '1 minute earlier')}
        <input type="time" class="pick-time" value="${none ? '' : T.hm(ms)}" aria-label="${label}, time">
        ${step(1, '+1', '1 minute later')}${step(5, '+5', '5 minutes later')}
      </div>
      <div class="pick-day">
        <button type="button" class="btn" data-pick-do="day" data-n="-1" aria-label="Previous day">‹</button>
        <span data-pick-date aria-live="polite">${none ? '' : T.dayName(T.dayOf(ms))}</span>
        <button type="button" class="btn" data-pick-do="day" data-n="1" aria-label="Next day">›</button>
      </div>
      ${optional ? h`<button type="button" class="btn sm pick-clear" data-pick-do="clear" aria-label="Clear ${label}">Clear</button>` : ''}
    </div>
  </div>`;
}

/** form: the plain {name: value} object that ask() passes on; returns ms or null */
export function readPicker(form, name) {
  const v = form[name];
  return v == null || v === '' ? null : Number(v);
}

const MIN = 60e3;
const thisMinute = () => Math.floor(Date.now() / MIN) * MIN;
const anchors = new WeakMap(); // the value a run of typing started from
const typing = new WeakSet(); // time inputs being edited from the keyboard

const part = (box, sel) => box.querySelector(sel);
const stored = box => part(box, 'input[type=hidden]');
const current = box => { const v = stored(box).value; return v === '' ? null : Number(v); };

/** Bring the visible parts in line with the stored value. keepTime leaves a half-typed time alone. */
function show(box, keepTime = false) {
  const ms = current(box), time = part(box, '.pick-time'), text = ms == null ? '' : T.hm(ms);
  part(box, '[data-pick-empty]').hidden = ms != null;
  part(box, '[data-pick-full]').hidden = ms == null;
  if (!keepTime && time.value !== text) time.value = text;
  part(box, '[data-pick-date]').textContent = ms == null ? '' : T.dayName(T.dayOf(ms));
}

function put(box, ms, keepTime = false) {
  if (ms != null && ms > Date.now() + MIN) ms = thisMinute();
  const input = stored(box), value = ms == null ? '' : String(ms), changed = input.value !== value;
  input.value = value;
  show(box, keepTime);
  if (changed) input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** E.retime, but null when the typed time does not exist instead of landing on another day. */
function retimed(base, text) {
  const ms = E.retime(base, text);
  if (ms == null) return null;
  const mins = s => { const [hh, mm] = s.split(':').map(Number); return hh * 60 + mm; };
  const delta = (mins(text) - mins(T.hm(base)) + 2160) % 1440 - 720;
  return Math.abs(ms - (base + delta * MIN)) > 120 * MIN ? null : ms;
}

function typed(e) {
  const time = e.target;
  if (!time.matches?.('[data-pick] .pick-time') || !time.value) return;
  const box = time.closest('[data-pick]'), now = current(box);
  if (now == null || time.value === T.hm(now)) return; // unchanged: keep the exact ms, seconds included
  if (!anchors.has(time)) anchors.set(time, now);
  const ms = retimed(anchors.get(time), time.value);
  // While keys are being pressed the field is corrected on leaving it, so typing is not interrupted.
  put(box, ms ?? now, typing.has(time));
}
document.addEventListener('input', typed);
document.addEventListener('change', typed);

document.addEventListener('keydown', e => { if (e.target.matches?.('[data-pick] .pick-time')) typing.add(e.target); });
document.addEventListener('pointerdown', e => { if (e.target.matches?.('[data-pick] .pick-time')) typing.delete(e.target); });
document.addEventListener('focusout', e => {
  if (!e.target.matches?.('[data-pick] .pick-time')) return;
  anchors.delete(e.target); typing.delete(e.target);
  show(e.target.closest('[data-pick]'));
});

document.addEventListener('click', e => {
  const b = e.target.closest?.('[data-pick-do]'), box = b?.closest('[data-pick]');
  if (!box) return;
  const what = b.dataset.pickDo, ms = current(box), n = Number(b.dataset.n);
  anchors.delete(part(box, '.pick-time'));
  if (what === 'set') { put(box, thisMinute()); part(box, '[data-pick-do=min]').focus(); }
  else if (what === 'clear') { put(box, null); part(box, '[data-pick-do=set]').focus(); }
  else if (ms == null) return;
  else if (what === 'min') put(box, ms + n * MIN);
  else {
    const next = E.redate(ms, T.addDays(T.dayOf(ms), n));
    if (next != null) put(box, next);
  }
});
