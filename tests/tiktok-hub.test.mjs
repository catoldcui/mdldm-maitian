// 中控里的 TikTok 和 YouTube：写进 manual 只填写不提交（自动点发布见 auto-publish.test.mjs）、查重没读到就停、定时核对按时间点比。浏览器全是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CAP = 'Tie a bowline in 20 seconds #knots';
const item = (o) => ({ caption: CAP, url: 'https://www.tiktok.com/@someone/video/7100', label: 'Dec 20, 9:15 AM', alarm: false, privacy: 'Everyone', views: '1', likes: '1', comments: '0', ...o });

function fixture(t, { manual = ['youtube'], platforms, schedule } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-tt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(path.join(root, 'src'), path.join(dir, 'src'), { recursive: true });
  const W = (f, s) => fs.writeFileSync(path.join(dir, f), s);
  W('package.json', '{"type":"module"}');
  W('config.json', JSON.stringify({ rootPath: dir, timezone: 'America/Los_Angeles', batches: [['youtube', 'tiktok']], auto: [], manual, web: { port: 0, key: 'k' } }));
  W('src/validate.mjs', 'export const validateProject = async () => ({ ok: true, errors: [], warnings: [], text: "ok" });');
  W('src/board.mjs', 'export const boardSync = async () => null, syncScheduledSales = async () => null;');
  W('src/driver.mjs', `import fs from 'node:fs';
    const E = (k, d) => JSON.parse(process.env[k] || d), call = (n, a) => fs.appendFileSync(${JSON.stringify(path.join(dir, 'calls'))}, n + ' ' + a + '\\n');
    export const mode = 'direct', ensure = async () => {}, close = async () => {}, busy = async () => false, sleep = async () => {}, click = async () => {}, adoptTabs = async () => [], openForLogin = async (u) => call('open', u.join(' '));
    export const withTab = async (url, fn) => { call('withTab', url); return fn(1); };
    export const evaluate = async () => E('TEST_LIST', 'null');
    export const screenshot = async () => Buffer.alloc(0);
    export const checkLogin = async (ids) => Object.fromEntries(ids.map(i => [i, { ok: true }]));
    export const links = async () => E('TEST_LINKS', '{}');
    export const runBatch = async (pj, ids, onState) => { call('runBatch', ids.join()); const s = ids.map(id => ({ id, status: '待你发布', logs: [], tabId: 1 })); s.forEach(onState); return s; };`);
  W('src/checks.mjs', `import fs from 'node:fs'; const no = async () => null, submit = (n) => async () => { fs.appendFileSync(${JSON.stringify(path.join(dir, 'calls'))}, 'SUBMIT ' + n + '\\n'); return { ok: false, reason: 'no' }; };
    export const xExisting = no, igExisting = no, threadsExisting = no, zszCourses = async () => [], douyinTopics = async () => [], ytRows = async () => JSON.parse(process.env.TEST_YT || '[]'), xSubmit = submit('x'), ytSubmit = submit('youtube'), igSubmit = submit('ig'), threadsSubmit = submit('threads');`);
  const ep = path.join(dir, 'ep'); fs.mkdirSync(ep);
  fs.writeFileSync(path.join(ep, 'publish.json'), JSON.stringify({ id: 'ep', name: 'Test', ...(schedule ? { schedule } : {}), platforms: platforms || { tiktok: { covers: [], caption: CAP } } }));
  const env = { ...process.env, MAITIAN_CONFIG: path.join(dir, 'config.json'), MAITIAN_DB: path.join(dir, 'hub.db'), NODE_NO_WARNINGS: '1', HUB_NO_WEB: '1' };
  const q = (sql) => { const db = new DatabaseSync(env.MAITIAN_DB); try { return db.prepare(sql).all(); } finally { db.close(); } };
  return { ep, metric: () => JSON.stringify(q('SELECT views, likes, comments FROM metrics')[0]), run: (args, extra = {}) => { const r = spawnSync(process.execPath, ['src/hub.mjs', ...args], { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr + r.stdout); return r.stdout; },
    calls: () => { try { return fs.readFileSync(path.join(dir, 'calls'), 'utf8'); } catch { return ''; } },
    task: (id) => q('SELECT platform, state, detail, url, published_at FROM tasks').find(x => x.platform === id), warned: () => q("SELECT key FROM meta WHERE key LIKE 'timewarn:%'").length };
}
const list = (...rows) => JSON.stringify({ rows, zone: 'America/Los_Angeles' });

test('TikTok 写进 manual：填完停在「待你点发布」，不碰任何提交代码', (t) => {
  const f = fixture(t, { manual: ['tiktok'] });
  f.run(['run', f.ep], { TEST_LIST: list() });
  assert.equal(f.task('tiktok').state, 'awaiting_user'); assert.match(f.calls(), /runBatch tiktok/); assert.doesNotMatch(f.calls(), /SUBMIT/);
});

test('YouTube 写进 manual：填完停下，不自动提交', (t) => {
  const f = fixture(t, { platforms: { youtube: { title: 'Quick knot tip' } } });
  f.run(['run', f.ep]);
  assert.equal(f.task('youtube').state, 'awaiting_user'); assert.doesNotMatch(f.calls(), /SUBMIT/);
});

test('TikTok 查重：列表没读到就停住，不上传', (t) => {
  const f = fixture(t); f.run(['run', f.ep], { TEST_LIST: 'null' });
  assert.equal(f.task('tiktok').state, 'awaiting_user'); assert.match(f.task('tiktok').detail, /查重失败，没有上传.*作品列表没读到/); assert.doesNotMatch(f.calls(), /runBatch/);
});

for (const [name, rows, state] of [['已定时一条', [item({ alarm: true })], 'scheduled'], ['已发布一条', [item({ label: 'Dec 20, 2025, 9:15 AM' })], 'published'], ['审核中', [item({ label: 'Under review' })], 'awaiting_user'], ['同文案两条', [item({ alarm: true }), item({ label: 'Dec 20, 2025, 9:15 AM' })], 'awaiting_user']])
  test(`TikTok 查重：${name}，不再上传`, (t) => {
    const f = fixture(t); f.run(['run', f.ep], { TEST_LIST: list(...rows) });
    assert.equal(f.task('tiktok').state, state); assert.doesNotMatch(f.calls(), /runBatch/);
  });

for (const [row, state] of [['已安排 Dec 25, 2026 Scheduled https://youtu.be/a', 'scheduled'], ['公开 Dec 20, 2026 Published https://youtu.be/a', 'published'], ['不公开 Dec 20, 2026 https://youtu.be/a', 'awaiting_user'], ['私享 https://youtu.be/a', 'awaiting_user'], ['草稿 https://youtu.be/a', 'awaiting_user'], ['状态未知 https://youtu.be/a', 'awaiting_user']])
  test(`YouTube 查重：${row.split(' ')[0]}，不再上传`, (t) => {
    const f = fixture(t, { platforms: { youtube: { title: 'Quick knot tip' } } }); f.run(['run', f.ep], { TEST_YT: JSON.stringify([row]) });
    assert.equal(f.task('youtube').state, state); assert.doesNotMatch(f.calls(), /runBatch/);
  });

test('取链接时的定时核对：同一时间点不报警，差 16 小时报警；没写时区的计划按 config.timezone', (t) => {
  const link = (time) => JSON.stringify({ tiktok: { status: '定时', url: 'https://www.tiktok.com/@someone/video/7100', time } });
  const f = fixture(t, { schedule: '2026-12-25 18:00' }); f.run(['run', f.ep], { TEST_LIST: list() });
  f.run(['sync', 'ep'], { TEST_LINKS: link('2026-12-26T02:00:00.000Z') });
  assert.equal(f.task('tiktok').state, 'scheduled'); assert.equal(f.warned(), 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.ep, 'publish.json'), 'utf8')).schedule, '2026-12-25T18:00:00-08:00');
  f.run(['sync', 'ep'], { TEST_LINKS: link('2026-12-25T10:00:00.000Z') });
  assert.equal(f.warned(), 1);
});

