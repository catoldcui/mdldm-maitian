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
// 视频页（发评论用）和后台列表页分开；打开视频页要记一笔，测试好查「没打开过」
const WATCH = /^https:\/\/(www\.youtube\.com\/watch\?v=|www\.tiktok\.com\/@\w+\/video\/)/;
export const withTab = async (url, fn) => {
  if (!WATCH.test(url)) return fn(url.includes('youtube') ? 'yt-list' : 'tt-list');
  update(s => { s.calls.push(`watch ${url}`); s.watch = { ...s.watch, expanded: false, box: s.watch?.draft || '', dialogs: s.watch?.fixedDialogs || [] }; });
  if (load().watch.openError) throw new Error(load().watch.openError);
  return fn(url.includes('youtube') ? 'yt-watch' : 'tt-watch');
};
// 默认是一条自己的、已公开、没有评论的视频；每个测试只改要改的那一处
const watching = (s) => ({ vid: null, shown: null, mine: true, title: 'Tie a bowline in 20 seconds', status: 'OK', flags: {}, off: '', count: undefined, comments: [], boxes: 1, sends: 1, sendOff: false, dialogs: [], tips: [], max: 1e9, after: 'show', ...s.watch });
const setWatch = (o) => update(s => { s.watch = { ...s.watch, ...o }; });
export async function typeInto(id, expr, text) {
  if (!await evaluate(id, `!!(${expr})`)) return false;
  const w = watching(load()); call(`type ${text}`); setWatch({ box: [...text].slice(0, w.max).join(''), ...w.typed }); return true;
}
function sendComment() {
  update(s => {
    s.clicks.push('评论'); const w = watching(s), link = (w.box.match(/https?:\S+/) || [])[0]; s.watch.clicked = true; if (!w.keepText) s.watch.box = '';
    if (w.after === 'show') s.watch.comments = [{ me: true, text: w.box, link }, ...w.comments];
    if (w.after === 'dialog') s.watch.dialogs = ['Something went wrong'];
  });
  if (load().watch.killed) process.exit(9);
  if (load().watch.sendThrows) throw new Error('页面断开');
}
function watchDom(yt) {
  const w = watching(load()), many = (n, o) => Array.from({ length: n }, () => el(o)), open = w.expanded && !w.off, total = w.count === undefined ? w.comments.length : w.count;
  const handle = (c) => (c.me ? '/@me' : '/@other'), box = many(open ? w.boxes : 0, { innerText: w.box }), dialogs = w.dialogs.map(t => el({ innerText: t.text || t, querySelector: (s) => t.e2e && s === `[data-e2e="${t.e2e}"]` ? el() : null }));   // 弹窗写成字，或 { e2e, text }：里面有带这个标记的内容
  const send = many(open ? w.sends : 0, { attrs: w.sendOff || !w.box ? { disabled: '' } : {}, click: sendComment }), expand = () => setWatch({ expanded: true }), vid = w.vid ?? (yt ? 'abc' : '7100');
  const ytA = (c) => c.link ? [{ href: `https://www.youtube.com/redirect?event=comments&q=${encodeURIComponent(c.link)}` }] : [];
  const tips = { '[role=alert]': (w.clicked ? w.tips : []).map(t => el({ innerText: t })) };   // 点完发送才冒出来的提示
  const lists = yt ? {
    ...tips,
    '#simplebox-placeholder': many(open || w.off ? 0 : 1, { click: expand }), '#contenteditable-root': box, '#submit-button button': send, 'ytd-message-renderer': w.off ? [el({ innerText: w.off })] : [], 'tp-yt-paper-dialog': dialogs,
    'ytd-video-owner-renderer a[href]': [el({ attrs: { href: '/@me' } })],
    'ytd-comment-thread-renderer': w.comments.map(c => el({ querySelector: (s) => s === '#content-text' ? el({ innerText: c.shown || c.text }) : s === 'a#author-text' ? el({ attrs: { href: handle(c) } }) : null, querySelectorAll: () => ytA(c) })),
  } : {
    ...tips, '[data-e2e="comment-input"]': box, '[data-e2e="comment-post"]': send, '[data-e2e="comment-icon"]': many(w.off ? 0 : 1, { click: expand }), '[role=dialog]': dialogs, '[id*=captcha]': many(w.captcha ? 1 : 0),
    '[data-e2e="comment-level-1"]': open ? w.comments.map(c => el({ innerText: c.text, parentElement: el({ querySelector: () => el({ attrs: { href: handle(c) } }) }) })) : [],
  };
  const item = { id: vid, desc: w.title, author: { uniqueId: 'me' }, stats: { commentCount: total }, takeDown: 0, privateItem: false, secret: false, forFriend: false, isReviewing: false, ...w.flags };
  const one = { 'ytd-comments ytd-comments-header-renderer #count': el({ innerText: total === null ? 'Comments' : `${total} Comments` }), 'ytd-watch-flexy': el({ attrs: { 'video-id': w.shown ?? vid } }),
    '#__UNIVERSAL_DATA_FOR_REHYDRATION__': { textContent: JSON.stringify({ __DEFAULT_SCOPE__: { 'webapp.app-context': { user: { uniqueId: w.mine ? 'me' : 'other' } }, 'webapp.video-detail': { statusCode: w.status === 'OK' ? 0 : 10204, itemInfo: { itemStruct: item } } } }) } };
  const player = { playabilityStatus: { status: w.status }, videoDetails: { videoId: vid, title: w.title, isOwnerViewing: w.mine, isPrivate: false, ...w.flags }, microformat: { playerMicroformatRenderer: { isUnlisted: false, ...w.micro } } };
  return { URL, window: { ytInitialPlayerResponse: player, scrollTo() {} }, location: { pathname: `/@me/video/${w.shown ?? vid}` }, document: { querySelector: (s) => one[s] || null,
    querySelectorAll: (s) => { if (s === 'video') return []; const k = Object.keys(lists).find(x => s.includes(x)); if (!k) throw new Error(`假视频页不认识 ${s}`); return lists[k]; } } };
}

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
  if (/-watch$/.test(id)) { const v = vm.runInContext(expr, vm.createContext(watchDom(id === 'yt-watch'))); return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  const p = s.pages[id]; if (!p) throw new Error('页面已关');
  const v = vm.runInContext(expr, vm.createContext(p.gone ? { document: { querySelector: () => null, querySelectorAll: () => [], body: { innerText: '' } }, Intl: dom(p).Intl } : dom(p)));
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}
