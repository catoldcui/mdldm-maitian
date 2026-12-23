// Instagram：查重分清「一条都没有」和「没读到」、只点一次、公开后发一条评论、中英文两种界面的填写。浏览器是假的，不联网。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { validate } from '../engine/lib/bundle.js';
import { commentOf, videoKey } from '../src/comment-plan.mjs';
import { IG_DONE, IG_FAIL } from '../src/instagram-web.mjs';
import { IG as S, TEXT, setup } from './studio-setup.mjs';

const LINK = 'https://example.com/guide', comment = { link: LINK };
const go = (t, { ig = {}, watch = {}, ...o } = {}) => setup(t, 'Instagram', { timed: false, ...o, extra: { ig, watch, ...o.extra } });
const uploads = (f) => f.state().calls.filter(c => c.startsWith('upload')).length, sent = (f) => f.state().clicks.filter(c => c === '评论').length, shares = (f) => f.state().clicks.filter(c => c === 'Share').length;
const typed = (f) => f.state().calls.filter(c => c.startsWith('type ')).map(c => c.slice(5));
const record = (f) => { const r = f.sql("SELECT value FROM meta WHERE key LIKE 'comment:instagram:%'")[0]; return r ? JSON.parse(r.value) : null; };
const clicked = (f) => (f.sql("SELECT value FROM meta WHERE key = 'clicked:ep:instagram'")[0] || {}).value || '';

// ---------- 发布 ----------
test('新账号一条都没有、没有定时内容页：查重算没有，发一次，从主页拿到链接', (t) => {
  const f = go(t); f.run();
  assert.equal(shares(f), 1); assert.equal(uploads(f), 1); assert.equal(f.task().state, 'published'); assert.equal(f.task().url, S.url); assert.equal(clicked(f), '');
  f.run(); f.run('--force'); assert.equal(shares(f), 1, '重跑不再发'); assert.equal(uploads(f), 1);
});

for (const [name, o, why] of [
  ['主页没读到（帖子数和列表都没有）', { ig: { posts: null } }, /Reels 没读到/], ['写着有 3 条，列表却是空的', { ig: { posts: 3 } }, /Reels 没读到/], ['没登录', { ig: { login: false } }, /定时内容页没打开/],
  ['列表里有一条打不开', { ig: { dead: ['Rold'] }, extra: { list: [{ code: 'Rold', caption: 'Another one' }] } }, /Rold 没打开/], ['定时内容页是没见过的样子', { ig: { calendar: 'Something else' } }, /定时内容页没打开/],
]) test(`查重没读到：${name}，不上传，也不当成没有`, (t) => {
  const f = go(t, { ...o, extra: { ...o.extra, listAfterFill: undefined } }); f.run();
  assert.equal(uploads(f), 0); assert.equal(shares(f), 0); assert.equal(f.task().state, 'awaiting_user'); assert.match(f.task().detail, /查重失败/); assert.match(f.task().detail, why);
});

test('点 Share 之前的查重失败：写清是没读到页面，还是读取调用出错；都没点，好了以后再提交只点一次', (t) => {
  const f = go(t, { plan: { publish: false } }); f.run();
  for (const [ig, why, not] of [
    [{ broken: '/scheduled_content/' }, /定时内容页没打开：读取调用出错或超时（6 次里 6 次，最后一次：Runtime\.evaluate 超时）/, /没读到页面/], [{ calendar: 'Something else' }, /定时内容页没打开：没读到页面/, /读取调用出错/],
    [{ broken: '/me/' }, /Reels 没读到.*：读取调用出错或超时（12 次里 12 次/, /没读到页面/], [{ posts: null }, /Reels 没读到.*：没读到页面/, /读取调用出错/],
  ]) {
    f.patch({ ig }); assert.match(f.hub('submit', 'ep', 'instagram').out, /没有提交/);
    assert.match(f.task().detail, why); assert.doesNotMatch(f.task().detail, not); assert.equal(shares(f), 0); assert.equal(clicked(f), ''); assert.equal(f.task().state, 'awaiting_user');
  }
  f.patch({ ig: {} }); f.hub('submit', 'ep', 'instagram'); assert.equal(shares(f), 1); assert.equal(f.task().state, 'published'); assert.equal(uploads(f), 1);
});

