import * as T from './time.js';
import * as M from './model.js';
import * as S from './sheets.js';
import * as E from './edit.js';
import { Raw, esc, out, h } from './html.js';
import { pickerHtml, readPicker } from './picker.js';
import { localStore, cloudStore, firebase } from './store.js';
import { firebaseConfig } from './config.js';
import { courseSlots, focusMark, refocus, snapshot, settle, enter } from './look.js';
import { weekStart, weekHtml } from './week.js';
import * as W from './stopwatch.js';
import { examsHtml } from './exams.js';
import { overdue, spread, moveOps, undoOps, spreadHtml } from './reschedule.js';
import { daysChart, courseCompare } from './charts.js';
import { suggest, suggestHtml, planned, fitted } from './estimates.js';
import { active, matches, searchHtml } from './search.js';
import { backupDue, backupHtml } from './reminder.js';

// ---------- small helpers ----------
const $ = s => document.querySelector(s);
const main = $('#main'), dlg = $('#dlg');

const dev = (() => {
  let d = null; try { d = localStorage.getItem('device'); } catch { }
  if (!d) { d = (matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 800 ? 'phone_' : 'laptop_') + M.newId(''); try { localStorage.setItem('device', d); } catch { } }
  return d;
})();
const CLAUDE_PROMPT = `This is the export from my study tracker. Please make the changes I describe below.
Rules:
- Keep the id column unchanged.
- Leave id empty for new rows.
- To remove a row, put yes in its delete column.
- Do not touch started, finished, sessions, break minutes or the updated column unless I ask.
- Write dates as YYYY-MM-DD and times as YYYY-MM-DD HH:MM, in Cairo time.
- Keep both sheets and all headers.
- New course names are allowed. Spell existing course names exactly as in the file.
- Return an .xlsx file.
Planning rules, unless I say otherwise:
- Never remove, shorten or merge a task without asking me first.
- Put a lecture before the sheet or tutorial that goes with it.
- Finish new material before revision, and write the rules for a topic before starting new lectures.
- Keep every past final. Skip only questions on topics that were not covered.
- Allow more time for a first pass than for a review.
- Some days can take 9 to 10 hours. Put the hardest work first, and lighter work after about 4 hours.
- If anything is unclear or missing, ask me. Do not assume.
- At the end, list what you changed and the hours planned for each day.

My changes:`;
let store, fb, tab = location.hash.slice(1) || 'today', filt = { course: '', source: '' }, find = { q: '', course: '', open: false }, imp = null, statCourse = '', lastDay = '', shown = '', weekAt = '', slots = new Map(), opener = null;
const V = () => M.view(store.db);
const saved = k => { try { return +localStorage.getItem(k) || 0; } catch { return 0; } };
const hours = n => `${Math.round(n * 100) / 100} h`;

async function apply(ops) {
  try { await store.apply(ops); return true; }
  catch (e) { toast(`Not saved: ${e.message}`); return false; }
}
let toastT;
function toast(msg, action, fn) {
  const el = $('#toast'); el.innerHTML = out(h`<span>${msg}</span>${action && h`<button>${action}</button>`}`);
  el.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('on'), action ? 9000 : 4500);
  if (action) el.querySelector('button').onclick = () => { el.classList.remove('on'); fn(); };
}

/** Show a dialog; resolves to {id, form}. id is null when dismissed. check(form,id) may return an error text. */
function ask({ title, body = '', buttons, check }) {
  return new Promise(ok => {
    opener = focusMark(main) || (dlg.open ? opener : null);
    if (dlg.open) dlg.close();
    dlg.innerHTML = out(h`<form method="dialog" novalidate><h2>${title}</h2>${body}<p class="err" role="alert"></p>
      <div class="bar end">${buttons.map(b => h`<button class="btn ${b.kind || ''}" type="${b.kind === 'main' ? 'submit' : 'button'}" data-b="${b.id}">${b.label}</button>`)}</div></form>`);
    const f = dlg.querySelector('form'); let done = false;
    const end = r => { if (done) return; done = true; dlg.onclose = null; dlg.close(); if (document.activeElement === document.body) refocus(main, opener); ok(r); };
    const press = async id => {
      const form = Object.fromEntries(new FormData(f));
      if (id !== 'cancel' && check) { const e = await check(form, id); if (e) { f.querySelector('.err').textContent = e; return; } }
      end({ id: id === 'cancel' ? null : id, form });
    };
    f.onsubmit = e => { e.preventDefault(); press((buttons.find(b => b.kind === 'main') || buttons[0]).id); };
    f.querySelectorAll('[data-b]').forEach(b => { if (b.type === 'button') b.onclick = () => press(b.dataset.b); });
    // "close" arrives late, so ignore the one left over from a previous dialog.
    dlg.onclose = () => { if (!dlg.open) end({ id: null, form: {} }); };
    dlg.showModal();
  });
}
const CANCEL = { id: 'cancel', label: 'Cancel' };
const confirmBox = async (title, body, yes, kind = 'main') => (await ask({ title, body: h`<p>${body}</p>`, buttons: [CANCEL, { id: 'yes', label: yes, kind }] })).id === 'yes';

