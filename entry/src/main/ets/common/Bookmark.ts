/**
 * common/Bookmark.ts —— 左栏「书签1」按钮的纯逻辑真值源（R317）
 *
 *  需求（用户原话）：
 *   · 「选择」按钮右侧新增功能按钮「书签1」；
 *   · 区分**短按**（未超过 1 秒）与**长按**（按住超过 1 秒）：
 *       - 短按：若已设置书签1 → 切换到该书签目录；未设置 → 不跳转；
 *       - 长按：若书签1未设置 或 当前目录与已保存目录不同 → 把当前目录设为书签1；
 *               若 当前目录与已保存目录相同 → 取消书签1；
 *       - 长按触发后**不要**同时执行短按切换；
 *       - 目录比较以**目录路径**为准（不是目录名 / 不是行下标 / 不是显示文案）。
 *
 *  本模块只做决策，全部纯函数（零 SDK / 零 IO / 零定时器 / 零全局可变状态）：
 *    · `bmPressKindOf` / `bmClickKindOf` —— 按住时长 → 短按 / 长按（含阈值边界、
 *      长按已触发后绝不再走短按）；
 *    · `bmLongActionResultOf` / `bmShortActionResultOf` —— 两种按法的结果决策；
 *    · `bmDescOf` / `bmLongStatusOf` / `bmShortStatusOf` —— 读屏与状态栏文案。
 *
 *  目录比较**不另写一套口径**：直接复用工程既有的 `sameDirPath`（`DirName.ts`：
 *  realPathOf → 抹平 `file://`/`%XX`/尾斜杠/NAS 挂载形态 → canonicalLevelKeyOf），
 *  用户明确要求「目录比较以目录路径为准」，与全工程其它「同一层目录」判定同源。
 *
 *  边界口径（写死以防回归）：
 *   · 阈值 `BM_LONG_PRESS_MS = 1000`：`heldMs > 1000` 才算长按（用户原话「按住超过 1 秒」）；
 *     恰好 1000ms 视为短按，避免「刚好 1 秒」在两态之间抖动。
 *   · 一次按压只会产生一个动作：长按触发时调用方置 `longFired=true`，抬起时
 *     `bmClickKindOf` 仍返回长按 ⇒ 绝不再执行短按切换。
 *   · 「当前目录」为空（图片列表态 / 未选目录）→ 长按 NOOP、短按 NONE：不报错、不抛。
 *   · 脏时长（NaN / 负数 / 非数字）按短按处理，绝不误触发「取消书签」这种破坏性动作。
 */
import { sameDirPath, rootFormParentOf, encodePathForm, rawBrowseFormOf } from './DirName.ts';

/** 长按阈值（ms）：按住**超过**这个时长才算长按。 */
export const BM_LONG_PRESS_MS: number = 1000;

/** 按法两态。数字常量而非 enum：ArkTS 对纯数值常量最稳，便于 hilog 打印。 */
export const BM_PRESS_SHORT: number = 0;
export const BM_PRESS_LONG: number = 1;

/** 长按结果三态。 */
export const BM_LONG_SET: number = 0;       // 设为书签1（原来未设置 或 目录不同）
export const BM_LONG_CLEAR: number = 1;     // 取消书签1（当前目录 = 已保存目录）
export const BM_LONG_NOOP: number = 2;      // 无当前目录上下文，什么都不做

/** 短按结果两态。 */
export const BM_SHORT_GO: number = 0;       // 跳到书签目录
export const BM_SHORT_NONE: number = 1;     // 未设置书签 → 不跳转

/** 按住时长 → 按法。`heldMs > BM_LONG_PRESS_MS` 才长按（用户：超过 1 秒）；
 *  脏值（NaN / 负数 / 非数字）按短按处理，绝不误触发「取消书签」这种破坏性动作。 */
export function bmPressKindOf(heldMs: number): number {
  if (typeof heldMs !== 'number' || !isFinite(heldMs)) {
    return BM_PRESS_SHORT;
  }
  return heldMs > BM_LONG_PRESS_MS ? BM_PRESS_LONG : BM_PRESS_SHORT;
}

