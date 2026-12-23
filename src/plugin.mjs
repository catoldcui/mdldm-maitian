// 各平台填写引擎在哪：
//   默认用本仓库自带的 engine/（来源见 engine/SOURCE.md），不用装插件。
//   config.plugin = 'store' 时用专用 Chrome 里从应用商店装的麦田发布助手；没装就退回自带的，不报错。
//   config.plugin = 'local' 时用 config.pluginDir（插件开发者自己调试用）。
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { config } from './feishu.mjs';
import { PROFILE } from './chrome-shim.mjs';

export const STORE_ID = 'eaaipbilkhibicihiollecmbpneikpnj';
export const STORE_URL = `https://chromewebstore.google.com/detail/${STORE_ID}`;
export const ENGINE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'engine');

const ver = (s) => s.split(/[._]/).map(Number);
const newer = (a, b) => { const x = ver(a), y = ver(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
const usable = (d) => d && fs.existsSync(path.join(d, 'lib', 'publish.js'));

// 专用 Chrome 资料目录里商店版的最新版本目录（形如 Extensions/<id>/0.4.0_0）
export function storeDir() {
  const base = path.join(PROFILE, 'Default', 'Extensions', STORE_ID);
  let dirs = []; try { dirs = fs.readdirSync(base).filter(n => /^\d+(\.\d+)*_\d+$/.test(n)); } catch { return null; }
  const best = dirs.sort(newer).reverse().map(n => path.join(base, n)).find(usable);
  return best || null;
}

// 插件目录看 manifest.json，自带引擎看 package.json
function versionOf(dir) {
  for (const f of ['manifest.json', 'package.json']) try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).version; } catch {}
  return null;
}

// 返回 { source: 'bundled' | 'store' | 'local' | null, dir, version }
export function pluginInfo() {
  const as = (source, dir) => ({ source, dir, version: versionOf(dir) });
  const local = config.pluginDir && usable(config.pluginDir) ? config.pluginDir : null;
  if (config.plugin === 'local') return local ? as('local', local) : { source: null };
  if (config.plugin === 'store') {
    const store = storeDir();
    if (store) return as('store', store);
  }
  // 老配置：没写 bundled、但指了可用的本地插件目录，接着用本地的
  if (local && config.plugin !== 'bundled') return as('local', local);
  return as('bundled', ENGINE_DIR);
}

// 给人看的一句：「填写引擎 0.5.1（自带）」
export function engineLabel(p = pluginInfo()) {
  return `填写引擎 ${p.version || ''}（${{ bundled: '自带', store: '商店版插件', local: '本地插件' }[p.source] || '没找到'}）`;
}

export function pluginDir() {
  const p = pluginInfo();
  if (!p.dir) throw new Error("config.json 里 plugin 是 local，但 pluginDir 目录里没有 lib/publish.js；改对路径，或把 plugin 改成 bundled 用自带的引擎");
  return p.dir;
}
