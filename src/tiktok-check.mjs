// TikTok 发布前查重：TikTok Studio 作品列表里同文案的作品。列表没读到返回 null，不当成没有重复。
import * as drv from './driver.mjs';
import { ttList, ttSame } from './tiktok-studio.mjs';

export const ttRows = (caption) => drv.withTab('https://www.tiktok.com/tiktokstudio/content', async (id) => ttSame(await ttList((e) => drv.evaluate(id, e), drv.sleep), caption), { wait: 5000 });
