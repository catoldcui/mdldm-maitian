// 给已发布视频补发额外评论：key 生成、去重、目标收集、批量逻辑。
// 通过 hub.mjs 命令（spawnSync）和小型辅助脚本验证行为，不联网，不用真实浏览器。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 临时目录 + 假浏览器环境
function makeEnv(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-retro-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(path.join(root, 'src'), path.join(dir, 'src'), { recursive: true });
  fs.copyFileSync(path.join(root, 'tests/fake-studio.mjs'), path.join(dir, 'src/driver.mjs'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'src/validate.mjs'), 'export const validateProject = async () => ({ ok: true, errors: [], warnings: [], text: "ok" });');
  fs.writeFileSync(path.join(dir, 'src/board.mjs'), 'export const boardSync = async () => null, syncScheduledSales = async () => null;');
  const projects = path.join(dir, 'projects');
  fs.mkdirSync(projects, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    rootPath: projects, timezone: 'America/Los_Angeles',
    batches: [['youtube', 'tiktok', 'instagram']], auto: [], manual: [], web: { port: 0, key: 'k' },
  }));
  const dbPath = path.join(dir, 'hub.db');
  // 初始化 DB 表（hub.mjs 会在启动时建表，测试里手动建）
  const initDb = new DatabaseSync(dbPath);
  initDb.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS episodes (id TEXT PRIMARY KEY, episode INTEGER, name TEXT, dir TEXT, schedule TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS tasks (episode_id TEXT, platform TEXT, state TEXT, detail TEXT, url TEXT, tab_id INTEGER, updated_at TEXT, published_at TEXT, published_title TEXT, PRIMARY KEY (episode_id, platform));
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, episode_id TEXT, platform TEXT, action TEXT, result TEXT);`);
  initDb.close();
  const env = { ...process.env, MAITIAN_CONFIG: path.join(dir, 'config.json'), MAITIAN_DB: dbPath, NODE_NO_WARNINGS: '1', HUB_NO_WEB: '1' };
  const sql = (...args) => { const db = new DatabaseSync(dbPath); try { return db.prepare(args[0]).all(...args.slice(1)); } finally { db.close(); } };
  const hub = (...args) => spawnSync(process.execPath, ['src/hub.mjs', ...args], { cwd: dir, env, encoding: 'utf8' });
  // 运行辅助脚本（放在 dir 下）
  const run = (script) => spawnSync(process.execPath, ['--input-type=module'], { input: script, cwd: dir, env, encoding: 'utf8' });
  // 添加 published task
  const addPub = (epId, platform, url, pubJsonPlatforms) => {
    const d = path.join(projects, epId);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'publish.json'), JSON.stringify({ id: epId, name: `Ep:${epId}`, platforms: pubJsonPlatforms }));
    sql(`INSERT OR IGNORE INTO episodes (id, name, dir, created_at) VALUES (?,?,?,?)`, epId, `Ep:${epId}`, d, new Date().toISOString());
    sql(`INSERT OR REPLACE INTO tasks (episode_id, platform, state, url, updated_at) VALUES (?,?,'published',?,?)`, epId, platform, url, new Date().toISOString());
  };
  return { dir, dbPath, env, sql, hub, run, addPub };
}

// xcKey 公式（不依赖模块，直接验证）
const bodyKey = (body) => createHash('sha256').update(body).digest('hex').slice(0, 8);
const xcKey = (platform, vk, body) => `xc:${bodyKey(body)}:${platform}:${vk}`;

// ---- key 公式 ----
test('xcKey：同参数给同一个 key；不同 body、不同平台给不同 key', () => {
  assert.equal(xcKey('youtube', 'abc', 'Hello'), xcKey('youtube', 'abc', 'Hello'));
  assert.notEqual(xcKey('youtube', 'abc', 'Hello'), xcKey('youtube', 'abc', 'World'));
  assert.notEqual(xcKey('youtube', 'abc', 'Hello'), xcKey('tiktok', 'abc', 'Hello'));
  assert.ok(xcKey('youtube', 'abc', 'x').startsWith('xc:'));
  assert.ok(!xcKey('youtube', 'abc', 'x').startsWith('comment:'));
});

// ---- hub 命令：缺 --text 报错 ----
test('hub retro-comment 缺 --text 报错退出', (t) => {
  const { hub } = makeEnv(t);
  const r = hub('retro-comment');
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /--text 必填/);
});

// ---- hub retro-comment --dry-run：显示目标、不发送 ----
test('hub retro-comment --dry-run 显示目标清单，待发 1 条', (t) => {
  const { hub, addPub } = makeEnv(t);
  addPub('ep1', 'youtube', 'https://youtu.be/abc001', { youtube: { title: 'YT Title' } });
  const r = hub('retro-comment', '--dry-run', '--text', 'Promo text', '--only', 'youtube');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /YouTube/i);
  assert.match(r.stdout, /待发 1 条/);
});

// ---- 全部已发过时告知无需补发 ----
test('hub retro-comment --dry-run 全部已有记录时报无需补发', (t) => {
  const { hub, addPub, sql } = makeEnv(t);
  const body = 'All posted promo';
  addPub('ep1', 'youtube', 'https://youtu.be/alrdy1', { youtube: { title: 'T' } });
  // 写入已发记录
  sql(`INSERT OR REPLACE INTO meta (key, value) VALUES (?,?)`, xcKey('youtube', 'alrdy1', body),
    JSON.stringify({ state: 'posted', detail: 'test', at: new Date().toISOString() }));
  const r = hub('retro-comment', '--dry-run', '--text', body, '--only', 'youtube');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /无需补发/);
});

// ---- maxPerPlatform 限制：演练模式下 15 条进行，5 条待下次 ----
test('hub retro-comment --dry-run --max 15：超出 15 条的标为待处理', (t) => {
  const { hub, addPub } = makeEnv(t);
  for (let i = 0; i < 20; i++) {
    addPub(`ep${i}`, 'tiktok', `https://www.tiktok.com/@u/video/722613236213${String(i).padStart(6, '0')}`,
      { tiktok: { caption: `Caption${i}` } });
  }
  const outFile = path.join(os.tmpdir(), `retro-test-${Date.now()}.md`);
  t.after(() => { try { fs.unlinkSync(outFile); } catch {} });
  const r = hub('retro-comment', '--dry-run', '--text', 'Promo X', '--only', 'tiktok', '--max', '15', '--out', outFile);
  assert.equal(r.status, 0, r.stderr);
  // 结果文件应包含 pending 条目
  const content = fs.readFileSync(outFile, 'utf8');
  assert.match(content, /待处理/);
  // 演练的输出：15 条演练、5 条待下次（头部的"演练模式"不算）
  const dryLines = r.stdout.split('\n').filter(l => l.startsWith('tiktok') && l.includes('演练模式'));
  const pendLines = r.stdout.split('\n').filter(l => l.startsWith('tiktok') && l.includes('等下次运行'));
  assert.equal(dryLines.length, 15, `演练模式应发 15 条，实际 ${dryLines.length} 条`);
  assert.equal(pendLines.length, 5, `超出上限应有 5 条待下次，实际 ${pendLines.length} 条`);
});

