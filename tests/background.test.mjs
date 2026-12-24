// 默认全程后台、--foreground 才到前台。假的调试端口和假的启动进程，不会碰真的 Chrome
import test from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(os.tmpdir(), 'maitian-background-test-'));
writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ chromePort: 22444, chromeProfile: path.join(dir, 'profile') }));
process.env.MAITIAN_CONFIG = path.join(dir, 'config.json');

let running = true, closing = null;
const launched = [], cdp = [];
const fakeSpawn = (cmd, argv) => { launched.push([cmd, argv]); running = true; return Object.assign(new EventEmitter(), { unref() {} }); };
const fakeExec = (cmd, argv) => { launched.push([cmd, argv]); return Buffer.from('123\n'); };
const real = { spawn: cp.spawn, execFileSync: cp.execFileSync, fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, argv: process.argv };
cp.spawn = fakeSpawn; cp.execFileSync = fakeExec; syncBuiltinESMExports();

globalThis.fetch = async () => {
  if (!running) throw new Error('专用 Chrome 没开');
  return { ok: true, json: async () => ({ webSocketDebuggerUrl: 'ws://127.0.0.1:22444/devtools/browser/test' }) };
};
globalThis.WebSocket = class {
  next = 0; urls = new Map(); readyState = 1;
  constructor() { queueMicrotask(() => this.onopen()); }
  send(raw) {
    const { id, method, params, sessionId } = JSON.parse(raw);
    cdp.push({ method, params, sessionId });
    let result = {};
    if (method === 'Target.createTarget') { result = { targetId: `t${++this.next}` }; this.urls.set(result.targetId, params.url); }
    if (method === 'Target.attachToTarget') result = { sessionId: params.targetId };
    if (method === 'Page.navigate') this.urls.set(sessionId, params.url);
    if (method === 'Target.getTargetInfo') result = { targetInfo: { url: this.urls.get(params.targetId) } };
    if (method === 'Target.getTargets') result = { targetInfos: [...this.urls].map(([targetId, url]) => ({ targetId, url, type: 'page' })) };
    // 正在关的页：还列在里面、也挂得上，但命令没有回音，随后只来一条「断开」
    if (sessionId && sessionId === closing) { setTimeout(() => this.onmessage({ data: JSON.stringify({ method: 'Target.detachedFromTarget', params: { sessionId } }) }), 20); return; }
    // 登录预检里认扫码框的那句要答「不是」，其余的就绪判断都答「是」
    if (method === 'Runtime.evaluate') result = { result: { value: !params.expression.includes('扫码登录') } };
    queueMicrotask(() => this.onmessage({ data: JSON.stringify({ id, result }) }));
  }
  close() {}
};

const shim = await import('../src/chrome-shim.mjs');
globalThis.chrome = shim.chrome;
const pub = await import('../engine/lib/publish.js');

test.after(() => {
  shim.closeConnection();
  cp.spawn = real.spawn; cp.execFileSync = real.execFileSync; syncBuiltinESMExports();
  globalThis.fetch = real.fetch; globalThis.WebSocket = real.WebSocket; process.argv = real.argv;
  delete globalThis.chrome;
  rmSync(dir, { recursive: true, force: true });
});

const command = (...words) => { process.argv = ['node', 'hub.mjs', ...words]; cdp.length = 0; launched.length = 0; };
const calls = (method) => cdp.filter(c => c.method === method);
const PAGE = 'https://example.com/upload';

test('开关只认 hub run / submit 上的 --foreground', () => {
  for (const [words, want] of [
    [['run', 'dir'], false], [['submit', 'id', 'x'], false], [['run', 'dir', '--foreground'], true],
    [['submit', 'id', 'x', '--foreground'], true], [['comment', 'id', '--foreground'], false], [['daemon'], false],
  ]) { command(...words); assert.equal(shim.inForeground(), want, words.join(' ')); }
});

test('默认：开在后台，跳转之前先开模拟焦点，不切标签页', async () => {
  for (const words of [['run', 'dir'], ['submit', 'id', 'youtube'], ['comment', 'id']]) {
    command(...words);
    const tab = await shim.chrome.tabs.create({ url: PAGE, active: false });
    await shim.chrome.tabs.update(tab.id, { active: true });
    assert.deepEqual(calls('Target.createTarget').map(c => c.params), [{ url: 'about:blank', background: true }]);
    const order = cdp.map(c => c.method);
    assert.ok(order.indexOf('Emulation.setFocusEmulationEnabled') >= 0 && order.indexOf('Emulation.setFocusEmulationEnabled') < order.indexOf('Page.navigate'));
    assert.deepEqual(calls('Page.navigate').map(c => c.params.url), [PAGE]);
    assert.equal(calls('Target.activateTarget').length, 0);
    assert.equal((await shim.chrome.tabs.get(tab.id)).url, PAGE);
  }
});