test('主页上只有照片，或只有别的 Reels：算没有这一期，照常发', (t) => {
  const f = go(t, { ig: { posts: 2, photos: ['Pa', 'Pb'] } }); f.run(); assert.equal(shares(f), 1); assert.equal(f.task().state, 'published');
  const other = { code: 'Rold', caption: 'Another one' }, g = go(t, { extra: { list: [other], listAfterFill: [other], listAfterClick: [...S.live, other] } }); g.run(); assert.equal(shares(g), 1); assert.equal(g.task().url, S.url);
});

test('主页或定时内容里已经有了：不上传', (t) => {
  const f = go(t, { extra: { list: S.live } }); f.run(); assert.equal(uploads(f), 0); assert.equal(f.task().state, 'published'); assert.equal(f.task().url, S.url);
  for (const calendar of [`Weekly\nDec 24\n${TEXT}`, `周视图\n${TEXT}`]) { const g = go(t, { ig: { calendar } }); g.run(); assert.equal(uploads(g), 0); assert.equal(g.task().state, 'scheduled'); }
  const h = go(t, { ig: { calendar: 'Weekly\nNothing scheduled' } }); h.run(); assert.equal(shares(h), 1, '周视图里没有的照常发');
});

for (const [name, said] of [['窗口说没传上去', "Couldn't upload"], ['窗口要你确认资料', 'Your post is not visible until you confirm details about your profile.'], ['点完窗口不见了', '']]) {
  test(`${name}、主页里也没有：停下，再跑再提交都不点第二次`, (t) => {
    const f = go(t, { ig: { said }, extra: { listAfterClick: [] } }); f.run();
    assert.equal(shares(f), 1); assert.equal(f.task().state, 'awaiting_user'); assert.match(f.task().detail, /主页里也没看到.*不要再点第二次/); assert.ok(clicked(f));
    f.run('--force'); assert.match(f.task().detail, /之前点过一次发布/);
    f.patch({ pages: { 5: f.state().form } }); f.hub('submit', 'ep', 'instagram'); assert.equal(shares(f), 1); assert.equal(uploads(f), 1);
    f.patch({ links: { instagram: { status: '已发布', url: S.url } } }); f.hub('sync', 'ep'); assert.equal(f.task().state, 'published'); assert.equal(clicked(f), '');
  });
  test(`${name}、其实已经在主页上了：算发出去了，不再点`, (t) => { const f = go(t, { ig: { said } }); f.run(); assert.equal(shares(f), 1); assert.equal(f.task().state, 'published'); assert.equal(f.task().url, S.url); });
}

for (const [name, form, why] of [['配文不一致', { text: 'Something else' }, /配文和 publish.json 不一致/], ['没有 Share', { buttons: [] }, /找不到「分享」/], ['有两个 Share', { buttons: [{ text: 'Share' }, { text: 'Share' }] }, /有 2 个「Share」/]]) test(`${name}：没点`, (t) => {
  const f = go(t, { form }); f.run(); assert.equal(shares(f), 0); assert.equal(f.task().state, 'awaiting_user'); assert.match(f.task().detail, why); assert.equal(clicked(f), '');
});

test('中文界面的「分享」照旧能点；publish:false 填好停着，hub submit 再发', (t) => {
  const f = go(t, { form: { buttons: [{ text: '分享' }, { text: '分享' }] }, ig: { said: '已分享 Reels' }, plan: { publish: false } }); f.run();
  assert.deepEqual(f.state().clicks, []); assert.match(f.hub('submit', 'ep', 'instagram').out, /已发布/); assert.deepEqual(f.state().clicks, ['分享']);
});

test('创建窗口的提示：成功、失败分得清，还在传的和填写时的说明都不算', () => {
  for (const s of ['Your reel has been shared.', 'Post shared', 'Shared reel', 'Your reel has been scheduled.', '已分享', '已预设']) assert.ok(IG_DONE.test(s) && !IG_FAIL.test(s), s);
  for (const s of ["Your video couldn't be posted", 'Your reel couldn’t be shared. Try again.', "Couldn't upload", 'Post did not upload.', 'Something went wrong. Please try again.', '无法分享帖子', 'This video is already scheduled or being shared, so there is nothing to retry.']) assert.ok(IG_FAIL.test(s) && !IG_DONE.test(s), s);
  for (const s of ['Sharing', 'New reel\nShare', 'Your reel will be shared with your followers in their feeds', 'Trial reels cannot be scheduled for your account.', '正在分享']) assert.ok(!IG_DONE.test(s) && !IG_FAIL.test(s), s);
});

