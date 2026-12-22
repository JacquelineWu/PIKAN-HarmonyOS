/**
 * model/IndexSupport.ets —— Index 头部原有的类型 / 纯函数 / 常量 / 行数据源（Phase 1）
 *
 *  从 pages/Index.ets 809-1358 行**原样迁出**：轮次注释逐字保留，顶层声明改为 export。
 *  自包含：FILE_FILTERS 与 textFileFilterOf、IMAGE_SUFFIXES 同处本文件，无循环 import。
 *  依赖方向：本文件 → common/* + model/Preview|GalleryData；pages/Index.ets → 本文件。无环。
 */
import util from '@ohos.util';
import hilog from '@ohos.hilog';
import fileUri from '@ohos.file.fileuri';
import { realPathOf, hierPathOf, encodePathForm } from '../common/DirName';
import { textSuffixListOf } from '../common/TextDoc';
import { DOMAIN, TAG } from './Preview';
import { ImageItem } from './GalleryData';

/** 第二十九轮：会话内「某一层目录的真实清单快照」。
 *  只在 openFolder 真的 fs.listFile 成功、并且用本次真实 names 建好 rows 之后记录，
 *  **绝不**拿 this.rows（可能是上一屏 APP 内伪清单）来建。
 *  path 记当时真正能列的 base；names / uris 一一对应，uris 是同一 base 拼出的
 *  真实子项 URI —— 父目录列不出来时，兄弟目录用这个 URI 进去命中率最高。
 *  多层并存（上限 UP_DIR_CACHE_MAX），进入子目录不再覆盖父层那份完整清单。 */
export interface UpDirSnapshot {
  path: string;
  names: Array<string>;
  uris: Array<string>;
  kinds: Array<number>;   // 当时 statSync 判出的真实行种类，避免靠名字猜文件夹
}
export const UP_DIR_CACHE_MAX: number = 24;

/** 第四十二轮：目录整表缓存条目 —— 网盘 / NAS 列目录慢（listFile + 逐条 statSync
 *  全走网络），重进同一目录时先用上次真实列举的整表 rows **立即渲染**，真实列举
 *  继续在后台跑，完成后按需刷新：条目没变就完全不动视图，变了才按 uri 保位替换。
 *  只存内存（LRU，上限 DIR_ROWS_CACHE_MAX），不落盘 —— 跨重启的「秒开」由
 *  第三十六轮的目录上下文恢复（POS_KEY_UPCACHE）负责，两者互不替代。 */
export interface DirRowsCacheEntry {
  path: string;       // 真实列举成功时解析出的 base（子项 URI 的拼接基准）
  label: string;      // 左栏抬头 / 状态栏用的目录显示名（dirDisplayName 的结果）
  rows: Array<ImageItem>;  // 上次真实列举的完整左栏行（含「..」行与图片 itemIndex）
  at: number;         // 写入时刻（调试 / 淘汰参考）
}
export const DIR_ROWS_CACHE_MAX: number = 12;

/** 第六十七轮：一次放大镜重采样的完整画质决策（全由 LoupeQuality 纯函数产出）。
 *  tier / aa / interpolation / filter 只由**逻辑倍率**决定，density 只进 effective
 *  与像素预算 —— 不同 DPI 屏在同一倍率下落同一档，视觉稳定一致。 */
export interface LoupeScalePlan {
  cap: number;              // 运行时能力档（0 组件级回退 / 1 系统 AA / 2 裁剪+缩放）
  logical: number;          // 逻辑倍率 = LOUPE_ZOOM × zoom（刻意不含密度）
  effective: number;        // 有效像素倍率 = 逻辑倍率 × 真实密度
  tier: number;             // 跨密度一致档 0/1/2
  kind: number;             // 内容种类：影像 / 图形 / 文字
  aa: number;               // 系统级 AA 档（LQ_AA_*）
  want: number;             // 期望系统级缩放倍率（再交给 lqSafeFactorOf 夹预算）
  target: number;           // 目标长边（夹到原图长边与 LQ_MAX_EDGE）
  interpolation: number;    // 回退路径用的组件插值档（LQ_IP_*）
  filter: number;           // 硬件采样 FilterMode（LQ_FILTER_*）
}

/** 受支持的图片后缀。第六十五轮追加 FITS / XISF 天文图像后缀 —— 系统 codec 不认，
 *  由 model/Preview.ets 的 decodeAstroPx 自解析；后缀进本表即自动获得左栏列出 /
 *  进 items 翻页序列 / hover 缩略图 / 文件选择器 / R64 内容量计数的全部既有行为。
 *  与 common/AstroImage.ts 的 AI_FITS_SUFFIXES + AI_XISF_SUFFIXES 逐项一致（R65 静态契约校验）。 */
