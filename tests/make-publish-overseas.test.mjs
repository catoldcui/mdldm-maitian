// 发布素材 → publish.json：英文文案、竖版短片没有封面、TikTok 一节、定时按 config.timezone。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CAPTION = "Tie a bowline in 20 seconds\n\nIt won't slip & it won't jam.\n#knots #howto";
const pad = (n) => String(n).padStart(2, '0');
const soon = new Date(Date.now() + 3 * 86400e3), day = `${soon.getUTCFullYear()}-${pad(soon.getUTCMonth() + 1)}-${pad(soon.getUTCDate())}`;
const md = ({ time = `${day} 18:00`, extra = '' } = {}) => `# Bowline in 20 seconds\n\n> 序号：1\n${time ? `> 定时发布：${time}\n` : ''}\n## 七、YouTube\n**标题：**\nTie a bowline in 20 seconds\n**简介：**\nOne knot, one minute.\n\n#shorts\n**标签：**\nknots, how to\n\n---\n\n## 十二、TikTok\n> 说明行会去掉\n${extra}${CAPTION}\n`;

function run(t, text, { timezone = 'America/Los_Angeles', args = [], old = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-mk-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ep = path.join(dir, 'ep'); fs.mkdirSync(ep);
  if (old) fs.writeFileSync(path.join(ep, 'publish.json'), JSON.stringify(old));
  fs.writeFileSync(path.join(ep, '成片.mp4'), Buffer.from([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70]));
  fs.writeFileSync(path.join(dir, 'm.md'), text); fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ rootPath: dir, timezone }));
  const r = spawnSync(process.execPath, [path.join(root, 'src/make-publish.mjs'), path.join(dir, 'm.md'), ep, ...args], { encoding: 'utf8', env: { ...process.env, MAITIAN_CONFIG: path.join(dir, 'config.json'), MAITIAN_DB: path.join(dir, 'hub.db') } });
  const f = path.join(ep, 'publish.json');
  return { status: r.status, out: r.stdout + r.stderr, pj: fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null };
}

test('英文文案、没有封面：YouTube 和 TikTok 都通过校验', (t) => {
  const r = run(t, md());
  assert.equal(r.status, 0, r.out); assert.match(r.out, /封面：无/); assert.doesNotMatch(r.out, /⚠️|❌/);
  assert.deepEqual(r.pj.platforms.tiktok, { covers: [], caption: CAPTION });
  assert.deepEqual(r.pj.platforms.youtube, { covers: [], title: 'Tie a bowline in 20 seconds', desc: 'One knot, one minute.\n\n#shorts', tags: ['knots', 'how to'] });
});

test('重新生成：之前写的 publish 和 skip 都留着，没写的不添', (t) => {
  const { pj } = run(t, md(), { old: { publish: false, platforms: { tiktok: { publish: true }, youtube: { skip: '已经发过' } } } });
  assert.equal(pj.publish, false); assert.equal(pj.platforms.tiktok.publish, true); assert.equal(pj.platforms.youtube.skip, '已经发过'); assert.ok(!('publish' in pj.platforms.youtube));
});

test('定时：没写时区按 config.timezone，写了的不动', (t) => {
  const la = run(t, md()).pj.schedule;
  assert.match(la, new RegExp(`^${day}T18:00:00-0[78]:00$`));
  assert.equal(run(t, md(), { timezone: 'Asia/Shanghai' }).pj.schedule, `${day}T18:00:00+08:00`);
  assert.equal(run(t, md({ time: `${day}T18:00:00+08:00` })).pj.schedule, `${day}T18:00:00+08:00`);
  assert.equal(run(t, md({ time: '' })).pj.schedule, undefined);
  assert.equal(run(t, md({ time: '' }), { args: ['--schedule', `${day} 18:00`] }).pj.schedule, la);
});

test('定时落在夏令时跳过的那一小时、时区名写错、分钟不是 5 的倍数：说清楚并退出', (t) => {
  const skip = run(t, md({ time: '2027-03-14 02:30' })); assert.equal(skip.status, 1); assert.match(skip.out, /不存在/); assert.equal(skip.pj, null);
  const zone = run(t, md(), { timezone: 'PST8' + 'X' }); assert.equal(zone.status, 1); assert.match(zone.out, /timezone「PST8X」/);
  const odd = run(t, md({ time: `${day} 18:03` })); assert.equal(odd.status, 1); assert.match(odd.out, /5 的整数倍/);
});