// ---------- 评论 ----------
test('评论怎么写：整期的链接也管 Instagram，可以单独覆盖；reel 和 p 地址是同一条', () => {
  assert.equal(commentOf({ comment, platforms: { instagram: {} } }, 'instagram').body, LINK);
  assert.equal(commentOf({ comment, platforms: { instagram: { comment: { link: 'https://example.com/own', text: 'Hi' } } } }, 'instagram').body, 'Hi https://example.com/own');
  assert.deepEqual(validate({ version: 1, video: 'a.mp4', platforms: { instagram: { caption: 'x', covers: [], comment } } }).errors, []);
  for (const u of ['https://www.instagram.com/reel/Ra_b-1/', 'https://www.instagram.com/reels/Ra_b-1', 'https://www.instagram.com/p/Ra_b-1/?x=1', 'https://www.instagram.com/someone/reel/Ra_b-1/']) assert.equal(videoKey('instagram', u), 'Ra_b-1', u);
  for (const u of ['https://www.instagram.com/someone/', 'https://example.com/reel/Rabc/', '']) assert.equal(videoKey('instagram', u), '', u);
});

test('公开后发一次，只有链接；重跑、补发都不再发', (t) => {
  const f = go(t, { plan: { comment } }); assert.match(f.run(), /评论：已发/);
  assert.deepEqual(f.state().clicks, ['Share', '评论']); assert.deepEqual(typed(f), [LINK]); assert.equal(record(f).state, 'posted'); assert.equal(f.state().watch.comments.length, 1);
  f.run('--force'); assert.match(f.hub('comment', 'ep', '--only', 'instagram').out, /Instagram 评论：已发/); assert.equal(sent(f), 1);
});

for (const [name, watch, why, wrote] of [
  ['页面上是另一条', { shown: 'Rzzz' }, /不是这条视频|没读到/], ['登录的是别的账号', { mine: false }, /不是发这条视频的账号/], ['读不到登录的是谁', { mine: null }, /不是发这条视频的账号/], ['配文对不上', { title: 'Another video' }, /标题或文案/],
  ['关了评论', { off: 'x', media: { closed: true } }, /不能评论.*关了评论/], ['没有评论框', { off: 'x' }, /没找到评论框/], ['开着弹窗', { fixedDialogs: ['Confirm your account'] }, /弹窗「Confirm your account」/], ['已有的评论没读出来', { count: 5 }, /没读出来/],
  ['评论框里已经有字', { draft: 'half' }, /已经有字/], ['字没写全', { max: 9 }, /不一致/, true], ['没有 Post 按钮', { sends: 0 }, /发送按钮有 0 个/, true], ['Post 点不了', { sendOff: true }, /点不了/, true],
]) test(`评论 · ${name}：没点发送，视频状态不变；处理好以后能再试`, (t) => {
  const f = go(t, { plan: { comment }, watch }); f.run();
  assert.equal(sent(f), 0); assert.equal(typed(f).length, wrote ? 1 : 0); assert.equal(record(f).state, 'stopped'); assert.match(record(f).detail, why); assert.equal(f.task().state, 'published');
  f.patch({ watch: {} }); f.hub('comment', 'ep'); assert.equal(sent(f), 1); assert.equal(record(f).state, 'posted');
});

test('评论 · 私密账号：先不发也不记失败', (t) => { const f = go(t, { plan: { comment }, watch: { media: { priv: true } } }); f.run(); assert.equal(sent(f), 0); assert.equal(record(f), null); });

test('评论 · 自己发过带这个链接的不再发；别人发的不算', (t) => {
  const f = go(t, { plan: { comment }, watch: { comments: [{ me: true, text: `See ${LINK}/` }] } }); f.run(); assert.equal(sent(f), 0); assert.equal(record(f).state, 'posted');
  const g = go(t, { plan: { comment }, watch: { comments: [{ me: false, text: LINK }, { me: true, text: `${LINK}-2` }] } }); g.run(); assert.equal(sent(g), 1); assert.equal(record(g).state, 'posted');
});

