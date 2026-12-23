// 假浏览器：auto-publish.test.mjs 把它拷成临时目录里的 src/driver.mjs。页面状态存在 FAKE_STATE 指的 JSON 里，
// 所以 hub run 填好的页面，后面的 hub submit（另一个进程）还能接着用。页面表达式在假 DOM 里真的执行。
import fs from 'node:fs'; import vm from 'node:vm';
import { YT_LIST } from './youtube-studio.mjs'; import { TT_LIST } from './tiktok-studio.mjs';

const F = process.env.FAKE_STATE, load = () => JSON.parse(fs.readFileSync(F, 'utf8'));
const update = (fn) => { const s = load(); fn(s); fs.writeFileSync(F, JSON.stringify(s)); };
const call = (c) => update(s => s.calls.push(c));
export const mode = 'direct', ensure = async () => {}, close = async () => {}, busy = async () => false, click = async () => call('mouse'), openForLogin = async () => {}, screenshot = async () => Buffer.alloc(0);
export const sleep = async () => { if (process.env.FAKE_SLOW) await new Promise(r => setTimeout(r, 20)); };
export const checkLogin = async (ids) => Object.fromEntries(ids.map(i => [i, { ok: true }]));
export const links = async (_p, ids) => { call(`links ${ids}`); return load().links || {}; };
export const TABS = { youtube: 1, tiktok: 2, x: 3, bilibili: 4 };
export const adoptTabs = async (re) => { const s = load(); return [['https://studio.youtube.com/x', 1], ['https://www.tiktok.com/tiktokstudio/upload', 2]].filter(([u, t]) => re.test(u) && s.pages[t]).map(([, t]) => t); };
export async function runBatch(_p, ids, onState) {
  const out = ids.map(id => { const err = load().fillError; return { id, status: err ? '异常' : '待你发布', logs: err ? [{ kind: 'err', msg: err }] : [], tabId: TABS[id] }; });
  update(s => { s.calls.push(`upload ${ids}`); for (const id of ids) s.pages[TABS[id]] = { ...s.form }; if (s.listAfterFill !== undefined) s.list = s.listAfterFill; });
  out.forEach(onState); return out;
}
let tab = '';
export const withTab = async (url, fn) => fn(url.includes('youtube') ? 'yt-list' : 'tt-list');

const el = (o = {}) => ({ innerText: '', attrs: {}, getClientRects: () => [1], getAttribute(k) { return this.attrs[k] ?? null; }, hasAttribute(k) { return k in this.attrs; }, closest: () => null, querySelector: () => null, querySelectorAll: () => [], ...o });
const press = (label) => { update(s => { s.clicks.push(label); if (s.listAfterClick !== undefined) s.list = s.listAfterClick; if (s.modalAfterClick) for (const p of Object.values(s.pages)) p.modals = [s.modalAfterClick]; }); if (load().clickThrows) throw new Error('页面断开'); };
function dom(p) {
  const buttons = p.buttons.map(b => el({ innerText: b.text, attrs: { 'aria-disabled': String(!!b.off), 'data-disabled': String(!!b.off) }, click: () => press(b.text) }));
  const modals = p.modals.map(t => el({ innerText: `${t}\nCancel\nPost now`, querySelectorAll: () => [el({ innerText: 'Post now', click: () => press('Post now') })] }));
  const yt = {
    'ytcp-uploads-dialog': el({ querySelectorAll: () => [el({ innerText: p.text })] }), 'ytcp-video-upload-progress': el({ offsetParent: {}, innerText: p.done ? 'Checks complete. No issues found.' : 'Uploading 40%' }),
    '#datepicker-trigger': p.date && el({ innerText: p.date }), 'ytcp-visibility-scheduler input, ytcp-datetime-picker input': p.date && el({ value: p.clock }),
  };
  const picker = p.date && el({ querySelectorAll: (s) => s === '.schedule-picker' ? [el({ innerText: p.date }), el({ innerText: p.clock })] : [], querySelector: () => el({ innerText: p.label }) });
  const tt = {
    '[data-e2e=caption_container] [contenteditable=true]': el({ innerText: p.text }), '.scheduled-picker': picker,
    '[data-e2e=upload_status_container]': el({ querySelector: (s) => s === (p.done ? '.info-status.success' : '.info-status.uploading') ? {} : null }),
  };
  const all = (s) => s.includes('#done-button') || s.includes('post_video_button') ? buttons
    : s === 'ytcp-visibility-scheduler *' ? [{ childElementCount: 0, textContent: p.label }]
    : s.startsWith('ytcp-dialog') ? [el(), ...modals]                                   // 真实页面上常年挂着一个空的 ytcp-dialog
    : s.startsWith('.TUXModal') ? modals : (() => { throw new Error(`假页面不认识 ${s}`); })();
  return { document: { querySelector: (s) => ({ ...yt, ...tt })[s] || null, querySelectorAll: all, body: { innerText: '' } }, Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: 'America/Los_Angeles' }) }) } };
}
export async function evaluate(id, expr) {
  const s = load();
  if (id === 'tt-list') return expr === TT_LIST ? s.list && { rows: s.list, zone: 'America/Los_Angeles' } : null;
  if (id === 'yt-list') {
    if (expr === YT_LIST) return s.list && { where: tab, rows: tab === 'upload' ? s.list : [] };
    const to = expr.match(/\/videos\/(\w+)"/); if (to) tab = to[1];
    return 'https://studio.youtube.com/channel/test';
  }
  const p = s.pages[id]; if (!p) throw new Error('页面已关');
  const v = vm.runInContext(expr, vm.createContext(p.gone ? { document: { querySelector: () => null, querySelectorAll: () => [], body: { innerText: '' } }, Intl: dom(p).Intl } : dom(p)));
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}
