/**
 * services/GazeLibraryStore.ts —— 图案资料库的持久化层（文件 IO 唯一出口）
 *
 *  存放位置（需求：「资料库存放在软件的资料夹内」）：
 *    <应用 filesDir>/library/gaze-library.json
 *  即软件沙箱的资料夹（library 子目录）。首次保存时目录不存在会**自动创建**；
 *  连目录都建不了时返回 GR_NO_DIR，让调用方给出明确提示而不是静默吞掉。
 *
 *  读写策略：
 *    · 写：临时文件 + rename 原子替换（先写 `gaze-library.json.tmp`，再 rename 覆盖）
 *          —— 写一半被杀进程也不会留下半截 JSON 把库弄坏；
 *    · 读：内容坏（非 JSON / 结构不对）→ 不崩，降级为空库，并标记 corrupted=true；
 *          读取调用方可以据此提示「库已损坏，将按空库继续写入」；
 *    · 去重：parseLibrary 会按 id 合并重复记录；
 *    · 不抛：所有异常 catch 成结果码（GR_*），绝不把异常抛给 UI 线程。
 *
 *  依赖方向：services → common/GazeLibrary（纯逻辑）+ @kit.CoreFileKit 的 fileIo。
 *  本文件不持有 UI 状态；Index 只负责调用并把结果码翻成状态栏文案。
 */

import { fileIo } from '@kit.CoreFileKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  GazeRecord, GAZE_LIB_DIR, GAZE_LIB_FILE, GAZE_LIB_VERSION,
  parseLibrary, serializeLibrary, mergeLibraries, normalizeRecord,
  GR_OK, GR_EMPTY_ID, GR_BAD_MS, GR_NOT_FOUND, GR_BAD_JSON, GR_NO_DIR, GR_IO_FAIL
} from '../common/GazeLibrary';

const DOMAIN: number = 0x1E01;
const TAG: string = 'PikanGaze';

/** 一次操作的结果：ok=false 时 reason 是 GR_* 码，hint 是给状态栏的中文提示。 */
export interface GazeStoreResult {
  ok: boolean;
  code: number;
  hint: string;
}

/** 把结果码翻成状态栏文案（UI 只做这一层翻译，不各自造文案）。 */
export function gazeStoreHintOf(code: number, msg?: string): string {
  if (code === GR_OK) {
    return msg !== undefined && msg.length > 0 ? msg : '已保存';
  }
  if (code === GR_NO_DIR) {
    return '图案资料库目录不可用（无法创建 library 资料夹）';
  }
  if (code === GR_IO_FAIL) {
    return '图案资料库读写失败（稍后会重试）';
  }
  if (code === GR_BAD_JSON) {
    return '图案资料库文件损坏（已按空库继续）';
  }
  if (code === GR_NOT_FOUND) {
    return '图案记录不存在';
  }
  if (code === GR_EMPTY_ID) {
    return '图案标识为空，未记录';
  }
  if (code === GR_BAD_MS) {
    return '停留时长非法，未记录';
  }
  return '图案资料库操作失败';
}

/** 启动 / 读路径：读到的库 + 状态（不抛任何异常）。 */
export interface GazeLoadOutcome {
  records: Array<GazeRecord>;
  ok: boolean;
  /** 文件不存在（首次使用）→ ok=true 且空库，不算错。 */
  missing: boolean;
  /** 文件损坏（存在但解析失败）→ 空库 + failed=true。 */
  corrupted: boolean;
  code: number;
}

/**
 * 资料库文件存储。单个实例（Index 里惰性建一个）按路径工作，便于测试注入根目录。
 */
export class GazeLibraryStore {
  private baseDir: string = '';

  /** 注入资料夹根目录（通常是 context.filesDir；测试里给临时目录）。
   *  目录名由 GAZE_LIB_DIR 决定（filesDir/library）。 */
  setBaseDir(dir: string): void {
    this.baseDir = dir;
  }

  /** 当前资料夹完整路径（未设置根目录时返回空串）。 */
  dirPath(): string {
    if (this.baseDir.length === 0) {
      return '';
    }
    return joinPath(this.baseDir, GAZE_LIB_DIR);
  }

  /** 资料库文件完整路径。 */
  filePath(): string {
    const d: string = this.dirPath();
    return d.length > 0 ? joinPath(d, GAZE_LIB_FILE) : '';
  }