test('评论链接：头部管整期，写在 YouTube / TikTok 节里只管那一家，不混进文案；写给国内平台报错', (t) => {
  const L = 'https://example.com/guide', head = (s) => md().replace('> 序号：1\n', `> 序号：1\n${s}`);
  assert.ok(!('comment' in run(t, md()).pj));
  assert.deepEqual(run(t, head(`> 评论链接：${L}\n`)).pj.comment, { link: L });
  assert.deepEqual(run(t, head(`> 评论链接：${L}\n> 评论文字：Full guide:\n`)).pj.comment, { link: L, text: 'Full guide:' });
  const one = run(t, md({ extra: `**评论链接：** ${L}\n**评论文字：** Hi\n` })); assert.equal(one.status, 0, one.out);
  assert.deepEqual(one.pj.platforms.tiktok, { covers: [], caption: CAPTION, comment: { link: L, text: 'Hi' } }); assert.ok(!('comment' in one.pj) && !('comment' in one.pj.platforms.youtube));
  const yt = run(t, md().replace('**标签：**\nknots, how to\n', `**标签：**\nknots, how to\n**评论链接：** ${L}\n`)).pj.platforms.youtube; assert.deepEqual(yt.comment, { link: L }); assert.deepEqual(yt.tags, ['knots', 'how to']);
  assert.ok(!('comment' in run(t, md({ extra: '**评论链接：**\n' })).pj.platforms.tiktok), '留空等于没写');
  assert.match(run(t, head('> 评论链接：example.com\n')).out, /整期：评论链接/);
  const cn = run(t, `${md()}\n\n## 四、小红书\n**标题：**\n绳结\n**正文：**\n一分钟学会\n**评论链接：** ${L}\n`); assert.match(cn.out, /小红书：不能写评论链接/); assert.equal(cn.pj.platforms.xhs.body, '一分钟学会');
  assert.match(run(t, `${md()}\n\n## 八、X\nA knot.\n**评论链接：** ${L}\n`).out, /X：不能写评论链接/);
});

test('重新生成：评论以素材为准，素材里没写就去掉旧的并说出来', (t) => {
  const old = { publish: false, comment: { link: 'https://example.com/old', text: 'Old' }, platforms: { youtube: { comment: { link: 'https://example.com/yt' } }, tiktok: { publish: false, comment: { link: 'https://example.com/tt' } } } };
  const head = md().replace('> 序号：1\n', '> 序号：1\n> 评论链接：https://example.com/new\n');
  const none = run(t, md(), { old }); assert.equal(none.status, 0, none.out);
  for (const o of [none.pj, none.pj.platforms.youtube, none.pj.platforms.tiktok]) assert.ok(!('comment' in o));
  assert.match(none.out, /整期：素材里没写评论，去掉了 publish\.json 里原来的 .*example\.com\/old.*想保留就写回素材/); assert.match(none.out, /youtube：素材里没写评论，去掉了.*example\.com\/yt/); assert.match(none.out, /tiktok：素材里没写评论，去掉了.*example\.com\/tt/);
  assert.equal(none.pj.publish, false); assert.equal(none.pj.platforms.tiktok.publish, false);   // 先不发布照样留着
  const top = run(t, head, { old }); assert.deepEqual(top.pj.comment, { link: 'https://example.com/new' }); assert.ok(!('comment' in top.pj.platforms.youtube)); assert.doesNotMatch(top.out, /整期：素材里没写评论/); assert.match(top.out, /youtube：素材里没写评论/);
  const own = run(t, md({ extra: '**评论链接：** https://example.com/own\n' }), { old }); assert.deepEqual(own.pj.platforms.tiktok.comment, { link: 'https://example.com/own' }); assert.ok(!('comment' in own.pj)); assert.doesNotMatch(own.out, /tiktok：素材里没写评论/);
  assert.doesNotMatch(run(t, md(), { old: { platforms: { youtube: {} } } }).out, /素材里没写评论/, '本来就没有的不提');
});

test('内容披露：写了才有，看不懂会提醒', (t) => {
  assert.deepEqual(run(t, md({ extra: '**内容披露：** 自己的品牌\n' })).pj.platforms.tiktok, { covers: [], caption: CAPTION, disclosure: ['your_brand'] });
  assert.deepEqual(run(t, md({ extra: '**内容披露：** 付费合作\n' })).pj.platforms.tiktok.disclosure, ['branded_content']);
  const no = run(t, md({ extra: '**内容披露：** 无\n' })); assert.equal(no.pj.platforms.tiktok.disclosure, undefined); assert.doesNotMatch(no.out, /看不懂/);
  assert.match(run(t, md({ extra: '**内容披露：** 随便\n' })).out, /看不懂/);
});
