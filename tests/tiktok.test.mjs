// TikTok：作品列表、定时面板（新旧两版）、文案和内容披露。页面表达式在假 DOM 里真的执行，不联网、不开浏览器。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { TT_LIST, ttTime, ttSame, ttList, ttDisclosure, ttCheckSchedule } from '../src/tiktok-studio.mjs';
import { validate, PLATFORMS } from '../engine/lib/bundle.js';

const LA = 'America/Los_Angeles', BJ = 'Asia/Shanghai', NOW = Date.parse('2026-12-23T08:00:00Z');   // 洛杉矶 12 月 23 日 0 点
// 适配器里的等待不用真等：定时器立刻触发，时钟往前拨同样的时长
const realTimeout = globalThis.setTimeout, realNow = Date.now; let skew = 0;
globalThis.setTimeout = (fn, ms = 0, ...a) => { skew += ms; return realTimeout(fn, 0, ...a); };
Date.now = () => realNow() + skew;

// ---------- 作品列表 ----------
const leaf = (t) => ({ innerText: t });
const rowEl = (r) => ({ querySelector: (s) => s.includes('PostInfoCell_"]') ? {} : s.includes('PostInfoCell_a') ? (r.caption ? { innerText: r.caption, href: `https://www.tiktok.com/@someone/video/${r.id}` } : null) : s.includes('IconAlarm') ? (r.alarm ? {} : null) : s.includes('PrivacyCell') ? leaf(r.privacy || 'Everyone') : null,
  querySelectorAll: (s) => s.includes('ItemRow_TUXText') ? (r.n || ['1,204', '35', '2']).map(leaf) : s.includes('PublishStageLabel') ? (r.labels || [r.label]).map(leaf) : [] });
const header = { querySelector: () => null, querySelectorAll: () => [] };
const listOf = (rows, { empty = false, zone = LA } = {}) => { const v = vm.runInContext(TT_LIST, vm.createContext({ Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: zone }) }) }, document: { querySelectorAll: () => rows === null ? [] : [header, ...rows.map(rowEl)], querySelector: () => empty ? {} : null } })); return v && JSON.parse(JSON.stringify(v)); };

test('作品列表：没读到是 null，明确写着没有作品才是空', async () => {
  assert.equal(listOf(null), null); assert.equal(listOf([]), null, '只有表头，还在加载');
  assert.deepEqual(listOf(null, { empty: true }).rows, []);
  assert.equal(await ttList(async () => null, async () => {}, { tries: 3 }), null);
  let n = 0; assert.deepEqual(await ttList(async () => (n++, { rows: [], zone: '' }), async () => {}), { rows: [], zone: '' }); assert.equal(n, 2);
});

test('作品列表：虚拟滚动，第一屏之外的也读到，同一条不重复', async () => {
  const row = (n) => ({ caption: `video ${n}`, url: `https://www.tiktok.com/@someone/video/${n}`, label: '' }), screens = [[row(1), row(2)], [row(2), row(3)], [row(4)]];
  let at = 0;
  const run = async (expr) => (expr === TT_LIST ? { zone: LA, rows: screens[at] } : at < screens.length - 1 && (at++, true));
  assert.deepEqual((await ttList(run, async () => {})).rows.map(r => r.caption), ['video 1', 'video 2', 'video 3', 'video 4']);
});

test('作品列表：状态、链接、数字；同文案两条都返回', () => {
  const cap = 'Tie a bowline in 20 seconds #knots #howto';
  const l = listOf([
    { id: '71', caption: cap, label: 'Dec 25, 6:00\u202fPM', alarm: true },
    { id: '72', caption: 'Tie a bowline in 20 seconds\n#knots #howto', labels: ['Pinned', 'Dec 20, 9:15 AM'] },
    { id: '73', caption: cap, label: 'Under review' },
    { id: '74', caption: cap + ' part 2', label: 'Dec 1, 9:00 AM' }, { id: '75', caption: '', label: 'Dec 1, 9:00 AM' }]);
  const got = ttSame(l, cap, NOW);
  assert.deepEqual(got.map(r => [r.state, r.url.split('/').pop()]), [['已安排', '71'], ['已发布', '72'], ['处理中', '73']]);
  assert.equal(got[0].at, Date.parse('2026-12-26T02:00:00Z')); assert.equal(got[1].at, Date.parse('2026-12-20T17:15:00Z'));
  assert.deepEqual([got[0].views, got[0].likes, got[0].comments, got[0].privacy], ['1,204', '35', '2', 'Everyone']);
  assert.equal(ttSame(null, cap), null); assert.deepEqual(ttSame(l, ''), []);
});

