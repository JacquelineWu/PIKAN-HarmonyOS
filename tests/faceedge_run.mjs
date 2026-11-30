const C = new URL('../entry/src/main/ets/common/', import.meta.url).href;
const { paneBoxOf } = await import(C + 'PreviewFit.ts');
const { faceBoxesOf, faceEdgesOf, FACE_EDGE_MIN_VP } = await import(C + 'FaceBox.ts');
// 截图里的情形：并排双竖图，画布约 1800x1100
const pane = paneBoxOf(0, 1800, 1100, 0.66);
const boxes = faceBoxesOf([{left: 380, top: 90, width: 210, height: 250}], [0.97], 1024, 1551, pane.w, pane.h);
console.log('pane', pane.w.toFixed(0), 'x', pane.h.toFixed(0));
console.log('box', boxes);
const e = faceEdgesOf(boxes[0], FACE_EDGE_MIN_VP);
let ok = true;
for (const s of e) {
  const inFrame = s.x >= -0.001 && s.y >= -0.001 && s.x + s.w <= pane.w + 0.001 && s.y + s.h <= pane.h + 0.001;
  if (!inFrame) ok = false;
  console.log(`  ${s.key} x=${s.x.toFixed(1)} y=${s.y.toFixed(1)} w=${s.w.toFixed(1)} h=${s.h.toFixed(1)} 在页框内=${inFrame}`);
}
console.log(ok ? 'EDGES OK（4 条边都在页框内、粗细 ≥2vp）' : 'EDGES OUT');
