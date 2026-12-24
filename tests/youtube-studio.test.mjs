// YouTube Studio：中英文界面的列表、状态和定时。页面表达式在假 DOM 里真的执行一遍，不联网、不开浏览器。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-yt-'));
process.env.MAITIAN_CONFIG = path.join(dir, 'config.json');
process.env.MAITIAN_DB = path.join(dir, 'hub.db');
fs.writeFileSync(process.env.MAITIAN_CONFIG, JSON.stringify({ name: '测试', rootPath: dir, timezone: 'America/Los_Angeles', batches: [], auto: [], manual: ['youtube'] }));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const { ytState, ytList, ytSame, ytCheckSchedule, YT_DONE, YT_LIST, YT_SCHEDULE, YT_TABS, YT_SCHEDULE_BTN, YT_PUBLISH_BTN } = await import('../src/youtube-studio.mjs');

const LA = 'America/Los_Angeles', BJ = 'Asia/Shanghai', noSleep = async () => {};
const row = (id, title, vis, date, extra = {}) => ({ id, title, vis, date, ...extra });

// 一个只实现了用到的那几个选择器的假 Studio。tabs：{ upload: 行数组 | 'loading' | 'redirect', short: … }
// more：{ short: [第二页, 第三页…] }，翻页按钮点一下换一页；stuck 时点了也不换
function studio(tabs, { channel = 'UC_TEST', more = {}, stuck = false } = {}) {
  const el = (text, extra = {}) => ({ innerText: text, getClientRects: () => [1], ...extra });
  const state = { tab: '', page: 0, visits: [], window: {} };
  const location = { get pathname() { return state.tab ? `/channel/${channel}/videos/${state.tab}` : `/channel/${channel}`; }, get href() { return `https://studio.youtube.com${this.pathname}`; },
    set href(u) { const t = u.split('/videos/')[1]; state.visits.push(t); state.tab = tabs[t] === 'redirect' ? 'upload' : t; state.page = 0; for (const k of Object.keys(ctx.window)) delete ctx.window[k]; } };
  const document = { querySelectorAll(sel) {
    const pages = [tabs[state.tab], ...(more[state.tab] || [])], cur = pages[state.page];
    if (!state.tab || cur === 'loading') return [];
    if (sel === '.no-content') return cur.length ? [] : [el('No content available')];
    if (sel === '#navigate-after') { const last = state.page >= pages.length - 1; return [el('', { hasAttribute: (k) => last && k === 'disabled', getAttribute: () => null, click: () => { if (!stuck) state.page++; } })]; }
    if (sel === 'ytcp-video-row') return cur.map(r => ({ querySelector(s) {
      if (s === '#video-title') return el(r.title);
      if (s === 'a[href*="/video/"]') return r.id ? { href: `https://studio.youtube.com/video/${r.id}/edit` } : null;
      const k = s.replace('.tablecell-', ''), v = { visibility: r.vis, date: r.date, views: r.views, comments: r.comments }[k];
      return v === undefined ? null : el(v);
    } }));
    throw new Error(`假 DOM 不认识 ${sel}`);
  } };
  const ctx = vm.createContext({ document, location, window: {} });
  return { state, run: async (expr) => JSON.parse(JSON.stringify(vm.runInContext(expr, ctx) ?? null)) };
}

test('状态词：中英文', () => {
  for (const [want, ...pairs] of [
    ['已安排', ['已安排时间', '2026年12月25日 已安排'], ['已排定时间', ''], ['Scheduled', 'Dec 25, 2026 Scheduled'], ['Private', 'Dec 25, 2026 Scheduled'], ['首播', ''], ['Premiere', '']],
    ['公开', ['公开', '2026年12月25日 已发布'], ['Public', 'Dec 25, 2026 Published']],
    ['不公开', ['不公开列出', ''], ['不公开', ''], ['Unlisted', 'Dec 25, 2026 Uploaded']],
    ['私享', ['私享', ''], ['Private', 'Dec 25, 2026 Uploaded']],
    ['草稿', ['草稿', ''], ['Draft', 'Dec 25, 2026 Uploaded']],
    ['待处理', ['待处理', ''], ['Processing', '']],
    ['状态未知', ['', ''], ['Members only', 'Dec 25, 2026 Published'], ['Öffentlich', '']],
  ]) for (const [vis, date] of pairs) assert.equal(ytState({ vis, date }), want, `${vis} / ${date}`);
});

test('Shorts 在单独的标签页：两个标签页都读', async () => {
  const s = studio({ upload: [], short: [row('abc_123-XYZ', 'My  Short', 'Public', 'Dec 20, 2026\nPublished', { views: '1,234', comments: '5' })] });
  const rows = await ytList(s.run, noSleep);
  assert.deepEqual(s.state.visits, YT_TABS);
  assert.deepEqual(rows, [{ title: 'My Short', id: 'abc_123-XYZ', vis: 'Public', date: 'Dec 20, 2026 Published', views: '1,234', comments: '5', likes: '' }]);
});

test('一页放不下：翻到最后一页；翻不过去返回 null', async () => {
  const v = (n) => row(`id${n}`, `T${n}`, 'Scheduled', 'Dec 25, 2026\nScheduled'), tabs = { upload: [v(0)], short: [v(1), v(2)] }, more = { short: [[v(3)], [v(4)]] };
  assert.deepEqual((await ytList(studio(tabs, { more }).run, noSleep)).map(r => r.id), ['id0', 'id1', 'id2', 'id3', 'id4']);
  assert.equal(await ytList(studio(tabs, { more, stuck: true }).run, noSleep, { tries: 3 }), null);
});

