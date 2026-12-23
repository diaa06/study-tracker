// Spreadsheet export, import preview, and undo. Works on plain rows; SheetJS only reads and writes the file.
import { DATA, view, finOf, endOf, endState, newId, deleteTaskOps, applyTo, cloneDb, MAX_PLAIN_SPAN } from './model.js';
import { stamp, parseStamp, fromWall, validDay, dayOf, addDays, daysBetween } from './time.js';

export const PLAN_COLS = ['id', 'date', 'course', 'task', 'estimated hours', 'done', 'started', 'finished', 'break minutes', 'sessions', 'notes', 'order', 'is_exam', 'delete', 'actual hours (calculated)', 'updated (do not edit)'];
export const PROB_COLS = ['id', 'date', 'course', 'source', 'problem number', 'plan task id', 'plan task', 'started', 'finished', 'break minutes', 'working minutes (calculated)', 'where the time went', 'delete', 'updated (do not edit)'];
const r1 = n => Math.round(n * 10) / 10, r2 = n => Math.round(n * 100) / 100;
const yn = b => (b ? 'yes' : 'no');

// ---------- export ----------
export function sessionsText(v, id) {
  return v.sessions(id).map(s => s.list.map(iv => {
    const st = endState(iv);
    return `${stamp(iv.start)} - ${st === 'closed' ? stamp(endOf(iv)) : st === 'open' ? 'running' : '?'}`;
  }).join('; ')).join('\n');
}
const probBreak = (v, p) => { const b = v.isOpen(p) ? null : v.breakOf(p); return b == null ? '' : r1(b / 60e3); };
export function exportRows(v) {
  const plan = v.tasks.map(t => {
    const w = v.work(t);
    return [t.id, t.date || '', t.course || '', t.title || '', t.est ?? '', yn(t.done), stamp(v.startedOf(t)), stamp(finOf(t)),
      v.plainBreak(t) ?? '', sessionsText(v, t.id), t.notes || '', t.order ?? '', yn(t.isExam), '', w.ms == null || w.incomplete ? '' : r2(w.ms / 3600e3), stamp(t.updatedAt)];
  });
  const problems = [...v.problems].reverse().map(p => {
    const w = v.isOpen(p) ? null : v.problemWork(p);
    return [p.id, p.date || '', p.course || '', p.source || '', p.number || '', p.taskId || '', v.db.tasks.get(p.taskId)?.title || '',
      stamp(p.started), stamp(finOf(p)), probBreak(v, p), w == null ? '' : r1(w / 60e3), p.where || '', '', stamp(p.updatedAt)];
  });
  return { plan: [PLAN_COLS, ...plan], problems: [PROB_COLS, ...problems] };
}
export function toWorkbook(X, v) {
  const { plan, problems } = exportRows(v), wb = X.utils.book_new();
  const add = (rows, name, w) => {
    const ws = X.utils.aoa_to_sheet(rows);
    ws['!cols'] = w.map(wch => ({ wch }));
    ws['!autofilter'] = { ref: ws['!ref'] };
    X.utils.book_append_sheet(wb, ws, name);
  };
  add(plan, 'Plan', [16, 11, 12, 48, 9, 6, 17, 17, 8, 40, 30, 6, 8, 7, 9, 17]);
  add(problems, 'Problem log', [16, 11, 12, 16, 9, 16, 30, 17, 17, 8, 9, 36, 7, 17]);
  return wb;
}

