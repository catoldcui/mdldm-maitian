// X 和 Instagram 的定时按浏览器时区换算；浏览器在北京时区时和原来一样。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), LA = 'America/Los_Angeles', BJ = 'Asia/Shanghai', ISO = '2026-12-25T18:00:00-08:00';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-xig-')); test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
fs.cpSync(path.join(root, 'src'), path.join(dir, 'src'), { recursive: true }); fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
fs.writeFileSync(path.join(dir, 'src/driver.mjs'), 'export const evaluate = (t, e) => globalThis.EVAL(e), withTab = async () => null, sleep = async () => {}, click = async () => {};');
process.env.MAITIAN_CONFIG = path.join(dir, 'config.json'); fs.writeFileSync(process.env.MAITIAN_CONFIG, JSON.stringify({ rootPath: dir, timezone: LA }));
const checks = await import(pathToFileURL(path.join(dir, 'src/checks.mjs')).href);

test('X 提交前核对：同一时间点在两个时区的浏览器里都认，按北京时间填进太平洋时区的页面会拦下', async () => {
  const run = (zone, shown) => { globalThis.EVAL = async (e) => e.includes('resolvedOptions') ? zone : e.includes('Will send on') ? shown : e.includes('box:') ? { box: true, dlg: true, ok: true } : e.includes('b.value') ? 'hi' : 'Save'; return checks.xSubmit(1, 'hi', ISO); };
  assert.match((await run(LA, 'Will send on Fri, Dec 25, 2026 at 6:00 PM')).reason, /按钮是「Save」/, '定时这一关过了');
  assert.match((await run(BJ, 'Will send on Sat, Dec 26, 2026 at 10:00 AM')).reason, /按钮是「Save」/);
  assert.match((await run(LA, 'Will send on Sat, Dec 26, 2026 at 10:00 AM')).reason, /X 定时不对/);
});

test('Instagram 提交前核对：同上', async () => {
  const run = (zone, shown) => { globalThis.EVAL = async (e) => e.includes('resolvedOptions') ? zone : e.includes('aria-label=Hours') ? shown : e.includes('.innerText') && e.includes('contenteditable') ? 'cap' : e.startsWith('!!(') ? false : true; return checks.igSubmit(1, 'cap', ISO); };
  assert.match((await run(LA, '2026-12-25 18:0')).reason, /找不到「预设发布时间」/, '定时这一关过了');
  assert.match((await run(BJ, '2026-12-26 10:0')).reason, /找不到「预设发布时间」/);
  assert.match((await run(LA, '2026-12-26 10:0')).reason, /Instagram 定时不对/);
});

test('X 填写：五个下拉框按浏览器时区', async () => {
  let ctx; const real = globalThis.setTimeout, now = Date.now; let skew = 0;
  globalThis.setTimeout = (fn, ms = 0) => { skew += ms; return real(fn, 0); }; Date.now = () => now() + skew;
  globalThis.chrome = { runtime: {}, debugger: { onDetach: { addListener() {} }, async attach() {}, async detach() {}, async sendCommand(_t, m, p) { if (m !== 'Runtime.evaluate') return {}; const v = vm.runInContext(p.expression, ctx); return p.returnByValue ? { result: { value: v } } : { result: { objectId: 'x' } }; } } };
  const { default: x } = await import('../engine/lib/platforms/x.js');
  for (const [zone, want] of [[LA, '12,25,2026,18,0'], [BJ, '12,26,2026,10,0']]) {
    class Select { get value() { return this.v || ''; } set value(v) { this.v = String(v); } dispatchEvent() {} }
    const selects = Array.from({ length: 5 }, () => new Select()), fail = [];
    const node = { click() {}, focus() {}, childElementCount: 0, textContent: 'Will send on …' };
    ctx = vm.createContext({ HTMLSelectElement: Select, Event: class {}, getSelection: () => ({ selectAllChildren() {}, collapseToEnd() {} }), Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: zone }) }) }, document: { querySelector: () => node, querySelectorAll: (s) => s.includes('select') ? selects : [node] } });
    await x.fill({ tabId: 1, p: { text: 'hi' }, video: '/v.mp4', timezone: LA, schedule: {}, scheduleAt: Date.parse(ISO), log() {}, note() {}, fail: (m) => fail.push(m) });
    assert.deepEqual(fail, []); assert.equal(selects.map(s => s.value).join(), want);
  }
  globalThis.setTimeout = real; Date.now = now;
});