export const IMAGE_SUFFIXES: Array<string> = ['.heic', '.heif', '.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif',
  '.fits', '.fit', '.fts', '.xisf'];

/** 文件名是否是可预览图片（大小写不敏感）。 */
export function isImageName(name: string): boolean {
  const dot: number = name.lastIndexOf('.');
  if (dot < 0) {
    return false;
  }
  const ext: string = name.substring(dot).toLowerCase();
  for (let i = 0; i < IMAGE_SUFFIXES.length; i++) {
    if (ext === IMAGE_SUFFIXES[i]) {
      return true;
    }
  }
  return false;
}

/** 文件选择器「格式」下拉项。写法是系统约定的 `'显示名|后缀1,后缀2,…'`：
 *  竖线左边是下拉里给人看的文字，右边是实际过滤的后缀（多个用英文逗号分隔）；
 *  `'所有文件(*.*)|.*'` 里的 `.*` 是通配符 = 不过滤（2in1 设备支持，API 17 起手机也支持）。
 *
 *  ⚠️ **数组第一项就是选择器打开时默认选中的格式**，所以「所有文件(*.*)」必须排在最前 ——
 *  排到后面会让选择器默认只显示图片，想选别的格式还得手动切一次下拉。
 *  若只想要一个「所有文件」，把第二项删掉即可。 */
/** 第三十七轮：文本 / 源码后缀的「格式」下拉项。textSuffixListOf() 返回不带点号的
 *  后缀名，picker 过滤串要用带点号的写法，故逐项补 '.'；显示名与过滤串同源，
 *  不会两处各写一份后缀清单而渐渐分叉。 */
export function textFileFilterOf(): string {
  const list: Array<string> = textSuffixListOf();
  const exts: Array<string> = [];
  for (let i = 0; i < list.length; i++) {
    exts.push('.' + list[i]);
  }
  return '文本/源码(' + exts.join(', ') + ')|' + exts.join(',');
}

export const FILE_FILTERS: Array<string> = [
  '所有文件(*.*)|.*',
  '图片(' + IMAGE_SUFFIXES.join(', ') + ')|' + IMAGE_SUFFIXES.join(','),
  textFileFilterOf()
];

export function clamp(v: number, lo: number, hi: number): number {
  if (v < lo) {
    return lo;
  }
  if (v > hi) {
    return hi;
  }
  return v;
}

/* baseName / dirDisplayName / stripTrailingSlash 统一放在 common/DirName.ts。
 * 旧 baseName 遇到「带尾部斜杠的目录 URI」会返回空串，让左栏抬头整条空白；
 * 抽成不依赖 SDK 的纯函数后，也能用 tests/dirname.test.mjs 直接跑回归。 */

/** DocumentViewPicker(FOLDER) 返回的目录标识，在不同设备 / 系统版本上形态并不统一：
 *    · `file://docs/...` 这类「文档 URI」——`fs.listFile` 往往不接受；
 *    · 带百分号编码的 `file://` URI（中文目录名、空格会被编码）；
 *    · 直接的沙箱 / 绝对路径。
 *  而且 picker 的授权是**逐 URI**的：能列出目录 ≠ 能读子文件，
 *  所以拼子文件路径时必须用「最终真正能读」的那个 base，不能用原始 uri 硬拼。
 *  这里把所有可能写法都生成出来，交给 openFolder 逐个试。 */
export function dirCandidates(raw: string): string[] {
  const out: string[] = [];
  const seen: Set<string> = new Set<string>();
  const add = (s: string): void => {
    if (s.length > 0 && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  };
  add(raw);
  try {
    add(decodeURIComponent(raw));
  } catch (e) {
    // 含非法 % 序列时 decodeURIComponent 会抛，忽略即可
  }
  try {
    const u: fileUri.FileUri = new fileUri.FileUri(raw);
    add(u.path);           // 解码后的真实路径
    add(u.toString());     // 规范化后的 uri
  } catch (e) {
    hilog.warn(DOMAIN, TAG, 'FileUri parse failed: %{public}s', JSON.stringify(e));
  }
  // 手工兜底（第八轮改走 DirName 纯函数，与 realPathOf / volumeRootOf 同一口径）：
  //   file://docs/storage/...          → /storage/...（文档 provider 伪 authority 丢掉）
  //   file://192.168.100.61/图片档案/… → /192.168.100.61/图片档案/…（**保留 NAS 主机段**）
  //   \\192.168.100.61\图片档案\…      → /192.168.100.61/图片档案/…（UNC 折叠分隔符）
  // 旧写法把 file:// 后的第一段一律当 authority 吞掉，NAS 目录因此被列成错误目录表；
  // 往上层生成的父 URI 也走这里，所以修正必须落在 dirCandidates 而不能只改 DirName。
  const real: string = realPathOf(raw);
  if (real.length > 0) {
    add(real);
    add(hierPathOf(raw));
    // R320：百分号编码写法兜底（中文 + 空格 + 特殊字符的目录名在 fs.listFile
    //  的某些形态下必须编码才认得，未编码写法直接 13900002）。与 upParentCandidates /
    //  rootReenterFormsOf 同一口径；已含 %XX 的串 encodePathForm 返回空串，add 会忽略。
    add(encodePathForm(real));
  }
  return out;
}

/** 第四十四轮：URI 是否「网络目录」形态（NAS scheme 授权形 / userExternal 挂载形 / UNC）。
 *  只有网络目录才做 13900002 重连重试 —— 本地目录 ENOENT 是真删了，快速失败；
 *  file://docs/ 与 file://media/ 是本机 provider，不算网络目录。 */
export function isNetworkDirUri(u: string): boolean {
  return (u.indexOf('://') >= 0 && u.indexOf('file://docs/') !== 0 && u.indexOf('file://media/') !== 0)
    || u.indexOf('/storage/userExternal/') >= 0
    || u.indexOf('\\\\') >= 0;
}

/** 取扩展名（大写），无扩展名返回 RAW */
export function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  if (i < 0 || i === name.length - 1) {
    return 'RAW';
  }
  return name.substring(i + 1).toUpperCase();
}