// ---------- reading ----------
export function readFile(X, buf, name) {
  const csv = /\.(csv|tsv|txt)$/i.test(name);
  const wb = csv ? X.read(new TextDecoder().decode(buf), { type: 'string', raw: true }) : X.read(buf, { type: 'array' });
  const off = wb.Workbook?.WBProps?.date1904 ? 1462 : 0;
  return wb.SheetNames.map(n => {
    const ws = wb.Sheets[n];
    const rows = X.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: true });
    const base = ws['!ref'] ? X.utils.decode_range(ws['!ref']).s : { r: 0, c: 0 };
    for (const m of ws['!merges'] || []) { // a merged date cell applies to every row it covers
      const val = rows[m.s.r - base.r]?.[m.s.c - base.c];
      for (let r = m.s.r; r <= m.e.r; r++) if (rows[r - base.r]) rows[r - base.r][m.s.c - base.c] = val;
    }
    return { name: csv ? name.replace(/\.\w+$/, '') : n, rows, off };
  });
}
export const FIELDS = {
  plan: { id: ['id'], date: ['date', 'day'], course: ['course', 'subject'], title: ['task', 'title', 'topic', 'what'],
    est: ['estimated hours', 'estimate', 'est', 'est hours', 'hours'], done: ['done', 'complete', 'completed', 'status'],
    started: ['started', 'start', 'start time'], finished: ['finished', 'finish', 'end', 'ended', 'end time'], breakMin: ['break minutes', 'breaks', 'break'],
    sessions: ['sessions'], notes: ['notes', 'note', 'comments'], order: ['order'], isExam: ['is exam', 'exam'], del: ['delete'], updated: ['updated'] },
  problems: { id: ['id'], date: ['date', 'day'], course: ['course', 'subject'], source: ['source', 'sheet', 'tutorial'],
    number: ['problem number', 'problem', 'number', 'no', 'question'], taskId: ['plan task id', 'task id'], taskName: ['plan task', 'linked task', 'task'],
    started: ['started', 'start', 'start time'], finished: ['finished', 'finish', 'end', 'ended', 'end time'], breakMin: ['break minutes', 'breaks', 'break'],
    working: ['working minutes', 'working', 'minutes', 'time'], where: ['where the time went', 'notes', 'note', 'comments'], del: ['delete'], updated: ['updated'] },
};
const norm = s => String(s ?? '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
export function detect(sheet) {
  const score = kind => {
    let best = { n: 0, head: 0, map: {} };
    sheet.rows.slice(0, 20).forEach((row, i) => {
      const heads = (row || []).map(norm), map = {}, used = new Set();
      const longest = Math.max(...Object.values(FIELDS[kind]).map(a => a.length));
      for (let k = 0; k < longest; k++) for (const [f, al] of Object.entries(FIELDS[kind])) {
        if (map[f] != null || !al[k]) continue;
        const c = heads.findIndex((h, j) => h === al[k] && !used.has(j));
        if (c >= 0) { map[f] = c; used.add(c); }
      }
      const n = Object.keys(map).length;
      if (n > best.n) best = { n, head: i, map };
    });
    return best;
  };
  const a = score('plan'), b = score('problems');
  const named = /problem|log/i.test(sheet.name) ? 'problems' : /plan|schedule/i.test(sheet.name) ? 'plan' : null;
  let kind = named || (b.n > a.n ? 'problems' : 'plan');
  let best = kind === 'plan' ? a : b;
  if (best.n < 3) { kind = 'ignore'; best = a; }
  return { kind, head: best.head, map: best.map };
}

// ---------- cell parsing: returns null (blank) | {val, show, note?, inferred?} | {err} ----------
const blank = c => c == null || (typeof c === 'string' && !c.trim());
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const wd = day => new Date(Date.parse(day)).getUTCDay();
const ymd = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const serial = n => { const d = new Date(Math.round((n - 25569) * 86400) * 1000); return { day: d.toISOString().slice(0, 10), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() }; };

export function parseDate(c, today, off = 0) {
  if (blank(c)) return null;
  const good = (day, note) => validDay(day) ? { val: day, show: day, note } : { err: `date "${c}" does not exist` };
  if (typeof c === 'number') return c > 20000 && c < 90000 ? good(serial(c + off).day) : { err: `date "${c}" not understood` };
  const s = String(c).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s);
  if (m) return good(ymd(+m[1], +m[2], +m[3]));
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return good(ymd(+m[3], +m[2], +m[1]), +m[2] <= 12 && +m[1] <= 12 ? 'read as day/month' : undefined);
  m = /^(?:([a-z]{3})[a-z]*\.?,?\s+)?(?:(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})[a-z]*|([a-z]{3})[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?)\.?,?(?:\s+(\d{4}))?$/i.exec(s);
  if (m) {
    const mon = MON.indexOf((m[3] || m[4]).toLowerCase()) + 1, d = +(m[2] || m[5]), w = m[1] ? WD.indexOf(m[1].toLowerCase()) : -1;
    if (!mon) return { err: `date "${s}" not understood` };
    if (m[6]) return good(ymd(+m[6], mon, d));
    // No year: the closest year to today, and if a weekday is given it has to match.
    const y0 = +today.slice(0, 4);
    const opts = [y0 - 1, y0, y0 + 1].map(y => ymd(y, mon, d)).filter(x => validDay(x) && Math.abs(daysBetween(today, x)) <= 184 && (w < 0 || wd(x) === w))
      .sort((a, b) => Math.abs(daysBetween(today, a)) - Math.abs(daysBetween(today, b)));
    return opts.length ? { val: opts[0], show: opts[0] } : { err: `date "${s}": the weekday does not match a nearby year` };
  }
  return { err: `date "${s}" not understood` };
}

