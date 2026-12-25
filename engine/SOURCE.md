# engine/ 的来源

各平台的填写引擎，从「麦田发布助手」浏览器插件拷进来，中控直接读这一份，不需要再装插件。

- 来源仓库：https://github.com/CzzzzzzJ/mdldm-maitian-publisher
- 版本：0.5.1
- 提交：d98f9ec42b963d51501438d355121aec8663a513
- 许可：Apache-2.0，原文见同目录 `LICENSE`（本仓库其余部分是 MIT）

## 拷了什么

`lib/publish.js`、`lib/bundle.js`、`lib/cdp.js`、`lib/platforms/*.js`，以及 `LICENSE`。

没拷侧边栏、background、AI 写文案（`aicopy.js`）、开发桥（`devbridge.js`）、X 长文（`engine.js`、`md.js`、`vault.js`）。
拷进来的文件里只有两处网络请求，都是在平台自己的页面里读平台自己的数据（B站稿件列表、Instagram 的页面脚本），不往别处发数据。

## 改了什么

第一个提交（22f13a7）是原样拷贝，逐字节一致。之后改了：

- `lib/platforms/youtube.js`：中文和英文 Studio 都认；定时按页面显示的时区换算并核对；取链接同时看 Videos 和 Shorts；没有说明、没有封面也能填。
- `lib/platforms/tiktok.js`：新增；遇到通行密钥的推广弹窗自己点取消（`../src/tiktok-passkey.mjs`）。
- `lib/platforms/x.js`、`lib/platforms/instagram.js`：定时按浏览器时区换算，不再固定按北京时间。
- `lib/publish.js`：注册 TikTok；把定时的时间点和 `timezone` 交给适配器。
- `lib/bundle.js`：加 TikTok 的字段规则；定时写错时的提示改了例子。
- `lib/publish.js`、`lib/platforms/bilibili.js`：中控默认不切到前台（`hub run --foreground` 才切），要切前台的步骤在后台做，做不成时报错里提示这个开关。
- `package.json`：新增，只记版本号。

YouTube、TikTok、Instagram 的页面读法和时间换算放在 `../src/`（`youtube-studio.mjs`、`tiktok-studio.mjs`、`instagram-web.mjs`、`when.mjs`），和中控共用。

看全部差异（在仓库根目录跑）：

```
git diff 22f13a7 -- engine
```