// --------------------------------------------------------------------
// 文件名显示层工具（对齐 PIKAN-Win64 11-04）
// --------------------------------------------------------------------

/** 自然序比较：把连续数字当成一个整数比大小，而不是逐字符比。
 *  IMG_2 会排在 IMG_10 前面（逐字符比会把 10 排到 2 前）。
 *  对应 Win64 的 StrCmpLogicalW（FsEntry.cs），鸿蒙无等价 API，自己实现。 */
export function naturalCompare(a: string, b: string): number {
  const la: string = a.toLowerCase();
  const lb: string = b.toLowerCase();
  let i: number = 0;
  let j: number = 0;
  while (i < la.length && j < lb.length) {
    const ca: number = la.charCodeAt(i);
    const cb: number = lb.charCodeAt(j);
    const da: boolean = ca >= 48 && ca <= 57;
    const db: boolean = cb >= 48 && cb <= 57;
    if (da && db) {
      // 跳过前导零后取数字段，按「数值 + 段长」比较（2 < 10；02 与 2 相等时 02 靠前）
      let ia: number = i;
      while (ia < la.length && la.charCodeAt(ia) >= 48 && la.charCodeAt(ia) <= 57) {
        ia++;
      }
      let jb: number = j;
      while (jb < lb.length && lb.charCodeAt(jb) >= 48 && lb.charCodeAt(jb) <= 57) {
        jb++;
      }
      const na: number = parseInt(la.substring(i, ia), 10);
      const nb: number = parseInt(lb.substring(j, jb), 10);
      if (na !== nb) {
        return na < nb ? -1 : 1;
      }
      if ((ia - i) !== (jb - j)) {
        return (ia - i) < (jb - j) ? -1 : 1;
      }
      i = ia;
      j = jb;
      continue;
    }
    if (ca !== cb) {
      return ca < cb ? -1 : 1;
    }
    i++;
    j++;
  }
  if (i >= la.length && j >= lb.length) {
    return 0;
  }
  return i >= la.length ? -1 : 1;
}

/** 判一个字符是否为「表意文字 / 假名 /  Hangul」——用来给解码结果打分。 */
export function isIdeograph(c: number): boolean {
  return (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) ||
    (c >= 0x3040 && c <= 0x30ff) || (c >= 0xac00 && c <= 0xd7af);
}

/** 解码结果打分：连续表意文字加分，替换字符 / 控制字符 / 私用区直接判负。 */
export function readableScore(s: string): number {
  let score: number = 0;
  let run: number = 0;
  for (let i = 0; i < s.length; i++) {
    const c: number = s.charCodeAt(i);
    if (c === 0xfffd || c < 0x20 || (c >= 0xe000 && c <= 0xf8ff)) {
      return -1; // 解坏了，直接淘汰
    }
    if (isIdeograph(c)) {
      run++;
      score += 2 + Math.min(run, 4); // 连续汉字更像正常词
    } else {
      run = 0;
      if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) ||
        c === 32 || c === 46 || c === 45 || c === 95 || c === 40 || c === 41) {
        score += 1;
      } else if (c >= 0x00c0 && c <= 0x024f) {
        score -= 2; // 又冒出一批拉丁扩展字符，多半没解对
      }
    }
  }
  return score;
}