/** 一次按压结束（抬起 / click）时判定：按下期间已经长按触发过 → 绝不再走短按。
 *  `longFired` 由调用方在长按定时器触发时置位；这样「按住 1.2 秒再松手」只算长按。 */
export function bmClickKindOf(heldMs: number, longFired: boolean): number {
  if (longFired) {
    return BM_PRESS_LONG;
  }
  return bmPressKindOf(heldMs);
}

/** 目录路径是否相同（用户要求：**以目录路径为准**）。
 *  复用工程既有 `sameDirPath`：两侧都归一后比较；任一侧为空 → 判 false，
 *  绝不把「两个空」当成「同一个」。 */
export function bmSameDirOf(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' ||
    a.length === 0 || b.length === 0) {
    return false;
  }
  return sameDirPath(a, b);
}

/** 长按的结果决策（纯函数）：
 *  · 无当前目录上下文（curr 空）→ NOOP；
 *  · 书签未设置 → SET；
 *  · 已设置且与当前目录不同 → SET；
 *  · 已设置且与当前目录相同 → CLEAR。 */
export function bmLongActionResultOf(bookmark: string, curr: string): number {
  if (typeof curr !== 'string' || curr.length === 0) {
    return BM_LONG_NOOP;
  }
  if (typeof bookmark !== 'string' || bookmark.length === 0) {
    return BM_LONG_SET;
  }
  return bmSameDirOf(bookmark, curr) ? BM_LONG_CLEAR : BM_LONG_SET;
}

/** 短按的结果决策（纯函数）：
 *  · 书签未设置（空串）→ NONE（不跳转）；
 *  · 已设置 → GO（跳到该书签目录）。 */
export function bmShortActionResultOf(bookmark: string): number {
  const has: boolean = typeof bookmark === 'string' && bookmark.length > 0;
  return has ? BM_SHORT_GO : BM_SHORT_NONE;
}

/** 是否「已设置书签1」（给 UI 的 active 态 / 读屏用；空串 = 未设置）。 */
export function bmSetOf(bookmark: string): boolean {
  return typeof bookmark === 'string' && bookmark.length > 0;
}

/** 读屏文案：按钮文字始终是「书签1」，这里只描述「已 / 未设置」与两种按法行为。
 *  不接收当前目录参数 —— 当前目录（browseBase）不是 @State，传进来也不会自动刷新；
 *  文案只依赖 `bookmarkOn`（由 bookmarkPaths 驱动）这一 @State，才能稳定更新。 */
export function bmDescOf(bookmark: string): string {
  if (!bmSetOf(bookmark)) {
    return '书签1（未设置）：短按不跳转，长按把当前目录设为书签1';
  }
  return '书签1（已设置）：短按切换，长按把当前目录设为书签1 / 取消书签1';
}

/** 长按结果 → 状态栏提示文案（纯字符串拼接，零 IO）。 */
export function bmLongStatusOf(act: number, bookmark: string): string {
  if (act === BM_LONG_SET) {
    return '已设为书签1：' + (bookmark.length > 0 ? bookmark : '当前目录');
  }
  if (act === BM_LONG_CLEAR) {
    return '已取消书签1';
  }
  return '书签1：当前没有目录';
}

/** 短按结果 → 状态栏提示文案（纯字符串拼接，零 IO）。 */
export function bmShortStatusOf(act: number, bookmark: string): string {
  if (act === BM_SHORT_GO) {
    return '切换到书签1：' + bookmark;
  }
  return '书签1 未设置（长按把当前目录设为书签1）';
}

// --------------------------------------------------------------------
// 第三百一十八轮（R318）：**三个书签按钮**（书签1 / 书签2 / 书签3）
//   · 三个按钮各自独立：任一按钮只设 / 清**自己**对应的书签，绝不影响其它两个；
//   · 允许多个书签同时处于已设定状态；
//   · 已设定 → 黄底黑字；未设定 → 原有默认样式（深灰底浅色字）。
//  下面这组编号化函数把「书签编号 1..3」作为唯一维度传参；
//  每个编号的状态就是 `Index` 里一个 `@State` 字符串（空串 = 未设置），
//  所以「独立」在数据层就天然成立，不靠任何互斥判断。
// --------------------------------------------------------------------