test('时间标签：没写年份按今年，中英文、带偏移、跨年', () => {
  for (const [s, z, want] of [
    ['Dec 25, 6:00 PM', LA, '2026-12-26T02:00:00Z'], ['Jul 4, 6:30 PM', LA, '2026-07-05T01:30:00Z'], ['12月25日 18:00', LA, '2026-12-26T02:00:00Z'],
    ['Jan 2, 2027, 9:00 AM', LA, '2027-01-02T17:00:00Z'], ['Dec 26, 10:00 AM', BJ, '2026-12-26T02:00:00Z'], ['Dec 25, 6:00 PM (GMT-8)', BJ, '2026-12-26T02:00:00Z'],
  ]) assert.equal(ttTime(s, z, NOW), Date.parse(want), s);
  for (const [s, now, want] of [['Jan 5, 9:05 AM', NOW, '2027-01-05T17:05:00Z'], ['1月5日 09:05', NOW, '2027-01-05T17:05:00Z'], ['Jan 5, 9:05 AM (GMT-8)', NOW, '2027-01-05T17:05:00Z'], ['Mar 5, 9:05 AM', NOW, '2026-03-05T17:05:00Z'],
    ['Dec 29, 6:00 PM', Date.parse('2027-01-02T08:00:00Z'), '2026-12-30T02:00:00Z'], ['Dec 29, 6:00 PM', Date.parse('2026-12-29T20:00:00Z'), '2026-12-30T02:00:00Z']]) assert.equal(ttTime(s, LA, now), Date.parse(want), `${s} · ${new Date(now).toISOString()}`);
  const row = (now) => ttSame({ zone: LA, rows: [{ caption: 'Hi', url: 'https://www.tiktok.com/@someone/video/71', label: 'Jan 5, 9:05 AM', alarm: false }] }, 'Hi', now)[0].state;
  assert.equal(row(NOW), '已安排', '跨年的定时不能当成已发布'); assert.equal(row(Date.parse('2027-01-06T08:00:00Z')), '已发布');
  for (const s of ['Under review', 'Dec 25', '', '6:00 PM']) assert.equal(ttTime(s, LA, NOW), null, s);
});

// ---------- 填写 ----------
let page = null;
globalThis.chrome = { runtime: { id: 'test' }, debugger: { onDetach: { addListener() {} }, async attach() {}, async detach() {}, async sendCommand(_t, m, p) {
  if (m === 'Runtime.evaluate') { const v = vm.runInContext(p.expression, page.ctx); return p.returnByValue ? { result: { value: v === undefined ? undefined : JSON.parse(JSON.stringify(v)) } } : { result: v ? { objectId: v } : {} }; }
  if (m === 'DOM.setFileInputFiles') page.upload(p.files);
  if (m === 'Input.insertText') page.type(p.text);
  if (m === 'Input.dispatchKeyEvent' && p.type === 'rawKeyDown') page.key(p.key, p.commands);
  if (m === 'Input.dispatchMouseEvent' && p.type === 'mouseReleased') page.hit(p.x);
  return {};
} } };
const { default: tiktok } = await import('../engine/lib/platforms/tiktok.js');