/** 文件名乱码还原（Win64 AnsiCodec.cs 的鸿蒙变形版）。
 *
 *  成因：某环节把 GBK / Big5 / Shift-JIS / UTF-8 字节用 Latin-1（或 cp1252）解成了 Unicode，
 *  于是磁盘上存的是一串「拉丁扩展字符」。还原 = 先按「字节值 = 码位」回推成字节，
 *  再用候选编码重新解码，取「最像人话」且优于原样的那个。
 *
 *  安全边界（与 Win64 一致）：**只影响显示**，读文件、拼路径、位置记忆一律用原始 name/uri。
 *  探测很保守：含正常 CJK / 假名 / Hangul 的名字直接原样返回，不会误伤。
 *  鸿蒙用 util.TextDecoder（支持 gbk / gb18030 / big5 / euc-jp / utf-8），无需第三方码表。 */
export const MOJIBAKE_ENCODINGS: Array<string> = ['gb18030', 'gbk', 'big5', 'euc-jp', 'utf-8'];

export function repairMojibake(name: string): string {
  // 前置筛选：至少要有一批「拉丁扩展 / 希腊 / 西里尔」这类典型的乱码码位
  let odd: number = 0;
  for (let i = 0; i < name.length; i++) {
    const c: number = name.charCodeAt(i);
    if (isIdeograph(c)) {
      return name; // 已有正常汉字 → 不是乱码，别动
    }
    if (c >= 0x0080) {
      odd++;
      if (c > 0xffff) {
        return name; // 代理对，回推会丢信息
      }
    }
  }
  if (odd < 2) {
    return name;
  }
  const raw: number = readableScore(name);
  const bytes: Uint8Array = new Uint8Array(name.length);
  for (let i = 0; i < name.length; i++) {
    const c: number = name.charCodeAt(i);
    if (c > 0xff) {
      return name; // 回推不回去（例如 cp1252 的 0x80→U+20AC），放弃
    }
    bytes[i] = c;
  }
  let best: string = name;
  let bestScore: number = raw;
  for (let k = 0; k < MOJIBAKE_ENCODINGS.length; k++) {
    try {
      const dec: util.TextDecoder = util.TextDecoder.create(MOJIBAKE_ENCODINGS[k]);
      const s: string = dec.decodeToString(bytes);
      const sc: number = readableScore(s);
      // 必须明显优于原样才采纳，且解出来的长度不能缩得离谱
      if (sc > bestScore + 3 && s.length >= 1) {
        bestScore = sc;
        best = s;
      }
    } catch (e) {
      // 该编码不认识这串字节，跳过
    }
  }
  return best;
}

/** 路径中间省略：保住开头的盘符/根目录与末尾的目录名（Win64 3f92173）。 */
export function ellipsizeMiddle(s: string, max: number): string {
  if (s.length <= max) {
    return s;
  }
  const tail: number = Math.floor(max * 0.55);
  const head: number = max - tail - 1;
  return s.substring(0, head) + '…' + s.substring(s.length - tail);
}

/** 父目录计算已统一迁到 common/DirName.ts：
 *  基础剥一层用 parentDirOf()，目录层级上行的唯一入口是 upLevelOf() / upParentCandidates()。
 *  旧 dirOf() 不去尾斜杠：picker 给的目录常带 `/`，lastIndexOf('/') 落在末尾，
 *  substring(0, i) 得到的还是自己 —— 这就是「往上层」原地不动的根因。
 *  本文件不再保留任何浏览历史栈，层级判断只读 browseBase 这个当前路径真值。 */


/** 后台补体积时：每批处理条数 + 批间让出时间（ms）。
 *  不能在主线程里对几百个文件逐个 statSync —— 那会卡死 UI 直到 ANR */
export const SIZE_CHUNK: number = 60;
export const SIZE_YIELD_MS: number = 12;

// --------------------------------------------------------------------
// 上次浏览位置（跨启动记忆）
//
// 存什么：不存图片本身，只存「上次停在第几张 + 那张的 uri / 文件名 / 总数 / 图片来源」。
// 为什么两个都要存：图库会新增照片，纯靠序号会指错图；纯靠 uri 又在换了图片源时找不到。
//   · uri 命中  → 精确定位到同一张（最可靠）
//   · uri 没命中 → 仅在「总数一致」时按序号回退（大概率是同一批、顺序未变）
//   · 都没有    → 老老实实从第 1 张开始，不做无根据的猜测
// --------------------------------------------------------------------

/** preferences 文件名（位置记忆） */
export const POS_STORE: string = 'heicviewer_pos';
export const POS_KEY_IDX: string = 'lastIdx';
export const POS_KEY_URI: string = 'lastUri';
export const POS_KEY_NAME: string = 'lastName';
export const POS_KEY_COUNT: string = 'lastCount';
export const POS_KEY_SRC: string = 'lastSrc';
/** 「最后一次**成功显示**」的那张图的 uri —— 启动时预热的就是它（见 warmLast）。
 *  与 POS_KEY_URI 的区别：那个记的是「停在第几张」（切过去就记，哪怕没解出来），
 *  这个只在真的解出画面后才记，预热解不开的图毫无意义。 */
