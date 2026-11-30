// 运行期推演：直接用工程里的纯函数源码，按真实画布 / 检测图尺寸算框落点。
// 用法：node tests/facebox_run.mjs
const P = new URL('../entry/src/main/ets/common/', import.meta.url).href;
const { paneBoxOf } = await import(P + 'PreviewFit.ts');
const { faceBoxesOf } = await import(P + 'FaceBox.ts');
// 模拟「外层 Stack 尺寸=页框、可见裁切=居中」下的框落点
function check(label, cw, ch, ar, rect) {
  const pane = paneBoxOf(0, cw, ch, ar);
  const visibleW = Math.min(pane.w, cw);
  const visibleH = Math.min(pane.h, ch);
  const bs = faceBoxesOf([rect], [0.99], 1024, Math.round(1024 / ar), pane.w, pane.h);
  const b = bs[0];
  const ok = b.x >= 0 && b.y >= 0 && b.x + b.side <= pane.w + 1e-6 && b.y + b.side <= pane.h + 1e-6;
  console.log(`${label}: pane ${pane.w.toFixed(0)}x${pane.h.toFixed(0)} visible ${visibleW.toFixed(0)}x${visibleH.toFixed(0)} box(${b.x.toFixed(1)},${b.y.toFixed(1)}) side=${b.side.toFixed(1)} 在页框内=${ok}`);
  return ok;
}
let ok = true;
ok = check('竖 3:4 单张', 1800, 1100, 0.75, {left:300,top:200,width:200,height:240}) && ok;
ok = check('横 3:2 单张', 1800, 1100, 1.5, {left:300,top:120,width:200,height:200}) && ok;
ok = check('宽屏 21:9', 2400, 1000, 2.33, {left:300,top:150,width:220,height:220}) && ok;
ok = check('窄窗竖图', 700, 1200, 0.6, {left:120,top:200,width:160,height:180}) && ok;
console.log(ok ? 'ALL IN FRAME' : 'OUT OF FRAME');