// 假上传页：kind = new | new12 | old。点击按「横坐标 = 元素编号」命中，和真实鼠标点击走同一条路
// modals = 选「定时」后弹出的窗口 [标题, 按钮…]；点了同意按钮之后，opens 决定定时面板出不出来。noTag = 联想列表里没有的话题
// more = 「Show more」本来就展开着；noOptions = 内容披露打开后没出现两个选项
// start = 面板打开时选中的日期；days = 能选到几天以后；tour = 新功能导览的遮罩还在，会吃掉真实鼠标的第一下；picking = 日期下拉已经开着、还翻到了别的月
function fakePage({ kind = 'new', zone = LA, label = '', modals = [], opens = true, priv = false, shift = 0, reset = false, noTag = [], start = { y: 2026, m: 12, d: 23 }, days: reach = 400, tour = false, picking = false, dateText = '', grey = -1, more: opened = false, noOptions = false } = {}) {
  const els = []; let active = null, picker = false, open = '', month = picking ? { y: 2027, m: 3 } : { ...start }, posted = 0, popup = false, shown = []; const pressed = [];
  const el = (o = {}) => { const e = Object.defineProperties({ innerText: '', getAttribute: () => null, getClientRects: () => [1], scrollIntoView() {}, getBoundingClientRect: () => ({ x: els.indexOf(e), y: 0, width: 0, height: 0 }), focus() { active = e; }, click() { e.onclick && e.onclick(); }, dispatchEvent(v) { if (v.type === 'click') e.click(); }, querySelector: (s) => e.querySelectorAll(s)[0] || null, querySelectorAll: () => [] }, Object.getOwnPropertyDescriptors(o)); els.push(e); return e; };
  const st = { date: { ...start }, hh: 0, mm: 30, caption: '', disclosed: false, boxes: [false, false], more: opened, touched: false, files: null, tags: [] };
  const M = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' '), p2 = (n) => String(n).padStart(2, '0');
  const hour = () => (st.hh + shift + 24) % 24, h12 = kind === 'new12';
  const clockText = () => h12 ? `${hour() % 12 || 12}:${p2(st.mm)} ${hour() >= 12 ? 'PM' : 'AM'}` : `${p2(hour())}:${p2(st.mm)}`;
  const box = el({ get innerText() { return st.caption; } }), file = el({ accept: '.mp4,.mov' });
  const radio = el({ disabled: priv, onclick() { picker = !modals.length; shown = modals.map(dialog); } }), post = el({ onclick() { posted++; } });
  // 新版的结构照 2026-12-23 真实页面记下的：两个下拉各开各的，点一下打开、再点一下收起；列表用 aria-controls 对应，重新打开时停在选中的那个月
  const pops = { r1: picking }, combo = (id, onopen = () => {}) => el({ getAttribute: (a) => a === 'aria-expanded' ? String(!!pops[id]) : a === 'aria-controls' && pops[id] ? id : null, onclick() { pops[id] = !pops[id]; if (pops[id]) onopen(); } });
  const dateNew = combo('r1', () => { month = { ...st.date }; }), timeNew = combo('r2');
  const wrap = (combo, text) => el({ get innerText() { return text(); }, querySelectorAll: () => [combo] });
  const pDate = wrap(dateNew, () => dateText || `${M[st.date.m - 1]} ${st.date.d}, ${st.date.y}`), pTime = wrap(timeNew, clockText);
  const dateOld = el({ get value() { return `${st.date.y}-${p2(st.date.m)}-${p2(st.date.d)}`; }, onclick() { open = 'date'; } }), timeOld = el({ get value() { return clockText(); }, onclick() { open = 'time'; } });
  const move = (n) => { const i = month.y * 12 + month.m - 1 + n; month = { y: Math.floor(i / 12), m: i % 12 + 1 }; };
  const prev = el({ onclick: () => move(-1) }), next = el({ onclick: () => move(1) });
  const days = Array.from({ length: 31 }, (_, i) => el({ innerText: String(i + 1), onclick() { st.date = { ...month, d: i + 1 }; } }));
  const panel = el({ querySelectorAll: (s) => s === '.arrow' ? [prev, next] : s === '.days-wrapper .day.valid' ? days : [] });
  // 新版日历：本月的格子之外，前后还带着邻月的几天（data-outside=true）；过去的和超出天数的是灰的，点了没反应
  const first = Date.UTC(2026, 11, 23), day = (y, m, d, outside) => {
    const t = new Date(Date.UTC(y, m - 1, d)), off = t < first || t > first + reach * 86400e3;
    return el({ innerText: String(t.getUTCDate()), disabled: off, getAttribute: (a) => ({ 'data-outside': String(outside), 'data-disabled': String(off) }[a] ?? null), onclick() { if (!off) st.date = { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }; } });
  };
  const datePop = el({ querySelectorAll(s) {
    if (s === '.DatePicker__nav') return [prev, next];
    const n = new Date(Date.UTC(month.y, month.m, 0)).getUTCDate(), all = [day(month.y, month.m, 0, true), ...Array.from({ length: n }, (_, i) => day(month.y, month.m, i + 1, false)), day(month.y, month.m, n + 1, true), day(month.y, month.m, n + 2, true)];
    return s === '.DatePicker__day' ? all : s === '.DatePicker__day[data-outside="false"]' ? all.slice(1, -2) : [];
  } });
  const timePop = el({ querySelectorAll: (s) => s === '[role=listbox]' ? (h12 ? [hours, mins, mer] : [hours, mins]) : [] });
  const col = (vals, set) => { const o = vals.map((v, i) => el({ innerText: String(v), getAttribute: (a) => a === 'data-disabled' ? String(+v === grey) : null, onclick() { set(v, i); if (reset) st.date = { ...start }; } })); return el({ opts: o, querySelectorAll: () => o }); };
  const range = (n, step = 1, from = 0) => Array.from({ length: n }, (_, i) => p2(i * step + from));
  const hours = h12 ? col(range(12, 1, 1), (v) => { st.hh = +v % 12 + (st.hh >= 12 ? 12 : 0); }) : col(range(24), (v) => { st.hh = +v; }), mins = col(range(12, 5), (v) => { st.mm = +v; }), mer = col(['AM', 'PM'], (_, i) => { st.hh = st.hh % 12 + i * 12; });
  // 内容披露的结构照 2026-12-23 真实页面记下的：开关收在「Show more」里，没展开时节点也在、但看不见，鼠标点它会落在页面左上角；
  // 两个选项不在开关的容器里，在后面隔一个说明文字的兄弟节点里；再后面是别的设置项，那里的勾选框不能碰
  const more = el({ onclick() { st.more = !st.more; } });
  const sw = el({ getClientRects: () => st.more ? [1] : [], getBoundingClientRect: () => ({ x: st.more ? els.indexOf(sw) : 0, y: 0, width: 0, height: 0 }), onclick() { st.disclosed = !st.disclosed; } }), checks = [0, 1].map(i => el({ get checked() { return st.boxes[i]; }, onclick() { st.boxes[i] = !st.boxes[i]; } }));
  const other = el({ checked: false, onclick() { st.touched = true; } }), aigc = el({ hasAttribute: (a) => a === 'data-e2e', querySelectorAll: () => [other] });
  const opts = el({ hasAttribute: () => false, nextElementSibling: aigc, querySelectorAll: () => st.disclosed && !noOptions ? checks : [] }), about = el({ hasAttribute: () => false, nextElementSibling: opts });
  const disc = el({ hasAttribute: () => true, nextElementSibling: about, querySelectorAll: (s) => s.includes('.switch') ? [sw] : [] });
  const sched = el({ querySelectorAll: (s) => kind.startsWith('new') ? { '.schedule-picker': [pDate, pTime], '.timezone-select': [el()], '.timezone-select input': label ? [el({ value: label })] : [] }[s] || [] : s === 'input' ? [timeOld, dateOld] : [] });
  // 弹窗结构照 2026-12-23 真实页面记下的：第一行是标题，底下两个 <button>。点哪个都会关掉，点了什么记在 pressed 里
  // 通行密钥的推广窗口点哪个都只关它自己，不影响定时面板
  const dialog = ([title, ...buttons]) => { let me; const b = buttons.map(t => el({ innerText: t, onclick() { pressed.push(t); if (/passkey/.test(title)) { shown = shown.filter(d => d !== me); return; } shown = []; picker = opens && !/Cancel|取消/.test(t); } })); return (me = el({ innerText: `${title}\nWhen you schedule a video…\n${buttons.join('\n')}`, querySelectorAll: () => b })); };
  const tip = el({ innerText: 'New editing features added\nGot it' });
  // 联想列表：第一项总是别的话题（按回车会选中它）；点一项，编辑器把打了一半的话题换成它，后面补一个空格
  const typing = () => popup && (st.caption.match(/#[^\s#]+$/) || [''])[0];
  const option = (t) => el({ innerText: t, onclick() { st.caption = st.caption.slice(0, -typing().length) + t + ' '; st.tags.push(t); popup = false; } });
  const all = (s) => {
    if (s === '[role=option] .hash-tag-topic') return typing() ? [`${typing()}s`, typing()].filter(t => !noTag.includes(t)).map(option) : [];
    if (s === '.scheduled-picker .schedule-picker [role=combobox]') return [dateNew, timeNew];
    if (s === '.scheduled-picker input') return [timeOld, dateOld];
    if (s === '.calendar-wrapper') return open === 'date' ? [panel] : [];
    if (s.includes('timepicker-left')) return open === 'time' ? hours.opts : [];
    if (s.includes('timepicker-right')) return open === 'time' ? mins.opts : [];
    if (s === '[role=dialog], [role=alertdialog]') return shown;
    if (s.endsWith('[role=dialog]')) return s.split(', ').includes('[role=dialog]') ? [tip, ...shown] : shown;   // 只写 [role=dialog] 会连新功能提示气泡一起数进来
    throw new Error(`假页面不认识 ${s}`);
  };
  const one = (s) => s.startsWith('input[type=file]') ? file : s.includes('caption_container') ? (st.files ? box : null) : s.includes('postSchedule') ? radio : s === '.scheduled-picker' ? (picker ? sched : null) : s.includes('disclose_content') ? disc : s.includes('advanced_settings') ? more : s === '.react-joyride__overlay' ? (tour ? el({ onclick() { tour = false; } }) : null) : null;
  const byId = (id) => pops[id] ? { r1: datePop, r2: timePop }[id] : null;
  const ctx = vm.createContext({ Number, NaN, window: {}, MouseEvent: class { constructor(type) { this.type = type; } }, Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: zone }) }) }, document: { querySelector: one, querySelectorAll: all, getElementById: byId } });
  let all_ = false, typedAt = -1e9, before = '';
  return { ctx, st, post, pressed, get posted() { return posted; }, show(d) { shown = [dialog(d)]; },
    upload(f) { st.files = f; st.caption = 'final_export_v3'; },
    // 两段打得太紧，编辑器会丢掉前一段（真实页面上见过）
    type(t) { const old = Date.now() - typedAt < 200 ? before : st.caption; typedAt = Date.now(); before = old; st.caption = all_ ? t : old + t; all_ = false; popup = /[#@]\S*$/.test(st.caption); },
    key(k, c) { if (c && c.includes('selectAll')) all_ = true; else if (k === 'Backspace') { st.caption = all_ ? '' : st.caption.slice(0, -1); all_ = false; } else if (k === 'Enter') st.caption += popup ? 'WRONG_SUGGESTION' : '\n'; },
    get open() { return Object.keys(pops).filter(k => pops[k]); },
    hit(i) { if (tour) { tour = false; return; } els[i].click(); } };
}
async function fill(p, schedule, { timezone = LA } = {}) {
  const out = { log: [], note: [], fail: [] };
  const ctx = { tabId: 1, p, video: '/v/short.mp4', cover: () => null, timezone, scheduleAt: schedule ? Date.parse(schedule) : null, log: (m) => out.log.push(m), note: (m) => out.note.push(m), fail: (m) => out.fail.push(m) };
  await tiktok.fill(ctx); return Object.assign(out, { ctx });
}
const CAP = 'Tie a bowline in 20 seconds\n\nSave this for later\n#knots #howto';

for (const [name, o, iso, date, hh, mm] of [
  ['新版 · 太平洋 · 冬令时', { label: '(GMT-8) Los Angeles' }, '2026-12-25T18:00:00-08:00', [2026, 12, 25], 18, 0],
  ['新版 · 12 小时制 · 下午', { kind: 'new12' }, '2026-12-25T18:05:00-08:00', [2026, 12, 25], 18, 5],
  ['新版 · 12 小时制 · 午夜', { kind: 'new12' }, '2026-12-26T00:00:00-08:00', [2026, 12, 26], 0, 0],
  ['新版 · 跨年翻一个月', {}, '2027-01-01T09:15:00-08:00', [2027, 1, 1], 9, 15],
  ['新版 · 北京时区页面', { zone: BJ, label: 'GMT+8' }, '2026-12-25T18:00:00-08:00', [2026, 12, 26], 10, 0],
  ['新版 · 定时在夏令时', {}, '2027-07-04T18:30:00-07:00', [2027, 7, 4], 18, 30],
  ['旧版 · 太平洋', { kind: 'old' }, '2026-12-25T18:00:00-08:00', [2026, 12, 25], 18, 0],
  ['旧版 · 北京', { kind: 'old', zone: BJ }, '2027-01-02T01:55:00+08:00', [2027, 1, 2], 1, 55],
]) test(`填写和定时：${name}`, async () => {
  page = fakePage(o);
  const r = await fill({ caption: CAP }, iso);
  assert.deepEqual(r.fail, []);
  assert.deepEqual([page.st.date.y, page.st.date.m, page.st.date.d], date); assert.deepEqual([page.st.hh, page.st.mm], [hh, mm]);
  assert.equal(page.st.caption.replace(/ $/gm, ''), CAP); assert.deepEqual(page.st.files, ['/v/short.mp4']);
  assert.equal(page.posted, 0);
});

test('页面显示差 16 小时、日期被重置：都报错', async () => {
  page = fakePage({ shift: 8 }); assert.match((await fill({ caption: CAP }, '2026-12-25T10:00:00-08:00')).fail.join(), /定时没设对.*差 8 小时/);
  page = fakePage({ reset: true }); assert.match((await fill({ caption: CAP }, '2026-12-25T18:00:00-08:00')).fail.join(), /定时没设对/);
  const s = { date: 'Dec 26, 2026', clock: '10:00', label: '', pageZone: LA };
  assert.match(ttCheckSchedule(s, Date.parse('2026-12-26T02:00:00Z'), LA, NOW).msg, /差 16 小时/);
});

test('新版定时：导览遮罩盖着页面、下拉本来就开着、选中的不是本月，都能选对，选完收起', async () => {
  for (const [name, o, iso, date] of [
    ['有遮罩', { tour: true }, '2026-12-29T18:00:00-08:00', { y: 2026, m: 12, d: 29 }],
    ['选中的是下个月，要往回翻', { start: { y: 2027, m: 1, d: 3 } }, '2026-12-29T18:00:00-08:00', { y: 2026, m: 12, d: 29 }],
    ['一月的日历前面还带着 12 月 31 日', {}, '2027-01-31T18:00:00-08:00', { y: 2027, m: 1, d: 31 }],
    ['选中的是下个月，同月另一天', { start: { y: 2027, m: 1, d: 3 } }, '2027-01-08T18:00:00-08:00', { y: 2027, m: 1, d: 8 }],
  ]) {
    page = fakePage(o); const r = await fill({ caption: 'Hi' }, iso);
    assert.deepEqual(r.fail, [], name); assert.deepEqual([page.st.date, page.st.hh, page.st.mm], [date, 18, 0], name); assert.deepEqual(page.open, [], name);
  }
  page = fakePage({ picking: true }); const r = await fill({ caption: 'Hi' }, '2027-01-02T09:05:00-08:00');
  assert.deepEqual(r.fail, []); assert.deepEqual([page.st.date, page.st.hh, page.st.mm], [{ y: 2027, m: 1, d: 2 }, 9, 5]);
});

test('新版定时：超出能选的天数、日期读不懂，停下写明，不乱选', async () => {
  page = fakePage({ days: 30 }); let r = await fill({ caption: 'Hi' }, '2027-01-25T09:05:00-08:00');
  assert.equal(r.fail.length, 1); assert.match(r.fail[0], /^日历里选不到 2027-1-25/); assert.deepEqual(page.st.date, { y: 2026, m: 12, d: 23 }); assert.deepEqual(page.open, []);
  page = fakePage({ days: 30 }); r = await fill({ caption: 'Hi' }, '2027-01-22T09:05:00-08:00'); assert.deepEqual(r.fail, []);
  page = fakePage({ grey: 18 }); r = await fill({ caption: 'Hi' }, '2026-12-29T18:00:00-08:00');   // 灰掉的钟点只标了 data-disabled
  assert.match(r.fail.join(), /^时间列表里选不到 18:00/); assert.equal(page.st.hh, 0); assert.deepEqual(page.open, []);
  page = fakePage({ dateText: '12/23/2026' }); r = await fill({ caption: 'Hi' }, '2026-12-29T18:00:00-08:00');
  assert.match(r.fail.join(), /认不出页面上的日期「12\/23\/2026」/); assert.deepEqual(page.st.date, { y: 2026, m: 12, d: 23 });
});

const ASK = 'Allow your video to be saved for scheduled posting?', AT = '2026-12-25T18:00:00-08:00';
for (const [title, no, yes] of [[ASK, 'Cancel', 'Allow'], ['允许平台保存你的视频供预约发布之用？', '取消', '允许'], ['允許儲存您的影片供排程之用？', '取消', '允許']]) test(`第一次用定时的说明「${title}」：点一次同意，接着填好定时`, async () => {
  page = fakePage({ modals: [[title, no, yes]] }); const r = await fill({ caption: CAP }, AT); await tiktok.afterUpload(r.ctx);
  assert.deepEqual(r.fail, []); assert.deepEqual(page.pressed, [yes]); assert.equal(page.posted, 0);
  assert.deepEqual([page.st.date, page.st.hh, page.st.mm], [{ y: 2026, m: 12, d: 25 }, 18, 0]);
  assert.ok(r.log.includes(`第一次用定时：已替你点了 ${yes}，定时的视频会先存到 TikTok`));
});

test('点完同意面板没出来：停下写明，不再点第二次', async () => {
  page = fakePage({ modals: [[ASK, 'Cancel', 'Allow']], opens: false }); const r = await fill({ caption: CAP }, AT);
  await tiktok.afterUpload(r.ctx);   // 传完再核对时，不能用「没设」盖掉真正的原因
  assert.equal(r.fail.length, 1); assert.match(r.fail[0], /^已点 Allow，但定时面板没打开；定时没有设好/); assert.deepEqual(page.pressed, ['Allow']); assert.equal(page.posted, 0);
});

for (const [name, modals] of [
  ['标题不一样', [['Allow TikTok to use your video for ads?', 'Cancel', 'Allow']]],
  ['标题多几个字', [[`${ASK} And promoted`, 'Cancel', 'Allow']]],
  ['有两个弹窗', [[ASK, 'Cancel', 'Allow'], ['Turn on automatic content checks?', 'Cancel', 'Turn on']]],
  ['同意按钮有两个', [[ASK, 'Allow', 'Allow']]],
  ['按钮的字不一样', [[ASK, 'Cancel', 'Allow all']]],
]) test(`同意说明 · ${name}：一个都不点，停下并报出标题`, async () => {
  page = fakePage({ modals }); const r = await fill({ caption: CAP }, AT); await tiktok.afterUpload(r.ctx);
  assert.deepEqual(page.pressed, []); assert.equal(page.posted, 0);
  assert.equal(r.fail.length, 1); assert.ok(r.fail[0].startsWith(`TikTok 弹出了要你同意的说明「${modals.map(m => m[0]).join('」「')}」，请自己看完再决定`), r.fail[0]);
});

const PASSKEY = 'Create a passkey for an easier login';
test('通行密钥窗口一开始就开着：点取消再填，日志记一行', async () => {
  page = fakePage(); page.show([PASSKEY, 'Create passkey', 'Cancel']); const r = await fill({ caption: CAP }, AT); await tiktok.afterUpload(r.ctx);
  assert.deepEqual(r.fail, []); assert.deepEqual(page.pressed, ['Cancel']); assert.equal(page.posted, 0);
  assert.ok(r.log.includes('TikTok 弹出通行密钥的推广窗口，已点「Cancel」关掉'));
});
test('点定时的时候通行密钥窗口和同意说明一起出来：先关它，再点一次同意', async () => {
  page = fakePage({ modals: [[PASSKEY, 'Create passkey', 'Not now'], [ASK, 'Cancel', 'Allow']] }); const r = await fill({ caption: CAP }, AT); await tiktok.afterUpload(r.ctx);
  assert.deepEqual(r.fail, []); assert.deepEqual(page.pressed, ['Not now', 'Allow']); assert.deepEqual([page.st.hh, page.st.mm], [18, 0]);
});
test('通行密钥窗口没有取消按钮：一个都不点，定时停下并报出标题', async () => {
  page = fakePage({ modals: [[PASSKEY, 'Create passkey'], [ASK, 'Cancel', 'Allow']] }); const r = await fill({ caption: CAP }, AT);
  assert.deepEqual(page.pressed, []); assert.equal(r.fail.length, 1); assert.ok(r.fail[0].includes(PASSKEY), r.fail[0]);
});

test('话题：只选完全同名的联想项；列表里没有的留成普通文字并写明', async () => {
  page = fakePage(); let r = await fill({ caption: CAP }, null);
  assert.deepEqual(page.st.tags, ['#knots', '#howto']); assert.equal(page.st.caption, `${CAP} `); assert.ok(!r.note.some(n => /普通文字/.test(n)));
  const many = 'Try #knots, then #howto today.\n#knots #sailing #upload';
  page = fakePage({ tour: true }); r = await fill({ caption: many }, null);
  assert.deepEqual(page.st.tags, ['#knots', '#howto', '#knots', '#sailing', '#upload']); assert.equal(page.st.caption, `${many} `, '标点前不多空格，相邻话题之间的空格还在');
  page = fakePage({ noTag: ['#test'] }); r = await fill({ caption: '#test #upload' }, null);
  assert.equal(page.st.caption, '#test #upload ', '没选上的话题不能被后一个换掉'); assert.deepEqual(page.st.tags, ['#upload']);
  page = fakePage({ noTag: ['#knots'] }); r = await fill({ caption: 'Try #knots, then #howto today\n#knots\nBye' }, null);
  assert.deepEqual(r.fail, []); assert.deepEqual(page.st.tags, ['#howto']); assert.equal(page.st.caption, 'Try #knots, then #howto today\n#knots \nBye');
  assert.match(r.note.join(), /没选到这些话题.*#knots #knots/);
});

test('仅自己可见、时区对不上：停下说明', async () => {
  page = fakePage({ priv: true }); assert.match((await fill({ caption: CAP }, '2026-12-25T18:00:00-08:00')).fail.join(), /不能定时/);
  page = fakePage({ label: 'GMT+3' }); assert.match((await fill({ caption: CAP }, '2026-12-25T18:00:00-08:00')).fail.join(), /对不上/);
});

test('没有定时、没有封面也能填；传完再核对一遍文案', async () => {
  page = fakePage(); const r = await fill({ caption: 'Hello' }, null);
  assert.deepEqual(r.fail, []); assert.equal(page.st.caption, 'Hello'); assert.ok(r.note.some(n => /内容披露/.test(n)));
  page.st.caption = 'final_export_v3'; await tiktok.afterUpload(r.ctx);
  assert.match(r.fail.join(), /文案和 publish\.json 不一致/);
});

test('内容披露：写了才动，勾对应的那一项', async () => {
  for (const [d, want] of [[['your_brand'], [true, false]], [['branded_content'], [false, true]], [['your_brand', 'branded_content'], [true, true]]]) {
    page = fakePage(); const r = await fill({ caption: 'Hi', disclosure: d }, null);
    assert.deepEqual(r.fail, []); assert.deepEqual(page.st.boxes, want); assert.equal(page.st.touched, false, '别的设置项不能碰');
  }
  page = fakePage({ more: true }); assert.deepEqual((await fill({ caption: 'Hi', disclosure: ['your_brand'] }, null)).fail, [], '本来就展开着：不再点，免得收起来'); assert.deepEqual(page.st.boxes, [true, false]); assert.equal(page.st.more, true);
  page = fakePage({ noOptions: true }); assert.match((await fill({ caption: 'Hi', disclosure: ['your_brand'] }, null)).fail.join(), /没看到两个选项/); assert.equal(page.st.touched, false);
  page = fakePage({ tour: true }); assert.deepEqual((await fill({ caption: 'Hi', disclosure: ['your_brand'] }, null)).fail, []); assert.deepEqual(page.st.boxes, [true, false]);
  page = fakePage(); await fill({ caption: 'Hi' }, null); assert.equal(page.st.disclosed, false);
  assert.deepEqual(['自己的品牌', 'Your brand', '付费合作', 'branded content', '无', ''].map(ttDisclosure), [['your_brand'], ['your_brand'], ['branded_content'], ['branded_content'], [], []]);
});

test('适配器里没有点 Post 的代码', async () => {
  const s = (await import('node:fs')).readFileSync(new URL('../engine/lib/platforms/tiktok.js', import.meta.url), 'utf8');
  assert.doesNotMatch(s, /post_video_button|save_draft_button|discard_post_button/);
});

// ---------- 校验 ----------
test('定时能定多远按平台算：TikTok 30 天，YouTube 365 天，其余 14 天；发几家取最短的', () => {
  const late = (days, platforms) => validate({ version: 1, video: 'a.mp4', schedule: new Date(Math.floor((Date.now() + days * 86400e3) / 36e5) * 36e5).toISOString(), platforms }).errors.filter(e => /天以内/.test(e)).map(e => +e.match(/最多 (\d+) 天/)[1]);
  const p = { covers: [] };
  assert.deepEqual(late(29, { tiktok: p }), []); assert.deepEqual(late(31, { tiktok: p }), [30]);
  assert.deepEqual(late(364, { youtube: p }), []); assert.deepEqual(late(366, { youtube: p }), [365]);
  assert.deepEqual(late(31, { youtube: p, tiktok: p }), [30]); assert.deepEqual(late(31, { youtube: p, tiktok: { ...p, skip: '发过了' } }), []);
  assert.deepEqual(late(15, { youtube: p, instagram: p }), [14]); assert.deepEqual(late(13, { instagram: p }), []); assert.deepEqual(late(15, { x: p }), [14]);
});

test('校验：没有封面能过；字数、话题数、分钟、天数', () => {
  const at = (d, m = 0) => new Date(Math.floor((Date.now() + d * 86400e3) / 36e5) * 36e5 + m * 60000).toISOString();
  const V = (tiktok, o = {}) => validate({ version: 1, video: 'a.mp4', covers: {}, platforms: { tiktok: { covers: [], ...tiktok } }, ...o });
  assert.deepEqual(V({ caption: CAP }, { schedule: at(3, 5) }), { errors: [], warnings: [] });
  assert.deepEqual(validate({ version: 1, video: 'a.mp4', platforms: { youtube: { covers: [], title: 'Quick knot tip', desc: 'Bowline. #shorts', tags: ['knots'] } } }), { errors: [], warnings: [] });
  assert.match(V({ caption: '' }).errors.join(), /caption 为空/);
  assert.match(V({ caption: 'a'.repeat(4001) }).errors.join(), /超过上限 4000/);
  assert.match(V({ caption: Array.from({ length: 51 }, (_, i) => `#t${i}`).join(' ') }).errors.join(), /最多 50 个/);
  assert.match(V({ caption: 'x' }, { schedule: at(3, 7) }).errors.join(), /5 的整数倍/);
  assert.match(V({ caption: 'x' }, { schedule: at(12) }).warnings.join(), /超过 10 天/);
  assert.match(V({ caption: 'x' }, { durationSec: 3700 }).warnings.join(), /60 分钟/);
  assert.match(V({ caption: 'x', disclosure: ['ads'] }).errors.join(), /不认识的内容披露/);
  assert.equal(PLATFORMS.tiktok.name, 'TikTok');
});