  /**
   * 确保资料夹存在（「资料夹不存在」异常处理）：
   *  · 目录已在 → true；
   *  · 不存在 → 尝试 mkdirSync(recursion)；建成功 → true；建失败 → false。
   *  绝不抛异常。
   */
  ensureDir(): boolean {
    const d: string = this.dirPath();
    if (d.length === 0) {
      return false;
    }
    try {
      if (fileIo.accessSync(d)) {
        return true;
      }
      fileIo.mkdirSync(d, true);
      return fileIo.accessSync(d);
    } catch (e) {
      const be: BusinessError = e as BusinessError;
      hilog.warn(DOMAIN, TAG, 'ensureDir failed: %{public}s', JSON.stringify(be));
      // 竞态：别的路径刚建好也视为成功。
      try {
        return fileIo.accessSync(d);
      } catch (e2) {
        return false;
      }
    }
  }

  /** 读库。文件不存在 → 空库 missing=true；文件坏 → 空库 corrupted=true。绝不抛。 */
  load(): GazeLoadOutcome {
    const f: string = this.filePath();
    if (f.length === 0) {
      return { records: [], ok: false, missing: false, corrupted: false, code: GR_NO_DIR };
    }
    try {
      if (!fileIo.accessSync(f)) {
        return { records: [], ok: true, missing: true, corrupted: false, code: GR_OK };
      }
      let text: string = '';
      try {
        text = fileIo.readTextSync(f);
      } catch (eRead) {
        const be: BusinessError = eRead as BusinessError;
        hilog.warn(DOMAIN, TAG, 'load read failed: %{public}s', JSON.stringify(be));
        return { records: [], ok: false, missing: false, corrupted: false, code: GR_IO_FAIL };
      }
      if (text.length === 0) {
        return { records: [], ok: true, missing: false, corrupted: false, code: GR_OK };
      }
      // 解析前先看是不是对象结构（parseLibrary 对坏格式降级为空库）。
      let looksValid: boolean = false;
      try {
        const probe: Object | null = JSON.parse(text) as Object;
        if (probe !== null && probe !== undefined && typeof probe === 'object') {
          const root: Record<string, Object> = probe as Record<string, Object>;
          const arr: Object | undefined = root.records;
          looksValid = arr !== undefined && arr !== null && Array.isArray(arr);
        }
      } catch (eParse) {
        looksValid = false;
      }
      const records: Array<GazeRecord> = parseLibrary(text, Date.now());
      if (!looksValid) {
        // 有内容但不是本库结构 → 当损坏处理（空库 + 标记），别把它当正常空库静默覆盖。
        return { records: records, ok: false, missing: false, corrupted: true, code: GR_BAD_JSON };
      }
      return { records: records, ok: true, missing: false, corrupted: false, code: GR_OK };
    } catch (e) {
      const be: BusinessError = e as BusinessError;
      hilog.warn(DOMAIN, TAG, 'load failed: %{public}s', JSON.stringify(be));
      return { records: [], ok: false, missing: false, corrupted: false, code: GR_IO_FAIL };
    }
  }