for (const [name, after, why] of [['点完页面上没有', 'none', /没看到这条评论/], ['点完弹出没见过的框', 'dialog', /弹出「Something went wrong」/]]) test(`评论 · ${name}：记下来，不点第二次，后来看到了改成已发`, (t) => {
  const f = go(t, { plan: { comment }, watch: { after } }); f.run(); assert.equal(sent(f), 1); assert.equal(record(f).state, 'clicked'); assert.match(record(f).detail, why);
  f.patch({ watch: {} }); f.hub('comment', 'ep'); f.run(); assert.equal(sent(f), 1);
  f.patch({ watch: { comments: [{ me: true, text: LINK }] } }); f.hub('comment', 'ep'); assert.equal(record(f).state, 'posted'); assert.equal(sent(f), 1);
});

// ---------- 填写（引擎的适配器） ----------
// 每个能点的东西占一个格子，鼠标按下时看落在谁身上；首页开着「Turn on Notifications」时，不管点哪都落在它上面
// 定时面板按 Instagram 网页自己的代码仿的：点开关才有；时间格一次按一个键，能接在原来的数后面就接，接不上就从这一位重来
function panel(en, start, node) {
  const v = { on: false, cal: false, view: { y: start.y, m: start.m }, ...start }, MON = 'January February March April May June July August September October November December'.split(' ');
  let focus = '', editing = '';
  const spin = (name, get) => node('', { press: () => { focus = name; editing = ''; }, getAttribute: () => String(get()) });
  const day = (text, y, m, d) => node(text, { getAttribute: () => null, press: () => { Object.assign(v, { y, m, d, cal: false }); } });
  const sw = Object.defineProperty(node('', { press: () => { v.on = !v.on; } }), 'checked', { get: () => v.on });
  const label = node(en ? 'Schedule content' : '定时发布内容', { querySelector: () => sw }), date = node('', { press: () => { v.cal = true; } });
  Object.defineProperty(date, 'textContent', { get: () => en ? `Fri, ${MON[v.m - 1].slice(0, 3)} ${v.d}, ${v.y}` : `${v.y}年${v.m}月${v.d}日周五` });
  const next = node('', { press: () => { v.view = v.view.m === 12 ? { y: v.view.y + 1, m: 1 } : { y: v.view.y, m: v.view.m + 1 }; } });
  const hours = spin('h', () => en ? v.hh % 12 || 12 : v.hh), minutes = spin('m', () => v.mm), ampm = spin('ap', () => v.hh >= 12 ? 1 : 0), days = [];
  const grid = () => { const { y, m } = v.view; return days.length && days.key === `${y}-${m}` ? days : (days.splice(0, 99, day('30', y, m - 1, 30), ...Array.from({ length: 28 }, (_, i) => day(String(i + 1), y, m, i + 1))), days.key = `${y}-${m}`, days); };
  const step = (cur, k, lo, hi) => { const a = +k, j = cur * 10 + a; if (Number.isNaN(a) || a > hi) return null; if (editing === focus && j <= hi) return j >= lo ? j : null; return a >= lo ? a : null; };
  const key = (k) => {
    if (focus === 'ap') { if (k === 'a' && v.hh >= 12) v.hh -= 12; if (k === 'p' && v.hh < 12) v.hh += 12; return; }
    if (focus === 'm') { const n = step(v.mm, k, 0, 59); if (n !== null) v.mm = n; }
    if (focus === 'h' && !en) { const n = step(v.hh, k, 0, 23); if (n !== null) v.hh = n; }
    if (focus === 'h' && en) { const n = step(v.hh % 12 || 12, k, 1, 12); if (n !== null) v.hh = v.hh >= 12 ? (n === 12 ? 12 : n + 12) : n % 12; }
    editing = focus;
  };
  return { v, label, sw, date, next, hours, minutes, ampm, key, press: () => [label, sw, ...(v.cal ? [next, ...grid()] : [date, hours, minutes, ampm])],
    dialog: () => ({ innerText: en ? `${MON[v.view.m - 1]} ${v.view.y}` : `${v.view.y}年${v.view.m}月`, querySelector: () => ({}), querySelectorAll: grid }) };
}
async function fill(lang, { at: when, zone, start } = {}) {
  const en = lang === 'en', at = { path: '/', step: 'none', expanded: false, menu: false, nux: false, cover: '' }, hits = [], errs = [], notes = [];
  let n = 0, capText = ''; const node = (text, o = {}) => { const r = { x: o.x ?? 500, y: ++n * 10, width: 8, height: 8 }; return { nodeValue: text, innerText: text, textContent: text,childElementCount: 0, getClientRects: () => [r], getBoundingClientRect: () => r, scrollIntoView() {}, focus() {}, get parentElement() { return this; }, press() {}, ...o }; };
  const W = en ? { next: 'Next', orig: 'Original', crop: 'Select crop', cover: 'Cover photo', title: 'New reel', share: 'Share', nux: 'Video posts are now reels', ok: 'OK' } : { next: '继续', orig: '原版', crop: '选择“裁剪”', cover: '封面照片', title: '新 Reels', share: '分享', nux: '视频帖现在会以 Reels 的形式分享', ok: '确定' };
  const open = () => { at.step = 'select'; }, icon = node('', { x: 24, press: () => { if (en) open(); else at.menu = true; } }), modal = () => en && at.path === '/';
  const post = node(en ? 'Post' : '帖子', { x: 60, press: () => { if (at.menu) { at.menu = false; open(); } } }), crop = node('', { press: () => { at.expanded = !at.expanded; } }), orig = node(W.orig, { press: () => { at.ratio = 'original'; } });
  const next = node(W.next, { press: () => { at.step = at.step === 'crop' ? 'edit' : 'write'; } }), ok = node(W.ok, { press: () => { at.nux = false; } }), share = node(W.share, { press: () => hits.push('分享被点了') }), title = node(W.title), box = Object.defineProperty(node(''), 'innerText', { get: () => capText }), coverBox = {}, videoBox = {}, pan = when ? panel(en, start, node) : null;
  const texts = () => [...(at.menu ? [post] : []), ...(at.nux ? [ok] : []), ...(at.expanded ? [orig] : []), ...(['crop', 'edit'].includes(at.step) ? [next] : []), ...(at.step === 'write' ? [title, share, ...(pan ? [pan.label] : [])] : [])];
  const dlg = () => [modal() ? 'Turn on Notifications\nTurn On\nNot Now' : '', at.nux ? W.nux : '', at.step === 'edit' ? W.cover : '', at.step === 'write' ? W.title : ''].filter(Boolean);
  const one = (q) => q.includes('accept*=video') ? (at.step === 'select' ? videoBox : null) : q.includes('image/jpeg') ? (at.step === 'edit' ? coverBox : null) : q.includes('contenteditable') ? (at.step === 'write' ? box : null) : q.includes('type=checkbox') ? { checked: true } : pan && q.includes('aria-label') ? (!pan.v.on ? null : q.includes('Hours') ? pan.hours : q.includes('Minutes') ? pan.minutes : q.includes('AM PM') ? (en ? pan.ampm : null) : q.includes('Next month') && pan.v.cal ? pan.next : null) : (() => { throw new Error(q); })();
  const many = (q) => q === '[role=dialog]' ? [...dlg().map(t => ({ innerText: t, querySelector: () => null })), ...(pan && pan.v.cal ? [pan.dialog()] : [])] : pan && q === '[role=dialog] *' ? [title, ...(pan.v.on ? [pan.date] : [])] : q.includes(en ? '"Post"' : '新帖子') ? [icon] : q.includes(W.crop) ? (at.step === 'crop' ? [crop] : []) : q.startsWith('svg') ? [] : (() => { throw new Error(q); })();
  const ctx = vm.createContext({ Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: zone }) }) }, NodeFilter: { SHOW_TEXT: 4 }, performance: { getEntriesByType: () => [] }, require: () => ({}), location: { get pathname() { return at.path; }, set href(v) { at.path = v; } },
    document: { body: {}, querySelector: one, querySelectorAll: many, createTreeWalker: () => { const l = texts(); return { nextNode: () => l.shift() || null }; } } });
  const files = [], real = globalThis.setTimeout, now = Date.now; let skew = 0;
  globalThis.setTimeout = (fn, ms = 0) => { skew += ms; return real(fn, 0); }; Date.now = () => now() + skew;
  globalThis.chrome = { runtime: {}, debugger: { onDetach: { addListener() {} }, async attach() {}, async detach() {}, async sendCommand(_t, m, p) {
    if (m === 'Input.insertText') capText += p.text;
    if (m === 'Input.dispatchKeyEvent' && p.type === 'keyDown' && pan) pan.key(p.text);
    if (m === 'Input.dispatchMouseEvent' && p.type === 'mousePressed') { if (modal()) hits.push('点到了通知询问'); else [icon, post, crop, orig, next, ok, share, ...(pan ? pan.press() : [])].find(e => { const r = e.getBoundingClientRect(); return p.x > r.x && p.x < r.x + 8 && p.y > r.y && p.y < r.y + 8; })?.press(); }
    if (m === 'DOM.setFileInputFiles') { files.push(p.files[0]); if (p.objectId === 'video') { at.step = 'crop'; at.nux = true; } }
    if (m !== 'Runtime.evaluate') return {};
    const v = await vm.runInContext(p.expression, ctx); return p.returnByValue ? { result: { value: v } } : { result: { objectId: v === videoBox ? 'video' : v === coverBox ? 'cover' : undefined } };
  } } };
  try {
    const { default: ig } = await import('../engine/lib/platforms/instagram.js');
    assert.equal(vm.runInContext(ig.ready, ctx), true, '认得出登录好的首页');
    await ig.fill({ tabId: 1, ...(when ? { schedule: true, scheduleAt: Date.parse(when), timezone: zone } : {}), p: { caption: TEXT }, video: '/v.mp4', cover: (k) => k === 'ig' ? '/c.jpg' : null, log() {}, note: (m) => notes.push(m), fail: (m) => errs.push(m) });
  } finally { globalThis.setTimeout = real; Date.now = now; }
  return { at, hits, errs, files, capText, v: pan && pan.v };
}
for (const lang of ['en', 'zh']) test(`填写 · ${lang === 'en' ? '新版英文界面：没有菜单，首页有通知询问，不点它' : '中文界面：菜单里选「帖子」，和原来一样'}`, async () => {
  const r = await fill(lang);
  assert.deepEqual(r.errs, []); assert.deepEqual(r.hits, [], '没碰通知询问，也没点分享'); assert.deepEqual(r.files, ['/v.mp4', '/c.jpg']); assert.equal(r.capText, TEXT);
  assert.equal(r.at.path, lang === 'en' ? '/explore/' : '/'); assert.equal(r.at.step, 'write'); assert.equal(r.at.ratio, 'original'); assert.equal(r.at.nux, false);
});