/** 书签按钮总数（书签1 / 书签2 / 书签3）。 */
export const BM_COUNT: number = 3;
/** 书签编号合法区间（1..BM_COUNT）。 */
export const BM_IDX_MIN: number = 1;
export const BM_IDX_MAX: number = BM_COUNT;

/** 已设定书签的**黄底黑字**配色（用户原话：「已设定的书签按钮显示为黄底黑字」）。 */
export const BM_ON_BG: string = '#f5c518';      // 黄底（按钮背景）
export const BM_ON_FG: string = '#1a1a1a';      // 黑字（按钮文字）
/** 未设定书签的**原有默认样式**（与工具行既有按钮同色，逐字不变）。 */
export const BM_OFF_BG: string = '#2a2f3a';
export const BM_OFF_FG: string = '#e8ecf4';

/** 编号是否合法（1..BM_COUNT 的整数；脏值一律 false）。 */
export function bmIdxValidOf(idx: number): boolean {
  return typeof idx === 'number' && isFinite(idx) &&
    Math.floor(idx) === idx && idx >= BM_IDX_MIN && idx <= BM_IDX_MAX;
}

/** 编号 → 按钮文案（1 → '书签1'，2 → '书签2'，3 → '书签3'）。
 *  脏编号回落到书签1 的文案，绝不返回空串让按钮失去标签。 */
export function bmLabelOf(idx: number): string {
  const n: number = bmIdxValidOf(idx) ? idx : BM_IDX_MIN;
  return '书签' + n;
}

/** 编号 → 动作码（'bookmark1' / 'bookmark2' / 'bookmark3'），与 doAction 的 case 对齐。
 *  脏编号回落到 bookmark1，绝不返回空动作码。 */
export function bmActOf(idx: number): string {
  const n: number = bmIdxValidOf(idx) ? idx : BM_IDX_MIN;
  return 'bookmark' + n;
}

/** 动作码 → 编号（'bookmark1' → 1 …）；不是书签动作码一律回 -1。
 *  与 bmActOf 是互逆的一对，Index.doAction 用它在 case 里解析编号。 */
export function bmActIdxOf(act: string): number {
  if (typeof act !== 'string' || act.length === 0) {
    return -1;
  }
  for (let i: number = BM_IDX_MIN; i <= BM_IDX_MAX; i++) {
    if (act === bmActOf(i)) {
      return i;
    }
  }
  return -1;
}

/** 第 idx 个书签是否已设定（空串 = 未设置）。 */
export function bmIdxSetOf(path: string): boolean {
  return bmSetOf(path);
}

/** 第 idx 个书签按钮的底色：已设定 → 黄底；未设定 → 原有默认底色。 */
export function bmBgOf(path: string): string {
  return bmSetOf(path) ? BM_ON_BG : BM_OFF_BG;
}

/** 第 idx 个书签按钮的字色：已设定 → 黑字；未设定 → 原有默认字色。 */
export function bmFgOf(path: string): string {
  return bmSetOf(path) ? BM_ON_FG : BM_OFF_FG;
}

/** 编号化读屏文案（每个书签各自一份，文案里写明是第几个书签）。 */
export function bmDescIdxOf(idx: number, path: string): string {
  const name: string = bmLabelOf(idx);
  if (!bmSetOf(path)) {
    return name + '（未设置）：短按不跳转，长按把当前目录设为' + name;
  }
  return name + '（已设置）：短按切换，长按把当前目录设为' + name + ' / 取消' + name;
}

/** 编号化长按结果 → 状态栏文案。 */
export function bmLongStatusIdxOf(act: number, idx: number, bookmark: string): string {
  const name: string = bmLabelOf(idx);
  if (act === BM_LONG_SET) {
    return '已设为' + name + '：' + (bookmark.length > 0 ? bookmark : '当前目录');
  }
  if (act === BM_LONG_CLEAR) {
    return '已取消' + name;
  }
  return name + '：当前没有目录';
}

/** 编号化短按结果 → 状态栏文案。 */
export function bmShortStatusIdxOf(act: number, idx: number, bookmark: string): string {
  const name: string = bmLabelOf(idx);
  if (act === BM_SHORT_GO) {
    return '切换到' + name + '：' + bookmark;
  }
  return name + ' 未设置（长按把当前目录设为' + name + '）';
}

