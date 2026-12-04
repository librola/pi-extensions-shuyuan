import { statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { truncateTail, type ExtensionAPI, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { getKeybindings, isKeyRelease, Key, matchesKey, replaceControlCharacters, truncateToWidth, type Component, type TUI } from "@earendil-works/pi-tui";
import type { JobManager, JobSnapshot, JobStatus } from "./jobs.ts";
import { formatDuration } from "./jobs-widget.ts";

export const WEB_CLAIM_CHANNEL = "pi-web/v1/claim-ui";
const CARD_FILE_NAME = "jobs-panel-card.ts";
const MAX_PROPS_JSON_CHARS = 58 * 1024;
const OUTPUT_TAIL_BYTES = 16 * 1024;
const OUTPUT_TAIL_LINES = 200;

export interface JobsPanelItem {
  id: string;
  command: string;
  status: JobStatus;
  background: boolean;
  started_at: number;
  ended_at?: number;
  exit_code?: number;
  hard_timeout?: number;
  error?: string;
  output_bytes: number;
  output_path: string;
}

export interface JobsPanelSelectedDetail extends JobsPanelItem {
  cwd: string;
  output: string;
  truncated: boolean;
  outputError?: string;
}

export interface JobsPanelNotice {
  kind: "info" | "error";
  text: string;
}

export interface JobsPanelProps {
  now: number;
  runningCount: number;
  runningBackgroundCount: number;
  totalCount: number;
  jobs: JobsPanelItem[];
  selectedId: string | null;
  selected: JobsPanelSelectedDetail | null;
  notice?: JobsPanelNotice;
}

type SourceInfoLike = { path?: unknown; origin?: unknown; baseDir?: unknown };

function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function isDirectoryPath(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

/** 按 Pi Web ADR 0008 的规则计算命令扩展的根目录，兼容独立包、monorepo 根包与单文件加载。 */
export function resolveWebCardRoot(sourceInfo: unknown, isDirectory: (path: string) => boolean = isDirectoryPath): string | null {
  if (!sourceInfo || typeof sourceInfo !== "object") return null;
  const { path, origin, baseDir } = sourceInfo as SourceInfoLike;
  if (typeof path !== "string" || !path || path.startsWith("builtin:") || (path.startsWith("<") && path.endsWith(">")) || !isAbsolute(path)) return null;
  if (origin === "package" && typeof baseDir === "string" && isAbsolute(baseDir) && (baseDir === path || isWithin(baseDir, path))) {
    return baseDir;
  }
  return isDirectory(path) ? path : dirname(path);
}

/** 根据当前加载方式解析卡片相对路径，确保 Pi Web 在任意安装形态下都能定位到卡片模块。 */
export function resolveJobsPanelCardEntry(pi: Pick<ExtensionAPI, "getCommands">, cardFile = resolve(dirname(fileURLToPath(import.meta.url)), CARD_FILE_NAME)): string {
  const commands = typeof pi.getCommands === "function" ? pi.getCommands() : [];
  const command = commands.find(item => item.name === "bash-jobs");
  const root = resolveWebCardRoot(command?.sourceInfo);
  if (root && isWithin(root, cardFile)) {
    return `./${relative(root, cardFile).replace(/\\/g, "/")}`;
  }
  return `./src/${CARD_FILE_NAME}`;
}

function clipText(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

function sortJobs(list: JobSnapshot[]): JobSnapshot[] {
  return [...list].sort((a, b) => {
    const aRunning = a.status === "running" ? 1 : 0;
    const bRunning = b.status === "running" ? 1 : 0;
    if (aRunning !== bRunning) return bRunning - aRunning;
    const aTime = a.status === "running" ? a.started_at : (a.ended_at ?? a.started_at);
    const bTime = b.status === "running" ? b.started_at : (b.ended_at ?? b.started_at);
    return bTime - aTime;
  });
}

function toPanelItem(job: JobSnapshot, commandMaxChars = 240): JobsPanelItem {
  return {
    id: job.id,
    command: clipText(job.command, commandMaxChars),
    status: job.status,
    background: job.background,
    started_at: job.started_at,
    ...(job.ended_at !== undefined ? { ended_at: job.ended_at } : {}),
    ...(job.exit_code !== undefined ? { exit_code: job.exit_code } : {}),
    ...(job.hard_timeout !== undefined ? { hard_timeout: job.hard_timeout } : {}),
    ...(job.error ? { error: clipText(job.error, 400) } : {}),
    output_bytes: job.output_bytes,
    output_path: job.output_path,
  };
}

/** 确保传给 Pi Web 卡片的 JSON 始终低于 64 KiB 上限，避免超限触发扩展错误。 */
export function boundPanelProps(props: JobsPanelProps): JobsPanelProps {
  let serialized = JSON.stringify(props);
  if (serialized.length <= MAX_PROPS_JSON_CHARS) return props;
  if (props.selected && props.selected.output.length > 0) {
    let keep = props.selected.output.length;
    while (serialized.length > MAX_PROPS_JSON_CHARS && keep > 0) {
      const excess = serialized.length - MAX_PROPS_JSON_CHARS;
      // 单个控制字符在 JSON 中最多膨胀为 6 字符（\u0001），按 6 倍估算步长可尽量保留末尾原文。
      keep = Math.max(0, keep - Math.max(64, Math.ceil(excess / 6)));
      props.selected.output = keep > 0 ? props.selected.output.slice(-keep) : "";
      props.selected.truncated = true;
      serialized = JSON.stringify(props);
    }
  }
  if (serialized.length > MAX_PROPS_JSON_CHARS) {
    for (const item of props.jobs) item.command = clipText(item.command, 80);
    if (props.selected) props.selected.command = clipText(props.selected.command, 200);
  }
  return props;
}

class JobsPanelComponent implements Component {
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly getProps: () => JobsPanelProps;
  private readonly onToggleExpand: (id: string) => void;
  private readonly onRefresh: () => void;
  private readonly onStop: (id: string) => void;
  private readonly onBackground: (id: string) => void;
  private readonly onClose: () => void;
  private cursorId: string | null = null;
  private confirmStopId: string | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private disposed = false;

  constructor(options: {
    tui: TUI;
    theme: Theme;
    getProps: () => JobsPanelProps;
    onToggleExpand: (id: string) => void;
    onRefresh: () => void;
    onStop: (id: string) => void;
    onBackground: (id: string) => void;
    onClose: () => void;
  }) {
    this.tui = options.tui;
    this.theme = options.theme;
    this.getProps = options.getProps;
    this.onToggleExpand = options.onToggleExpand;
    this.onRefresh = options.onRefresh;
    this.onStop = options.onStop;
    this.onBackground = options.onBackground;
    this.onClose = options.onClose;
  }

  syncTimer(hasRunning: boolean): void {
    if (this.disposed) return;
    if (hasRunning && !this.timer) {
      this.timer = setInterval(() => {
        if (this.disposed) return;
        try { this.tui.requestRender(); } catch { this.stopTimer(); }
      }, 1000);
      this.timer.unref();
    } else if (!hasRunning && this.timer) {
      this.stopTimer();
    }
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private resolveCursorIndex(props: JobsPanelProps): number {
    if (!props.jobs.length) { this.cursorId = null; return -1; }
    if (!this.cursorId || !props.jobs.some(job => job.id === this.cursorId)) {
      this.cursorId = props.selectedId && props.jobs.some(job => job.id === props.selectedId)
        ? props.selectedId
        : props.jobs[0]!.id;
    }
    return Math.max(0, props.jobs.findIndex(job => job.id === this.cursorId));
  }

  render(width: number): string[] {
    if (this.disposed) return [];
    const props = this.getProps();
    this.syncTimer(props.runningCount > 0);
    // 第一行文字决定 Pi Web 右侧标签标题；仅随运行中后台任务数变化，不按秒抖动。
    const title = props.runningBackgroundCount > 0 ? `Bash Jobs (${props.runningBackgroundCount})` : "Bash Jobs";
    const lines: string[] = [
      this.theme.fg("accent", title),
      this.theme.fg("dim", `Running: ${props.runningCount} (${props.runningBackgroundCount} BG) · Total: ${props.totalCount} · ↑↓ select · Enter expand · x stop · b background · r refresh · Esc close`),
    ];
    if (props.notice) {
      lines.push(this.theme.fg(props.notice.kind === "error" ? "error" : "accent", replaceControlCharacters(props.notice.text)));
    }
    if (!props.jobs.length) {
      lines.push("", this.theme.fg("muted", "No bash jobs in this session."));
      return lines.map(line => truncateToWidth(line, width));
    }
    lines.push("");
    const cursorIndex = this.resolveCursorIndex(props);
    const maxList = Math.min(props.jobs.length, 10);
    const start = Math.max(0, Math.min(cursorIndex - Math.floor(maxList / 2), props.jobs.length - maxList));
    for (const job of props.jobs.slice(start, start + maxList)) {
      const isCursor = job.id === this.cursorId;
      const isExpanded = job.id === props.selectedId && props.selected?.id === job.id;
      const marker = isCursor ? ">" : " ";
      const twisty = isExpanded ? "▾" : "▸";
      const end = job.status === "running" ? props.now : (job.ended_at ?? props.now);
      const elapsed = formatDuration(Math.max(0, Math.floor((end - job.started_at) / 1000)));
      const exit = job.exit_code !== undefined ? ` exit ${job.exit_code}` : "";
      const limit = job.hard_timeout !== undefined ? ` · limit ${formatDuration(job.hard_timeout)}` : "";
      const command = replaceControlCharacters(job.command.replace(/[\r\n]+/g, " "));
      const row = `${marker} ${twisty} ${job.id} ${job.background ? "BG" : "FG"} ${job.status}${exit} ${elapsed}${limit}  ${command}`;
      lines.push(isCursor ? this.theme.fg("accent", row) : row);
      if (this.confirmStopId === job.id && job.status === "running") {
        lines.push(this.theme.fg("warning", `    Stop ${job.id} and its process tree? Press y to confirm, any other key to cancel.`));
      }
      // 详情和输出原地展开在对应任务下方，而不是固定堆在列表底部。
      if (isExpanded && props.selected) {
        const detail = props.selected;
        lines.push(this.theme.fg("dim", `    Log: ${detail.output_path}`));
        if (detail.outputError) {
          lines.push(this.theme.fg("muted", `    ${replaceControlCharacters(detail.outputError)}`));
        } else {
          const outputLines = (detail.output || (detail.status === "running" ? "(no output yet)" : "(no output)")).split(/\r?\n/);
          for (const line of outputLines.slice(-12)) {
            lines.push(this.theme.fg("muted", `    ${replaceControlCharacters(line)}`));
          }
        }
      }
    }
    return lines.map(line => truncateToWidth(line, width));
  }

  handleInput(data: string): void {
    if (this.disposed || isKeyRelease(data)) return;
    const props = this.getProps();
    if (this.confirmStopId) {
      const target = this.confirmStopId;
      this.confirmStopId = null;
      if (data === "y" || data === "Y") this.onStop(target);
      else this.tui.requestRender();
      return;
    }
    const keys = getKeybindings();
    if (matchesKey(data, Key.escape) || keys.matches(data, "tui.select.cancel") || data === "q") {
      this.onClose();
      return;
    }
    if (data === "r") { this.onRefresh(); return; }
    const index = this.resolveCursorIndex(props);
    if (index < 0) return;
    if (keys.matches(data, "tui.select.up") || data === "k") {
      const next = props.jobs[Math.max(0, index - 1)];
      if (next) { this.cursorId = next.id; this.tui.requestRender(); }
      return;
    }
    if (keys.matches(data, "tui.select.down") || data === "j") {
      const next = props.jobs[Math.min(props.jobs.length - 1, index + 1)];
      if (next) { this.cursorId = next.id; this.tui.requestRender(); }
      return;
    }
    const current = props.jobs[index];
    if (!current) return;
    if (matchesKey(data, Key.enter) || data === " ") {
      this.onToggleExpand(current.id);
      return;
    }
    if (current.status !== "running") return;
    if (data === "x" || data === "s") {
      this.confirmStopId = current.id;
      this.tui.requestRender();
      return;
    }
    if (data === "b" && !current.background) {
      this.onBackground(current.id);
    }
  }

  invalidate(): void {}
  dispose(): void { this.disposed = true; this.stopTimer(); }
}

export interface JobsPanelController {
  readonly isOpen: boolean;
  open(ctx: ExtensionContext): Promise<void>;
  notifyChanged(): void;
  close(): void;
}

type PanelHandle = { requestRender: () => void; close: () => void; syncTimer: (running: boolean) => void };

/** 管理当前会话唯一的任务面板：CLI 下渲染交互式 TUI，Pi Web 0.21+ 下作为右侧面板卡片打开。 */
export function createJobsPanelController(
  pi: ExtensionAPI,
  getJobs: () => JobManager,
  onChanged: () => void,
  options?: { now?: () => number; cardFile?: string },
): JobsPanelController {
  const now = options?.now ?? Date.now;
  let openHandle: PanelHandle | null = null;
  let selectedId: string | null = null;
  let notice: JobsPanelNotice | undefined;

  const buildProps = (): JobsPanelProps => {
    const jobs = getJobs();
    const sorted = sortJobs(jobs.list());
    const runningCount = sorted.filter(job => job.status === "running").length;
    const runningBackgroundCount = sorted.filter(job => job.background && job.status === "running").length;
    if (selectedId && !sorted.some(job => job.id === selectedId)) {
      selectedId = null;
    }
    const target = selectedId ? sorted.find(job => job.id === selectedId) : undefined;
    let selected: JobsPanelSelectedDetail | null = null;
    if (target) {
      let output = "";
      let truncated = false;
      let outputError: string | undefined;
      try {
        const snapshot = jobs.output(target.id, OUTPUT_TAIL_BYTES);
        const tail = truncateTail(snapshot.output, { maxBytes: OUTPUT_TAIL_BYTES, maxLines: OUTPUT_TAIL_LINES });
        output = tail.content;
        truncated = snapshot.truncated || tail.truncated;
      } catch (error) {
        outputError = error instanceof Error ? error.message : "Unable to read job output.";
      }
      selected = {
        ...toPanelItem(target, 2000),
        cwd: target.cwd,
        output,
        truncated,
        ...(outputError ? { outputError } : {}),
      };
    }
    return boundPanelProps({
      now: now(),
      runningCount,
      runningBackgroundCount,
      totalCount: sorted.length,
      jobs: sorted.map(job => toPanelItem(job)),
      selectedId,
      selected,
      ...(notice ? { notice } : {}),
    });
  };

  const triggerRender = () => {
    if (!openHandle) return;
    try {
      const running = getJobs().list().some(job => job.status === "running");
      openHandle.syncTimer(running);
      openHandle.requestRender();
    } catch {
      // 宿主或会话清理期间忽略渲染异常。
    }
  };

  const stopJob = async (id: string) => {
    try {
      const stopped = await getJobs().stop(id);
      notice = { kind: "info", text: `Job ${stopped.id}: ${stopped.status}.` };
      onChanged();
    } catch (error) {
      notice = { kind: "error", text: error instanceof Error ? error.message : "Failed to stop job." };
    }
    triggerRender();
  };

  const backgroundJob = (id: string) => {
    try {
      const jobId = getJobs().background(id);
      notice = { kind: "info", text: `Moved ${jobId} to background.` };
      onChanged();
    } catch (error) {
      notice = { kind: "error", text: error instanceof Error ? error.message : "Failed to move job to background." };
    }
    triggerRender();
  };

  const handleMessage = (raw: unknown) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const message = raw as { type?: unknown; id?: unknown };
    if (message.type === "refresh") {
      notice = undefined;
      triggerRender();
      return;
    }
    if (message.type === "select") {
      if (message.id === null) {
        selectedId = null;
        notice = undefined;
        triggerRender();
      } else if (typeof message.id === "string" && message.id) {
        selectedId = message.id;
        notice = undefined;
        triggerRender();
      }
      return;
    }
    if (typeof message.id !== "string" || !message.id) return;
    if (message.type === "stop") {
      void stopJob(message.id);
    } else if (message.type === "background") {
      backgroundJob(message.id);
    }
  };

  return {
    get isOpen() { return openHandle !== null; },
    async open(ctx: ExtensionContext) {
      if (openHandle) {
        triggerRender();
        if (ctx.hasUI) ctx.ui.notify("Bash jobs panel is already open.", "info");
        return;
      }
      notice = undefined;
      let active: PanelHandle | null = null;
      try {
        await ctx.ui.custom<void>((tui, theme, _keybindings, done) => {
          const entry = resolveJobsPanelCardEntry(pi, options?.cardFile);
          // 必须在工厂同步阶段发出 claim，Pi Web 才能把本次 custom() 绑定为右侧面板卡片。
          pi.events.emit(WEB_CLAIM_CHANNEL, {
            entry,
            placement: "panel",
            props: buildProps,
            onMessage: handleMessage,
          });
          const component = new JobsPanelComponent({
            tui,
            theme,
            getProps: buildProps,
            onToggleExpand: id => { selectedId = selectedId === id ? null : id; notice = undefined; triggerRender(); },
            onRefresh: () => { notice = undefined; triggerRender(); },
            onStop: id => { void stopJob(id); },
            onBackground: id => { backgroundJob(id); },
            onClose: () => done(),
          });
          active = {
            requestRender: () => tui.requestRender(),
            close: () => done(),
            syncTimer: running => component.syncTimer(running),
          };
          openHandle = active;
          return component;
        });
      } finally {
        if (openHandle === active) openHandle = null;
      }
    },
    notifyChanged() {
      triggerRender();
    },
    close() {
      const current = openHandle;
      openHandle = null;
      try { current?.close(); } catch { /* 清理阶段忽略关闭异常 */ }
    },
  };
}
