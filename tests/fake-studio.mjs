// 假浏览器：auto-publish.test.mjs 把它拷成临时目录里的 src/driver.mjs。页面状态存在 FAKE_STATE 指的 JSON 里，
// 所以 hub run 填好的页面，后面的 hub submit（另一个进程）还能接着用。页面表达式在假 DOM 里真的执行。
import fs from 'node:fs'; import vm from 'node:vm';
import { YT_LIST } from './youtube-studio.mjs'; import { TT_LIST } from './tiktok-studio.mjs';

const F = process.env.FAKE_STATE, load = () => JSON.parse(fs.readFileSync(F, 'utf8'));
const update = (fn) => { const s = load(); fn(s); fs.writeFileSync(F, JSON.stringify(s)); };
const call = (c) => update(s => s.calls.push(c));
export const click = async (id, expr) => { call('mouse'); if (id === TABS.instagram) await evaluate(id, `(${expr}).click()`); };   // Instagram 的提交是真实鼠标点的，要真的点到
export const mode = 'direct', ensure = async () => {}, close = async () => {}, busy = async () => false, openForLogin = async () => {}, screenshot = async () => Buffer.alloc(0);
export const sleep = async () => { if (process.env.FAKE_SLOW) await new Promise(r => setTimeout(r, 20)); };
export const checkLogin = async (ids) => Object.fromEntries(ids.map(i => [i, { ok: true }]));
export const links = async (_p, ids) => { call(`links ${ids}`); return load().links || {}; };
export const TABS = { youtube: 1, tiktok: 2, x: 3, bilibili: 4, instagram: 5 };
export const adoptTabs = async (re) => { const s = load(); return [['https://studio.youtube.com/x', 1], ['https://www.tiktok.com/tiktokstudio/upload', 2], ['https://www.instagram.com/explore/', 5]].filter(([u, t]) => re.test(u) && s.pages[t]).map(([, t]) => t); };
export async function runBatch(_p, ids, onState) {
  const out = ids.map(id => { const err = load().fillError; return { id, status: err ? '异常' : '待你发布', logs: err ? [{ kind: 'err', msg: err }] : [], tabId: TABS[id] }; });
  update(s => { s.calls.push(`upload ${ids}`); for (const id of ids) s.pages[TABS[id]] = { ...s.form }; if (s.listAfterFill !== undefined) s.list = s.listAfterFill; });
  out.forEach(onState); return out;
}
let tab = '';
// 视频页（发评论用）和后台列表页分开；打开视频页要记一笔，测试好查「没打开过」
const WATCH = /^https:\/\/(www\.youtube\.com\/watch\?v=|www\.tiktok\.com\/@\w+\/video\/|www\.instagram\.com\/p\/)/;
export const withTab = async (url, fn) => {
  if (!WATCH.test(url)) { igPath = new URL(url).pathname; return fn(url.includes('instagram') ? 'ig-list' : url.includes('youtube') ? 'yt-list' : 'tt-list'); }
  update(s => { s.calls.push(`watch ${url}`); s.watch = { ...s.watch, expanded: false, box: s.watch?.draft || '', dialogs: s.watch?.fixedDialogs || [] }; });
  if (load().watch.openError) throw new Error(load().watch.openError);
  return fn(url.includes('instagram') ? 'ig-watch' : url.includes('youtube') ? 'yt-watch' : 'tt-watch');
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
  const handle = (c) => (c.me ? '/@me' : '/@other'), box = many(open ? w.boxes : 0, { innerText: w.box }), dialogs = w.dialogs.map(t => el({ innerText: t.text || t, querySelector: (s) => t.e2e && s === `[data-e2e="${t.e2e}"]` ? el() : null, querySelectorAll: () => (t.buttons || []).map(b => el({ innerText: b, click: () => update(x => { x.clicks.push(b); x.watch.dialogs = x.watch.dialogs.filter(d => d.text !== t.text); }) })) }));   // 弹窗写成字，或 { e2e, text, buttons }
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

// ---------- Instagram：侧栏头像、定时内容页、主页网格、单条作品页（带评论）、创建窗口 ----------
// 主页的列表用 s.list，一条是 { code, caption }；s.ig 改别的：calendar 定时内容页的字、posts 主页写的帖子数、dead 打不开的短码、login 没登录、broken 这个地址开头的页面读取调用超时
let igPath = '/';
const igMe = (s) => s.ig?.login === false ? [] : [{ alt: "me's profile picture", getBoundingClientRect: () => ({ x: 24 }), closest: () => el({ attrs: { href: '/me/' } }) }];
const igData = (o) => el({ textContent: JSON.stringify({ require: [[{ result: { items: [{ code: o.code, comment_count: o.count, comments_disabled: o.closed ?? null, commenting_disabled_for_viewer: null, caption: { text: o.caption }, user: { username: o.user ?? 'me', is_private: o.priv ?? false } }] } }]] }) });
const igLink = (href, o) => el({ attrs: { href }, ...o });
function igListDom(s) {
  const list = s.list || [], ig = s.ig || {}, at = (igPath.match(/^\/p\/(\w+)/) || [])[1], one = list.find(v => v.code === at), posts = ig.posts === undefined ? list.length : ig.posts;
  const main = igPath === '/scheduled_content/' ? ig.calendar ?? "Sorry, this page isn't available.\nGo back to Instagram." : igPath.startsWith('/me/') ? `me\nMe\n${posts === null ? '' : `${posts} posts`}\n0 followers` : '';
  const lists = { 'a[href] img[alt]': igMe(s), 'a[href*="/reel/"]': igPath.startsWith('/me/') ? list.map(v => igLink(`/me/reel/${v.code}/`)) : [], 'a[href*="/p/"]': igPath === '/me/' ? (ig.photos || []).map(c => igLink(`/me/p/${c}/`)) : [],
    'script[type="application/json"]': one && !(ig.dead || []).includes(at) ? [igData({ ...one, count: 0 })] : [] };
  return { document: { querySelector: (q) => q === 'main' ? el({ innerText: main }) : null, querySelectorAll: (q) => lists[q] || (() => { throw new Error(`假 Instagram 页不认识 ${q}`); })() },
    // 一条内容都没有的账号，/me/reels/ 会跳回 /me/
    location: { get pathname() { return igPath; }, set href(v) { igPath = v === '/me/reels/' && !list.length ? '/me/' : v; } } };
}
function igWatchDom() {
  const s = load(), w = watching(s), code = w.vid ?? 'Rabc', form = { querySelector: () => el() }, total = w.count === undefined ? w.comments.length : w.count;
  // 打了字才有「Post」按钮；空着时表单里只有选表情的按钮
  const send = Array.from({ length: w.box ? w.sends : 0 }, () => el({ innerText: 'Post', attrs: w.sendOff ? { 'aria-disabled': 'true' } : {}, closest: () => form, click: sendComment }));
  // 一条评论：固定链接 → 作者和时间那一行 → 带文字的那一行 → 带「Reply」的整块
  const row = (c, i) => { const who = c.me ? 'me' : 'other', links = [igLink(`/${who}/`)], up = (innerText, parentElement) => el({ innerText, parentElement, querySelectorAll: () => links });
    return igLink(`/p/${code}/c/${i + 1}/`, { innerText: '1m', querySelector: () => ({}), parentElement: el({ innerText: '1m', parentElement: up(`${who}\n1m`, up(`${who}\n1m\n${c.text}`, up(`${who}\n1m\n${c.text}\nReply`))) }) }); };
  const lists = { 'a[href] img[alt]': w.mine === true ? igMe(s) : w.mine === null ? [] : [{ ...igMe({})[0], closest: () => el({ attrs: { href: '/other/' } }) }], 'script[type="application/json"]': [igData({ code, count: total, caption: w.title, ...w.media })],
    'form textarea': Array.from({ length: w.off ? 0 : w.boxes }, () => el({ value: w.box })), 'form [role=button], form button': [el({ closest: () => form }), ...send], '[role=dialog]': w.dialogs.map(t => el({ innerText: t })), 'a[href*="/c/"]': w.comments.map(row), video: [] };
  return { document: { querySelectorAll: (q) => lists[q] || (() => { throw new Error(`假 Instagram 作品页不认识 ${q}`); })() }, location: { pathname: `/p/${w.shown ?? code}/` } };
}
// 创建窗口：点了「Share」以后，窗口上的字换成 s.ig.said，主页列表换成 listAfterClick
function igFormDom(s, p) {
  const said = p.said, share = p.buttons.map(b => el({ childElementCount: 0, innerText: b.text, click: () => { press(b.text); update(x => { x.pages[TABS.instagram].said = x.ig?.said ?? 'Shared reel\nYour reel has been shared.'; }); } }));
  const text = said ?? ['New reel', p.text, 'Share to', ...p.modals].join('\n'), box = said === undefined ? el({ innerText: p.text }) : null;
  return { document: { querySelector: (q) => q === '[role=dialog] [contenteditable=true]' ? box : null, querySelectorAll: (q) => q === '[role=dialog]' ? (text ? [el({ innerText: text })] : []) : q === '[role=dialog] div, [role=dialog] button' ? [el({ childElementCount: 3, innerText: 'Share' }), ...share] : (() => { throw new Error(`假创建窗口不认识 ${q}`); })() } };
}

const el = (o = {}) => ({ innerText: '', attrs: {}, getClientRects: () => [1], getAttribute(k) { return this.attrs[k] ?? null; }, hasAttribute(k) { return k in this.attrs; }, closest: () => null, querySelector: () => null, querySelectorAll: () => [], ...o });
const press = (label) => { update(s => { s.clicks.push(label); if (s.listAfterClick !== undefined) s.list = s.listAfterClick; if (s.modalAfterClick) for (const p of Object.values(s.pages)) p.modals = [s.modalAfterClick]; }); if (load().clickThrows) throw new Error('页面断开'); };
// TikTok 的检查状态：form.checking 是还要读几次才跑完；form.checkResult 是跑完后的样子
const checks = (p) => {
  if (p.checking) update(s => { s.pages[TABS.tiktok].checking--; });
  return [el({ className: `status-result status-${p.checking ? 'checking' : p.checkResult || 'success'}`, innerText: p.checkResult === 'warn' && !p.checking ? 'Content may be restricted.' : '' })];
};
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
    : s.startsWith('.TUXModal') ? modals
    : s.startsWith('[role=dialog]') ? (p.passkey ? [el({ innerText: `Create a passkey for an easier login\nUse your fingerprint or face\n${p.passkey.join('\n')}`, querySelectorAll: () => p.passkey.map(b => el({ innerText: b, click: () => update(x => { x.clicks.push(b); delete x.pages[TABS.tiktok].passkey; }) })) })] : [])
    : s === '.status-result' ? checks(p) : (() => { throw new Error(`假页面不认识 ${s}`); })();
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
  const run = (dom) => { const v = vm.runInContext(expr, vm.createContext(dom)); return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); };
  if (id === 'ig-list') { if (s.ig?.broken && igPath.startsWith(s.ig.broken)) throw new Error('Runtime.evaluate 超时'); return run(igListDom(s)); }
  if (/-watch$/.test(id)) return run(id === 'ig-watch' ? igWatchDom() : watchDom(id === 'yt-watch'));
  const p = s.pages[id]; if (!p) throw new Error('页面已关');
  if (id === TABS.instagram) return run(igFormDom(s, p));
  const v = vm.runInContext(expr, vm.createContext(p.gone ? { document: { querySelector: () => null, querySelectorAll: () => [], body: { innerText: '' } }, Intl: dom(p).Intl } : dom(p)));
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}