export const POS_KEY_OK: string = 'lastOkUri';
/** 第一百九十一轮：**界面状态持久化** —— 退出前保存、下次进入自动恢复。
 *  · uiMode  ：预览模式（PM_MODE_SINGLE / PM_MODE_SPREAD）。
 *               只存有效用户态；PM_MODE_AUTO 是历史初值，不再写入。
 *  · uiSort  ：左栏排列（sortField），大小/日期/档案名。
 *  · uiSortAsc：三个方向打包成一个整数（名字 1 / 日期 4 / 大小 16 位），
 *               避免三个 key 各自写失败导致方向错乱。 */
export const POS_KEY_UI_MODE: string = 'uiMode';
export const POS_KEY_UI_SORT: string = 'uiSort';
export const POS_KEY_UI_SORT_ASC: string = 'uiSortAsc';
/** 第二百三十四轮：「超分辨模式」总开关的持久化 key。
 *  · 默认**关闭**（用户要求：预设关闭）；
 *  · 用户每次拨动都写盘，重开时优先恢复上次的选择；
 *  · **无历史记录时**（首次安装 / 老版本升级上来没有这个 key）落回 false。
 *  实现上靠 getSync 的默认值参数区分：默认值给 false 即"无记录 = 关闭"。 */
export const POS_KEY_UI_SR: string = 'uiSrMode';
/** 第二百四十七轮：**超分开关的新 key（v2）**。
 *
 *  为什么换 key 而不是只改默认值：R234 期间默认是"关"，大量用户退出时
 *  putUiStateSync 把 false 存进了 uiSrMode —— 那个 false 是**默认值写下去的**，
 *  不是用户主动关闭。继续读旧 key，升级后就会一直不自动超分，
 *  用户会觉得"改了没用"。
 *  换 key 后：旧记录一律忽略，升级后从"开启"开始；
 *  此后用户手动关闭才会写进新 key，被如实尊重。 */
export const POS_KEY_UI_SR2: string = 'uiSrMode2';
/** 第二百九十轮：**「绿框」显示开关**的持久化 key（预设关；无记录 = false）。 */
export const POS_KEY_UI_FACEBOX: string = 'uiFaceBox';
/** 第二百九十九轮：**缩放单选组（适配宽度 / 适配高度 / 自动适配 / 1:1）的持久化 key**。
 *  · 存的是动作码字符串（pmZoomSelOf 校验脏值），默认「自动适配」（pmFitAuto）；
 *  · 用户在菜单里拨任一缩放开关，selectZoomMode 变更即存，重开由 restoreUiState 读回，
 *    连同 fitMode 一起恢复 ⇒ 菜单勾选与画面几何一致。 */
export const POS_KEY_UI_ZOOM: string = 'uiZoomSel';
/** 第三百一十轮：**「浏览统计」总开关**的持久化 key（预设关；无记录 = false）。
 *  · 只存严格布尔；读取失败 / 缺失 / 脏值统一由 gazeStatsNormalizedOf 回退 false；
 *  · 恢复时同时把功能运行状态对齐（停心跳 / 起心跳），保证开关与实际行为一致。 */
export const POS_KEY_UI_GAZE: string = 'uiGazeStats';
/** 第三百一十轮：**缓存目录元数据**（每层每条的大小 / 修改时间）的独立持久化 key。
 *  · 与 POS_KEY_UPCACHE 分开存：老版本只有后者，缺这个 key 即「无元数据」，回退 -1 / 0；
 *  · 纯可打印文本，与 upcache 同批同脏标记写盘，绝不改动 R30 编解码格式与既有契约。 */
export const POS_KEY_UPCACHE_META: string = 'lastUpCacheMeta';
/** 第三百一十一轮：**目录内含档案数量**的独立持久化 key（R311 治本）。
 *  · R64 的「N 项」原先只有会话内 Map，退出重开即全丢、靠空闲心跳逐个 listFile 重算；
 *  · 与 POS_KEY_UPCACHE / POS_KEY_UPCACHE_META 分开存：缺 key = 老版本 / 首次运行，
 *    解码得空数组 ⇒ 回退 R64 既有「…」+ 空闲补扫，绝不改变任何既有恢复行为；
 *  · 纯可打印文本，与 upcache 共用 upCacheDirty 同批写盘，零新增写盘点。 */
export const POS_KEY_DIRCOUNT_CACHE: string = 'lastDirCountCache';