test('--foreground：和原来一样，直接开到前台、切标签页', async () => {
  command('run', 'dir', '--foreground');
  const tab = await shim.chrome.tabs.create({ url: PAGE, active: false });
  await shim.chrome.tabs.update(tab.id, { active: true });
  assert.deepEqual(calls('Target.createTarget').map(c => c.params), [{ url: PAGE, background: false }]);
  assert.equal(calls('Page.navigate').length, 0);
  assert.equal(calls('Target.activateTarget').length, 1);
});

test('认领页面时碰上正在关的页：发给它的命令马上报错，别的页照常读', async () => {
  command('submit', 'id', 'instagram');
  const url = 'https://example.com/closing', read = (tabId) => shim.chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', { expression: '1' });
  await shim.chrome.tabs.create({ url, active: false }); await shim.chrome.tabs.create({ url, active: false });
  const [stay, leave] = await shim.adoptTargets(/example\.com\/closing/);
  closing = calls('Page.navigate').at(-1).sessionId;
  let timer; const late = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('还在干等')), 2000); });
  try {
    await assert.rejects(Promise.race([read(leave), late]), /页面已经关了/);
    assert.equal((await read(stay)).result.value, true);
  } finally { clearTimeout(timer); closing = null; }
});

test('启动专用 Chrome：macOS 默认用 open -g 不带到前台，登录和 --foreground 照旧', async () => {
  const bin = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args = ['--user-data-dir=/x', '--remote-debugging-port=1'];
  assert.deepEqual(shim.launchCommand(args, { platform: 'darwin', bin }), ['open', ['-g', '-n', '-a', '/Applications/Google Chrome.app', '--args', ...args]]);
  assert.deepEqual(shim.launchCommand(args, { platform: 'darwin', bin, front: true }), [bin, args]);
  assert.deepEqual(shim.launchCommand(args, { platform: 'win32', bin: 'chrome.exe' }), ['chrome.exe', args]);

  // 假的启动函数没换上的话到这里就停，绝不真去启动
  const { spawn } = await import('node:child_process');
  assert.equal(spawn, fakeSpawn);
  for (const [words, options, quiet] of [[['run', 'dir'], {}, true], [['run', 'dir', '--foreground'], {}, false], [['login'], { foreground: true }, false]]) {
    command(...words);
    running = false;
    await shim.launchChrome(options);
    const [cmd, argv] = launched[0];
    assert.equal(cmd === 'open', quiet && process.platform === 'darwin');
    assert.ok(argv.includes('--remote-debugging-port=22444') && argv.includes('--disable-backgrounding-occluded-windows'));
    // 只有登录用 osascript 把窗口置前
    assert.equal(launched.some(([c]) => c === 'osascript'), !!options.foreground);
  }
});

test('hub run 走一遍引擎：默认开页全在后台、没有切页；后台做不成照常报错并提示 --foreground', async () => {
  let tries = 0;
  const adapter = { url: PAGE, ready: 'true', fill: async () => {}, uploadDone: 'true', afterUpload: async () => { tries++; throw new Error('封面编辑器没有打开'); } };
  const saved = { xhs: pub.ADAPTERS.xhs, tiktok: pub.ADAPTERS.tiktok };
  Object.assign(pub.ADAPTERS, { xhs: { ...adapter, name: '小红书' }, tiktok: { ...adapter, name: 'TikTok' } });
  try {
    for (const flag of [[], ['--foreground']]) {
      command('run', 'dir', ...flag);
      tries = 0;
      const project = { dir: 'ep', data: { id: 'ep', video: 'v.mp4', platforms: { xhs: {}, tiktok: {} } } };
      const states = await pub.run(project, { rootPath: dir, platforms: ['xhs', 'tiktok'], foreground: shim.inForeground(), onChange() {}, shouldStop: () => false });
      const front = flag.length > 0;
      assert.deepEqual(calls('Target.createTarget').map(c => c.params.background), [!front, !front]);
      assert.equal(calls('Target.activateTarget').length, front ? 2 : 0);
      assert.equal(launched.length, 0);
      assert.equal(tries, 4);   // 两家各试一次、再重试一次
      const errors = (id) => states[id].logs.filter(l => l.kind === 'err').map(l => l.msg);
      assert.deepEqual(errors('xhs'), [front ? '封面编辑器没有打开' : '封面编辑器没有打开（可以加 --foreground 重跑）']);
      assert.deepEqual(errors('tiktok'), ['封面编辑器没有打开']);
      assert.equal(states.xhs.status, '异常');
    }
  } finally { Object.assign(pub.ADAPTERS, saved); }
});
