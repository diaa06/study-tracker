// h`...` builds HTML with every inserted value escaped; Raw marks text that is already safe.
export class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const out = v => v instanceof Raw ? v.s : Array.isArray(v) ? v.map(out).join('') : v == null || v === false ? '' : esc(v);
export const h = (st, ...vs) => new Raw(st.reduce((a, s, i) => a + out(vs[i - 1]) + s));