/** 第三百一十二轮：应用缓存（R42 目录整表 LRU）的持久化长期存储原文。
 *  · 与 POS_KEY_UPCACHE / POS_KEY_UPCACHE_META / POS_KEY_DIRCOUNT_CACHE 分开存：
 *    缺 key = 老版本 / 首次运行，解码得「命中 0 + 空层集合」，回退 R42 内存 LRU；
 *  · 内容是全可打印文本，含跨会话累计命中数与各层完整左栏行；
 *  · 占用超过 100MB 时由 common/AppCache.ts 的回卷真值源自动淘汰最旧层。 */
export const POS_KEY_APP_CACHE: string = 'lastAppCache';
/** 上次用 picker 选过的**原始目录 URI**（持久授权的根）。
 *  重开时先 fileShare.activatePermission(它)，再恢复快照 → 直接出图。
 *  老版本没有这个 key → 没有持久授权，退回「探测 + 只读名单态」。 */
export const POS_KEY_DIR: string = 'lastDirUri';
/** 第十轮：上次恢复以失败告终的目录标记（小 key，只存一个短 uri）。
 *  重开时若与本次要恢复的目录吻合，说明又是同一个死路径 —— 零 IO、零等待直接放弃。
 *  用户重新选到目录后立即清空，绝不误伤正常恢复。 */
export const POS_KEY_DEAD: string = 'deadDirUri';
/** 第三十轮：上次退出时的**实际浏览层级**（browseBase 的持久化形态）。
 *  只有当它与 lastDirUri（picker 授权根）同层或在其之下时才会被采纳 ——
 *  重启后「往上层」从用户真正所在的目录起算，而不是从授权根跳级。 */
export const POS_KEY_BROWSE: string = 'lastBrowseBase';
/** 第三十轮：多层目录清单快照（R29 upDirCache 的持久化形态，行式文本）。
 *  重启后父目录仍列不出来时，APP 内清单能还原上次见过的全部兄弟目录。 */
export const POS_KEY_UPCACHE: string = 'lastUpCache';
/** 第三十六轮：上次退出是否停在「目录浏览态且本层零图片」。
 *  只存一个字符 '1' / ''，绝不引入 XML 非法控制字符（R31 教训）。
 *  目录位置是独立于图片的纯字符串信息：整条落盘 / 恢复链都不该挂靠 LastPos。 */
export const POS_KEY_DIRCTX: string = 'lastDirCtx';
/** 第六十四轮：目录「内容量」缓存有效期（ms）的独立小 key。
 *  读回后经 dcTtlClampOf 夹界；缺省 / 脏值一律用 DC_TTL_DEFAULT_MS。
 *  ⚠️ 只存一个整数，不碰既有位置记忆 / 快照 key，启动读 prefs 的量不变。 */
export const POS_KEY_DC_TTL: string = 'dirCountTtlMs';
/** 第三百一十七轮：左栏「书签1」保存的目录路径（独立小 key，空串 = 未设置）。
 *  · 只存一条目录路径原文（与「当前目录」同源 = browseBase），重启后书签还在；
 *  · 缺 key / 读失败一律回退空串（未设置），绝不把未设置误判成已设置。 */
export const POS_KEY_BOOKMARK1: string = 'bookmark1Dir';
/** 第三百一十八轮：书签2 / 书签3 的独立小 key（与书签1 并列，各自一行路径）。
 *  · 同名规则：bookmark2Dir / bookmark3Dir；互不覆盖，可同时有值；缺 key = 未设置。 */
export const POS_KEY_BOOKMARK2: string = 'bookmark2Dir';
export const POS_KEY_BOOKMARK3: string = 'bookmark3Dir';
/** Ctrl+D 诊断层里循环切换的 TTL 预设档（毫秒）：1 分 / 5 分 / 15 分 / 1 小时。 */
export const DC_TTL_PRESETS: number[] = [60000, 300000, 900000, 3600000];
/** 用户主动「往上层」时最多真实列举多少个同层 URI 写法。
 *  dirCandidates 每个父级约 6 种写法、同层候选通常数个，64 已远超实际规模；
 *  这里只是 NAS 上的无界放大护栏，绝不截掉真实存在的兄弟目录。 */
export const UP_EXPLORE_MAX_FORMS: number = 64;
/** 快照持久化封顶：preferences 是轻量 KV，层 / 条目 / 总长都设上限，
 *  绝不把启动读 prefs 再拖出一次 appfreeze（历史教训：600 条 uri 就够卡 8 秒）。 */
export const UP_CACHE_SAVE_LEVELS: number = 12;
export const UP_CACHE_SAVE_NAMES: number = 64;
export const UP_CACHE_SAVE_CHARS: number = 12000;
/** 写盘防抖间隔：滚轮连翻时没必要每张都落盘，停手后再存 */
export const POS_SAVE_MS: number = 500;
/** 启动预热推迟多少毫秒再开始解码。首帧渲染 + 窗口初始化那几十毫秒最金贵，
 *  让开这一段再动 decode —— 只解 1 张，也不读快照，不会有 APP_INPUT_BLOCK 风险。 */
