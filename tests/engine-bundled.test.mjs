// 默认用仓库自带的 engine/：没装商店插件时不报错，引擎没有的平台仍按「跳过并说明」处理。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-engine-'));
process.env.MAITIAN_CONFIG = path.join(dir, 'config.json');
process.env.MAITIAN_DB = path.join(dir, 'hub.db');
fs.writeFileSync(process.env.MAITIAN_CONFIG, JSON.stringify({ name: '测试', rootPath: dir, chromeProfile: path.join(dir, 'chrome-profile'), batches: [], auto: [], manual: [] }));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const { config } = await import('../src/feishu.mjs');
const { pluginInfo, pluginDir, engineLabel, STORE_ID } = await import('../src/plugin.mjs');
const set = (o) => { delete config.plugin; delete config.pluginDir; Object.assign(config, o); };

const fakeStore = () => {
  const d = path.join(dir, 'chrome-profile', 'Default', 'Extensions', STORE_ID, '9.9.9_0');
  fs.mkdirSync(path.join(d, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(d, 'lib', 'publish.js'), '');
  fs.writeFileSync(path.join(d, 'manifest.json'), '{"version":"9.9.9"}');
  return d;
};

test('没写 plugin、写 bundled、写 store 但没装：都用自带引擎，不报错', () => {
  for (const o of [{}, { plugin: 'bundled' }, { plugin: 'store' }]) {
    set(o);
    assert.equal(pluginDir(), path.join(root, 'engine'), JSON.stringify(o));
    assert.equal(pluginInfo().source, 'bundled');
    assert.match(engineLabel(), /^填写引擎 \d+\.\d+\.\d+（自带）$/);
  }
});

test('装了商店插件：只有 plugin 设成 store 才用它', () => {
  const d = fakeStore();
  set({});
  assert.equal(pluginInfo().source, 'bundled');
  set({ plugin: 'store' });
  assert.deepEqual(pluginInfo(), { source: 'store', dir: d, version: '9.9.9' });
  fs.rmSync(path.join(dir, 'chrome-profile'), { recursive: true, force: true });
});

test('plugin=local 但目录不对：明确报错，不悄悄换成别的引擎', () => {
  set({ plugin: 'local', pluginDir: path.join(dir, 'nope') });
  assert.throws(() => pluginDir(), /pluginDir/);
  set({});
});

test('自带引擎：七个平台在，threads / 快手 / 知乎没有适配器', async () => {
  globalThis.chrome = { runtime: {}, tabs: { onRemoved: { addListener() {} } }, debugger: { onDetach: { addListener() {} }, onEvent: { addListener() {} } } };
  const pub = await import(pathToFileURL(path.join(root, 'engine', 'lib', 'publish.js')).href);
  for (const id of ['bilibili', 'xhs', 'douyin', 'channels', 'youtube', 'x', 'instagram']) assert.ok(pub.ADAPTERS[id], id);
  for (const id of ['threads', 'kuaishou', 'zhihu', 'wechat']) assert.equal(pub.ADAPTERS[id], undefined, id);
});

test('自带引擎里没有往别的网站发数据的代码', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const files = walk(path.join(root, 'engine', 'lib'));
  assert.ok(files.length >= 13);
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(s, /mdldm\.club|sendBeacon|XMLHttpRequest|new WebSocket/, f);
    for (const m of s.matchAll(/fetch\(\s*([^,)]+)/g)) assert.match(m[1], /^'\/x\/web\/archives|^u$/, `${f}: ${m[0]}`);
  }
});
