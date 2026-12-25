// TikTok 的登录方式推广弹窗（「Create a passkey for an easier login」，2026-12-25 在视频页上见到）：开着会挡住后面的步骤。
// 用户定了由代码点取消。按钮和结构没在真弹窗上核对过（只知道是 role=dialog、标题这一句），认不出就什么都不点，照旧停下。
// 单独一个文件：守护进程是长跑的，它后加载的引擎要是从它已经加载过的模块里取新名字，会整个加载失败。

// 开着的通行密钥弹窗（套着的只取最里层）。身份验证的窗口里也可能提到通行密钥，按标题排除，不归这里管
const OPEN = `[...document.querySelectorAll('[role=dialog], [role=alertdialog]')].filter(d=>{const t=String(d.innerText||'').trim();
  return d.getClientRects().length>0 && /passkey|通行密钥|通行密鑰/i.test(t) && !/verif|验证|驗證|身份/i.test(t.split('\\n')[0])}).filter((d,_,a)=>!a.some(o=>o!==d&&d.contains(o)))`;

// 只在这个弹窗里面找：字整句相等的取消类按钮，没有才用关闭叉。别的按钮（Use、Create、Continue、Turn on…）一概不碰。
// 返回 null = 没有这个弹窗；'' = 没有能点的；否则是点了什么
const CLICK = `(()=>{const d=${OPEN}[0]; if(!d) return null;
  const words=['Cancel','Not now','Maybe later','Skip','取消','以后再说','暂不'], txt=(e)=>String(e.innerText||'').trim();
  const all=[...d.querySelectorAll('button, [role=button], [aria-label="Close"]')].filter(e=>e.getClientRects().length>0);
  const b=all.find(e=>words.includes(txt(e)))||all.find(e=>e.getAttribute('aria-label')==='Close'&&txt(e).length<2);
  if(!b) return '';
  const what=words.includes(txt(b))?txt(b):'关闭叉';
  if(b.click) b.click(); else b.dispatchEvent(new MouseEvent('click',{bubbles:true}));
  return what})()`;

// run(表达式) 在页面里执行。返回 true = 关掉了；false = 弹窗还在（没点到能点的，或点了没关）；null = 没有这个弹窗或页面读不了
export async function ttNoPasskey(run, sleep, log = console.log) {
  const hit = await run(CLICK).catch(() => null);
  if (typeof hit !== 'string') return null;
  if (!hit) return false;
  for (let i = 0; i < 10; i++) {
    await sleep(300);
    if (await run(`${OPEN}.length`).catch(() => null) === 0) { log(`TikTok 弹出通行密钥的推广窗口，已点「${hit}」关掉`); return true; }
  }
  log(`TikTok 的通行密钥弹窗点了「${hit}」还开着`);
  return false;
}
