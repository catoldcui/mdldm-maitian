// YouTube、TikTok 填完由代码点发布：走完整的 hub run / hub submit，只有浏览器是假的（fake-studio.mjs）。不联网。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { validate } from '../engine/lib/bundle.js';
import { ytDraft, ytSettled, ytTimed } from '../src/youtube-studio.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AT = '2026-12-29T18:00:00-08:00', TEXT = 'Tie a bowline in 20 seconds';
const ytRow = (vis, date) => ({ title: TEXT, id: 'abc', vis, date, views: '', comments: '', likes: '' });
const ttRow = (o) => ({ caption: TEXT, url: 'https://www.tiktok.com/@someone/video/7100', label: 'Dec 20, 2025, 9:15 AM', alarm: false, privacy: 'Everyone', views: '', likes: '', comments: '', ...o });

// 每家每种界面：按钮的字、定时面板的字、点完之后列表里的样子
const SITES = {
  'YouTube 英文': { id: 'youtube', later: 'Schedule', now: 'Publish', date: 'Dec 29, 2026', clock: '6:00 PM', label: '(GMT-0800)', drafts: [ytRow('Draft', '')], timed: [ytRow('Scheduled', 'Dec 29, 2026 Scheduled')], live: [ytRow('Public', 'Dec 23, 2026 Published')], url: 'https://youtu.be/abc' },
  'YouTube 中文': { id: 'youtube', later: '预定', now: '发布', date: '2026年12月29日', clock: '18:00', label: '(GMT-0800)', drafts: [ytRow('草稿', '')], timed: [ytRow('已安排', '2026年12月29日 已排定')], live: [ytRow('公开', '2026年12月23日 发布日期')], url: 'https://youtu.be/abc' },
  'TikTok 英文': { id: 'tiktok', later: 'Schedule', now: 'Post', date: 'Dec 29, 2026', clock: '6:00 PM', label: '(GMT-8) Los Angeles', drafts: [], timed: [ttRow({ alarm: true, label: 'Dec 29, 2026, 6:00 PM' })], live: [ttRow()], url: ttRow().url },
  'TikTok 中文': { id: 'tiktok', later: '预约发布', now: '发布', date: '2026年12月29日', clock: '18:00', label: '(GMT-8) Los Angeles', drafts: [], timed: [ttRow({ alarm: true, label: '2026年12月29日 18:00' })], live: [ttRow()], url: ttRow().url },
};
const EN = ['YouTube 英文', 'TikTok 英文'];