/** 三个书签的独立写入：只改第 idx 项（1..3），其它两项**原样拷贝**。
 *  纯函数（零 IO）：调用方拿到返回的新数组直接赋给 @State（整份换新引用）。
 *  · idx 越界（非 1..3）→ 原样返回（不改任何项）；
 *  · 这就是「三个书签独立、互不影响、可同时已设定」在数据层上的保证：
 *    写第 idx 项时只看 paths[idx-1] 这一项，另外两项不参与任何判断。
 *  · Noop 守卫：SET 时写 curr，CLEAR 时写 ''，其余写原值。
 *  返回新数组（长度恒 = BM_COUNT），元素为字符串。 */
export function bmPathsPatchOf(paths: Array<string>, idx: number, next: string): Array<string> {
  const out: Array<string> = [];
  for (let i: number = 0; i < BM_COUNT; i++) {
    out.push(i < paths.length && typeof paths[i] === 'string' ? paths[i] : '');
  }
  if (bmIdxValidOf(idx)) {
    out[idx - 1] = typeof next === 'string' ? next : '';
  }
  return out;
}

// --------------------------------------------------------------------
// 第三百二十轮（R320）：书签跳转的**候选写法扩展**（修复「多次往返书签后
//  无法列出该目录 · 13900002」）。
//  症状：短按书签时 openFolder(target) 只拿 dirCandidates(target) —— 书签里
//  存的是当时 browseBase 的某一种形态；多次往返（往上层 / 书签互跳）后
//  browseBase 可能是**没授权 / 不可列**的形态（如 APP 内上层清单态、纯路径、
//  编码形态），于是所有候选 fs.listFile 都报 13900002 直接失败。
//  往上层早就靠 upParentCandidates 解决过同一类问题（同 scheme 授权形态 +
//  编码形态兜底）；书签跳转当时没带这套候选。这里补上，纯字符串零 IO。
// --------------------------------------------------------------------

/** 书签跳转的额外候选写法（交给 openFolder 的 extraForms 参数）。
 *
 *  R321 修正：R320 只用了 `rootFormParentOf(root, target)` —— 它只在 root 是
 *  target **自身或子孙**时给得出写法（往上层用）；可书签更像「target 是授权根
 *  的子目录」，那种 **正向** 形态得用 `rawBrowseFormOf(root, target)` 生成
 *  （授权根同 scheme / 同编码习惯 + 相对路径）。这正是 R320 没修好的缺口。
 *  所以现在两类都收，且**授权形态排在最前**（openFolder 的 base 选择在
 *  probeChild 全失败时会取「条目最多 / 最先列出的形态」——授权形态必须先到）：
 *   · `rawBrowseFormOf(root, target)`：root（picker 授权根 `savedDirUri` /
 *     `pickRootUri` / `browseDir`）为 target 的祖先 → 生成同形态深层 URI；
 *   · `rootFormParentOf(root, target)`：root 为 target 自身或子孙 → 同形态写法；
 *   · `encodePathForm(target)`：百分号编码写法（中文 + 空格 + 特殊字符目录名
 *     在 fs.listFile 的某些形态下必须编码才认得，未编码写法直接 13900002）。
 *  空串 / 重复一律剔除；roots 里的空串自动跳过。纯字符串、零 IO。 */
/** R322：把目标路径转成 `file://docs` 文档 provider 形态的候选（供 openFolder /
 *  activatePermission 使用）。`file://docs` 是 HarmonyOS DocumentViewPicker 的
 *  伪 authority（picker 返回的目录 URI 就是这个形态）。
 *  · target 已是 `://` 形态 → 只返回它自身（不再套 docs）；
 *  · plain 路径 → 返回 `file://docs` + 原路径 与 `file://docs` + 编码路径（中文 / 空格 /
 *    特殊字符两种写法）。深路径（含 `人像/青丘/编号… 模特 小瑞`）两种都保留。
 *  · 空串 → []。纯字符串、零 IO。 */
