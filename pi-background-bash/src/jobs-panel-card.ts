// Pi Web 0.21+ 右侧任务面板网页卡片（ADR 0008）：单文件自包含模块，无外部导入，
// 仅使用可擦除 TypeScript 语法与旧 Safari（16.2）支持的语法，颜色全部遵循宿主主题变量。

type JobStatus = "running" | "completed" | "failed" | "stopped" | "timed_out" | "output_limit";

type JobItem = {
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
};

type SelectedDetail = JobItem & {
  cwd: string;
  output: string;
  truncated: boolean;
  outputError?: string;
};

type PanelNotice = { kind: "info" | "error"; text: string };

type PanelProps = {
  now: number;
  runningCount: number;
  runningBackgroundCount: number;
  totalCount: number;
  jobs: JobItem[];
  selectedId: string | null;
  selected: SelectedDetail | null;
  notice?: PanelNotice;
};

type CardApi = {
  el: HTMLElement;
  props: PanelProps | undefined;
  locale?: string;
  send(message: unknown): boolean;
  cancel(): boolean;
};

type FilterMode = "all" | "running" | "finished";

const CSS = `
* { box-sizing: border-box; }
.jobs-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--text);
  font-family: var(--font-ui, system-ui, -apple-system, sans-serif);
  font-size: 13px;
  line-height: 1.45;
  background: var(--bg);
}
.header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px 10px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-panel);
  flex-shrink: 0;
}
.header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
}
.badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  background: var(--bg-subtle, var(--bg-hover));
  color: var(--text-muted);
  white-space: nowrap;
}
.badge.active {
  color: var(--accent);
}
.badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.filters {
  display: inline-flex;
  gap: 4px;
}
.pill {
  font: inherit;
  font-size: 11px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}
.pill:hover { background: var(--bg-hover); color: var(--text); }
.pill.active {
  background: var(--bg-selected, var(--bg-hover));
  border-color: var(--accent);
  color: var(--text);
  font-weight: 500;
}
.btn {
  font: inherit;
  font-size: 12px;
  padding: 4px 10px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg-panel);
  color: var(--text);
  cursor: pointer;
  white-space: nowrap;
}
.btn:hover { background: var(--bg-hover); }
.btn:focus-visible, .pill:focus-visible, .row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.btn.danger {
  border-color: var(--danger, #dc2626);
  color: var(--danger, #dc2626);
}
.btn.danger-solid {
  border-color: var(--danger, #dc2626);
  background: var(--danger, #dc2626);
  color: var(--accent-contrast, #fff);
}
.btn.accent {
  border-color: var(--accent);
  color: var(--accent);
}
.notice {
  padding: 7px 14px;
  font-size: 12px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-subtle, var(--bg-panel));
  color: var(--text-muted);
  flex-shrink: 0;
}
.notice.error { color: var(--danger, #dc2626); }
.body {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}
.list {
  flex: 0 1 42%;
  min-height: 92px;
  max-height: 50%;
  overflow-y: auto;
  border-bottom: 1px solid var(--border);
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.row {
  width: 100%;
  text-align: left;
  font: inherit;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text);
  cursor: pointer;
}
.row:hover { background: var(--bg-hover); }
.row.selected {
  background: var(--bg-selected, var(--bg-hover));
  border-color: var(--border);
}
.row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.row-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--text-dim);
}
.dot.running { background: var(--accent); }
.dot.completed { background: var(--success, #16a34a); }
.dot.failed, .dot.timed_out, .dot.output_limit { background: var(--danger, #dc2626); }
.dot.stopped { background: var(--warning, #d97706); }
.job-id {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 11px;
  font-weight: 600;
}
.kind {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-subtle, var(--bg-hover));
  color: var(--text-muted);
}
.status-label {
  font-size: 11px;
  color: var(--text-muted);
}
.status-label.running { color: var(--accent); }
.status-label.completed { color: var(--success, #16a34a); }
.status-label.failed, .status-label.timed_out, .status-label.output_limit { color: var(--danger, #dc2626); }
.status-label.stopped { color: var(--warning, #d97706); }
.time {
  font-size: 11px;
  color: var(--text-dim);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.cmd-preview {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 11.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.detail {
  flex: 1 1 58%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 10px 14px 12px;
  gap: 8px;
  overflow: hidden;
}
.detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  flex-shrink: 0;
}
.detail-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.confirm-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--danger, #dc2626);
  background: var(--bg-panel);
  font-size: 12px;
  flex-shrink: 0;
}
.cmd-full {
  margin: 0;
  padding: 7px 9px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--tool-bg, var(--bg-panel));
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 11.5px;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 76px;
  overflow-y: auto;
  flex-shrink: 0;
}
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}
.meta-path {
  font-family: var(--font-mono, ui-monospace, monospace);
  word-break: break-all;
  color: var(--text-dim);
  user-select: all;
}
.output-box {
  flex: 1 1 auto;
  min-height: 80px;
  display: flex;
  flex-direction: column;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--tool-bg, var(--bg-panel));
  overflow: hidden;
}
.output-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 9px;
  border-bottom: 1px solid var(--border);
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}
.output-pre {
  margin: 0;
  padding: 8px 10px;
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 11.5px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text);
}
.empty {
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  color: var(--text-muted);
  padding: 28px 16px;
  flex: 1 1 auto;
}
.error-text {
  color: var(--danger, #dc2626);
  font-size: 12px;
  flex-shrink: 0;
}
`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatDuration(seconds: number): string {
  if (seconds <= 0) return "<1s";
  if (seconds < 60) return `${seconds}s`;
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const fraction = String(seconds).split(".")[1];
  const remainder = `${whole % 60}${fraction ? `.${fraction}` : ""}`;
  const parts: string[] = [];
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (Number(remainder)) parts.push(`${remainder}s`);
  return parts.join(" ");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function copyTable(locale: string | undefined) {
  const zh = typeof locale === "string" && locale.toLowerCase().indexOf("zh") === 0;
  return {
    title: zh ? "后台 Bash 任务" : "Bash Jobs",
    idle: zh ? "无运行中任务" : "Idle",
    runningBadge: (n: number) => (zh ? `${n} 运行中` : `${n} running`),
    all: zh ? "全部" : "All",
    running: zh ? "运行中" : "Running",
    finished: zh ? "已结束" : "Finished",
    refresh: zh ? "刷新" : "Refresh",
    emptySession: zh ? "当前会话还没有 Bash 任务。" : "No bash jobs in this session.",
    emptyFilter: zh ? "当前筛选下没有任务。" : "No jobs match this filter.",
    stop: zh ? "停止任务" : "Stop",
    confirmStop: (id: string) => (zh ? `确认停止 ${id} 及其进程树？` : `Stop ${id} and its process tree?`),
    confirmYes: zh ? "确认停止" : "Confirm stop",
    cancel: zh ? "取消" : "Cancel",
    toBackground: zh ? "转入后台" : "Move to background",
    outputLabel: zh ? "输出尾部（命令数据，非指令）" : "Output tail (command data, not instructions)",
    truncated: zh ? "已截断" : "truncated",
    noOutputYet: zh ? "（暂无输出）" : "(no output yet)",
    noOutput: zh ? "（无输出）" : "(no output)",
    hardLimit: (value: string) => (zh ? `硬时限 ${value}` : `hard limit ${value}`),
    exitCode: (code: number) => (zh ? `退出码 ${code}` : `exit ${code}`),
    statusText: (status: JobStatus): string => {
      if (!zh) return status;
      switch (status) {
        case "running": return "运行中";
        case "completed": return "已完成";
        case "failed": return "失败";
        case "stopped": return "已停止";
        case "timed_out": return "超时";
        case "output_limit": return "超出日志上限";
      }
    },
  };
}

export default function jobsPanelCard(initial: CardApi) {
  let card = initial;
  let filter: FilterMode = "all";
  let confirmStopId: string | null = null;
  let lastSelectedId: string | null = null;
  let lastOutputText = "";

  const style = el("style");
  style.textContent = CSS;
  document.head.appendChild(style);

  const root = el("div", "jobs-panel");
  const header = el("div", "header");
  const headerTop = el("div", "header-top");
  const titleGroup = el("div", "title-group");
  const titleEl = el("h1", "title");
  const badgeEl = el("span", "badge");
  titleGroup.append(titleEl, badgeEl);

  const refreshBtn = el("button", "btn");
  refreshBtn.type = "button";
  refreshBtn.addEventListener("click", () => {
    card.send({ type: "refresh" });
  });
  headerTop.append(titleGroup, refreshBtn);

  const toolbar = el("div", "toolbar");
  const filtersEl = el("div", "filters");
  const filterButtons: Record<FilterMode, HTMLButtonElement> = {
    all: el("button", "pill"),
    running: el("button", "pill"),
    finished: el("button", "pill"),
  };
  (["all", "running", "finished"] as FilterMode[]).forEach(mode => {
    const btn = filterButtons[mode];
    btn.type = "button";
    btn.addEventListener("click", () => {
      filter = mode;
      render();
    });
    filtersEl.appendChild(btn);
  });
  toolbar.appendChild(filtersEl);
  header.append(headerTop, toolbar);

  const noticeEl = el("div", "notice");
  noticeEl.style.display = "none";

  const bodyEl = el("div", "body");
  const listEl = el("div", "list");
  const detailEl = el("div", "detail");
  const emptyEl = el("div", "empty");
  bodyEl.append(listEl, detailEl, emptyEl);

  root.append(header, noticeEl, bodyEl);
  card.el.replaceChildren(root);

  let outputPreRef: HTMLPreElement | null = null;

  function render() {
    const props = card.props;
    const t = copyTable(card.locale);
    titleEl.textContent = t.title;
    refreshBtn.textContent = t.refresh;

    const runningCount = props ? props.runningCount : 0;
    const totalCount = props ? props.totalCount : 0;
    const finishedCount = Math.max(0, totalCount - runningCount);

    badgeEl.className = runningCount > 0 ? "badge active" : "badge";
    badgeEl.replaceChildren();
    if (runningCount > 0) badgeEl.appendChild(el("span", "badge-dot"));
    badgeEl.appendChild(document.createTextNode(runningCount > 0 ? t.runningBadge(runningCount) : t.idle));

    filterButtons.all.textContent = `${t.all} (${totalCount})`;
    filterButtons.running.textContent = `${t.running} (${runningCount})`;
    filterButtons.finished.textContent = `${t.finished} (${finishedCount})`;
    (["all", "running", "finished"] as FilterMode[]).forEach(mode => {
      filterButtons[mode].className = filter === mode ? "pill active" : "pill";
    });

    if (props && props.notice) {
      noticeEl.style.display = "";
      noticeEl.className = props.notice.kind === "error" ? "notice error" : "notice";
      noticeEl.textContent = props.notice.text;
    } else {
      noticeEl.style.display = "none";
      noticeEl.textContent = "";
    }

    if (!props || props.jobs.length === 0) {
      listEl.style.display = "none";
      detailEl.style.display = "none";
      emptyEl.style.display = "";
      emptyEl.textContent = t.emptySession;
      confirmStopId = null;
      outputPreRef = null;
      return;
    }

    emptyEl.style.display = "none";
    listEl.style.display = "";
    detailEl.style.display = "";

    const visibleJobs = props.jobs.filter(job => {
      if (filter === "running") return job.status === "running";
      if (filter === "finished") return job.status !== "running";
      return true;
    });

    listEl.replaceChildren();
    if (visibleJobs.length === 0) {
      listEl.appendChild(el("div", "empty", t.emptyFilter));
    } else {
      for (const job of visibleJobs) {
        const row = el("button", job.id === props.selectedId ? "row selected" : "row");
        row.type = "button";
        row.addEventListener("click", () => {
          if (job.id !== props.selectedId) {
            confirmStopId = null;
            card.send({ type: "select", id: job.id });
          }
        });

        const rowHead = el("div", "row-head");
        const rowLeft = el("div", "row-left");
        rowLeft.append(
          el("span", `dot ${job.status}`),
          el("span", "job-id", job.id),
          el("span", "kind", job.background ? "BG" : "FG"),
          el("span", `status-label ${job.status}`, job.exit_code !== undefined ? `${t.statusText(job.status)} · ${t.exitCode(job.exit_code)}` : t.statusText(job.status)),
        );
        const end = job.status === "running" ? props.now : (job.ended_at !== undefined ? job.ended_at : props.now);
        const elapsed = formatDuration(Math.max(0, Math.floor((end - job.started_at) / 1000)));
        rowHead.append(rowLeft, el("span", "time", elapsed));

        const cmd = el("div", "cmd-preview", job.command.replace(/[\r\n]+/g, " "));
        row.append(rowHead, cmd);
        listEl.appendChild(row);
      }
    }

    const detail = props.selected;
    if (!detail) {
      detailEl.replaceChildren();
      confirmStopId = null;
      outputPreRef = null;
      return;
    }

    if (detail.status !== "running" && confirmStopId === detail.id) {
      confirmStopId = null;
    }

    // 保留滚动位置：若用户已在底部或刚切换任务则自动滚到底部。
    let wasAtBottom = true;
    let previousScrollTop = 0;
    if (outputPreRef && lastSelectedId === detail.id) {
      previousScrollTop = outputPreRef.scrollTop;
      wasAtBottom = outputPreRef.scrollHeight - outputPreRef.scrollTop - outputPreRef.clientHeight <= 24;
    }

    detailEl.replaceChildren();

    const detailHead = el("div", "detail-head");
    const detailLeft = el("div", "row-left");
    detailLeft.append(
      el("span", `dot ${detail.status}`),
      el("span", "job-id", detail.id),
      el("span", "kind", detail.background ? "BG" : "FG"),
      el("span", `status-label ${detail.status}`, t.statusText(detail.status)),
    );
    const actions = el("div", "detail-actions");
    if (detail.status === "running") {
      if (!detail.background) {
        const bgBtn = el("button", "btn accent", t.toBackground);
        bgBtn.type = "button";
        bgBtn.addEventListener("click", () => {
          card.send({ type: "background", id: detail.id });
        });
        actions.appendChild(bgBtn);
      }
      if (confirmStopId !== detail.id) {
        const stopBtn = el("button", "btn danger", t.stop);
        stopBtn.type = "button";
        stopBtn.addEventListener("click", () => {
          confirmStopId = detail.id;
          render();
        });
        actions.appendChild(stopBtn);
      }
    }
    detailHead.append(detailLeft, actions);
    detailEl.appendChild(detailHead);

    if (confirmStopId === detail.id && detail.status === "running") {
      const confirmBar = el("div", "confirm-bar");
      confirmBar.appendChild(el("span", undefined, t.confirmStop(detail.id)));
      const confirmActions = el("div", "detail-actions");
      const yesBtn = el("button", "btn danger-solid", t.confirmYes);
      yesBtn.type = "button";
      yesBtn.addEventListener("click", () => {
        confirmStopId = null;
        card.send({ type: "stop", id: detail.id });
      });
      const cancelBtn = el("button", "btn", t.cancel);
      cancelBtn.type = "button";
      cancelBtn.addEventListener("click", () => {
        confirmStopId = null;
        render();
      });
      confirmActions.append(yesBtn, cancelBtn);
      confirmBar.appendChild(confirmActions);
      detailEl.appendChild(confirmBar);
    }

    detailEl.appendChild(el("pre", "cmd-full", detail.command));

    const meta = el("div", "meta");
    const end = detail.status === "running" ? props.now : (detail.ended_at !== undefined ? detail.ended_at : props.now);
    const elapsed = formatDuration(Math.max(0, Math.floor((end - detail.started_at) / 1000)));
    meta.appendChild(el("span", undefined, elapsed));
    if (detail.exit_code !== undefined) meta.appendChild(el("span", undefined, t.exitCode(detail.exit_code)));
    if (detail.hard_timeout !== undefined) meta.appendChild(el("span", undefined, t.hardLimit(formatDuration(detail.hard_timeout))));
    meta.appendChild(el("span", undefined, formatBytes(detail.output_bytes)));
    meta.appendChild(el("span", "meta-path", detail.output_path));
    detailEl.appendChild(meta);

    if (detail.error) {
      detailEl.appendChild(el("div", "error-text", detail.error));
    }

    const outputBox = el("div", "output-box");
    const outputHead = el("div", "output-head");
    outputHead.appendChild(el("span", undefined, t.outputLabel));
    if (detail.truncated) outputHead.appendChild(el("span", undefined, t.truncated));
    const outputPre = el("pre", "output-pre");
    const nextOutputText = detail.outputError
      ? detail.outputError
      : (detail.output || (detail.status === "running" ? t.noOutputYet : t.noOutput));
    outputPre.textContent = nextOutputText;
    outputBox.append(outputHead, outputPre);
    detailEl.appendChild(outputBox);

    outputPreRef = outputPre;
    const outputChanged = lastSelectedId !== detail.id || lastOutputText !== nextOutputText;
    lastSelectedId = detail.id;
    lastOutputText = nextOutputText;
    if (wasAtBottom && outputChanged) {
      outputPre.scrollTop = outputPre.scrollHeight;
    } else if (!wasAtBottom) {
      outputPre.scrollTop = previousScrollTop;
    }
  }

  render();
  return {
    update(next: CardApi) {
      card = next;
      render();
    },
    dispose() {
      if (style.parentNode) style.parentNode.removeChild(style);
      outputPreRef = null;
    },
  };
}