// 面板打开时停在 start；at 是要定的时间点，want 是页面上该成的样子（按浏览器时区）
const LA = 'America/Los_Angeles', start = { y: 2026, m: 12, d: 24, hh: 13, mm: 30 };
for (const [lang, name, at, want, zone = LA] of [
  ['en', '晚上六点', '2026-12-25T18:00:00-08:00', '2026-12-25 18:0'], ['en', '半夜十二点零五分', '2026-12-26T00:05:00-08:00', '2026-12-26 0:5'], ['en', '一点（原来就是 1，补 0 会变成 11）', '2026-12-25T01:00:00-08:00', '2026-12-25 1:0'],
  ['en', '中午，跨到明年一月', '2027-01-08T12:30:00-08:00', '2027-1-8 12:30'], ['en', '浏览器在另一个时区', '2026-12-25T18:00:00-08:00', '2026-12-26 10:0', 'Asia/Shanghai'], ['zh', '晚上六点，跨到明年一月', '2027-01-08T18:05:00-08:00', '2027-1-8 18:5'],
]) test(`定时 · ${lang === 'en' ? '英文界面，12 小时制' : '中文界面，24 小时制'}：${name}`, async () => {
  const r = await fill(lang, { at, zone, start });
  assert.deepEqual(r.errs, []); assert.deepEqual(r.hits, [], '没点分享'); assert.equal(`${r.v.y}-${r.v.m}-${r.v.d} ${r.v.hh}:${r.v.mm}`, want);
});