/** ctx: {day: the row's date, after: the start time when reading a finish, now, off} */
export function parseMoment(c, ctx) {
  if (blank(c)) return null;
  const { day, after, now, off = 0 } = ctx;
  const mk = (d, h, mi, s, inferred) => {
    const [y, mo, dd] = d.split('-').map(Number), r = fromWall(y, mo, dd, h, mi, s || 0);
    if (!r) return { err: `time "${c}" does not exist in Cairo (clock change)` };
    if (r.ms > now) return { err: `time "${c}" would be in the future (${stamp(r.ms)})` };
    return { val: r.ms, show: stamp(r.ms), inferred, note: r.ambiguous ? 'this hour happened twice (clock change); read as the first' : undefined };
  };
  let w = null, h, mi, s = 0;
  if (typeof c === 'number') {
    if (c >= 20000) { const x = serial(c + off); return mk(x.day, x.h, x.mi, x.s); }
    if (c < 0 || c >= 1) return { err: `time "${c}" not understood` };
    ({ h, mi, s } = serial(25569 + c));
  } else {
    const t = String(c).trim(), full = parseStamp(t);
    if (full) return mk(t.slice(0, 10), ...t.slice(11).trim().split(':').map(Number));
    const m = /^(?:([a-z]{3})[a-z]*\.?,?\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(t);
    if (!m || (m[1] && WD.indexOf(m[1].toLowerCase()) < 0)) return { err: `time "${t}" not understood` };
    w = m[1] ? WD.indexOf(m[1].toLowerCase()) : null;
    h = +m[2]; mi = +m[3]; s = +(m[4] || 0);
    if (m[5]) { if (h < 1 || h > 12) return { err: `time "${t}" not understood` }; h = h % 12 + (/pm/i.test(m[5]) ? 12 : 0); }
    if (h > 23 || mi > 59) return { err: `time "${t}" not understood` };
  }
  if (!day) return { err: `time "${c}" has no date` };
  if (w != null) {
    // Weekday + time. A finish is the first such weekday from the start on; a start is the one closest to the row's date.
    const base = after != null ? dayOf(after) : day;
    const steps = after != null ? [0, 1, 2, 3, 4, 5, 6, 7] : [0, 1, -1, 2, -2, 3, -3];
    for (const n of steps) {
      const d = addDays(base, n);
      if (wd(d) !== w) continue;
      const r = mk(d, h, mi, s, 'weekday');
      if (after != null && r.val < after) continue;
      return r;
    }
    return { err: `time "${c}" does not fit the row's date` };
  }
  const base = after != null ? dayOf(after) : day, r = mk(base, h, mi, s);
  if (after != null && r.val < after) { const n = mk(addDays(base, 1), h, mi, s, 'nextday'); return n; }
  return r;
}
export function parseBool(c) {
  if (blank(c)) return { val: false, show: 'no' };
  const s = String(c).trim().toLowerCase();
  if (['yes', 'y', 'true', '1', 'x', '✓', '✔', '☑', '✅', 'done', 'complete', 'completed'].includes(s)) return { val: true, show: 'yes' };
  if (['no', 'n', 'false', '0', '☐', '-', 'todo', 'not done'].includes(s)) return { val: false, show: 'no' };
  return { err: `"${c}" is neither yes nor no` };
}
function parseNum(c, what) {
  if (blank(c)) return null;
  const n = typeof c === 'number' ? c : /^\s*\d+(?:\.\d+)?\s*(?:h|hours?|m|min|minutes?)?\s*$/i.test(c) ? parseFloat(c) : NaN;
  return n >= 0 && isFinite(n) ? { val: r2(n), show: String(r2(n)) } : { err: `${what} "${c}" is not a number` };
}
export function parseSessions(c, now) {
  if (blank(c)) return null;
  const list = [], T = x => { const p = parseStamp(x); return p && p.ms <= now ? p.ms : null; };
  for (const [i, line] of String(c).split(/\r?\n|\|/).filter(x => x.trim()).entries()) for (const part of line.split(';').filter(x => x.trim())) {
    const m = /^\s*(\d{4}-\d\d-\d\d \d{1,2}:\d\d)\s*(?:-|–|to)\s*(\d{4}-\d\d-\d\d \d{1,2}:\d\d|\d{1,2}:\d\d|\?|running)\s*$/i.exec(part);
    const start = m && T(m[1]);
    const open = m && /^(\?|running)$/i.test(m[2]);
    const end = m && !open ? T(/^\d{4}/.test(m[2]) ? m[2] : m[1].slice(0, 10) + ' ' + m[2]) : null;
    if (start == null || (!open && (end == null || end < start))) return { err: `session "${part.trim()}" not understood (use YYYY-MM-DD HH:MM - YYYY-MM-DD HH:MM)` };
    list.push({ group: i, start, end, running: /running/i.test(m[2]) });
  }
  let last = -1;
  const show = list.map(x => { const sep = last < 0 ? '' : x.group === last ? '; ' : '\n'; last = x.group; return `${sep}${stamp(x.start)} - ${x.end != null ? stamp(x.end) : x.running ? 'running' : '?'}`; }).join('');
  return { val: list, show };
}
const text = c => { const s = blank(c) ? '' : String(c).trim(); return { val: s, show: s }; };

// ---------- preview ----------
const LABEL = { date: 'date', course: 'course', title: 'task', est: 'estimated hours', done: 'done', started: 'started', finished: 'finished', breakMin: 'break minutes',
  sessions: 'sessions', notes: 'notes', order: 'order', isExam: 'exam', source: 'source', number: 'problem number', taskId: 'plan task', where: 'where the time went' };
const TIME = new Set(['started', 'finished', 'breakMin', 'sessions']);

function currentShow(v, kind, r) {
  const base = { date: r.date || '', course: r.course || '', started: stamp(kind === 'plan' ? v.startedOf(r) : r.started), finished: stamp(finOf(r)) };
  return kind === 'plan'
    ? { ...base, title: r.title || '', est: r.est == null ? '' : String(r2(r.est)), done: yn(r.done), breakMin: v.plainBreak(r) == null ? '' : String(r2(v.plainBreak(r))),
      sessions: sessionsText(v, r.id), notes: r.notes || '', order: r.order == null ? '' : String(r2(r.order)), isExam: yn(r.isExam) }
    : { ...base, source: r.source || '', number: String(r.number || ''), taskId: r.taskId || '', breakMin: String(probBreak(v, r)), where: r.where || '' };
}
const label = (kind, f) => kind === 'plan' ? `${f.course || '(no course)'}: ${f.title || '(no name)'}` : `${f.course || '(no course)'}: ${f.source || ''} problem ${f.number || '?'}`;

function readRow(kind, row, map, ctx, curDate) {
  const g = k => map[k] == null ? undefined : row[map[k]], has = k => map[k] != null, o = {};
  if (has('date')) o.date = parseDate(g('date'), ctx.today, ctx.off);
  if (has('course')) o.course = text(g('course'));
  const day = o.date?.val || (o.date === undefined ? curDate : null);
  if (has('started')) o.started = parseMoment(g('started'), { ...ctx, day });
  if (has('finished')) o.finished = parseMoment(g('finished'), { ...ctx, day, after: o.started?.val });
  if (has('breakMin')) o.breakMin = parseNum(g('breakMin'), 'break minutes');
  if (kind === 'plan') {
    if (has('title')) o.title = text(g('title'));
    if (has('est')) o.est = parseNum(g('est'), 'estimated hours');
    if (has('done')) o.done = parseBool(g('done'));
    if (has('sessions')) o.sessions = parseSessions(g('sessions'), ctx.now);
    if (has('notes')) o.notes = text(g('notes'));
    if (has('order')) o.order = parseNum(g('order'), 'order');
    if (has('isExam')) o.isExam = parseBool(g('isExam'));
  } else {
    if (has('source')) o.source = text(g('source'));
    if (has('number')) o.number = text(g('number'));
    if (has('where')) o.where = text(g('where'));
    if (has('taskId') || has('taskName')) o.taskId = text(g('taskId'));
  }
  return o;
}

/** sheets: [{name, rows, off, kind, head, map}] -> {adds, changes, deletes, warnings, same, newCourses} */
export function buildImport(v, sheets, now = Date.now()) {
  const out = { adds: [], changes: [], deletes: [], warnings: [], same: 0, newCourses: [] };
  const known = new Set(v.courses()), fileTasks = [];
  const empty = !v.tasks.length && !v.problems.length;
  for (const sh of [...sheets].sort((a, b) => a.kind.localeCompare(b.kind))) { // plan before problems
    if (sh.kind === 'ignore') continue;
    const kind = sh.kind, coll = kind === 'plan' ? 'tasks' : 'problems', seen = new Set();
    const nextOrder = new Map(), sheetSeen = new Map();
    for (let i = sh.head + 1; i < sh.rows.length; i++) {
      const row = sh.rows[i] || [];
      const g = k => sh.map[k] == null ? null : row[sh.map[k]];
      const content = Object.entries(sh.map).filter(([k]) => !['done', 'isExam', 'updated', 'order', 'del'].includes(k)).some(([, c]) => !blank(row[c]));
      if (!content) continue;
      const where = `${sh.name}, row ${i + 1}`;
      const id = blank(g('id')) ? '' : String(g('id')).trim();
      const warn = m => out.warnings.push(`${where}: ${m}`);
      if (id && (seen.has(id) || !/^[\w-]{1,64}$/.test(id))) { warn(`the ID "${id}" is ${seen.has(id) ? 'used twice' : 'not valid'}; row skipped`); continue; }
      if (id) seen.add(id);
      const cur = id ? v.db[coll].get(id) : null;
      const delCell = blank(g('del')) ? '' : String(g('del')).trim().toLowerCase();
      if (delCell === 'yes') {
        if (!cur) { warn('marked for deletion but not found in the app; skipped'); continue; }
        const c = currentShow(v, kind, cur), timed = !!(c.sessions || c.started || c.finished);
        out.deletes.push({ kind, id, where, label: label(kind, c), date: c.date, on: true, note: timed ? 'This also deletes its recorded times.' : '' });
        continue;
      }
      if (delCell && delCell !== 'no') warn(`"${delCell}" in the delete column is not "yes", so the row is kept`);

      const f = readRow(kind, row, sh.map, { today: v.today, now, off: sh.off }, cur?.date);
      const cells = {};
      for (const [k, p] of Object.entries(f)) { if (p?.err) warn(`${LABEL[k]}: ${p.err}; left ${cur ? 'unchanged' : 'empty'}`); else cells[k] = p; }

      if (kind === 'problems' && cells.taskId) {
        const nm = blank(g('taskName')) ? '' : String(g('taskName')).trim();
        const tid = cells.taskId.val, ok = tid && (v.db.tasks.has(tid) || fileTasks.some(t => t.id === tid));
        if (tid && !ok) { warn(`plan task ID "${tid}" not found; link left ${cur ? 'unchanged' : 'empty'}`); delete cells.taskId; }
        else if (!tid && nm) {
          const hits = [...v.tasks.map(t => ({ id: t.id, title: t.title })), ...fileTasks.filter(t => !v.db.tasks.has(t.id))].filter(t => t.title === nm);
          if (hits.length === 1) cells.taskId = { val: hits[0].id, show: hits[0].id };
          else warn(`plan task "${nm}" ${hits.length ? 'matches several tasks' : 'not found'}; link left empty`);
        }
      }

      const mk = (k, p, from, on, notes) => ({ key: k, label: LABEL[k], from, to: p?.show ?? '', val: p ? p.val : null, time: TIME.has(k), inferred: p?.inferred, on, note: notes.filter(Boolean).join('; ') });
      if (cur) {
        const c = currentShow(v, kind, cur), fields = [];
        const upd = blank(g('updated')) ? '' : (typeof g('updated') === 'number' ? parseMoment(g('updated'), { now: Infinity, off: sh.off })?.show : String(g('updated')).trim()) || '';
        const stale = !!upd && stamp(cur.updatedAt) > upd;
        const timed = kind === 'plan' && v.ivs(id).length > 0;
        for (const [k, p] of Object.entries(cells)) {
          const to = p?.show ?? '';
          if (to === c[k]) continue;
          if (k === 'title' && !to) { warn('the task name is blank; left unchanged'); continue; }
          if (k === 'started' && timed) { if ((cells.sessions?.show ?? c.sessions) === c.sessions && to) warn('started comes from the sessions column; edit it there'); continue; }
          if (k === 'breakMin' && timed) { if (to) warn('break minutes for a task with sessions come from the sessions column; change them there or in the app'); continue; }
          let on = true; const notes = [p?.note];
          if (k === 'taskId') { p.label = v.db.tasks.get(p.val)?.title || fileTasks.find(t => t.id === p.val)?.title; }
          if (TIME.has(k) && c[k] !== '') { on = false; notes.push(to ? 'differs from the time recorded in the app' : 'blank in the file, recorded in the app'); }
          if (k === 'done' && cur.done) { on = false; notes.push('ticked in the app, not in the file'); }
          if (p?.inferred === 'nextday') { on = false; notes.push('earlier than the start, so read as the next day'); }
          if (p?.inferred === 'weekday') notes.push('date worked out from the weekday');
          if (stale) { on = false; notes.push('this row changed in the app after the file was exported'); }
          fields.push(mk(k, p, c[k], on, notes));
        }
        if (fields.length) out.changes.push({ kind, id, where, label: label(kind, c), date: c.date, fields }); else out.same++;
        if (kind === 'plan') fileTasks.push({ id, title: cells.title?.show || cur.title });
      } else {
        const notes = [], fields = [];
        if (kind === 'plan') {
          const title = cells.title?.val || '';
          if (!title) { warn('no task name; row skipped'); continue; }
          if (cells.isExam === undefined && sh.map.isExam == null && /\bexam\b/i.test(title) && cells.est == null)
            cells.isExam = { val: true, show: 'yes', note: 'read from the task name' };
          const m = /(\d+)\s*min(?:ute)?s?(?:\s+of)?\s+breaks?/i.exec(title);
          if (!cells.breakMin && m && cells.started && cells.finished) cells.breakMin = { val: +m[1], show: m[1], inferred: 'text', note: 'read from the task name' };
          const s = cells.started?.val, e = cells.finished?.val;
          if (s != null && e != null && e - s > MAX_PLAIN_SPAN && !cells.sessions) notes.push('More than 12 hours from start to finish: working time will not be counted until you add its sessions.');
          if (cells.order == null) { const d = cells.date?.val || ''; if (!nextOrder.has(d)) nextOrder.set(d, Math.max(0, ...v.tasks.filter(t => (t.date || '') === d).map(t => t.order || 0))); nextOrder.set(d, nextOrder.get(d) + 1); cells.order = { val: nextOrder.get(d), show: String(nextOrder.get(d)) }; }
        } else if (!cells.breakMin && !blank(g('working'))) {
          const w = parseNum(g('working'), 'working minutes'), s = cells.started?.val, e = cells.finished?.val;
          if (w?.val != null && s != null && e != null && (e - s) / 60e3 >= w.val) { const b = r1((e - s) / 60e3 - w.val); cells.breakMin = { val: b, show: String(b), note: 'finish − start − working minutes' }; }
        }
        let on = true;
        const f1 = Object.fromEntries(Object.entries(cells).map(([k, p]) => [k, p?.show ?? '']));
        const sig = r => kind === 'plan' ? [r.date, r.course, r.title].join('|').toLowerCase() : [r.date, r.course, r.source, r.number, r.started].join('|').toLowerCase();
        if (id && !empty) { on = false; notes.push('This ID is not in the app. It may have been deleted there.'); }
        else if (v.db[coll].size && [...v.db[coll].values()].some(r => sig(currentShow(v, kind, r)) === sig({ date: '', course: '', source: '', number: '', started: '', ...f1 }))) { on = false; notes.push('Looks the same as a row already in the app.'); }
        const s1 = sig(f1); if (sheetSeen.has(s1)) notes.push(`Same as row ${sheetSeen.get(s1)} in this file.`); else sheetSeen.set(s1, i + 1);
        for (const [k, p] of Object.entries(cells)) if (p && p.show !== '' && !(p.show === 'no') )
          fields.push(mk(k, p, '', p.inferred !== 'nextday', [p.note, p.inferred === 'nextday' && 'earlier than the start; tick to read it as the next day']));
        const rid = id || newId(kind === 'plan' ? 't' : 'p');
        out.adds.push({ kind, id: rid, where, label: label(kind, f1), date: f1.date || '', on, note: notes.join(' '), fields });
        if (kind === 'plan') fileTasks.push({ id: rid, title: cells.title.val });
        if (f1.course) known.has(f1.course) || out.newCourses.includes(f1.course) || out.newCourses.push(f1.course);
      }
    }
  }
  return out;
}

// ---------- applying ----------
function sessionOps(v, id, list) {
  const old = v.ivs(id), ops = [], sids = {}, keep = new Set();
  const key = (s, e, open) => stamp(s) + '|' + (e != null ? stamp(e) : open);
  for (const x of list) {
    const m = old.find(iv => !keep.has(iv.id) && key(iv.start, endOf(iv), endState(iv) === 'open' ? 'running' : '?') === key(x.start, x.end, x.running ? 'running' : '?'));
    if (m) { keep.add(m.id); sids[x.group] ??= m.sessionId; }
  }
  const used = new Set();
  for (const x of list) {
    const m = old.find(iv => keep.has(iv.id) && !used.has(iv.id) && key(iv.start, endOf(iv), endState(iv) === 'open' ? 'running' : '?') === key(x.start, x.end, x.running ? 'running' : '?'));
    sids[x.group] ??= newId('s');
    if (m) { used.add(m.id); if (m.sessionId !== sids[x.group]) ops.push({ t: 'patch', c: 'intervals', id: m.id, v: { sessionId: sids[x.group] } }); continue; }
    ops.push({ t: 'set', c: 'intervals', id: newId('i'), v: { taskId: id, sessionId: sids[x.group], start: x.start, ends: x.end != null ? { hand: x.end } : {}, ...(x.end == null ? { unknownEnd: true } : {}) } });
  }
  for (const iv of old) if (!used.has(iv.id)) ops.push({ t: 'del', c: 'intervals', id: iv.id });
  return ops;
}
export function importOps(v, imp, now = Date.now()) {
  const ops = [];
  const patchOf = (it, fresh) => {
    const p = {};
    for (const f of it.fields) if (f.on) {
      if (f.key === 'sessions') ops.push(...sessionOps(v, it.id, f.val || []));
      else if (f.key === 'finished') p.fins = f.val == null ? {} : { hand: f.val };
      else if (f.key === 'taskId') p.taskId = f.val || null;
      else p[f.key] = f.val;
    }
    if (Object.keys(p).length || fresh) p.updatedAt = now;
    return p;
  };
  for (const it of imp.adds) if (it.on) {
    const base = it.kind === 'plan'
      ? { date: null, course: '', title: '', est: null, done: false, started: null, fins: {}, breakMin: null, notes: '', order: 1, isExam: false }
      : { date: null, course: '', source: '', number: '', taskId: null, started: null, fins: {}, breakMin: null, where: '', timed: false };
    ops.push({ t: 'set', c: it.kind === 'plan' ? 'tasks' : 'problems', id: it.id, v: { ...base, ...patchOf(it, true) } });
  }
  const gone = new Set(imp.deletes.filter(d => d.on).map(d => d.id));
  for (const it of imp.changes) {
    if (!it.fields.some(f => f.on)) continue;
    const p = patchOf(it);
    if (Object.keys(p).length) ops.push({ t: 'patch', c: it.kind === 'plan' ? 'tasks' : 'problems', id: it.id, v: p });
  }
  for (const d of imp.deletes) if (d.on && d.kind === 'problems') ops.push({ t: 'del', c: 'problems', id: d.id });
  for (const d of imp.deletes) if (d.on && d.kind === 'plan') ops.push(...deleteTaskOps(v, d.id).filter(o => !(o.c === 'problems' && gone.has(o.id))));
  // A problem whose plan task was not added keeps an empty link.
  const added = new Set(ops.filter(o => o.c === 'tasks' && o.t === 'set').map(o => o.id));
  for (const o of ops) if (o.c === 'problems' && o.t !== 'del' && o.v.taskId && !gone.has(o.v.taskId) && !v.db.tasks.has(o.v.taskId) && !added.has(o.v.taskId)) o.v.taskId = null;
  return ops;
}

// ---------- backup and undo ----------
export const KEEP_BACKUPS = 8;
const CHUNK = 200000;
const same = (a, b) => stable(a) === stable(b);
function stable(x) {
  if (Array.isArray(x)) return '[' + x.map(stable).join() + ']';
  if (x && typeof x === 'object') return '{' + Object.keys(x).sort().filter(k => x[k] !== undefined).map(k => k + ':' + stable(x[k])).join() + '}';
  return JSON.stringify(x ?? null);
}
export const snapshot = db => Object.fromEntries(DATA.map(c => [c, Object.fromEntries(db[c])]));

/** Ops that save a full backup, plus what each touched record looks like after `ops`. */
export function backupOps(db, ops, name, now = Date.now()) {
  const sim = cloneDb(db), after = {};
  for (const o of ops) applyTo(sim, o);
  for (const o of ops) after[`${o.c}/${o.id}`] = sim[o.c].get(o.id) || null;
  const json = JSON.stringify({ snap: snapshot(db), after }), id = newId('b');
  const res = [], n = Math.ceil(json.length / CHUNK);
  for (let i = 0; i < n; i++) res.push({ t: 'set', c: 'chunks', id: `${id}_${i}`, v: { s: json.slice(i * CHUNK, (i + 1) * CHUNK) } });
  res.push({ t: 'set', c: 'backups', id, v: { at: now, name, n, undone: false } });
  for (const b of [...db.backups.values()].sort((a, c) => c.at - a.at).slice(KEEP_BACKUPS - 1)) {
    for (let i = 0; i < b.n; i++) res.push({ t: 'del', c: 'chunks', id: `${b.id}_${i}` });
    res.push({ t: 'del', c: 'backups', id: b.id });
  }
  return res;
}
export function readBackup(db, id) {
  const b = db.backups.get(id);
  let s = '';
  for (let i = 0; i < b.n; i++) { const c = db.chunks.get(`${id}_${i}`); if (!c) throw new Error('This backup is not fully downloaded yet. Connect to the internet and try again.'); s += c.s; }
  return JSON.parse(s);
}
/** Undo one import only. Records changed since are listed in `later` and skipped unless force. */
export function undoOps(db, id, force = false) {
  const { snap, after } = readBackup(db, id), ops = [], later = [], v = view(db);
  const skipTasks = new Set();
  const put = (c, rid, d) => { if (!d) return { t: 'del', c, id: rid }; const { id: _, ...x } = d; return { t: 'set', c, id: rid, v: x }; };
  const keys = Object.keys(after);
  for (const k of keys) {
    const [c, rid] = k.split('/'), cur = db[c].get(rid) || null, changed = !same(cur, after[k]);
    const extra = c === 'tasks' && (v.ivs(rid).some(iv => !(`intervals/${iv.id}` in after) && !snap.intervals[iv.id]) || (!snap.tasks[rid] && v.problems.some(p => p.taskId === rid && !(`problems/${p.id}` in after))));
    if ((changed || extra) && cur) { later.push({ c, id: rid, r: cur }); if (c === 'tasks') skipTasks.add(rid); if (c === 'intervals') skipTasks.add(cur.taskId); }
    else if (changed) later.push({ c, id: rid, r: snap[c][rid] || {} });
  }
  const late = new Set(later.map(x => `${x.c}/${x.id}`));
  for (const k of keys) {
    const [c, rid] = k.split('/');
    const owner = c === 'intervals' ? (db.intervals.get(rid) || snap.intervals[rid])?.taskId : c === 'tasks' ? rid : null;
    if (!force && (late.has(k) || (owner && skipTasks.has(owner)))) continue;
    if (force && c === 'tasks' && !snap.tasks[rid] && db.tasks.has(rid)) ops.push(...deleteTaskOps(v, rid));
    else ops.push(put(c, rid, snap[c][rid]));
  }
  ops.push({ t: 'patch', c: 'backups', id, v: { undone: true } });
  return { ops, later };
}
/** Put everything back exactly as it was in a backup. */
export function restoreOps(db, id) {
  const { snap } = readBackup(db, id), ops = [];
  for (const c of DATA) {
    for (const [rid, cur] of db[c]) if (!snap[c][rid]) ops.push({ t: 'del', c, id: rid });
    for (const [rid, d] of Object.entries(snap[c])) if (!same(db[c].get(rid), d)) { const { id: _, ...x } = d; ops.push({ t: 'set', c, id: rid, v: x }); }
  }
  return ops;
}