test('传完没有：处理慢时页面写的是小写 processing，也算传完', () => {
  const done = (innerText) => vm.runInContext(YT_DONE, vm.createContext({ document: { querySelector: (s) => (s === 'ytcp-video-upload-progress' ? { offsetParent: {}, innerText } : null) } }));
  for (const t of ['Video processing is taking longer than expected. Please wait.', 'Processing up to HD ... 3 minutes left', 'Checks complete. No issues found.', '上传完毕']) assert.equal(done(t), true, t);
  for (const t of ['Uploading 40% ... processing will begin shortly', 'Uploading 40%', '正在上传 40%', '']) assert.equal(done(t), false, t);
});

test('任何一个标签页没读到都返回 null，不当成没有重复', async () => {
  assert.equal(await ytList(studio({ upload: [], short: 'loading' }).run, noSleep, { tries: 3 }), null);
  assert.equal(await ytList(studio({ upload: 'loading', short: [] }).run, noSleep, { tries: 3 }), null);
  assert.equal(await ytList(async () => '', noSleep, { tries: 2 }), null, '没登录，没有频道地址');
  assert.deepEqual(await ytList(studio({ upload: [], short: [] }).run, noSleep), [], '两页都明确写着没有内容，才是空');
});

test('频道没有 Shorts 标签页（被带回 Videos）时不重复计数', async () => {
  const s = studio({ upload: [row('a1', 'T', '公开', '2026年12月1日\n已发布')], short: 'redirect' });
  assert.equal((await ytList(s.run, noSleep)).length, 1);
});

test('还留在旧页面时不读旧页面的行', () => {
  const s = studio({ upload: [row('a1', 'T', 'Public', '')] });
  s.state.tab = 'upload';
  const ctx = vm.createContext({ window: { __mtOld: 1 }, document: { querySelectorAll() { throw new Error('不该读'); } }, location: {} });
  assert.equal(vm.runInContext(YT_LIST, ctx), null);
});

test('同名匹配：标题要完全一致，标题里的 Draft / Public 不影响状态，两条同名都返回', () => {
  const rows = [row('1', 'Day 1', 'Scheduled', 'Dec 25, 2026'), row('2', 'Day 10', 'Public', ''), row('3', 'Day 1', 'Draft', ''), row('4', 'Draft your Public plan', 'Private', '')];
  assert.deepEqual(ytSame(rows, 'Day 1').map(r => [r.id, r.state, r.url]), [['1', '已安排', 'https://youtu.be/1'], ['3', '草稿', 'https://youtu.be/3']]);
  assert.deepEqual(ytSame(rows, 'Draft your Public plan').map(r => r.state), ['私享']);
  assert.deepEqual(ytSame(rows, 'Day'), []);
});

test('定时面板：从页面读出日期、时间、时区标签', () => {
  const leaf = (t) => ({ textContent: t, childElementCount: 0 });
  const ctx = vm.createContext({ Intl, document: {
    querySelector: (s) => s === '#datepicker-trigger' ? { innerText: 'Dec 25, 2026\n' } : { value: '6:00 PM' },
    querySelectorAll: () => [leaf('Schedule'), leaf(' GMT-0800 ')] } });
  const s = vm.runInContext(YT_SCHEDULE, ctx);
  assert.equal(s.date, 'Dec 25, 2026'); assert.equal(s.clock, '6:00 PM'); assert.equal(s.label, 'GMT-0800'); assert.ok(s.pageZone);
});

test('定时核对：中英文 × 两个时区；差 16 小时、没设都报错', () => {
  const at = Date.parse('2026-12-26T02:00:00Z'), now = Date.parse('2026-12-23T08:00:00Z');
  const S = (date, clock, label, pageZone) => ytCheckSchedule({ date, clock, label, pageZone }, at, LA, now);
  assert.ok(S('Dec 25, 2026', '6:00 PM', 'GMT-0800', LA).ok);
  assert.ok(S('2026年12月25日', '18:00', '', LA).ok);
  assert.ok(S('2026年12月26日', '10:00', 'GMT+0800', BJ).ok);
  assert.ok(S('Dec 26, 2026', '10:00 AM', '', BJ).ok);
  assert.match(S('Dec 26, 2026', '10:00 AM', 'GMT-0800', LA).msg, /差 16 小时/);
  assert.match(S('Dec 25, 2026', '6:00 PM', 'GMT+0800', BJ).msg, /差 16 小时/);
  assert.equal(S('', '', '', LA).ok, false);
  assert.match(S('Dec 25, 2026', '6:00 PM', 'GMT+0300', LA).msg, /对不上/);
});

test('提交按钮：保存 / Save 不算', () => {
  for (const t of ['预定', '安排时间', 'Schedule', 'SCHEDULE']) assert.ok(YT_SCHEDULE_BTN.test(t) && !YT_PUBLISH_BTN.test(t), t);
  for (const t of ['发布', 'Publish']) assert.ok(YT_PUBLISH_BTN.test(t) && !YT_SCHEDULE_BTN.test(t), t);
  for (const t of ['保存', 'Save', '', 'Next']) assert.ok(!YT_PUBLISH_BTN.test(t) && !YT_SCHEDULE_BTN.test(t), t);
});
