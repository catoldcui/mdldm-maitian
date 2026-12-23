// config.timezone：IANA 时区名，默认用本机时区。发布素材里没写时区的定时、YouTube 和 TikTok 页面读不到时区时都用它。
// 每次现读 config，网页里改了不用重启。
import { config } from './feishu.mjs';
import { localZone, validZone } from './when.mjs';

export function timezone() {
  const z = config.timezone || localZone();
  if (!validZone(z)) throw new Error(`config.json 里的 timezone「${z}」不是有效的时区名，要写成 America/Los_Angeles 这样`);
  return z;
}