function setup(t, site, { timed = true, manual = [], plan = {}, platform = {}, form = {}, extra = {}, platforms } = {}) {
  const S = SITES[site], dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-auto-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const W = (f, s) => fs.writeFileSync(path.join(dir, f), typeof s === 'string' ? s : JSON.stringify(s));
  fs.cpSync(path.join(root, 'src'), path.join(dir, 'src'), { recursive: true }); fs.copyFileSync(path.join(root, 'tests/fake-studio.mjs'), path.join(dir, 'src/driver.mjs'));
  W('package.json', '{"type":"module"}'); W('src/validate.mjs', 'export const validateProject = async () => ({ ok: true, errors: [], warnings: [], text: "ok" });'); W('src/board.mjs', 'export const boardSync = async () => null, syncScheduledSales = async () => null;');
  W('config.json', { rootPath: dir, timezone: 'America/Los_Angeles', batches: [['youtube', 'tiktok']], auto: [], manual, web: { port: 0, key: 'k' } });
  // 填好的样子和点完之后的列表，默认都是对的；每个测试只改自己要改的那一处
  W('state.json', { calls: [], clicks: [], pages: {}, list: [], listAfterFill: S.drafts, listAfterClick: timed ? S.timed : S.live,
    form: { text: TEXT, done: true, modals: [], buttons: [{ text: timed ? S.later : S.now }], ...(timed ? { date: S.date, clock: S.clock, label: S.label } : {}), ...form }, ...extra });
  fs.mkdirSync(path.join(dir, 'ep')); W('ep/publish.json', { id: 'ep', name: 'Test', ...(timed ? { schedule: AT } : {}), ...plan, platforms: platforms || { [S.id]: { title: TEXT, caption: TEXT, ...platform } } });
  const env = { ...process.env, MAITIAN_CONFIG: path.join(dir, 'config.json'), MAITIAN_DB: path.join(dir, 'hub.db'), FAKE_STATE: path.join(dir, 'state.json'), NODE_NO_WARNINGS: '1', HUB_NO_WEB: '1' };
  const sql = (q, ...a) => { const db = new DatabaseSync(env.MAITIAN_DB); try { return db.prepare(q).all(...a); } finally { db.close(); } };
  return { id: S.id, dir, env, sql, state: () => JSON.parse(fs.readFileSync(env.FAKE_STATE, 'utf8')), patch: (o) => W('state.json', { ...JSON.parse(fs.readFileSync(env.FAKE_STATE, 'utf8')), ...o }),
    hub: (...args) => { const r = spawnSync(process.execPath, ['src/hub.mjs', ...args], { cwd: dir, env, encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; },
    run: (...args) => { const r = spawnSync(process.execPath, ['src/hub.mjs', 'run', 'ep', ...args], { cwd: dir, env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr + r.stdout); return r.stdout; },
    task: (id = S.id) => sql('SELECT state, detail, url FROM tasks WHERE platform = ?', id)[0] };
}
const uploads = (f) => f.state().calls.filter(c => c.startsWith('upload')).length;

for (const [site, S] of Object.entries(SITES)) for (const timed of [true, false]) test(`${site}：没说不发布，填完点一次「${timed ? S.later : S.now}」`, (t) => {
  const f = setup(t, site, { timed }); f.run();
  assert.deepEqual(f.state().clicks, [timed ? S.later : S.now], f.task().detail);
  assert.equal(f.task().state, timed ? 'scheduled' : 'published'); assert.equal(f.task().url, S.url);
  f.run(); assert.equal(uploads(f), 1); assert.equal(f.state().clicks.length, 1, '重跑不会重发');
});

for (const site of EN) for (const [name, o, args] of [
  ['整期 publish:false', { plan: { publish: false } }, []], ['单个平台 publish:false', { platform: { publish: false } }, []],
  ['--no-publish', {}, ['--no-publish']], ['写在 config.manual 里', { manual: [SITES[site].id] }, []], ['publish 写成了字符串', { platform: { publish: 'false' } }, []],
]) test(`${site} · ${name}：填好停下，一次不点；之后 hub submit 能提交`, (t) => {
  const f = setup(t, site, o); f.run(...args);
  assert.equal(uploads(f), 1); assert.deepEqual(f.state().clicks, []); assert.equal(f.task().state, 'awaiting_user');
  assert.equal(f.task().detail.startsWith('说了先不发布'), !o.manual);
  f.run(...args); assert.equal(uploads(f), 1); assert.deepEqual(f.state().clicks, []);
  const r = f.hub('submit', 'ep', f.id); assert.equal(r.code, 0, r.out);
  assert.deepEqual(f.state().clicks, [SITES[site].later]); assert.equal(f.task().state, 'scheduled');
});

for (const site of EN) {
  const S = SITES[site], yt = S.id === 'youtube';
  for (const [name, o, why] of [
    ['没传完', { form: { done: false } }, /没传完/],
    [yt ? '标题对不上' : '文案对不上', { form: { text: 'final_export_v3' } }, /不一致/],
    ['定时差一天', { form: { date: 'Dec 30, 2026' } }, /定时没设对/], ['定时差 12 小时', { form: { clock: '6:00 AM' } }, /定时没设对/],
    ['查重有同一条', { extra: { listAfterFill: [...S.drafts, ...S.live] } }, /已有/], ['查重读不到列表', { extra: { listAfterFill: null } }, /没读到/],
    ['两个提交按钮', { form: { buttons: [{ text: S.later }, { text: S.later }] } }, /按钮有 2 个/], ['没有提交按钮', { form: { buttons: [] } }, /按钮有 0 个/],
    ['按钮点不了', { form: { buttons: [{ text: S.later, off: true }] } }, /点不了/],
    ['有定时，按钮却是立即发布', { form: { buttons: [{ text: S.now }] } }, new RegExp(`「${S.now}」`)],
    ['没有定时，按钮却是定时', { timed: false, form: { buttons: [{ text: S.later }] } }, new RegExp(`「${S.later}」`)],
    ['按钮是保存', { form: { buttons: [{ text: 'Save' }] } }, /「Save」/],
    ['开着弹窗', { form: { modals: ['Are you sure?'] } }, /开着弹窗「Are you sure\?」/], ['上传页没了', { form: { gone: true } }, yt ? /对话框已经关了/ : /上传页不见了/],
    ...(yt ? [] : [['没有定时，页面上却开着定时', { timed: false, form: { date: S.date, clock: S.clock, label: S.label } }, /没有写定时/]]),
  ]) test(`${site} · ${name}：不点，停下写明`, (t) => {
    const f = setup(t, site, o); f.run();
    assert.deepEqual(f.state().clicks, []); assert.equal(f.task().state, 'awaiting_user'); assert.match(f.task().detail, why); assert.match(f.task().detail, /没点/);
  });

  test(`${site} · 填写时有错误：hub run 和 hub submit 都不点`, (t) => {
    const f = setup(t, site, { extra: { fillError: '标签没有填' } }); f.run();
    assert.equal(f.task().state, 'failed'); const r = f.hub('submit', 'ep', f.id);
    assert.equal(r.code, 1); assert.match(r.out, /填写时有错误「标签没有填」/); assert.deepEqual(f.state().clicks, []);
  });

  for (const [name, extra, why] of [
    ['列表里读不到', { listAfterClick: S.drafts }, /没确认上/], ['列表打不开', { listAfterClick: null }, /列表没读到/],
    ['弹出没见过的框', { listAfterClick: S.drafts, modalAfterClick: 'Continue to post?' }, /弹出「Continue to post\?」，没有点它/],
    ['定时却直接发出去了', { listAfterClick: S.live }, /没确认上/], ['点的时候页面断开', { listAfterClick: S.drafts, clickThrows: true }, /页面断开/],
  ]) test(`${site} · 点完${name}：停下，重跑、--force、hub submit 都不点第二次`, (t) => {
    const f = setup(t, site, { extra }); f.run();
    assert.deepEqual(f.state().clicks, [S.later]); assert.equal(f.task().state, 'awaiting_user'); assert.match(f.task().detail, why);
    f.patch({ clickThrows: false, list: [], listAfterFill: S.drafts }); f.run(); f.run('--force'); f.hub('submit', 'ep', f.id);
    assert.equal(uploads(f), 1); assert.deepEqual(f.state().clicks, [S.later]); assert.match(f.task().detail, /之前点过一次发布.*hub mark ep/);
    // 人看过、确认没发出去，标回计划中才重新来
    f.hub('mark', 'ep', f.id, 'planned'); f.patch({ listAfterClick: S.timed, modalAfterClick: '' }); f.run();
    assert.equal(uploads(f), 2); assert.equal(f.state().clicks.length, 2); assert.equal(f.task().state, 'scheduled');
  });
}

test('TikTok 点完显示审核中：算发出去了，记成已定时等它更新；定时时间对不上就停下', (t) => {
  let f = setup(t, 'TikTok 英文', { timed: false, extra: { listAfterClick: [ttRow({ label: 'Under review' })] } }); f.run();
  assert.equal(f.task().state, 'scheduled'); assert.match(f.task().detail, /审核中/);
  f = setup(t, 'TikTok 英文', { extra: { listAfterClick: [ttRow({ alarm: true, label: 'Dec 30, 2026, 6:00 PM' })] } }); f.run();
  assert.equal(f.task().state, 'awaiting_user'); assert.match(f.task().detail, /没确认上/); assert.equal(f.state().clicks.length, 1);
});

for (const site of EN) test(`${site} · 要立即发，点完列表里却是定时：停下，不当成发好了`, (t) => {
  const f = setup(t, site, { timed: false, extra: { listAfterClick: SITES[site].timed } }); f.run();
  assert.deepEqual(f.state().clicks, [SITES[site].now]); assert.equal(f.task().state, 'awaiting_user'); assert.match(f.task().detail, /没确认上/);
});

for (const site of EN) test(`${site} · 点完当时没确认上，后来列表里有了：状态和链接都记进数据库，重跑不再发`, (t) => {
  const S = SITES[site], f = setup(t, site, { extra: { listAfterClick: S.drafts, links: { [S.id]: { status: '定时', url: S.url } } } }); f.run();
  assert.equal(f.task().state, 'awaiting_user'); f.hub('sync', 'ep');
  assert.equal(f.task().state, 'scheduled'); assert.equal(f.task().url, S.url);
  f.patch({ links: { [S.id]: { status: '已发布', url: S.url } } }); f.hub('sync', 'ep');
  assert.equal(f.task().state, 'published'); assert.equal(f.task().url, S.url);
  assert.equal(f.sql('SELECT value FROM meta WHERE key = ?', `clicked:ep:${S.id}`)[0].value, '');
  f.run(); assert.equal(uploads(f), 1); assert.equal(f.state().clicks.length, 1);
});

test('整期写了 publish:false，单个平台写 true 也不发；别的平台写 publish:false 不影响这一家', (t) => {
  let f = setup(t, 'TikTok 英文', { plan: { publish: false }, platform: { publish: true } }); f.run();
  assert.equal(f.task().state, 'awaiting_user'); assert.deepEqual(f.state().clicks, []);
  f = setup(t, 'TikTok 英文', { platforms: { tiktok: { caption: TEXT }, instagram: { caption: TEXT, publish: false } } }); f.run('--only', 'tiktok');
  assert.equal(f.task().state, 'scheduled'); assert.deepEqual(f.state().clicks, ['Schedule']);
});

test('X 长文模式写了 publish:false 就不开始；没有提交函数的平台没写进 manual 也不点', (t) => {
  const f = setup(t, 'TikTok 英文', { platforms: { x: { text: TEXT, publish: false, mode: 'article+quote' }, bilibili: { title: TEXT } } }); f.run();
  assert.equal(f.task('x').state, 'awaiting_user'); assert.match(f.task('x').detail, /说了先不发布.*没有开始/);
  assert.equal(f.task('bilibili').state, 'awaiting_user'); assert.deepEqual(f.state().clicks, []); assert.deepEqual(f.state().calls.filter(c => c.startsWith('upload')), ['upload bilibili']);
});

test('守护进程：说了先不发布、你自己去点了的，几分钟内会查到', async (t) => {
  const f = setup(t, 'TikTok 英文', { plan: { publish: false } }); f.run(); f.patch({ links: { tiktok: { status: '定时', url: ttRow().url } } });
  f.sql('INSERT INTO meta (key, value) VALUES (?, ?)', 'remind:ep', String(Date.now()));   // 关掉每 20 分钟那条提醒，只看 watchAwaiting
  const p = spawn(process.execPath, ['src/hub.mjs', 'daemon'], { cwd: f.dir, env: { ...f.env, FAKE_SLOW: '1' }, stdio: 'ignore' }); t.after(() => p.kill('SIGKILL'));
  for (let i = 0; i < 400 && f.task().state !== 'scheduled'; i++) await new Promise(r => setTimeout(r, 25));
  assert.equal(f.task().state, 'scheduled'); assert.deepEqual(f.state().clicks, []);
});

test('publish 只能写 true 或 false', () => {
  const V = (o, p) => validate({ version: 1, video: 'a.mp4', ...o, platforms: { tiktok: { covers: [], caption: 'x', ...p } } }).errors.join();
  assert.equal(V({ publish: false }, { publish: true }), '');
  assert.match(V({ publish: 'no' }), /整期：publish 只能写 true 或 false/); assert.match(V({}, { publish: 'false' }), /TikTok：publish/);
});

test('YouTube 列表行只看开头的状态词', () => {
  assert.ok(ytDraft('草稿') && ytDraft('待处理 https://youtu.be/a') && !ytDraft('私享 2026年12月20日 上传日期 https://youtu.be/a'));
  assert.ok(ytSettled(['公开 x']) && ytSettled(['已安排 x']) && !ytSettled(['不公开 x']) && !ytSettled(['公开 x', '草稿']) && !ytSettled(null));
  assert.ok(ytTimed('已安排 x') && !ytTimed('公开 已定时'));
});