test('国内平台回传的时间没有时区，仍当北京时间核对', (t) => {
  const f = fixture(t, { schedule: '2026-12-26T10:00:00+08:00', platforms: { bilibili: { title: 'b' }, tiktok: { caption: CAP } } }); f.run(['run', f.ep, '--only', 'tiktok'], { TEST_LIST: list() });
  f.run(['sync', 'ep', '--only', 'bilibili'], { TEST_LINKS: JSON.stringify({ bilibili: { status: '定时', url: '', time: '2026-12-26 10:00' } }) });
  assert.equal(f.warned(), 0);
  f.run(['sync', 'ep', '--only', 'bilibili'], { TEST_LINKS: JSON.stringify({ bilibili: { status: '定时', url: '', time: '2026-12-26 18:00' } }) });
  assert.equal(f.warned(), 1);
});

test('登录：--only youtube,tiktok 只打开这两家，不打开商店页', (t) => {
  const f = fixture(t); f.run(['login', '--only', 'youtube,tiktok']);
  assert.equal(f.calls().trim(), 'open https://studio.youtube.com/ https://www.tiktok.com/tiktokstudio/upload');
});

test('TikTok 播放数据：按视频 ID 认，标题改过也对得上', (t) => {
  const f = fixture(t); f.run(['run', f.ep], { TEST_LIST: list(item({ label: 'Dec 20, 2025, 9:15 AM' })) });
  const out = f.run(['metrics', 'ep'], { TEST_LIST: list(item({ caption: 'other', url: 'https://www.tiktok.com/@someone/video/9', views: '7' }), item({ caption: 'renamed', views: '5.3K', likes: '1,204', comments: '12' })) });
  assert.match(out + f.metric(), /"views":5300,"likes":1204,"comments":12/);
});

test('TikTok 粉丝：英文、中文界面', (t) => {
  const f = fixture(t);
  for (const [s, n] of [['Followers\n1,234', 1234], ['粉丝\n1.2万', 12000]]) assert.match(f.run(['followers', '--only', 'tiktok'], { TEST_LIST: JSON.stringify(s) }), new RegExp(`\\b${n}\\b`), s);
});

test('飞书卡片：TikTok 和 YouTube 的状态都排成带颜色的状态行', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-card-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'config.json'), '{}');
  const js = `import { toCard } from ${JSON.stringify(path.join(root, 'src/feishu.mjs'))}; console.log(JSON.stringify(toCard('✅ Test\\nYouTube：待你点发布\\nTikTok：待你点发布（核对后点发布）')));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', js], { env: { ...process.env, MAITIAN_CONFIG: path.join(dir, 'config.json'), MAITIAN_TUNNEL: path.join(dir, 'none') }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  for (const p of ['YouTube', 'TikTok']) assert.match(r.stdout, new RegExp(`\\*\\*${p}\\*\\*　<font color='orange'>待你点发布`), p);
});
