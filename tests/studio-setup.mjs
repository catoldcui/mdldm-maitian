// auto-publish 和 comments 两个测试共用：在临时目录里搭一份中控，浏览器换成 fake-studio.mjs。不联网。
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const AT = '2026-12-29T18:00:00-08:00', TEXT = 'Tie a bowline in 20 seconds';
const ytRow = (vis, date) => ({ title: TEXT, id: 'abc', vis, date, views: '', comments: '', likes: '' });
export const ttRow = (o) => ({ caption: TEXT, url: 'https://www.tiktok.com/@someone/video/7100', label: 'Dec 20, 2025, 9:15 AM', alarm: false, privacy: 'Everyone', views: '', likes: '', comments: '', ...o });

// 每家每种界面：按钮的字、定时面板的字、点完之后列表里的样子
export const SITES = {
  'YouTube 英文': { id: 'youtube', later: 'Schedule', now: 'Publish', date: 'Dec 29, 2026', clock: '6:00 PM', label: '(GMT-0800)', drafts: [ytRow('Draft', '')], timed: [ytRow('Scheduled', 'Dec 29, 2026 Scheduled')], live: [ytRow('Public', 'Dec 23, 2026 Published')], url: 'https://youtu.be/abc' },
  'YouTube 中文': { id: 'youtube', later: '预定', now: '发布', date: '2026年12月29日', clock: '18:00', label: '(GMT-0800)', drafts: [ytRow('草稿', '')], timed: [ytRow('已安排', '2026年12月29日 已排定')], live: [ytRow('公开', '2026年12月23日 发布日期')], url: 'https://youtu.be/abc' },
  'TikTok 英文': { id: 'tiktok', later: 'Schedule', now: 'Post', date: 'Dec 29, 2026', clock: '6:00 PM', label: '(GMT-8) Los Angeles', drafts: [], timed: [ttRow({ alarm: true, label: 'Dec 29, 2026, 6:00 PM' })], live: [ttRow()], url: ttRow().url },
  'TikTok 中文': { id: 'tiktok', later: '预约发布', now: '发布', date: '2026年12月29日', clock: '18:00', label: '(GMT-8) Los Angeles', drafts: [], timed: [ttRow({ alarm: true, label: '2026年12月29日 18:00' })], live: [ttRow()], url: ttRow().url },
};
// 单独放：上面几家的测试都带定时，Instagram 这里只测立即发（定时的核对在 x-instagram-timezone.test.mjs）
export const IG = { id: 'instagram', now: 'Share', drafts: [], live: [{ code: 'Rabc', caption: TEXT }], url: 'https://www.instagram.com/reel/Rabc/' };
export const EN = ['YouTube 英文', 'TikTok 英文'];

export function setup(t, site, { timed = true, manual = [], plan = {}, platform = {}, form = {}, extra = {}, platforms } = {}) {
  const S = site === 'Instagram' ? IG : SITES[site], dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-auto-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const W = (f, s) => fs.writeFileSync(path.join(dir, f), typeof s === 'string' ? s : JSON.stringify(s));
  fs.cpSync(path.join(root, 'src'), path.join(dir, 'src'), { recursive: true }); fs.copyFileSync(path.join(root, 'tests/fake-studio.mjs'), path.join(dir, 'src/driver.mjs'));
  W('package.json', '{"type":"module"}'); W('src/validate.mjs', 'export const validateProject = async () => ({ ok: true, errors: [], warnings: [], text: "ok" });'); W('src/board.mjs', 'export const boardSync = async () => null, syncScheduledSales = async () => null;');
  W('config.json', { rootPath: dir, timezone: 'America/Los_Angeles', batches: [['youtube', 'tiktok']], auto: [], manual, web: { port: 0, key: 'k' } });
  // 填好的样子和点完之后的列表，默认都是对的；每个测试只改自己要改的那一处
  W('state.json', { calls: [], clicks: [], pages: {}, list: [], listAfterFill: S.drafts, listAfterClick: timed ? S.timed : S.live,
    form: { text: TEXT, done: true, modals: [], buttons: [{ text: timed ? S.later : S.now }], ...(timed ? { date: S.date, clock: S.clock, label: S.label } : {}), ...form }, ...extra });
  const project = { id: 'ep', name: 'Test', ...(timed ? { schedule: AT } : {}), ...plan, platforms: platforms || { [S.id]: { title: TEXT, caption: TEXT, ...platform } } };
  fs.mkdirSync(path.join(dir, 'ep')); W('ep/publish.json', project);
  const env = { ...process.env, MAITIAN_CONFIG: path.join(dir, 'config.json'), MAITIAN_DB: path.join(dir, 'hub.db'), FAKE_STATE: path.join(dir, 'state.json'), NODE_NO_WARNINGS: '1', HUB_NO_WEB: '1' };
  const sql = (q, ...a) => { const db = new DatabaseSync(env.MAITIAN_DB); try { return db.prepare(q).all(...a); } finally { db.close(); } };
  return { id: S.id, dir, env, sql, state: () => JSON.parse(fs.readFileSync(env.FAKE_STATE, 'utf8')), patch: (o) => W('state.json', { ...JSON.parse(fs.readFileSync(env.FAKE_STATE, 'utf8')), ...o }),
    project: (o) => W('ep/publish.json', { ...project, ...o }),
    hub: (...args) => { const r = spawnSync(process.execPath, ['src/hub.mjs', ...args], { cwd: dir, env, encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; },
    run: (...args) => { const r = spawnSync(process.execPath, ['src/hub.mjs', 'run', 'ep', ...args], { cwd: dir, env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr + r.stdout); return r.stdout; },
    task: (id = S.id) => sql('SELECT state, detail, url FROM tasks WHERE platform = ?', id)[0] };
}