  /**
   * 保存（**合并**语义）：把传入记录与磁盘上现有记录合并后写回。
   *  · 磁盘上有同 id 的记录 → 停留累加 / 取更新的时间（避免多会话覆盖）；
   *  · 多实例 / 并发写同一文件时按「后写者合并」降低丢数据的可能；
   *  · 先建目录（不存在就建）→ 写临时文件 → rename 原子替换；
   *  · 失败返回 GR_IO_FAIL / GR_NO_DIR，绝不抛。
   */
  save(records: Array<GazeRecord>): GazeStoreResult {
    const d: string = this.dirPath();
    const f: string = this.filePath();
    if (d.length === 0 || f.length === 0) {
      return { ok: false, code: GR_NO_DIR, hint: gazeStoreHintOf(GR_NO_DIR) };
    }
    if (!this.ensureDir()) {
      return { ok: false, code: GR_NO_DIR, hint: gazeStoreHintOf(GR_NO_DIR) };
    }
    // 合并在内存（纯逻辑）：磁盘上的老记录 ∪ 本次记录。
    let merged: Array<GazeRecord> = records;
    try {
      const disk: GazeLoadOutcome = this.load();
      if (disk.ok && !disk.missing && disk.records.length > 0) {
        merged = mergeLibraries(disk.records, records);
      }
    } catch (e) {
      // 读盘失败不阻断保存：退回只写本次记录。
      merged = records;
    }
    const clean: Array<GazeRecord> = [];
    for (let i = 0; i < merged.length; i++) {
      const nr: GazeRecord | undefined = normalizeRecord(merged[i], Date.now());
      if (nr !== undefined) {
        clean.push(nr);
      }
    }
    const text: string = serializeLibrary(clean, Date.now());
    const tmp: string = f + '.tmp';
    try {
      // 原子写：临时文件 + rename。
      const file: fileIo.File = fileIo.openSync(tmp,
        fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
      try {
        fileIo.writeSync(file.fd, text);
        fileIo.fsyncSync(file.fd);
      } finally {
        fileIo.closeSync(file);
      }
      fileIo.renameSync(tmp, f);
      return { ok: true, code: GR_OK, hint: gazeStoreHintOf(GR_OK) };
    } catch (e) {
      const be: BusinessError = e as BusinessError;
      hilog.warn(DOMAIN, TAG, 'save failed: %{public}s', JSON.stringify(be));
      // 清理半截临时文件（失败也不影响主流程）。
      try {
        if (fileIo.accessSync(tmp)) {
          fileIo.unlinkSync(tmp);
        }
      } catch (e2) {
        // 忽略
      }
      return { ok: false, code: GR_IO_FAIL, hint: gazeStoreHintOf(GR_IO_FAIL) };
    }
  }

  /**
   * 覆盖式保存（清空 / 删除场景）：直接用传入集合重写文件（同样原子替换）。
   * 用于「清空资料库」后必须把空集合写回，不能走合并（合并会把旧记录捞回来）。
   */
  overwrite(records: Array<GazeRecord>): GazeStoreResult {
    const f: string = this.filePath();
    if (f.length === 0) {
      return { ok: false, code: GR_NO_DIR, hint: gazeStoreHintOf(GR_NO_DIR) };
    }
    if (!this.ensureDir()) {
      return { ok: false, code: GR_NO_DIR, hint: gazeStoreHintOf(GR_NO_DIR) };
    }
    const text: string = serializeLibrary(records, Date.now());
    const tmp: string = f + '.tmp';
    try {
      const file: fileIo.File = fileIo.openSync(tmp,
        fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
      try {
        fileIo.writeSync(file.fd, text);
        fileIo.fsyncSync(file.fd);
      } finally {
        fileIo.closeSync(file);
      }
      fileIo.renameSync(tmp, f);
      return { ok: true, code: GR_OK, hint: gazeStoreHintOf(GR_OK) };
    } catch (e) {
      const be: BusinessError = e as BusinessError;
      hilog.warn(DOMAIN, TAG, 'overwrite failed: %{public}s', JSON.stringify(be));
      try {
        if (fileIo.accessSync(tmp)) {
          fileIo.unlinkSync(tmp);
        }
      } catch (e2) {
        // 忽略
      }
      return { ok: false, code: GR_IO_FAIL, hint: gazeStoreHintOf(GR_IO_FAIL) };
    }
  }

  /** 是否存在（便于管理面板提示 / 测试）。不抛。 */
  exists(): boolean {
    const f: string = this.filePath();
    if (f.length === 0) {
      return false;
    }
    try {
      return fileIo.accessSync(f);
    } catch (e) {
      return false;
    }
  }
}

/** 拼路径：兼容尾斜杠。 */
export function joinPath(a: string, b: string): string {
  if (a.length === 0) {
    return b;
  }
  if (b.length === 0) {
    return a;
  }
  if (a.charAt(a.length - 1) === '/') {
    return a + b;
  }
  return a + '/' + b;
}

/** 进程级单例（Index 与测试共用；测试可 new 自己的实例）。 */
export const gazeLibraryStore: GazeLibraryStore = new GazeLibraryStore();

/** 缺省文件标识（诊断用）：版本 + 文件名，一眼看清是哪个库。 */
export function gazeLibraryTagOf(): string {
  return 'gaze-lib-v' + GAZE_LIB_VERSION + '/' + GAZE_LIB_DIR + '/' + GAZE_LIB_FILE;
}