const slot = c => slots.get(c) || 'c0';
const course = c => h`<span class="course ${slot(c)}"><span class="dot"></span>${c || 'No course'}</span>`;
const ic = (d, solid) => h`<svg class="ic ${solid ? 'solid' : ''}" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const PLAY = 'M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.600-6.800a.8.8 0 0 0 0-1.400L9.200 4.500A.8.8 0 0 0 8 5.200', PAUSE = 'M7 5h3.500v14H7zM13.500 5H17v14h-3.500z', UP = 'M12 19V5M6 11l6-6 6 6', DOWN = 'M12 5v14M6 13l6 6 6-6', CLOCK = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2';
const when = (t, v) => { const s = v.startedOf(t), f = M.finOf(t); return s == null && f == null ? '' : `${s != null ? T.stamp(s) : 'start missing'} to ${f != null ? (s != null && T.dayOf(s) === T.dayOf(f) ? T.hm(f) : T.stamp(f)) : 'not finished'}`; };
const field = (label, name, attrs) => h`<label class="f">${label}<input name="${name}" ${new Raw(attrs)}></label>`;
const val = s => `value="${esc(s ?? '')}"`;
const courseField = (v, cur) => h`${field('Course', 'course', `list="cl" autocomplete="off" ${val(cur)}`)}<datalist id="cl">${v.courses().map(c => h`<option value="${c}">`)}</datalist>`;
// ---------- screens ----------
const ICONS = { today: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2', week: 'M5 5h14v15H5zM5 10h14M9 3v4M15 3v4', plan: 'M10 6h10M10 12h10M10 18h10M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2', problems: 'M5 3h14v18H5zM9 8h6M9 12h6M9 16h3', stats: 'M5 20V11M12 20V4M19 20v-6', data: 'M12 3v11M8 10l4 4 4-4M4 17v4h16v-4' };
const TABS = [['today', 'Today'], ['week', 'Week'], ['plan', 'Plan'], ['problems', 'Problems'], ['stats', 'Stats'], ['data', 'Data']];
/** dir: which side a new screen comes from. Left out, it follows the order of the tabs. */
function render(dir = 0) {
  if (!store) return;
  const at = id => TABS.findIndex(t => t[0] === id), nav = $('#nav');
  if (at(tab) < 0) tab = 'today';
  const v = V(); lastDay = v.today; slots = courseSlots(v.courses());
  if (!nav.children.length) nav.innerHTML = out(h`<i></i>${TABS.map(([id, n]) => h`<button data-a="tab" data-id="${id}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[id]}"/></svg>${n}</button>`)}`);
  nav.style.setProperty('--i', at(tab));
  for (const b of nav.querySelectorAll('button')) b.toggleAttribute('aria-current', b.dataset.id === tab) && b.setAttribute('aria-current', 'page');
  if (shown && shown !== tab) dir = at(tab) - at(shown);
  const was = shown === tab && !dir ? snapshot(main) : null, mark = focusMark(main);
  const open = new Set([...main.querySelectorAll('details[open]')].map(d => d.id));
  main.dataset.tab = shown = tab;
  main.innerHTML = out({ today, week, plan, problems, stats, data }[tab](v));
  for (const d of main.querySelectorAll('details')) if (open.has(d.id)) d.open = true;
  tick(); refocus(main, mark);
  if (was) settle(main, was); else enter(main, dir);
}
const week = v => weekHtml(v, weekAt || weekStart(v.today), { slot, hours });
let queued = false;
const refresh = () => { if (!queued) { queued = true; queueMicrotask(() => { queued = false; render(); }); } };
const syncText = () => { const s = store.status(); return h`<span class="small ${s.level === 'ok' ? 'muted' : 'warn'}" data-sync>${s.text}</span>`; };

const sumEst = l => l.reduce((a, t) => a + (t.isExam ? 0 : t.est || 0), 0);
const plannedOn = (v, day) => sumEst(v.tasks.filter(t => t.date === day));
function today(v) {
  const cur = v.current(), list = v.tasks.filter(t => t.date === v.today), late = v.tasks.filter(t => t.date && t.date < v.today && !t.done);
  const nodate = v.tasks.filter(t => !t.date && !t.done);
  const byDone = l => [...l.filter(t => !t.done), ...l.filter(t => t.done)];
  const rows = (id, l) => h`<div class="list" data-list="${id}">${l.map(t => taskRow(v, t, cur))}</div>`;
  return h`<div class="head date"><h1>${T.dayName(v.today, v.today)}</h1>${syncText()}</div>
    <div class="cols"><div>${dayLine(v, list)}
    ${cur ? hero(v, cur) : h`<section class="card hero empty"><h2>Nothing is running</h2><p class="muted">Press play on a task to start its timer.</p></section>`}
    ${W.stopwatchHtml(Date.now())}${breakNote(v)}${questions(v)}${backupHtml(backupDue(v, { exported: saved('exported'), snoozed: saved('snoozed') }))}</div>
    <div>${examsHtml(v, { course, hours })}${late.length ? h`<div class="late-head"><h2 class="red">Overdue</h2>${overdue(v).length ? h`<button class="btn sm" data-a="spread">Spread over coming days</button>` : ''}</div>${rows('late', late)}` : ''}
    <h2>Today</h2>${list.length ? rows('today', byDone(list)) : h`<p class="muted">No tasks today. Add one, or import your plan from the Data screen.</p>`}
    ${nodate.length ? h`<h2>No date</h2>${rows('nodate', nodate)}` : ''}
    <p style="margin-top:14px"><button class="btn main" data-a="add" data-date="${v.today}">Add task</button></p></div></div>`;
}
/** Work done today against the hours planned for today, split by course. */
function dayLine(v, list) {
  const plan = plannedOn(v, v.today), n = list.filter(t => !t.isExam), parts = dayParts(v);
  return h`<section class="day"><div class="day-line"><span><b class="num" data-live="today"></b> <span class="muted">${plan ? `worked of ${hours(plan)} planned` : 'worked today'}</span></span>${n.length ? h`<span class="muted small">${n.filter(t => t.done).length} of ${n.length} done</span>` : ''}</div>
    ${plan ? h`<div class="meter" aria-hidden="true">${parts.map(([c, w]) => h`<i class="${slot(c)}" data-bar="day:${c}" data-live="day" data-id="${c}" style="width:${w}%"></i>`)}</div>` : ''}</section>`;
}
function dayParts(v) {
  const d = v.days().get(v.today), all = Math.max(plannedOn(v, v.today) * 3600e3, d?.ms || 0);
  return d ? [...d.courses].map(([c, ms]) => [c, Math.round(ms / all * 1000) / 10]) : [];
}
const taskPct = (v, t) => t.est ? Math.min(100, Math.round((v.work(t).ms || 0) / (t.est * 3600e3) * 1000) / 10) : 0;
const taskLeft = (v, t) => { const ms = t.est * 3600e3 - (v.work(t).ms || 0); return ms >= 0 ? `${T.dur(ms)} left of ${hours(t.est)}` : `${T.dur(-ms)} over ${hours(t.est)}`; };
function hero(v, t) {
  const run = v.running?.taskId === t.id, p = v.openProblem(t.id), last = v.problems.find(x => x.taskId === t.id && x.timed && !v.isOpen(x));
  const name = x => `${x.source || 'Problem'}${x.number ? `, problem ${x.number}` : ''}`;
  return h`<section class="card hero ${slot(t.course)} ${run ? 'on' : ''}" data-task="${t.id}">${course(t.course)}<h2>${t.title}</h2>
    <div class="time" data-live="task" data-id="${t.id}" role="timer"></div>
    ${t.est ? h`<div class="meter" aria-hidden="true"><i data-bar="task:${t.id}" data-live="pct" data-id="${t.id}" style="width:${taskPct(v, t)}%"></i></div>` : ''}
    <p class="hero-foot small muted"><span>${run ? h`<i class="live"></i>Running since ${T.hm(v.running.start)}` : `Paused${M.lastEnd(v, t.id) != null ? ` at ${T.hm(M.lastEnd(v, t.id))}` : ''}`}</span>${t.est ? h`<span class="num" data-live="left" data-id="${t.id}"></span>` : ''}</p>
    <div class="big">${run ? h`<button class="btn main" data-a="pause">Pause</button>` : h`<button class="btn main" data-a="start" data-id="${t.id}">Resume</button>`}<button class="btn" data-a="done" data-id="${t.id}">Done</button><button class="btn icon-btn" data-a="times" data-id="${t.id}" aria-label="Adjust time" title="Adjust time">${ic(CLOCK)}</button></div>
    <div class="prob">${p
      ? h`<span class="grow"><b>${name(p)}</b><br><span class="num muted" data-live="prob" data-id="${p.id}"></span></span><button class="btn sm" data-a="editprob" data-id="${p.id}">Edit</button><button class="btn sm" data-a="endprob" data-id="${t.id}">Finish problem</button><button class="btn sm" data-a="next" data-id="${t.id}">Next problem</button>`
      : last ? h`<span class="grow muted small">Last: ${name(last)}</span><button class="btn sm" data-a="where" data-id="${last.id}">Where the time went</button><button class="btn sm" data-a="next" data-id="${t.id}">Next problem</button>`
        : h`<span class="grow muted small">No problem being timed</span><button class="btn sm" data-a="next" data-id="${t.id}">First problem</button>`}</div></section>`;
}
const rowStart = (t) => h`<div class="row ${t.isExam ? 'exam' : ''} ${t.done ? 'done' : ''}" data-flip="${t.id}"><input type="checkbox" class="check" data-a="tick" data-id="${t.id}" ${t.done ? new Raw('checked') : ''} aria-label="Done: ${t.title}">`;
const rowTitle = t => h`<button class="title" data-a="edit" data-id="${t.id}"><span>${t.title}</span></button>`;
function taskRow(v, t, cur) {
  const w = v.work(t), run = v.running?.taskId === t.id, verb = v.ivs(t.id).length ? 'Resume' : 'Start';
  return h`${rowStart(t)}
    <div class="grow">${rowTitle(t)}<span class="small">${course(t.course)} <span class="muted">${t.date && t.date < v.today && !t.done ? `${T.dayName(t.date, v.today)}, ` : ''}${t.est != null ? hours(t.est) : t.isExam ? '' : 'no estimate'}${w.ms ? `, worked ${T.dur(w.ms)}` : ''}</span></span></div>
    ${t.done || t.isExam ? '' : run ? h`<button class="go on" data-a="pause" aria-label="Pause: ${t.title}" title="Pause">${ic(PAUSE, true)}</button>` : h`<button class="go" data-a="start" data-id="${t.id}" aria-label="${verb}: ${t.title}" title="${verb}">${ic(PLAY, true)}</button>`}</div>`;
}
function breakNote(v) {
  const a = M.advice(v); if (!a) return '';
  const light = a.light ? ` The shortest task due is “${a.light.title}” (${hours(a.light.est)}).` : '';
  return h`<div class="note" role="status"><b>${{ break: 'Time for a break', resting: 'On your break', light: 'Lighter work now' }[a.stage]}</b>
    <p>You have worked ${T.dur(a.worked)} today. ${{ break: `Take 1 to 2 hours off, then switch to lighter work.${light}`, resting: `${T.dur(a.rest)} so far. Aim for 1 to 2 hours.`, light: `You have had ${T.dur(a.rest)} off. Pick something light.${light}` }[a.stage]}</p></div>`;
}
function questions(v) {
  const l = M.issues(v); if (!l.length) return '';
  const nm = id => v.db.tasks.get(id)?.title || 'a deleted task';
  const items = l.map(q => {
    if (q.kind === 'twoOpen') return h`<div class="q"><span>Two timers are running. Which one is right?</span><div class="bar">${q.ivs.map(i => h`<button class="btn sm" data-a="keeprun" data-id="${i.id}">${nm(i.taskId)}, since ${T.hm(i.start)}</button>`)}</div></div>`;
    if (q.kind === 'endConflict' || q.kind === 'finConflict') { const r = q.iv || q.r, c = q.iv ? 'intervals' : q.c; return h`<div class="q"><span>Your devices recorded different ${q.iv ? 'pause' : 'finish'} times for “${q.iv ? nm(q.iv.taskId) : recName(r)}”. Which is right?</span><div class="bar">${q.options.map(([d, ms]) => h`<button class="btn sm" data-a="pick" data-c="${c}" data-id="${r.id}" data-ms="${ms}">${M.deviceName(d)}: ${T.stamp(ms)}</button>`)}</div></div>`; }
    if (q.kind === 'unknownEnd') return h`<div class="q"><span>“${nm(q.iv.taskId)}” started ${T.stamp(q.iv.start)} but its stop time is missing.</span><div class="bar"><button class="btn sm" data-a="times" data-id="${q.iv.taskId}">Fill in</button></div></div>`;
    if (q.kind === 'overlap') return h`<div class="q"><span>“${q.a.task.title}” and “${q.b.task.title}” overlap by ${T.dur(q.ms)} on ${T.dayName(T.dayOf(q.b.s))}, so that time counts twice.</span><div class="bar"><button class="btn sm" data-a="times" data-id="${q.a.task.id}">Adjust first</button><button class="btn sm" data-a="times" data-id="${q.b.task.id}">Adjust second</button><button class="btn sm" data-a="okwith" data-c="${q.b.c}" data-id="${q.b.r.id}" data-other="${q.a.r.id}">Both are right</button></div></div>`;
    return h`<div class="q"><span>“${recName(q.r)}” ${q.what}.</span><div class="bar"><button class="btn sm" data-a="${q.c === 'tasks' ? 'times' : 'editprob'}" data-id="${q.r.id}">Fix</button><button class="btn sm" data-a="leave" data-c="${q.c}" data-id="${q.r.id}">Leave as is</button></div></div>`;
  });
  const urgent = l.some(q => ['twoOpen', 'endConflict', 'finConflict'].includes(q.kind));
  return h`<div class="note">${urgent || l.length < 2 ? h`<b>Check ${l.length === 1 ? 'this time' : `these ${l.length} times`}</b>${items}` : h`<details id="qs"><summary>${l.length} recorded times to check</summary>${items}</details>`}</div>`;
}
const recName = r => r.title || `${r.source || 'Problem'}${r.number ? ` ${r.number}` : ''}`;

/** More planned hours than this in one day is flagged. */
const LONG_DAY = 10;
function plan(v) {
  if (find.course && find.course !== '-' && !v.courses().includes(find.course)) find.course = '';
  const some = active(find), list = some ? v.tasks.filter(t => matches(t, find)) : v.tasks, p = planned(v);
  const groups = new Map(); for (const t of list) { const d = t.date || ''; if (!groups.has(d)) groups.set(d, []); groups.get(d).push(t); }
  const all = [...groups], old = some ? [] : all.filter(([d, l]) => d && d < v.today && l.every(t => t.done)), rest = all.filter(g => !old.includes(g));
  const G = ([d, l]) => {
    const total = sumEst(l), left = sumEst(l.filter(t => !t.done)), late = d && d < v.today && l.some(t => !t.done);
    return h`<h2 class="day-head"><span class="${late ? 'red' : ''}">${T.dayName(d, v.today)}</span>${total ? h`<span class="muted small">${!left ? `${hours(total)} planned, all done` : left === total ? `${hours(total)} planned` : `${hours(left)} left of ${hours(total)}`}</span>` : ''}${d >= v.today && left > LONG_DAY ? h`<span class="tag">Over ${LONG_DAY} h</span>` : ''}</h2><div class="list plan" data-list="${d || 'none'}">${l.map((t, i) => planRow(v, t, i, l.length, some))}</div>`;
  };
  return h`<div class="head"><h1>Plan</h1><button class="btn main" data-a="add" data-date="${v.today}">Add task</button></div>
    <p class="muted">${hours(M.stats(v).hoursLeft)} left in total${p.n && Math.abs(p.adjusted - p.hours) >= 0.5 ? `. Going by your finished tasks, expect closer to ${hours(Math.round(p.adjusted * 2) / 2)}.` : ''}</p>
    ${v.tasks.length ? searchHtml(v, find, { slot, found: list.length, total: v.tasks.length }) : ''}
    ${old.length ? h`<details id="old"><summary>${old.length} finished ${old.length === 1 ? 'day' : 'days'}</summary>${old.map(G)}</details>` : ''}
    ${rest.length ? rest.map(G) : some ? h`<p class="muted">No tasks match. Try another word, or clear the search.</p>` : old.length ? h`<p class="muted">Everything planned is done.</p>` : h`<p class="muted">Nothing planned yet. Import your sheet from the Data screen, or add a task.</p>`}`;
}
function planRow(v, t, i, n, filtered) {
  const w = v.work(t);
  return h`${rowStart(t)}
    <div class="grow">${rowTitle(t)}<span class="small meta">${course(t.course)} <button class="est" data-a="est" data-id="${t.id}">${t.est != null ? hours(t.est) : 'add estimate'}</button>${w.ms ? h` <span class="muted">worked ${T.dur(w.ms)}</span>` : ''}</span></div>
    <div class="tools">${filtered ? '' : h`<button class="icon" data-a="up" data-id="${t.id}" aria-label="Move up" ${i ? '' : new Raw('disabled')}>${ic(UP)}</button><button class="icon" data-a="down" data-id="${t.id}" aria-label="Move down" ${i < n - 1 ? '' : new Raw('disabled')}>${ic(DOWN)}</button>`}<button class="btn sm" data-a="move" data-id="${t.id}" aria-label="Move to another day" title="Move to another day">${ic(ICONS.week)}<span>Move</span></button></div></div>`;
}

function problems(v) {
  const cs = [...new Set(v.problems.map(p => p.course).filter(Boolean))].sort(), ss = v.sources(filt.course);
  if (!cs.includes(filt.course)) filt.course = ''; if (!ss.includes(filt.source)) filt.source = '';
  const l = v.problems.filter(p => (!filt.course || p.course === filt.course) && (!filt.source || p.source === filt.source));
  const known = l.map(p => v.isOpen(p) ? null : v.problemWork(p)).filter(x => x != null), sum = known.reduce((a, b) => a + b, 0);
  const sel = (k, all, opts) => h`<label class="f">${k === 'course' ? 'Course' : 'Source'}<select data-f="${k}"><option value="">${all}</option>${opts.map(o => h`<option ${o === filt[k] ? new Raw('selected') : ''}>${o}</option>`)}</select></label>`;
  return h`<div class="head"><h1>Problem log</h1><button class="btn main" data-a="addprob">Add problem</button></div>
    <div class="filters">${sel('course', 'All courses', cs)}${sel('source', 'All sources', ss)}</div>
    ${l.length ? h`<p class="muted">${l.length} ${l.length === 1 ? 'problem' : 'problems'}${known.length ? `, ${T.dur(sum)} of work, ${T.dur(sum / known.length)} on average` : ''}</p>
    <div class="card wrap"><table class="log"><thead><tr><th>Problem<th>Course<th>Date<th>Time<th class="n">Break<th class="n">Working<th>Where the time went</thead><tbody>${l.map(p => {
      const b = v.isOpen(p) ? null : v.breakOf(p), w = v.isOpen(p) ? null : v.problemWork(p), f = M.finOf(p);
      return h`<tr data-a="editprob" data-id="${p.id}"><td><button class="title"><b>${p.source || 'No source'}</b> ${p.number}</button></td><td class="n">${course(p.course)}</td><td>${p.date ? T.dayName(p.date) : ''}</td><td class="n">${p.started != null ? T.hm(p.started) : ''}${p.started != null || f != null ? '–' : ''}${f != null ? T.hm(f) : ''}</td><td class="n" data-l="Break">${b != null ? T.dur(b) : ''}</td><td class="n" data-l="Working">${v.isOpen(p) ? 'running' : w != null ? T.dur(w) : ''}</td><td class="wide">${p.where}</td></tr>`;
    })}</tbody></table></div>` : h`<p class="muted">No problems yet. Tap “First problem” on the Today screen while a task is running, or add one here.</p>`}`;
}

function stats(v) {
  const s = M.stats(v), pc = M.pace(v), diff = (est, act) => { const d = act - est * 3600e3; return Math.abs(d) < 30e3 ? 'on estimate' : d > 0 ? `${T.dur(d)} over` : `${T.dur(-d)} under`; };
  const rows = s.courses.filter(c => !statCourse || c.course === statCourse).flatMap(c => c.rows).reverse();
  return h`<h1>Stats</h1><div class="facts">
    <div class="card"><span class="muted">Hours left</span><strong>${hours(s.hoursLeft)}</strong>${s.noEstimate ? h`<span class="small muted">${s.noEstimate} open without an estimate</span>` : ''}</div>
    <div class="card"><span class="muted">Needed per day</span><strong>${s.perDay != null ? T.dur(s.perDay * 3600e3) : '–'}</strong><span class="small muted">${s.target ? s.days > 0 ? `over ${s.days} ${s.days === 1 ? 'day' : 'days'}, counting today and the target day` : 'the target date has passed' : 'set a target date'}</span></div>
    <div class="card"><span class="muted">Worked today</span><strong data-live="today"></strong></div>
    <div class="card"><span class="muted">Your recent pace</span><strong>${pc ? T.dur(pc.perDay * 3600e3) : '–'}</strong><span class="small muted">${pc ? `a day, over the last ${pc.n === 1 ? 'full day' : `${pc.n} full days`}` : 'needs one full day of work'}</span></div></div>
    ${pc?.short != null ? h`<p class="${pc.short > 0.05 ? 'warn' : 'muted'}">${pc.short > 0.05 ? `At this pace you would do about ${T.dur(pc.can * 3600e3)} by ${T.dayName(s.target)}, ${T.dur(pc.short * 3600e3)} short of the plan.` : `This pace is enough to finish the plan by ${T.dayName(s.target)}.`}</p>` : ''}
    <label class="f">Target date<input type="date" data-f="target" value="${s.target || ''}"></label>
    <h2>Hours per day</h2><p class="small muted">A study day runs from 6 am to 6 am.</p>${daysChart(v, { slot, hours })}
    <h2>By course</h2><p class="small muted">Estimate and actual compare finished tasks that have both.</p>
    ${courseCompare(s.courses, { course, hours, diff })}
    <h2>By task</h2><label class="f">Course<select data-f="stat"><option value="">All courses</option>${s.courses.map(c => h`<option ${c.course === statCourse ? new Raw('selected') : ''}>${c.course}</option>`)}</select></label>
    ${rows.length ? h`<div class="card wrap"><table><tr><th>Task<th class="n">Estimate<th class="n">Actual<th class="n">Difference</tr>${rows.map(({ t, ms, incomplete }) => h`<tr><td>${t.title}<br>${course(t.course)}</td><td class="n">${t.est != null ? hours(t.est) : ''}</td><td class="n">${ms != null ? T.dur(ms) : ''}${incomplete ? h`<br><span class="small warn">time missing</span>` : ''}</td><td class="n">${t.done && t.est != null && ms != null && !incomplete ? diff(t.est, ms) : t.done ? '' : 'in progress'}</td></tr>`)}</table></div>` : h`<p class="muted">No recorded work yet.</p>`}`;
}

function data(v) {
  if (imp) return preview(v);
  const bs = [...v.db.backups.values()].sort((a, b) => b.at - a.at), lastExp = saved('exported');
  return h`<h1>Data</h1><section class="card"><h3>Export</h3><p>One Excel file with your plan and problem log. Give it to Claude to read or edit.</p>
    <p class="small muted">${lastExp ? `Last exported on this device ${T.stamp(lastExp)}` : 'Not exported from this device yet'}</p><div class="bar"><button class="btn main" data-a="export">Export Excel file</button><button class="btn" data-a="copyprompt">Copy prompt for Claude</button></div>
    <p class="small muted">Paste the prompt to Claude along with the exported file, and add your changes at the end.</p></section>
    <section class="card"><h3>Import</h3><p>Choose an edited export, or your own .xlsx or .csv sheet. You will see every change before anything is saved.</p><input type="file" id="file" accept=".xlsx,.xls,.csv" data-f="file" aria-label="File to import"></section>
    <section class="card"><h3>Backups</h3>${bs.length ? bs.map((b, i) => h`<div class="chg"><b>${T.stamp(b.at)}</b> <span class="muted">${b.name}</span><div class="bar">${b.undone ? h`<span class="muted small">Undone</span>` : b.kind === 'restore' ? '' : h`<button class="btn sm ${i ? '' : 'main'}" data-a="undo" data-id="${b.id}">Undo this import</button>`}<button class="btn sm" data-a="restore" data-id="${b.id}">Go back to before this</button></div></div>`) : h`<p class="muted">A backup is saved before every import. The last ${S.KEEP_BACKUPS} are kept.</p>`}</section>
    <section class="card"><h3>Sync</h3>${store.mode === 'cloud' ? h`<p>Signed in as ${fb.auth.currentUser?.email}. ${syncText()}</p><button class="btn" data-a="signout">Sign out on this device</button>` : h`<p>Data is kept on this device only. Follow SETUP.md, part 2, to turn on sync.</p>`}</section>`;
}
function preview(v) {
  const { plan: p, sheets, name } = imp, F = { ...S.FIELDS };
  const NAMES = { id: 'ID', date: 'Date', course: 'Course', title: 'Task', est: 'Estimated hours', done: 'Done', started: 'Started', finished: 'Finished', breakMin: 'Break minutes', sessions: 'Sessions', notes: 'Notes', order: 'Order', isExam: 'Exam', del: 'Delete', updated: 'Updated', source: 'Source', number: 'Problem number', taskId: 'Plan task ID', taskName: 'Plan task', working: 'Working minutes', where: 'Where the time went' };
  const cb = (path, on, body) => h`<label class="c"><input type="checkbox" data-imp="${path}" ${on ? new Raw('checked') : ''}><span class="grow">${body}</span></label>`;
  const shown = (f, x) => f.key === 'taskId' && x ? v.db.tasks.get(x)?.title || p.adds.find(a => a.id === x)?.label || x : x || 'empty';
  const kept = p.changes.flatMap(c => c.fields).filter(f => !f.on).length;
  const wdCount = p.adds.flatMap(a => a.fields).filter(f => f.inferred === 'weekday').length, txt = p.adds.flatMap(a => a.fields).filter(f => f.inferred === 'text').length;
  const asked = p.adds.flatMap((a, i) => a.fields.map((f, j) => ({ a, i, f, j }))).filter(x => x.f.inferred === 'nextday');
  const total = p.adds.filter(a => a.on).length + p.changes.filter(c => c.fields.some(f => f.on)).length + p.deletes.filter(d => d.on).length;
  return h`<div class="head"><h1>Check this import</h1></div><p>${name}</p>
    <div class="card"><p><b>${p.adds.length}</b> to add, <b>${p.changes.length}</b> with differences, <b>${p.deletes.length}</b> to delete, ${p.same} unchanged.</p>
      <p class="small muted">Nothing is saved until you tap Apply. Rows missing from the file are left alone.</p>
      ${p.newCourses.length ? h`<p>New courses: ${p.newCourses.join(', ')}</p>` : ''}
      ${sheets.map((s, i) => h`<details id="map${i}" ${s.kind === 'ignore' ? new Raw('open') : ''}><summary>Sheet “${s.name}”: ${{ plan: 'plan', problems: 'problem log', ignore: 'not imported' }[s.kind]}</summary>
        <label class="f">Read as<select data-map="${i}.kind">${[['plan', 'Plan'], ['problems', 'Problem log'], ['ignore', 'Do not import']].map(([k, n]) => h`<option value="${k}" ${s.kind === k ? new Raw('selected') : ''}>${n}</option>`)}</select></label>
        ${s.kind === 'ignore' ? '' : h`<label class="f">Header row<input type="number" min="1" data-map="${i}.head" value="${s.head + 1}"></label><div class="two">${Object.keys(F[s.kind]).map(k => h`<label class="f">${NAMES[k]}<select data-map="${i}.map.${k}"><option value="">Not in the file</option>${(s.rows[s.head] || []).map((c, j) => c == null || c === '' ? '' : h`<option value="${j}" ${s.map[k] === j ? new Raw('selected') : ''}>${c}</option>`)}</select></label>`)}</div>`}</details>`)}</div>
    ${wdCount || txt || asked.length ? h`<div class="note"><b>Check how these times were read</b>
      ${wdCount ? h`<div class="q">${cb('inf.weekday', p.adds.some(a => a.fields.some(f => f.inferred === 'weekday' && f.on)), `${wdCount} times have a weekday but no date. A start uses the closest such day to the row's date; a finish uses the first such day after the start. Untick to leave them empty.`)}</div>` : ''}
      ${txt ? h`<div class="q">${cb('inf.text', p.adds.some(a => a.fields.some(f => f.inferred === 'text' && f.on)), `${txt} break times were read from the task name, such as “includes a 7 min break”. Untick to leave them empty.`)}</div>` : ''}
      ${asked.map(x => h`<div class="q">${cb(`adds.${x.i}.${x.j}`, x.f.on, `“${x.a.label}” finishes earlier than it starts. Read the finish as ${x.f.to}?`)}</div>`)}</div>` : ''}
    ${p.warnings.length ? h`<div class="note"><b>${p.warnings.length} cells need your attention</b><p class="small">These are not imported. Fix them in the file, or fill them in here later.</p>${p.warnings.map(w => h`<div class="q small">${w}</div>`)}</div>` : ''}
    ${p.deletes.length ? h`<div class="card"><h3 class="red">Delete (${p.deletes.length})</h3>${p.deletes.map((d, i) => h`<div class="chg">${cb(`deletes.${i}`, d.on, h`${d.label} <span class="muted">${d.date}</span><br><span class="small red">${d.note}</span>`)}</div>`)}</div>` : ''}
    ${p.changes.length ? h`<div class="card"><h3>Change (${p.changes.length})</h3>${kept ? h`<p class="small muted">Unticked lines keep what is in the app. Tick one to use the file instead.</p>` : ''}${p.changes.map((c, i) => h`<div class="chg"><b>${c.label}</b> <span class="muted small">${c.date}</span>${c.fields.map((f, j) => cb(`changes.${i}.${j}`, f.on, h`${f.label}: <s>${shown(f, f.from)}</s> to <b>${shown(f, f.to)}</b>${f.note && h`<br><span class="small warn">${f.note}</span>`}`))}</div>`)}</div>` : ''}
    ${p.adds.length ? h`<div class="card"><h3>Add (${p.adds.filter(a => a.on).length} of ${p.adds.length} ticked)</h3>${p.adds.map((a, i) => h`<div class="chg">${cb(`adds.${i}`, a.on, h`<b>${a.label}</b>${a.note && h`<br><span class="small warn">${a.note}</span>`}<br><span class="small muted">${a.fields.filter(f => f.on && !['title', 'course', 'order', 'source', 'number'].includes(f.key)).map(f => `${f.label} ${shown(f, f.to)}`).join(', ')}</span>`)}</div>`)}</div>` : ''}
    <div class="bar end card stick"><button class="btn" data-a="impcancel">Cancel</button><button class="btn main" data-a="impapply" ${total ? '' : new Raw('disabled')}>Apply ${total} ${total === 1 ? 'row' : 'rows'}</button></div>`;
}

// ---------- live numbers ----------
const swNow = () => W.swText(W.elapsed(W.get(), Date.now()));
function tick() {
  if (!store) return;
  const v = V();
  if (v.today !== lastDay) return dlg.open ? null : render();
  const task = id => v.db.tasks.get(id) || {}, parts = new Map(dayParts(v));
  const live = {
    today: () => T.dur(v.workedOn(v.today)), task: id => T.clock(v.work(task(id)).ms || 0), left: id => taskLeft(v, task(id)),
    sw: swNow, prob: id => T.clock(v.problemWork(v.db.problems.get(id) || {}) || 0),
  };
  for (const el of main.querySelectorAll('[data-live]')) {
    const k = el.dataset.live, id = el.dataset.id;
    if (k === 'pct') el.style.width = `${taskPct(v, task(id))}%`;
    else if (k === 'day') el.style.width = `${parts.get(id) || 0}%`;
    else { const s = live[k](id); if (el.textContent !== s) el.textContent = s; }
  }
  const y = main.querySelector('[data-sync]'); if (y) { const s = store.status(); y.textContent = s.text; y.className = `small ${s.level === 'ok' ? 'muted' : 'warn'}`; }
  document.title = v.running && v.db.tasks.has(v.running.taskId) ? `${T.clock(v.work(v.db.tasks.get(v.running.taskId)).ms)} Study tracker` : 'Study tracker';
}
setInterval(tick, 1000);
setInterval(() => { if (tab !== 'today' || document.hidden || W.get().start == null) return; const el = main.querySelector('[data-live=sw]'); if (el) el.textContent = swNow(); }, 100);
W.onOther(refresh);
setInterval(() => { if (tab === 'today' && !dlg.open && !document.hidden) render(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });

// ---------- dialogs ----------
const nextOrder = d => Math.max(0, ...V().tasks.filter(x => (x.date || null) === d).map(x => x.order || 0)) + 1;
async function taskDialog(t, date) {
  const v = V(), isNew = !t; t = t || { date, course: '', title: '', est: null, notes: '', fins: {} };
  const num = s => s === '' ? null : Number(s), w = isNew ? null : v.work(t);
  const res = await ask({
    title: isNew ? 'Add task' : 'Edit task',
    body: h`${field('Task', 'title', val(t.title))}<div class="two">${field('Date', 'date', `type="date" ${val(t.date)}`)}${courseField(v, t.course)}${field('Estimated hours', 'est', `type="number" step="any" min="0" inputmode="decimal" ${val(t.est)}`)}</div><input type="hidden" name="fit"><div data-tip data-id="${t.id || ''}">${t.done ? '' : tipFor(t)}</div>
      <label class="c"><input type="checkbox" name="isExam" ${t.isExam ? new Raw('checked') : ''}><span>Exam (shown in red)</span></label><label class="f">Notes<textarea name="notes" rows="2">${t.notes}</textarea></label>
      ${isNew ? '' : h`<div class="bar"><span class="grow">${w.ms != null ? h`<b>${T.dur(w.ms)} worked</b><br><span class="small muted">${when(t, v)}</span>` : h`<span class="muted">${w.incomplete ? 'A recorded time is missing' : 'No time recorded'}</span>`}</span><button type="button" class="btn sm" data-b="times">Adjust time</button></div>`}`,
    buttons: [...(isNew ? [] : [{ id: 'del', label: 'Delete', kind: 'danger' }]), CANCEL, { id: 'save', label: 'Save', kind: 'main' }],
    check(f, id) {
      if (id === 'del') return;
      if (!f.title.trim()) return 'Give the task a name.';
      if (f.est !== '' && !(num(f.est) >= 0)) return 'Estimated hours must be a number.';
    },
  });
  if (!res.id) return;
  if (res.id === 'del') {
    if (await confirmBox('Delete this task?', `“${t.title}” will be removed${v.ivs(t.id).length || t.started != null ? ', with its recorded times' : ''}. This cannot be undone.`, 'Delete', 'danger')) await apply(M.deleteTaskOps(V(), t.id));
    return;
  }
  const f = res.form, now = Date.now();
  const p = { title: f.title.trim(), date: f.date || null, course: M.courseName(v, f.course), est: num(f.est), isExam: !!f.isExam, notes: f.notes.trim() };
  const fit = f.fit && +f.fit === p.est ? { estFit: p.est } : {};
  if (isNew) { await apply([{ t: 'set', c: 'tasks', id: M.newId('t'), v: { ...p, ...fit, done: false, started: null, fins: {}, breakMin: null, order: nextOrder(p.date), updatedAt: now } }]); return; }
  const patch = Object.fromEntries(Object.entries(p).filter(([k, x]) => x !== (t[k] ?? (k === 'isExam' ? false : k === 'notes' ? '' : null))));
  if ('date' in patch) patch.order = nextOrder(p.date);
  if (Object.keys(patch).length) await apply([{ t: 'patch', c: 'tasks', id: t.id, v: { ...patch, ...('est' in patch ? fit : {}), updatedAt: now } }]);
  if (res.id === 'times') await timeEditor(t.id);
}

/** Lists the work as plain lines with one-tap fixes. Nothing is saved until Save. */
async function timeEditor(id) {
  const first = E.toDraft(V(), task(id)), before = E.total(first, Date.now());
  let d = first;
  const span = (a, b) => `${T.hm(a)} to ${T.hm(b)}${T.dayOf(a) === T.dayOf(b) ? '' : ` (${T.dayName(T.dayOf(b))})`}`;
  const attempt = fn => { try { fn(); } catch (e) { return e.message; } };
  const OK = { id: 'ok', label: 'OK', kind: 'main' };
  for (;;) {
    const v = V(), t = task(id), now = Date.now(); if (!t) return;
    const after = E.total(d, now), idle = !v.open.length && !d.some(s => s.open);
    let day = '';
    const r = await ask({
      title: 'Adjust time',
      body: h`<p>${t.title}</p><p><b class="num">${T.dur(after)}</b> worked${Math.abs(after - before) >= 30e3 && d !== first ? h` <span class="muted">(was ${T.dur(before)})</span>` : ''}</p>
        ${d.length ? d.map((s, i) => {
          const nx = d[i + 1], sd = T.studyDay(s.start), head = sd !== day ? h`<h3 style="margin-top:14px">${T.dayName(sd, v.today)}</h3>` : ''; day = sd;
          const len = E.length(s, now), same = nx && s.end != null && T.studyDay(nx.start) === sd;
          return h`${head}<div class="seg"><span class="grow"><b class="num">${s.end != null ? span(s.start, s.end) : `${T.hm(s.start)} to ${s.open ? 'now' : '?'}`}</b><br><span class="small ${len == null ? 'warn' : 'muted'}">${len == null ? 'stop time missing' : T.dur(len)}${s.breakMin ? `, after ${s.breakMin} min of breaks` : ''}</span></span><button type="button" class="btn sm" data-b="edit:${s.key}">Change</button></div>
            ${same ? h`<div class="gap"><span class="grow">Break, ${T.dur(nx.start - s.end)}</span><button type="button" class="btn sm" data-b="join:${s.key}">I was working</button></div>` : ''}`;
        }) : h`<p class="muted">No work recorded yet.</p>`}
        <div class="quick">${d.length ? h`<button type="button" class="btn" data-b="stop">I stopped at…</button><button type="button" class="btn" data-b="break">I took a break…</button>` : ''}<button type="button" class="btn" data-b="add">Add work time…</button>${idle ? h`<button type="button" class="btn" data-b="since">I’ve been working since…</button>` : ''}</div>`,
      buttons: [CANCEL, { id: 'save', label: 'Save', kind: 'main' }],
      check: (f, x) => x === 'save' ? E.check(d, Date.now()) : '',
    });
    if (!r.id) return;
    const [what, k] = r.id.split(':'), last = d.at(-1), ref = last ? last.end ?? now : now;
    if (what === 'save') {
      const { replaced, added } = E.diff(V(), task(id), d);
      if (replaced.length && (await ask({ title: 'Replace recorded times?', body: h`${replaced.map(([a, b]) => h`<p><s class="muted">${a}</s><br>${b || 'removed'}</p>`)}${added.map(a => h`<p>${a}<br><span class="muted">added</span></p>`)}`, buttons: [{ id: 'cancel', label: 'Back' }, { id: 'yes', label: 'Replace', kind: 'main' }] })).id !== 'yes') continue;
      const ops = E.toOps(V(), task(id), d, Date.now(), dev);
      if (ops.length && await apply(ops)) toast(`Saved. ${T.dur(after)} worked.`);
      return;
    }
    if (what === 'join') { d = E.join(d, k); continue; }
    if (what === 'stop') await ask({ title: 'When did you stop?', body: pickerHtml('at', ref, { label: 'Stopped at' }), buttons: [CANCEL, OK], check: f => attempt(() => { d = E.stopAt(d, readPicker(f, 'at')); }) });
    if (what === 'break') await ask({ title: 'When was the break?', body: h`${pickerHtml('from', ref, { label: 'Break started' })}${pickerHtml('to', ref, { label: 'Back at work' })}`, buttons: [CANCEL, OK], check: f => attempt(() => { d = E.addBreak(d, readPicker(f, 'from'), readPicker(f, 'to'), Date.now()); }) });
    if (what === 'since') await ask({ title: 'When did you start?', body: pickerHtml('at', now, { label: 'Working since' }), buttons: [CANCEL, OK], check: f => { const x = E.add(d, readPicker(f, 'at'), null), e = E.check(x, Date.now()); if (e) return e; d = x; } });
    if (what === 'add') await ask({ title: 'Add work time', body: h`${pickerHtml('from', ref, { label: 'Started' })}${pickerHtml('to', ref, { label: 'Stopped' })}`, buttons: [CANCEL, OK], check: f => { const a = readPicker(f, 'from'), b = readPicker(f, 'to'); if (b <= a) return 'It has to stop after it starts.'; const x = E.add(d, a, b), e = E.check(x, Date.now()); if (e) return e; d = x; } });
    if (what === 'edit') {
      const s = d.find(x => x.key === k);
      const q = await ask({
        title: 'Change this time', body: h`${pickerHtml('from', s.start, { label: 'Started' })}${s.open ? h`<p class="muted">Still running. To end it, use “I stopped at…”.</p>` : pickerHtml('to', s.end, { label: 'Stopped', optional: s.end == null, emptyText: 'Missing' })}${s.breakMin || s.plain ? field('Break minutes inside it', 'brk', `type="number" min="0" step="any" inputmode="decimal" ${val(s.breakMin)}`) : ''}`,
        buttons: [{ id: 'rm', label: 'Remove', kind: 'danger' }, CANCEL, OK],
        check(f, x) {
          if (x === 'rm') return;
          const a = readPicker(f, 'from'), b = s.open ? null : readPicker(f, 'to');
          if (b != null && b < a) return 'It stops before it starts.';
          if (f.brk && !(+f.brk >= 0)) return 'Break minutes must be a number.';
          let y = E.change(d, k, a, b); if (f.brk != null) y = y.map(z => z.key === k ? { ...z, breakMin: +f.brk || 0 } : z);
          const e = E.check(y, Date.now()); if (e) return e; d = y;
        },
      });
      if (q.id === 'rm') d = E.remove(d, k);
    }
  }
}

async function problemDialog(p) {
  const v = V(), isNew = !p, cur = v.current(); p = p || { date: v.today, course: cur?.course || '', source: '', number: '', taskId: cur?.id || null, fins: {}, breakMin: null, where: '' };
  const fin = M.finOf(p), auto = p.breakMin == null ? v.breakOf(p) : null;
  const opts = v.tasks.filter(t => t.id === p.taskId || !t.isExam).sort((a, b) => (b.id === p.taskId) - (a.id === p.taskId) || Math.abs(T.daysBetween(v.today, a.date || v.today)) - Math.abs(T.daysBetween(v.today, b.date || v.today)));
  const r = await ask({
    title: isNew ? 'Add problem' : 'Edit problem',
    body: h`<div class="two">${field('Source', 'source', `list="sl" autocomplete="off" placeholder="Tutorial 7" ${val(p.source)}`)}<datalist id="sl">${v.sources().map(s => h`<option value="${s}">`)}</datalist>${field('Problem number', 'number', val(p.number))}
      ${field('Date', 'date', `type="date" ${val(p.date)}`)}${courseField(v, p.course)}</div>
      <label class="f">Plan task<select name="taskId"><option value="">None</option>${opts.map(t => h`<option value="${t.id}" ${t.id === p.taskId ? new Raw('selected') : ''}>${t.course}: ${t.title}</option>`)}</select></label>
      ${pickerHtml('started', p.started, { label: 'Started', optional: true })}${pickerHtml('fin', fin, { label: 'Finished', optional: true, emptyText: v.isOpen(p) ? 'Still running' : 'Not set' })}
      ${field('Break minutes', 'breakMin', `type="number" min="0" step="any" inputmode="decimal" ${auto != null && !v.isOpen(p) ? `placeholder="${Math.round(auto / 6e3) / 10} from your pauses"` : 'placeholder="0 if you took none"'} ${val(p.breakMin)}`)}
      ${field('Where the time went (one line, optional)', 'where', `maxlength="200" ${val(p.where)}`)}`,
    buttons: [...(isNew ? [] : [{ id: 'del', label: 'Delete', kind: 'danger' }]), CANCEL, { id: 'save', label: 'Save', kind: 'main' }],
    check(f, id) {
      if (id === 'del') return;
      if (!f.source.trim() && !f.number.trim()) return 'Enter a source or a problem number.';
      const s = readPicker(f, 'started'), e = readPicker(f, 'fin');
      if (s != null && e != null && e < s) return 'It finishes before it starts.';
      if (f.breakMin !== '' && !(+f.breakMin >= 0)) return 'Break minutes must be a number.';
      if (s != null && e != null && +f.breakMin * 60e3 > e - s) return 'The breaks are longer than the whole problem.';
    },
  });
  if (!r.id) return;
  if (r.id === 'del') { if (await confirmBox('Delete this problem?', 'Its recorded times go too. This cannot be undone.', 'Delete', 'danger')) await apply([{ t: 'del', c: 'problems', id: p.id }]); return; }
  const f = r.form, s = readPicker(f, 'started'), e = readPicker(f, 'fin'), b = f.breakMin === '' ? null : +f.breakMin, over = [];
  if (p.started != null && s !== p.started) over.push(`Started: ${T.stamp(p.started)} to ${T.stamp(s) || 'empty'}`);
  if (fin != null && e !== fin) over.push(`Finished: ${T.stamp(fin)} to ${T.stamp(e) || 'empty'}`);
  if (p.breakMin != null && b !== p.breakMin) over.push(`Break minutes: ${p.breakMin} to ${b ?? 'empty'}`);
  if (over.length && (await ask({ title: 'Replace recorded times?', body: h`${over.map(o => h`<p>${o}</p>`)}`, buttons: [CANCEL, { id: 'yes', label: 'Replace', kind: 'main' }] })).id !== 'yes') return;
  const d = { source: f.source.trim(), number: f.number.trim(), date: f.date || null, course: M.courseName(v, f.course), taskId: f.taskId || null, started: s, breakMin: b, where: f.where.trim(), leaveEmpty: false, updatedAt: Date.now() };
  if (e !== fin) { d.fins = e == null ? {} : { hand: e }; if (e == null && fin != null) d.unknownFin = true; }
  await apply([isNew ? { t: 'set', c: 'problems', id: M.newId('p'), v: { fins: {}, timed: false, ...d } } : { t: 'patch', c: 'problems', id: p.id, v: d }]);
}

/** Starting while another task runs asks first. Returns null if cancelled, else the time to start from. */
async function okToStart(v, t) {
  const other = v.open.find(i => i.taskId !== t.id);
  if (other && !await confirmBox('Pause the current task?', `“${v.db.tasks.get(other.taskId)?.title || 'Another task'}” is running. Pause it and start “${t.title}”?`, 'Pause and start')) return null;
  const s = M.looseStart(v, t);
  if (s != null) {
    const r = await ask({ title: 'Count from the recorded start?', body: h`<p>This task already says it started ${T.stamp(s)}, with no finish time.</p>`, buttons: [CANCEL, { id: 'now', label: 'Start from now' }, { id: 'then', label: `Count from ${T.hm(s)}`, kind: 'main' }] });
    if (!r.id) return null;
    if (r.id === 'then') return s;
  }
  return undefined;
}

// ---------- actions ----------
const task = id => store.db.tasks.get(id);
const act = {
  tab(d) { if (tab !== d.id) { tab = d.id; history.replaceState(null, '', '#' + tab); scrollTo(0, 0); } render(); },
  week(d) {
    const now = weekStart(V().today), from = weekAt || now, to = +d.n ? T.addDays(from, 7 * d.n) : now;
    weekAt = to === now ? '' : to; render(to > from ? 1 : -1);
  },
  async start(d) {
    const from = await okToStart(V(), task(d.id)); if (from === null) return;
    const v = V(); await apply(M.startOps(v, task(d.id), v.now, dev, from ?? v.now)); navigator.storage?.persist?.();
  },
  sw(d) {
    const s = W.get(), now = Date.now();
    W.put(d.n === 'reset' ? W.ZERO : d.n === 'lap' ? W.lap(s, now) : W.toggle(s, now)); render();
    if (d.n === 'reset') toast('Stopwatch reset.', 'Undo', () => { W.put(s); render(); });
  },
  async swsave() {
    const v = V(), s0 = W.get(), at = Date.now(), all = W.runs(s0, at), twice = W.total(all) - W.total(W.without(all, W.recorded(v)));
    let l;
    const r = await ask({
      title: 'Count toward a course', body: h`<p><b class="num">${T.dur(W.total(all))}</b> on the stopwatch</p>${courseField(v, v.current()?.course || '')}${field('What did you work on?', 'title', `${val('Stopwatch session')} maxlength="200"`)}
        ${twice >= 60e3 ? h`<label class="c"><input type="checkbox" name="skip" checked><span>Leave out ${T.dur(twice)} that your task timers already recorded</span></label>` : ''}`,
      buttons: [CANCEL, { id: 'ok', label: 'Add time', kind: 'main' }],
      check(f) {
        if (!f.course.trim()) return 'Choose a course.';
        const now = Date.now(); l = W.runs(W.get(), now); if (f.skip) l = W.without(l, W.recorded(M.view(store.db, now)));
        if (W.total(l) < 60e3) return 'There is less than a minute to add.';
      },
    });
    if (!r.id) return;
    const now = Date.now(), w = V(), day = T.studyDay(l[0][0]), course = M.courseName(w, r.form.course), kept = W.get();
    const ops = W.saveOps(l, { course, title: r.form.title.trim() || 'Stopwatch session' }, nextOrder(day), now, dev);
    if (!await apply(ops)) return;
    W.put(W.ZERO); render();
    toast(`${T.dur(W.total(l))} added to ${course}.`, 'Undo', async () => {
      if (!await apply(ops.map(({ c, id }) => ({ t: 'del', c, id })).reverse())) return;
      if (W.elapsed(W.get(), Date.now()) === 0) W.put(kept.start == null ? kept : W.toggle(kept, now)); // do not wipe one started since
      render();
    });
  },
  async spread() {
    const show = { course, hours: n => hours(Math.round(n * 10) / 10) }; let cap = LONG_DAY;
    for (;;) {
      const v = V(), res = spread(v, { cap }), n = res.moves.length;
      const r = await ask({
        title: 'Spread overdue tasks', body: h`${field('Most hours in one day', 'cap', `type="number" min="1" max="18" step="any" inputmode="decimal" ${val(cap)}`)}${spreadHtml(v, res, show)}`,
        buttons: [CANCEL, { id: 'again', label: 'Update' }, ...(n ? [{ id: 'ok', label: `Move ${n} ${n === 1 ? 'task' : 'tasks'}`, kind: 'main' }] : [])],
        check: (f, id) => !(+f.cap >= 1 && +f.cap <= 18) ? 'Enter 1 to 18 hours.' : id === 'ok' && +f.cap !== cap ? 'You changed the hours. Tap Update to see the new plan first.' : '',
      });
      if (!r.id) return;
      if (r.id === 'again') { cap = +r.form.cap; continue; }
      if (await apply(moveOps(V(), res.moves, Date.now()))) toast(`Moved ${n} ${n === 1 ? 'task' : 'tasks'}.`, 'Undo', () => apply(undoOps(res.moves, Date.now())));
      return;
    }
  },
  async pause() { const v = V(); await apply(M.pauseOps(v, v.now, dev)); },
  async done(d) {
    const t = task(d.id); let v = V(), keepFinish = false; const at = M.stopTime(v, t.id, v.now), f = M.finOf(t);
    if (f != null && at != null && T.stamp(at) !== T.stamp(f)) {
      const r = await ask({ title: 'Replace the finish time?', body: h`<p>This task already has a finish time: ${T.stamp(f)}.</p>`, buttons: [CANCEL, { id: 'keep', label: 'Keep it' }, { id: 'new', label: `Use ${T.stamp(at)}`, kind: 'main' }] });
      if (!r.id) return render(); keepFinish = r.id === 'keep';
    }
    v = V(); const at2 = M.stopTime(v, t.id, v.now);
    await apply(M.doneOps(v, t, v.now, dev, { keepFinish }));
    const none = at2 == null && M.finOf(t) == null;
    toast(none ? 'Done. No finish time was recorded.' : at2 != null && at2 !== v.now && !keepFinish ? `Done. Finished at your last pause, ${T.hm(at2)}.` : 'Done.', none ? 'Add times' : 'Undo', none ? () => timeEditor(d.id) : () => apply([{ t: 'patch', c: 'tasks', id: t.id, v: { done: false, fins: t.fins || {}, updatedAt: Date.now() } }]));
  },
  async tick(d) { if (task(d.id).done) await apply([{ t: 'patch', c: 'tasks', id: d.id, v: { done: false, updatedAt: Date.now() } }]); else await act.done(d); },
  async next(d) {
    const t = task(d.id); let v = V(); const cur = v.openProblem(t.id), last = cur || v.problems.find(p => p.taskId === t.id && p.timed);
    let info = { source: last?.source, number: M.nextNumber(last?.number) };
    if (v.open.some(i => i.taskId !== t.id) && await okToStart(v, t) === null) return;
    if (!last) {
      const r = await ask({ title: 'First problem', body: h`${field('Source', 'source', `placeholder="Tutorial 7" list="sl" autocomplete="off"`)}<datalist id="sl">${v.sources(t.course).map(s => h`<option value="${s}">`)}</datalist>${field('Problem number', 'number', 'inputmode="numeric" value="1"')}<p class="small muted">After this, Next problem is one tap and counts up by itself.</p>`, buttons: [CANCEL, { id: 'go', label: 'Start', kind: 'main' }] });
      if (!r.id) return; info = { source: r.form.source.trim(), number: r.form.number.trim() };
    }
    v = V(); const { ops, id } = M.nextProblemOps(v, t, info, v.now, dev); await apply(ops);
    if (last) toast(`Now on ${info.source || 'the next problem'}${info.number ? `, problem ${info.number}` : ''}.`, info.number ? 'Edit' : 'Add number', () => problemDialog(store.db.problems.get(id)));
  },
  async endprob(d) {
    const v = V(), p = v.openProblem(d.id); if (!p) return;
    const at = M.stopTime(v, d.id, v.now); if (at == null) return toast('Set the missing stop time first.');
    await apply([...(at === v.now ? M.pauseOps(v, v.now, dev) : []), ...M.finishProblemOps(p, Math.max(at, p.started), dev, v.now)]);
    toast('Problem finished. The timer is paused until your next one.', 'Add a note', () => act.where({ id: p.id }));
  },
  async where(d) {
    const p = store.db.problems.get(d.id), r = await ask({ title: 'Where did the time go?', body: field(`${p.source || 'Problem'}${p.number ? `, problem ${p.number}` : ''}`, 'w', `maxlength="200" ${val(p.where)}`), buttons: [CANCEL, { id: 'ok', label: 'Save', kind: 'main' }] });
    if (r.id) await apply([{ t: 'patch', c: 'problems', id: p.id, v: { where: r.form.w.trim(), updatedAt: Date.now() } }]);
  },
  add: d => taskDialog(null, d.date), edit: d => taskDialog(task(d.id)), times: d => timeEditor(d.id), addprob: () => problemDialog(null), editprob: d => problemDialog(store.db.problems.get(d.id)),
  async est(d) {
    const t = task(d.id), r = await ask({ title: 'Estimated hours', body: h`${field(t.title, 'e', `type="number" step="any" min="0" inputmode="decimal" ${val(t.est)}`)}<input type="hidden" name="fit"><div data-tip data-id="${t.id}">${t.done ? '' : tipFor(t)}</div>`, buttons: [CANCEL, { id: 'ok', label: 'Save', kind: 'main' }], check: f => f.e !== '' && !(+f.e >= 0) ? 'Enter a number.' : '' });
    if (r.id) await apply([{ t: 'patch', c: 'tasks', id: t.id, v: { est: r.form.e === '' ? null : +r.form.e, ...(r.form.fit && r.form.fit === r.form.e ? { estFit: +r.form.e } : {}), updatedAt: Date.now() } }]);
  },
  async move(d) {
    const t = task(d.id), td = V().today;
    const r = await ask({ title: 'Move to', body: h`<p>${t.title}</p>${field('Date', 'd', `type="date" ${val(t.date)}`)}`, buttons: [CANCEL, { id: 'today', label: 'Today' }, { id: 'tom', label: 'Tomorrow' }, { id: 'ok', label: 'Move', kind: 'main' }], check: (f, id) => id === 'ok' && !f.d ? 'Choose a date.' : '' });
    if (!r.id) return; const date = r.id === 'today' ? td : r.id === 'tom' ? T.addDays(td, 1) : r.form.d; if (date === t.date) return;
    await apply([{ t: 'patch', c: 'tasks', id: t.id, v: { date, order: Math.max(0, ...V().tasks.filter(x => x.date === date).map(x => x.order || 0)) + 1, updatedAt: Date.now() } }]);
  },
  up: d => shift(d.id, -1), down: d => shift(d.id, 1),
  async keeprun(d) {
    const v = V();
    for (const iv of v.open) if (iv.id !== d.id) {
      const t = v.db.tasks.get(iv.taskId);
      const r = await ask({ title: 'When did this one stop?', body: h`<p>“${t?.title}” started ${T.stamp(iv.start)}.</p>${pickerHtml('e', null, { label: 'Stopped at' })}`, buttons: [CANCEL, { id: 'none', label: 'Leave empty' }, { id: 'ok', label: 'Save', kind: 'main' }],
        check: (f, id) => { if (id !== 'ok') return; const x = readPicker(f, 'e'); return x == null ? 'Set a time, or leave it empty.' : x < iv.start ? 'That is before it started.' : ''; } });
      if (!r.id) return;
      await apply([{ t: 'patch', c: 'intervals', id: iv.id, v: r.id === 'none' ? { unknownEnd: true } : { ends: { hand: readPicker(r.form, 'e') } } }]);
    }
  },
  pick: d => apply([{ t: 'patch', c: d.c, id: d.id, v: { [d.c === 'intervals' ? 'ends' : 'fins']: { hand: +d.ms } } }]),
  okwith: d => apply([{ t: 'patch', c: d.c, id: d.id, v: { okWith: [...(store.db[d.c].get(d.id).okWith || []), d.other] } }]),
  leave: d => apply([{ t: 'patch', c: d.c, id: d.id, v: { leaveEmpty: true } }]),

  async copyprompt() {
    try { await navigator.clipboard.writeText(CLAUDE_PROMPT); toast('Prompt copied. Paste it to Claude with the exported file.'); }
    catch { await ask({ title: 'Copy this prompt', body: h`<label class="f">Prompt for Claude<textarea rows="12" readonly>${CLAUDE_PROMPT}</textarea></label>`, buttons: [{ id: 'cancel', label: 'Close' }] }); }
  },
  async export() {
    const X = await sheetJs(), v = V();
    const blob = new Blob([X.write(S.toWorkbook(X, v), { type: 'array', bookType: 'xlsx' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const name = `study-tracker ${T.stamp(v.now).replace(':', '.')}.xlsx`, a = document.createElement('a');
    const file = new File([blob], name, { type: blob.type });
    let shared = false;
    if (dev.startsWith('phone') && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); shared = true; } catch (e) { if (e.name === 'AbortError') return; }
    }
    if (!shared) { a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
    localStorage.setItem('exported', v.now); render(); toast(`Exported ${name}`);
  },
  snooze() { try { localStorage.setItem('snoozed', Date.now()); } catch { } render(); toast('You will be reminded in 2 days.'); },
  find(d) {
    if (d.n === 'clear') find = { q: '', course: '', open: false };
    else if (d.n === 'open') find.open = !find.open;
    else find.course = find.course === d.c ? '' : d.c;
    render();
  },
  impcancel() { imp = null; render(); },
  async impapply() {
    const v = V(), ops = S.importOps(v, imp.plan, v.now); if (!ops.length) return;
    const p = imp.plan, n = [p.adds.filter(a => a.on).length + ' added', p.changes.filter(c => c.fields.some(f => f.on)).length + ' changed', p.deletes.filter(d => d.on).length + ' deleted'].join(', ');
    const bk = S.backupOps(store.db, ops, `before importing ${imp.name} (${n})`, v.now), id = bk.findLast(o => o.c === 'backups' && o.t === 'set').id;
    if (!await apply([...bk, ...ops])) return;
    imp = null; tab = 'plan'; history.replaceState(null, '', '#plan'); scrollTo(0, 0); render(); toast(`Import saved: ${n}.`, 'Undo', () => act.undo({ id }));
  },
  async undo(d) {
    try {
      let u = S.undoOps(store.db, d.id);
      if (u.later.length) {
        const names = [...new Set(u.later.map(x => x.c === 'intervals' ? store.db.tasks.get(x.r.taskId)?.title || 'A session' : recName(x.r)))];
        const r = await ask({ title: 'Some rows changed after this import', body: h`${names.slice(0, 8).map(n => h`<p>${n}</p>`)}${names.length > 8 ? h`<p>and ${names.length - 8} more</p>` : ''}<p class="muted">Undoing these too would lose what you recorded since.</p>`, buttons: [CANCEL, { id: 'all', label: 'Undo everything', kind: 'danger' }, { id: 'rest', label: 'Keep these, undo the rest', kind: 'main' }] });
        if (!r.id) return; if (r.id === 'all') u = S.undoOps(store.db, d.id, true);
      }
      if (await apply(u.ops)) toast('Import undone.');
    } catch (e) { toast(e.message); }
  },
  async restore(d) {
    try {
      const ops = S.restoreOps(store.db, d.id); if (!ops.length) return toast('Nothing has changed since then.');
      if (!await confirmBox('Go back to this backup?', `Everything recorded after ${T.stamp(store.db.backups.get(d.id).at)} will be removed. A backup of the current data is saved first.`, 'Go back', 'danger')) return;
      const now = Date.now(), bk = S.backupOps(store.db, ops, 'before going back to an older backup', now); bk.findLast(o => o.c === 'backups' && o.t === 'set').v.kind = 'restore';
      if (await apply([...bk, ...ops])) toast('Restored.');
    } catch (e) { toast(e.message); }
  },
  async signout() {
    if (store.pending() && !await confirmBox('Some changes have not synced', 'Signing out now deletes them from this device. Connect to the internet and wait for “Synced” first.', 'Sign out anyway', 'danger')) return;
    await fb.signOut(); location.reload();
  },
};
async function shift(id, by) {
  const t = task(id), l = V().tasks.filter(x => (x.date || '') === (t.date || '')), i = l.findIndex(x => x.id === id), j = i + by; if (j < 0 || j >= l.length) return;
  [l[i], l[j]] = [l[j], l[i]];
  await apply(l.flatMap((x, k) => x.order === k + 1 ? [] : [{ t: 'patch', c: 'tasks', id: x.id, v: { order: k + 1, updatedAt: Date.now() } }]));
}
let xp;
const sheetJs = () => xp ||= new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'vendor/xlsx.full.min.js'; s.onload = () => ok(window.XLSX); s.onerror = () => { xp = null; no(new Error('The spreadsheet library did not load.')); }; document.head.append(s); });
async function openFile(file) {
  try {
    const X = await sheetJs(), sheets = S.readFile(X, await file.arrayBuffer(), file.name).map(s => ({ ...s, ...S.detect(s) }));
    imp = { name: file.name, sheets }; rebuild(); scrollTo(0, 0);
  } catch (e) { imp = null; render(); toast(`Could not read that file: ${e.message}`); }
}
function rebuild() { imp.plan = S.buildImport(V(), imp.sheets); render(); }

document.addEventListener('click', async e => {
  const el = e.target.closest('[data-a]'); if (!el || el.disabled) return;
  if (el.type === 'checkbox') e.preventDefault(); // the saved data decides whether it shows as ticked
  if (document.body.dataset.busy) return;
  document.body.dataset.busy = '1';
  try { await act[el.dataset.a]({ ...el.dataset }); } catch (err) { console.error(err); toast(`Something went wrong: ${err.message}`); } finally { delete document.body.dataset.busy; }
});
document.addEventListener('change', async e => {
  const d = e.target.dataset, x = e.target.value;
  if (d.f === 'course' || d.f === 'source') { filt[d.f] = x; render(); }
  else if (d.f === 'stat') { statCourse = x; render(); }
  else if (d.f === 'target') await apply([{ t: 'set', c: 'settings', id: 'main', v: { ...V().settings, targetDate: x || null } }]);
  else if (d.f === 'file' && e.target.files[0]) await openFile(e.target.files[0]);
  else if (d.imp) {
    const [k, i, j] = d.imp.split('.'), on = e.target.checked, p = imp.plan;
    if (k === 'inf') p.adds.forEach(a => a.fields.forEach(f => { if (f.inferred === i) f.on = on; }));
    else if (j != null) p[k][i].fields[j].on = on; else p[k][i].on = on;
    const y = scrollY; render(); scrollTo(0, y);
  } else if (d.map) {
    const [i, k, f] = d.map.split('.'), s = imp.sheets[i];
    if (k === 'kind') { const m = S.detect({ ...s, name: x === 'problems' ? 'problem log' : 'plan' }); s.kind = x; if (x !== 'ignore') { s.map = m.map; s.head = m.head; } }
    else if (k === 'head') s.head = Math.max(0, (+x || 1) - 1);
    else if (x === '') delete s.map[f]; else s.map[f] = +x;
    rebuild();
  }
});
const tipFor = ({ id, course, title, est, estFit }) => fitted({ est, estFit }) ? '' : suggestHtml(suggest(V(), { course: course || '', title: title || '', est, skipId: id }));
/** Keeps the estimate tip in step with what is typed. Taking the tip hides it, so it is not applied twice. */
dlg.addEventListener('input', () => {
  const box = dlg.querySelector('[data-tip]'), f = dlg.querySelector('form'); if (!box) return;
  const t = store.db.tasks.get(box.dataset.id) || {}, e = f.est || f.e;
  box.innerHTML = t.done ? '' : out(tipFor({ id: t.id, course: f.course ? f.course.value : t.course, title: f.elements.title ? f.elements.title.value : t.title, est: e.value === '' ? null : +e.value, estFit: f.fit.value ? +f.fit.value : t.estFit }));
});
dlg.addEventListener('click', e => {
  const b = e.target.closest('[data-fill]'); if (!b) return;
  const i = dlg.querySelector('[name=est], [name=e]'); i.value = dlg.querySelector('[name=fit]').value = b.dataset.fill; b.closest('[data-tip]').innerHTML = ''; i.focus();
});
/** Redraws only what comes after the search box. Replacing the box itself would break typing on phone keyboards. */
function redrawAfter(live, fresh, box) {
  const a = [...live.children].find(x => x.contains(box)), b = [...fresh.children].find(x => x.id === box.id || x.querySelector('#' + box.id));
  while (a.nextSibling) a.nextSibling.remove();
  while (b.nextSibling) live.append(b.nextSibling);
  if (a !== box) redrawAfter(a, b, box);
}
document.addEventListener('input', e => {
  if (e.target.id !== 'find-q') return;
  find.q = e.target.value;
  const fresh = document.createElement('div'); fresh.innerHTML = out(plan(V())); redrawAfter(main, fresh, e.target);
});
addEventListener('hashchange', () => { tab = location.hash.slice(1); render(); });
addEventListener('online', refresh); addEventListener('offline', refresh);

// ---------- opening ----------
async function signIn() {
  main.innerHTML = out(h`<form class="card" id="login" style="max-width:420px;margin:8vh auto"><h1>Sign in</h1><p class="muted">Once on each device.</p>${field('Email', 'email', 'type="email" autocomplete="username" required')}${field('Password', 'pw', 'type="password" autocomplete="current-password" required')}<p class="err" role="alert"></p><button class="btn main">Sign in</button></form>`);
  return new Promise(ok => { $('#login').onsubmit = async e => {
    e.preventDefault(); const f = e.target, er = f.querySelector('.err'); er.textContent = '';
    try { ok((await fb.signIn(f.email.value.trim(), f.pw.value)).user); }
    catch (x) { er.textContent = /network/.test(x.code) ? 'You need to be online to sign in.' : /too-many/.test(x.code) ? 'Too many tries. Wait a few minutes.' : /credential|password|user-not|email/.test(x.code) ? 'That email or password is not right.' : `Could not sign in: ${x.code || x.message}`; }
  }; });
}
/** Never sit silently on "Opening your data": after 12 seconds, say what is being waited for. */
const slow = what => setTimeout(() => {
  main.innerHTML = out(h`<div class="card"><h1>Still waiting</h1><p>The app is waiting for ${what}. It will open by itself if the answer arrives.</p>
    <p class="muted">If it does not: close other tabs that have this app open, check your connection, turn off any ad blocker or VPN for this page, then reload.</p><button class="btn main" onclick="location.reload()">Reload</button></div>`);
}, 12000);
async function boot() {
  window.appStarted = true; // from here on, errors are shown by this file, not by index.html
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.warn('Offline mode is not available', e));
  if (!firebaseConfig) store = await localStore({ onChange: refresh });
  else {
    let wait = slow('Firebase to check whether you are signed in');
    let user;
    try { fb = await firebase(firebaseConfig); user = await fb.user(); } finally { clearTimeout(wait); }
    user ||= await signIn();
    main.innerHTML = '<p class="muted pad">Opening your data</p>';
    wait = slow('your data from the Firestore database');
    try { store = await cloudStore(fb, user.uid, { onChange: refresh, onError: e => { console.error(e); if (store) toast(e.code === 'not-found' ? 'A row you changed here was deleted on another device.' : e.code === 'permission-denied' ? 'Not saved: the database refused it. Check the rules in SETUP.md, part 2.' : `Sync problem: ${e.message}`); } }); } finally { clearTimeout(wait); }
    render();
    if (!localStorage.getItem('moved')) {
      const local = await localStore(), n = local.db.tasks.size + local.db.problems.size;
      if (n && await confirmBox('Copy this device’s data?', `${local.db.tasks.size} tasks and ${local.db.problems.size} problems were saved here before sync was on. Copy them to your account?`, 'Copy'))
        await apply([...M.DATA, 'backups', 'chunks'].flatMap(c => [...local.db[c]].filter(([id]) => !store.db[c].has(id)).map(([id, { id: _, ...x }]) => ({ t: 'set', c, id, v: x }))));
      local.close(); localStorage.setItem('moved', '1');
    }
  }
  render();
}
boot().catch(e => { console.error(e); main.innerHTML = out(h`<div class="card"><h1>Could not open your data</h1><p>${e.code === 'permission-denied' ? 'The database refused access. Check the rules in SETUP.md, part 2.' : e.message}</p><button class="btn main" onclick="location.reload()">Try again</button></div>`); });