export const WARM_DELAY_MS: number = 300;

/** 「上次会话」的图片列表快照：最多存多少条 uri。
 *
 *  ⚠️ 原来 3000 条（15 个 key × 约 10KB）。实测会把**启动**拖死：appfreeze 日志里
 *  主线程卡在 `PreferencesGetValue`（第 7 个，即快照第一块）超过 8 秒 —— 前面 6 个读
 *  小数目的 get 都是毫秒级完成的，只有读快照这一下卡住。preferences 是轻量 KV，
 *  塞几百 KB 进去，光把文件反序列化出来就够让首帧起不来。
 *  600 条对「回到上次」完全够用（它只是兜底，主力路径是重新扫描图库）。 */
export const SNAP_MAX: number = 600;
/** 快照分块大小：preferences 是轻量 KV，不要把几千条塞进一个 key。
 *  分块存成「换行分隔的字符串」，既避开单值过大，也免去 JSON.parse 的类型麻烦。
 *  现在 SNAP_MAX 已降到 600，一块就装得下 —— 启动要把快照读回来时只需 1 次 get。 */
export const SNAP_CHUNK: number = 600;
  /** 【护栏，永远保持 false】启动时是否走旧的「静默重扫图库 / 权限申请」路径。
 *
 *  早期 appfreeze 的真根因就是启动路径上的 PreferencesGetValue + 全量图库扫描：
 *  主线程被卡 8 秒，watchdog 判 APP_INPUT_BLOCK，整个机器冻住。
 *  这条路径**不再使用**，常量保留只是把「绝不能在启动时重扫 / 弹权限框」写死成代码事实。
 *  新的启动恢复走 AUTO_SHOW_LAST_ON_START（见下），只读小 key + 分块快照，绝不重扫。 */
export const AUTO_RESUME_ON_START: boolean = false;

/** 启动时是否自动「显示上次那张相片」（2026-11-11 需求 1）。
 *
 *  保存链路（markPos → flushPos）一直是好的，断的是**启动恢复**：
 *  以前重开 APP 只在空态显示一行「上次看到 …」文字，用户还得自己重新选文件夹。
 *  现在默认 **true**：首帧之后自动把上次的图片显示出来，并尽量恢复整批列表 + 精确落位。
 *
 *  安全边界（每条都是历史踩过的坑，不要放宽）：
 *   · 首帧 / 窗口初始化期间绝不动 preferences —— 恢复排到 RESUME_DELAY_MS 之后；
 *   · 绝不 loadAllGallery() 全量重扫、绝不申请权限、绝不弹选择器（无交互、无 ANR）；
 *   · 只读 1 个小 key（snapCount）+ 分块快照，SNAP_MAX 已降到 600（原 3000 会卡死）；
 *   · 恢复失败 / 授权过期 → 退回「只显示那一张」，UI 不会空白也不会崩；
 *   · 只跑一次（resumeDone），用户已经自己选了东西就立刻让路（不抢视图）。
 *
 *  想关掉自动恢复把它设为 false 即可（回到「只显示提示文字」的旧行为）。 */
export const AUTO_SHOW_LAST_ON_START: boolean = true;
/** 启动恢复推迟多久：必须 > WARM_DELAY_MS（300），让首帧渲染、窗口初始化和
 *  「上次那张」的单张预热都先完成，之后才轮到读快照 / 建列表。 */
export const RESUME_DELAY_MS: number = 900;
/** 第七十七轮：冷启动探测误判授权失效后的「延迟自愈重探」延时。
 *  DocumentsProvider / 目录持久授权常在首帧后几百毫秒才就绪，启动那一次
 *  fs.openSync 失败不代表整批 uri 都打不开；错开这段时间再探一次即可，
 *  不抢恢复关键路径，也不新增任何批量同步 IO。 */
export const RESTORE_HEAL_DELAY_MS: number = 1200;
/** 第七十九轮：只读名单态「目录重列举兜底」的延时。
 *  比 RESTORE_HEAL_DELAY_MS 早 300ms —— 自愈只重探 okUri 一个候选（救不了
 *  「那张被移走」的误判），重列举才是真正能救回预览的那条路，先试它。
 *  仍然远在首帧之后，不抢恢复关键路径。 */
export const READONLY_RELIST_DELAY_MS: number = 900;
/** 重列举最多试几个目录 URI 形态（picker FOLDER 模式返回的形态不统一）。 */
export const RELIST_CAND_MAX: number = 2;
/** 「按目录授权重列举恢复」的诊断标记（不是版本号）。实机状态栏出现 rl1 即带此修复。 */
export const RELIST_TAG: string = 'rl1';
/** 恢复延迟的硬下限（resumeDelaySafe 校验用）：低于这个值一律拒绝调度，
 *  防止以后有人把 RESUME_DELAY_MS 调太小，把恢复又塞回启动关键路径。 */