export function bmDocsFormsOf(target: string): Array<string> {
  const out: Array<string> = [];
  if (typeof target !== 'string' || target.length === 0) {
    return out;
  }
  if (target.indexOf('://') >= 0) {
    out.push(target);
    return out;
  }
  // plain → docs
  let p: string = target;
  while (p.length > 1 && p.charAt(p.length - 1) === '/') {
    p = p.substring(0, p.length - 1);
  }
  const raw: string = p.charAt(0) === '/' ? ('file://docs' + p) : ('file://docs/' + p);
  out.push(raw);
  const enc: string = encodePathForm(p);
  if (enc.length > 0 && enc !== p) {
    const encUri: string = enc.charAt(0) === '/' ? ('file://docs' + enc) : ('file://docs/' + enc);
    if (encUri !== raw) {
      out.push(encUri);
    }
  }
  return out;
}

export function bmFormsOf(target: string, roots: Array<string>): Array<string> {
  const out: Array<string> = [];
  const seen: Set<string> = new Set<string>();
  const add = (s: string): void => {
    if (s.length === 0 || seen.has(s)) {
      return;
    }
    seen.add(s);
    out.push(s);
  };
  if (typeof target !== 'string' || target.length === 0) {
    return out;
  }
  // ⓪ R322：**file://docs 文档 provider 形态**（picker 返回的正是这种 URI）——
  //   书签里若是 plain 路径，或授权根（savedDirUri）不是它的祖先（例如用户上次
  //   「选择」的是兄弟目录 人像/微信，而书签在 人像/青丘/…），rawBrowseFormOf 生成
  //   不出来。这里直接给 docs 形态候选：若该 URI 曾被持久化过（或系统按根递归授权），
  //   listFile / fs.open 就能成功。放在最前（bmAuthFirstOf 也会把它当前置授权形态）。
  const docs: Array<string> = bmDocsFormsOf(target);
  for (let i: number = 0; i < docs.length; i++) {
    add(docs[i]);
  }
  // ① 与授权根同形态的**正向**深层写法（最高优先：children 也在同一授权树里）
  if (Array.isArray(roots)) {
    for (let i: number = 0; i < roots.length; i++) {
      const r: string = roots[i];
      if (typeof r !== 'string' || r.length === 0) {
        continue;
      }
      const desc: string = rawBrowseFormOf(r, target);
      if (desc.length > 0) {
        add(desc);
      }
    }
  }
  // ② 反向（root 是 target 自身或子孙）的同形态写法
  if (Array.isArray(roots)) {
    for (let i: number = 0; i < roots.length; i++) {
      const r: string = roots[i];
      if (typeof r !== 'string' || r.length === 0) {
        continue;
      }
      const f: string = rootFormParentOf(r, target);
      if (f.length > 0) {
        add(f);
      }
    }
  }
  // ③ 编码形态兜底
  add(encodePathForm(target));
  return out;
}

/** 书签跳转失败后的用户提示（比直接透出 openFolder 的 13900002 更可操作）：
 *  保留原错误摘要 + 给一步「重新长按该书签」的指引（用户可在可达目录重新设定）。 */
export function bmJumpFailStatusOf(idx: number, target: string): string {
  const name: string = bmLabelOf(idx);
  const nm: string = baseNameLiteOf(target);
  return '无法进入' + name + ' 目录：' + (nm.length > 0 ? nm : '（未命名）') +
    '（目录不可访问；请到可达目录重新长按' + name + ' 设定）';
}

/** 取路径末段名（轻量版，绝不依赖 SDK；空 / 尾斜杠 / 编码形态都尽量给出可读名字）。 */
function baseNameLiteOf(p: string): string {
  if (typeof p !== 'string' || p.length === 0) {
    return '';
  }
  let s: string = p;
  while (s.length > 1 && s.charAt(s.length - 1) === '/') {
    s = s.substring(0, s.length - 1);
  }
  const i: number = s.lastIndexOf('/');
  const tail: string = i >= 0 ? s.substring(i + 1) : s;
  try {
    return decodeURIComponent(tail);
  } catch (e) {
    return tail;
  }
}