// ---- 结果文件写入 ----
test('hub retro-comment --dry-run 生成结果文件', (t) => {
  const { hub, addPub, dbPath } = makeEnv(t);
  addPub('ep1', 'instagram', 'https://www.instagram.com/reel/Rtest1/', { instagram: { caption: 'IG cap' } });
  addPub('ep2', 'instagram', 'https://www.instagram.com/reel/Rtest2/', { instagram: { caption: 'IG cap2' } });
  const outFile = path.join(path.dirname(dbPath), '补评论运行记录.md');
  const r = hub('retro-comment', '--dry-run', '--text', 'Promo result test', '--only', 'instagram');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(outFile), '结果文件应已生成');
  const content = fs.readFileSync(outFile, 'utf8');
  assert.match(content, /补评论结果/);
  assert.match(content, /instagram/);
  assert.match(content, /不需要重启守护进程/);
});

// ---- collectTargets：dedup by videoKey ----
test('collectTargets via script：同 URL 两个 episode 只算一次', (t) => {
  const { run, addPub } = makeEnv(t);
  // 同一 YouTube 视频出现在两个 episode
  addPub('ep1', 'youtube', 'https://youtu.be/duped1', { youtube: { title: 'T1' } });
  addPub('ep2', 'youtube', 'https://youtu.be/duped1', { youtube: { title: 'T2' } });  // 重复 URL
  addPub('ep3', 'youtube', 'https://youtu.be/unique2', { youtube: { title: 'T3' } });
  const r = run(`
import { collectTargets } from './src/retro-comment.mjs';
const t = collectTargets(['youtube']);
console.log(JSON.stringify({ yt: t.youtube.length }));
`);
  assert.equal(r.status, 0, r.stderr);
  const { yt } = JSON.parse(r.stdout.trim());
  assert.equal(yt, 2, 'dedup 后 2 条（不是 3 条）');
});

// ---- hasText via comments ----
test('hasText：text-only 评论查重', (t) => {
  const { run } = makeEnv(t);
  const r = run(`
import { hasText } from './src/comments.mjs';
const mine = [{ text: 'Hello world', links: [] }, { text: 'Other comment', links: [] }];
console.log(JSON.stringify({
  found: hasText(mine, 'Hello world'),
  notFound: hasText(mine, 'Missing comment'),
  flat: hasText(mine, '  Hello  world  '),
}));
`);
  assert.equal(r.status, 0, r.stderr);
  const { found, notFound, flat } = JSON.parse(r.stdout.trim());
  assert.ok(found, 'hasText 应找到匹配的评论');
  assert.ok(!notFound, 'hasText 不应找到不存在的评论');
  assert.ok(flat, 'hasText 应忽略空白差异');
});

test('hasText：读出来的整行带用户名和时间也认得', (t) => {
  const { run } = makeEnv(t);
  const r = run(`
import { hasText } from './src/comments.mjs';
console.log(hasText([{ text: 'some_user Free codes! 2h Reply', links: [] }], 'Free codes!'));
`);
  assert.equal(r.stdout.trim(), 'true', r.stderr);
});

// 假的发送函数，看批量逻辑试了几条
function batch(t, state, opts) {
  const { run, addPub } = makeEnv(t);
  for (let i = 0; i < 4; i++) addPub(`ep${i}`, 'tiktok', `https://www.tiktok.com/@u/video/71000${i}`, { tiktok: { caption: 'c' } });
  const r = run(`
import { retroCommentAll } from './src/retro-comment.mjs';
let n = 0;
const res = await retroCommentAll(['tiktok'], 'x', { delayMs: [0, 0], blocked: () => false, ...${JSON.stringify(opts)}, post: async () => (n++, { state: '${state}', detail: '' }) });
console.log(JSON.stringify({ n, pending: res.filter(x => x.state === 'pending').length }));
`);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim());
}
test('点了发送没确认上：这个平台本次只试这一条', (t) => assert.deepEqual(batch(t, 'clicked', {}), { n: 1, pending: 3 }));
test('没点就停下：这个平台本次只试这一条', (t) => assert.deepEqual(batch(t, 'stopped', {}), { n: 1, pending: 3 }));
test('上限按试过的条数算', (t) => assert.deepEqual(batch(t, 'posted', { maxPerPlatform: 2 }), { n: 2, pending: 2 }));