export const RESUME_MIN_SAFE_MS: number = 600;
export const SNAP_KEY_COUNT: string = 'snapCount';
export const SNAP_KEY_PREFIX: string = 'snap_';   // snap_0 / snap_1 / …
/** 旧格式最多会留下多少块（3000 / 200 = 15）—— 用于首写时把历史残留清理掉 */
export const OLD_SNAP_CHUNKS: number = 15;

/** 会话状态持久化（2026-11-12 第六轮）：档案元数据 / 窗口大小位置 / 左栏收起态。
 *  全部是**小 key**，与位置记忆共用同一份 preferences，绝不新增大 value、
 *  绝不把恢复动作塞回启动关键路径（历史 appfreeze 的根因）。 */
export const META_KEY_PREFIX: string = 'snapMeta_';    // 与 snap_N 一一对应的「体积,日期」块
export const WIN_KEY_RECT: string = 'winRect';          // 'left,top,width,height'（px）
export const WIN_KEY_COLLAPSED: string = 'listCollapsed'; // 1 = 收起；0 / 缺失 = 展开
/** 第七轮：窗口形态小 key。1 = 退出前是最大化（含系统 FULL_SCREEN 形态）；
 *  0 / 缺失 = 自由窗口。与 winRect 分开存：最大化时不能被 rect 恢复打回普通尺寸。 */
export const WIN_KEY_MAXIMIZED: string = 'winMaximized';
/** 第一百零八轮：用户拖拽设定的左栏展开宽（vp）。0 / 缺失 = 没拖过 → 走自适应。
 *  与 winRect / listCollapsed 同批同步落盘，重启后先读回再交给 SidebarSplit 夹取。 */
export const WIN_KEY_SIDEBAR_W: string = 'sidebarW';
/** 第一百一十轮：收起态被拖出来的宽度（vp）。收起态也能拖，所以必须独立记忆 ——
 *  否则「展开 500 / 收起 140」会互相覆盖。0 = 没拖过 → 按可见内容自适应。 */
export const WIN_KEY_SIDEBAR_CW: string = 'sidebarCollapsedW';
export const WIN_MIN_W: number = 320;
export const WIN_MIN_H: number = 240;
export const WIN_MAX_W: number = 16384;
export const WIN_MAX_H: number = 16384;
/** 拖窗口时窗口 rect 的防抖写盘间隔：不必每帧写 preferences。 */
export const WIN_RECT_SAVE_MS: number = 600;
/** 启动恢复窗口 rect 的延迟：与 RESUME_DELAY_MS 同源，避开首帧 watchdog。
 *  官方 FAQ 明确 aboutToAppear 阶段拿到的 windowRect 可能不准，必须等窗口可见之后再取/设。 */
export const WIN_RECT_RESTORE_MS: number = 900;
/** 窗口实例由 EntryAbility 异步放进 AppStorage：短延时重试次数 / 间隔。 */
export const WIN_RECT_RETRY_MAX: number = 2;
export const WIN_RECT_RETRY_MS: number = 120;

/** 图片来源名（用于判断能否自动恢复：「图库全部」可以静默重扫，选择器类必须用户操作） */
export const SRC_ALL: string = '图库全部';

/** 上次浏览位置 */
export interface LastPos {
  idx: number;    // 上次停在第几张（0 基）
  uri: string;    // 那张图的 uri（优先用它定位）
  name: string;   // 文件名（仅用于提示文案）
  count: number;  // 当时列表总数（用于判断是不是同一批）
  src: string;    // 当时的图片来源
}

/** 第三十七轮：文本预览的行数据源。与 GalleryDataSource 同口径 —— 十几万行文本
 *  只把「原始行字符串」放在普通数组里，靠 LazyForEach 按需创建可见行节点；
 *  reload() 统一通知 onDataReloaded，换文件时不会残留旧节点。 */
export class TextLineSource implements IDataSource {
  private lines: Array<string> = [];
  private listeners: DataChangeListener[] = [];

  totalCount(): number {
    return this.lines.length;
  }

  getData(index: number): string {
    return this.lines[index];
  }

  registerDataChangeListener(listener: DataChangeListener): void {
    const i: number = this.listeners.indexOf(listener);
    if (i < 0) {
      this.listeners.push(listener);
    }
  }

  unregisterDataChangeListener(listener: DataChangeListener): void {
    const i: number = this.listeners.indexOf(listener);
    if (i >= 0) {
      this.listeners.splice(i, 1);
    }
  }

  reload(list: Array<string>): void {
    this.lines = list;
    for (let i = 0; i < this.listeners.length; i++) {
      this.listeners[i].onDataReloaded();
    }
  }
}