/** R321：openFolder 在「probeChild 全失败（目录里没图 / 图都打不开）」时挑 base 的
 *  优先级偏好 —— **同授权形态（authForms）优先**。
 *
 *  实机症状（R320 之后仍复现）：重启后点书签 → 能列出目录 → 图档不能预览 →
 *  点任一子目录 → 13900002。根因：
 *   · 重启后只有 picker 授权根（`savedDirUri`，`file://docs/...` 形态）的持久
 *     授权被激活；书签存的若是 plain 路径形态，listFile 能成功（系统宽松），
 *     但 probeChild 打不开子图（无授权）；
 *   · `exploreBaseOf` 取「条目最多」的形态、平局取**先出现的**（= 书签里的
 *     plain 形态）→ 选中的 base 是没授权的 plain 形态 → 后面 rows 的
 *     子项 URI = plain + '/名' → 点子目录 openFolder(plain/子名) → 全失败 13900002。
 *  把同授权形态（`bmFormsOf` 产出的）排到「条目数相当」时的优先位：base 变成
 *  授权形态 → children 也在同一授权树里 → 图档能打开、子目录能进。
 *
 *  · authForms 里任一写法出现在 forms（即真正列成功过）且其有效条目数 >= 最佳数
 *    → 返回该授权形态（最先把条目数列出来的一笔）；
 *  · 否则回退 exploreBaseOf 的原结果（找不到时返回 ''. 调用方再有 fallback）。
 *  纯函数，零 IO。 */
export function bmPreferAuthBaseOf(forms: Array<string>, groups: Array<Array<string>>,
  authForms: Array<string>): string {
  const n: number = forms.length < groups.length ? forms.length : groups.length;
  // ① 先把每个 form 的有效条目数算出来（与 exploreBaseOf 同口径：滤掉伪行 / 点文件）
  const counts: Array<number> = [];
  let bestCount: number = 0;
  let bestIdx: number = -1;
  for (let i: number = 0; i < n; i++) {
    const list: Array<string> = groups[i];
    let c: number = 0;
    for (let j: number = 0; j < list.length; j++) {
      const nm: string = list[j];
      if (nm.length === 0 || nm === '.' || nm === '..' || nm.charAt(0) === '.') {
        continue;
      }
      c++;
    }
    counts.push(c);
    if (c > bestCount) {
      bestCount = c;
      bestIdx = i;
    }
  }
  // ② 授权形态里找「列成功过 且 条目数不低于最佳」的，按 authForms 顺序优先
  if (Array.isArray(authForms)) {
    for (let a: number = 0; a < authForms.length; a++) {
      const af: string = authForms[a];
      if (typeof af !== 'string' || af.length === 0) {
        continue;
      }
      for (let i: number = 0; i < n; i++) {
        if (forms[i] === af && counts[i] >= bestCount) {
          return af;
        }
      }
    }
  }
  return bestIdx >= 0 ? forms[bestIdx] : '';
}

/** R321b：把「同授权形态」（authForms）挪到候选列表**最前面**（相对顺序保持，其余原样跟后）。
 *  为什么：openFolder 在 wantFull=false 时**遇到第一个 probeChild 成功的候选就 break**
 *  并选它为 base。若 plain 形态排在最前、恰巧 probeChild 成功（部分图片可读），
 *  就轮不到后面的 docs 授权形态 —— base 落回 plain → 子项 URI 没有授权。
 *  授权形态前置后：第一候选就是授权形态，probeChild 成功即选它；
 *  listFile / probeChild 失败也会继续试其余候选，不丢任何原有写法。
 *  纯函数、零 IO。 */
export function bmAuthFirstOf(list: Array<string>, authForms: Array<string>): Array<string> {
  if (!Array.isArray(list) || list.length === 0) {
    return [];
  }
  if (!Array.isArray(authForms) || authForms.length === 0) {
    return list;
  }
  const isAuth = (s: string): boolean => authForms.indexOf(s) >= 0;
  const out: Array<string> = [];
  for (let i: number = 0; i < list.length; i++) {
    if (isAuth(list[i])) {
      out.push(list[i]);
    }
  }
  for (let i: number = 0; i < list.length; i++) {
    if (!isAuth(list[i])) {
      out.push(list[i]);
    }
  }
  return out;
}
