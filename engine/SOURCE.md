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

第一个提交是原样拷贝，逐字节一致。之后的修改都在单独的提交里，用下面这条命令看全部差异（在仓库根目录跑）：

```
git log --oneline -- engine
```
