import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { boundPanelProps, resolveJobsPanelCardEntry, resolveWebCardRoot, WEB_CLAIM_CHANNEL, type JobsPanelProps } from "../src/jobs-panel.ts";
import { harness, until } from "./helpers.ts";

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "../src");
const CARD_FILE = join(SRC_DIR, "jobs-panel-card.ts");

function object(value: unknown): Record<string, any> {
  assert.ok(value && typeof value === "object");
  return value as Record<string, any>;
}

function attachCustomUi(h: ReturnType<typeof harness>) {
  let active: { component: Component & { dispose?(): void }; done: (value?: unknown) => void; renders: number } | null = null;
  let openCount = 0;
  const theme = { fg: (_color: string, text: string) => text } as Theme;
  (h.ctx.ui as unknown as Record<string, unknown>).custom = (factory: (tui: TUI, theme: Theme, kb: unknown, done: (value?: unknown) => void) => Component & { dispose?(): void }) => {
    openCount++;
    return new Promise<void>(resolve => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        active?.component.dispose?.();
        active = null;
        resolve();
      };
      const tui = {
        terminal: { columns: 92, rows: 40 },
        requestRender() { if (active) active.renders++; },
      } as unknown as TUI;
      const component = factory(tui, theme, {}, done);
      active = { component, done, renders: 0 };
    });
  };
  return {
    get active() { return active; },
    get openCount() { return openCount; },
  };
}

test("卡片入口路径按独立包、monorepo 根包与单文件三种加载形态正确解析", () => {
  const pkgRoot = "/tmp/pkg/pi-background-bash";
  const monoRoot = "/tmp/pkg/pi-extensions-shuyuan";
  const singleFile = "/tmp/ext/index.ts";

  const standalone = resolveJobsPanelCardEntry({
    getCommands: () => [{ name: "bash-jobs", source: "extension", sourceInfo: { origin: "package", baseDir: pkgRoot, path: `${pkgRoot}/src/index.ts` } } as any],
  }, `${pkgRoot}/src/jobs-panel-card.ts`);
  assert.equal(standalone, "./src/jobs-panel-card.ts");

  const monorepo = resolveJobsPanelCardEntry({
    getCommands: () => [{ name: "bash-jobs", source: "extension", sourceInfo: { origin: "package", baseDir: monoRoot, path: `${monoRoot}/pi-background-bash/src/index.ts` } } as any],
  }, `${monoRoot}/pi-background-bash/src/jobs-panel-card.ts`);
  assert.equal(monorepo, "./pi-background-bash/src/jobs-panel-card.ts");

  const direct = resolveJobsPanelCardEntry({
    getCommands: () => [{ name: "bash-jobs", source: "extension", sourceInfo: { origin: "user", path: singleFile } } as any],
  }, "/tmp/ext/jobs-panel-card.ts");
  assert.equal(direct, "./jobs-panel-card.ts");

  assert.equal(resolveWebCardRoot({ path: "builtin:test" }), null);
  assert.equal(resolveWebCardRoot({ path: "<inline:1>" }), null);
});

test("props 体积限制确保大输出与转义后仍低于 Pi Web 64 KiB 上限", () => {
  const huge: JobsPanelProps = {
    now: 1000,
    runningCount: 1,
    runningBackgroundCount: 1,
    totalCount: 1,
    jobs: [{ id: "job-00000001", command: "x".repeat(200), status: "running", background: true, started_at: 0, output_bytes: 999999, output_path: "/tmp/a.log" }],
    selectedId: "job-00000001",
    selected: {
      id: "job-00000001",
      command: "x".repeat(500),
      cwd: "/tmp",
      status: "running",
      background: true,
      started_at: 0,
      output_bytes: 999999,
      output_path: "/tmp/a.log",
      output: "\u0001".repeat(20000) + "tail-marker",
      truncated: false,
    },
  };
  const bounded = boundPanelProps(huge);
  assert.ok(JSON.stringify(bounded).length < 64 * 1024);
  assert.equal(bounded.selected!.truncated, true);
  assert.ok(bounded.selected!.output.endsWith("tail-marker"));
});

test("/bash-jobs 发出右侧面板 claim，支持实时查询、停止（不唤醒模型）、前台转后台、去重与清理", async t => {
  const h = harness({ mode: "tui" });
  const custom = attachCustomUi(h);
  t.after(() => h.close());
  await h.emit("session_start");

  const claims: Array<Record<string, any>> = [];
  h.events.on(WEB_CLAIM_CHANNEL, data => claims.push(data as Record<string, any>));

  const bgId = object((await h.call("bash", { command: "printf bg-out; sleep 5", background: true })).structuredContent).job_id as string;
  await until(async () => object((await h.call("bash_jobs", { action: "output", id: bgId })).structuredContent).output === "bg-out");
  assert.equal(h.statuses.get("command:/bash-jobs"), "Bash jobs (1 running)");

  const openPromise = h.commands.get("bash-jobs").handler("", h.ctx);
  await until(() => custom.active !== null);
  assert.equal(claims.length, 1);
  assert.equal(claims[0]!.placement, "panel");
  assert.equal(typeof claims[0]!.entry, "string");
  assert.equal(typeof claims[0]!.props, "function");
  assert.equal(typeof claims[0]!.onMessage, "function");

  // 首行标签反映运行中后台任务数，供 Pi Web 作为右侧标签标题。
  assert.equal(custom.active!.component.render(92)[0], "Bash Jobs (1)");

  // 重复执行 /bash-jobs 不再新开第二个标签。
  await h.commands.get("bash-jobs").handler("", h.ctx);
  assert.equal(custom.openCount, 1);
  assert.ok(h.notifications.some(message => message.includes("already open")));

  // 初始 props 包含任务与输出尾部。
  const initialProps = claims[0]!.props() as JobsPanelProps;
  assert.equal(initialProps.runningBackgroundCount, 1);
  assert.equal(initialProps.selectedId, bgId);
  assert.equal(initialProps.selected?.output, "bg-out");

  // 启动一个前台任务，在面板中将其移交后台。
  const fgPromise = h.call("bash", { command: "printf fg-out; sleep 5", timeout: 20 });
  await until(() => (claims[0]!.props() as JobsPanelProps).totalCount === 2);
  const fgJob = (claims[0]!.props() as JobsPanelProps).jobs.find(job => !job.background)!;
  claims[0]!.onMessage({ type: "select", id: fgJob.id });
  assert.equal((claims[0]!.props() as JobsPanelProps).selectedId, fgJob.id);
  claims[0]!.onMessage({ type: "background", id: fgJob.id });
  const fgResult = await fgPromise;
  assert.equal(object(fgResult.structuredContent).job_id, fgJob.id);

  // 通过面板停止后台任务：保存 completion 记录，但不唤醒模型。
  claims[0]!.onMessage({ type: "stop", id: bgId });
  await until(() => (claims[0]!.props() as JobsPanelProps).jobs.find(job => job.id === bgId)?.status === "stopped");
  await delay(50);
  assert.deepEqual(h.messages.map(item => item.message.customType), ["pi-background-bash:completion"]);
  assert.equal(h.messages[0]!.message.details.id, bgId);
  assert.equal(h.messages[0]!.message.details.status, "stopped");
  assert.deepEqual(h.messages[0]!.options, { triggerTurn: false });

  // 畸形消息静默忽略，不抛异常。
  assert.doesNotThrow(() => claims[0]!.onMessage(null));
  assert.doesNotThrow(() => claims[0]!.onMessage({ type: "unknown", id: bgId }));

  // 会话关闭时自动关闭面板并清理 command: 状态按钮。
  await h.emit("session_shutdown");
  await openPromise;
  assert.equal(custom.active, null);
  assert.equal(h.statuses.get("command:/bash-jobs"), undefined);
});

test("CLI TUI 任务面板支持上下选择、两步确认停止、Esc 关闭及定时器清理", async t => {
  const activeTimers = new Set<unknown>();
  t.mock.method(globalThis, "setInterval", () => { const timer = { unref() {} }; activeTimers.add(timer); return timer; });
  t.mock.method(globalThis, "clearInterval", (timer: unknown) => { activeTimers.delete(timer); });

  const h = harness({ mode: "tui" });
  const custom = attachCustomUi(h);
  t.after(() => h.close());
  await h.emit("session_start");

  const first = object((await h.call("bash", { command: "printf first; sleep 5", background: true })).structuredContent).job_id as string;
  const second = object((await h.call("bash", { command: "printf second; sleep 5", background: true })).structuredContent).job_id as string;
  const timersBeforeOpen = activeTimers.size;
  const openPromise = h.commands.get("bash-jobs").handler("", h.ctx);
  await until(() => custom.active !== null);

  const lines = custom.active!.component.render(100).join("\n");
  assert.match(lines, /Bash Jobs \(2\)/);
  assert.ok(lines.includes(first) && lines.includes(second));
  assert.equal(activeTimers.size, timersBeforeOpen + 1);

  // 按 x 进入确认态，按 n 取消不停止任务；再按 x + y 确认停止。
  custom.active!.component.handleInput!("x");
  assert.match(custom.active!.component.render(100).join("\n"), /Press y to confirm/);
  custom.active!.component.handleInput!("n");
  assert.doesNotMatch(custom.active!.component.render(100).join("\n"), /Press y to confirm/);

  custom.active!.component.handleInput!("x");
  custom.active!.component.handleInput!("y");
  await until(() => custom.active!.component.render(100).join("\n").includes("Bash Jobs (1)"));

  // 按 Esc 关闭面板并释放面板自身的定时器。
  custom.active!.component.handleInput!("\x1b");
  await openPromise;
  assert.equal(activeTimers.size, timersBeforeOpen);
});

test("浏览器卡片源码可被 Node 直接剥离类型、无外部导入且可挂载渲染与交互", async () => {
  const source = readFileSync(CARD_FILE, "utf8");
  assert.doesNotMatch(source, /^\s*import\s+/m, "卡片必须是无外部导入的单文件模块");
  assert.doesNotMatch(source, /\(\?<[=!]/, "卡片不能包含旧 Safari 16.2 不支持的正则后行断言");
  const stripped = stripTypeScriptTypes(source, { mode: "strip" });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(stripped).toString("base64")}`);
  assert.equal(typeof mod.default, "function");

  // 用轻量 DOM 桩验证空态、任务列表、筛选、两步确认停止、转入后台、刷新和 dispose。
  class FakeNode {
    tagName: string;
    className = "";
    textContent = "";
    type = "";
    style: Record<string, string> = {};
    children: FakeNode[] = [];
    parentNode: FakeNode | null = null;
    scrollTop = 0;
    scrollHeight = 100;
    clientHeight = 100;
    private listeners = new Map<string, Array<() => void>>();
    constructor(tag: string) { this.tagName = tag.toUpperCase(); }
    appendChild(child: FakeNode) { child.parentNode = this; this.children.push(child); return child; }
    removeChild(child: FakeNode) { this.children = this.children.filter(c => c !== child); child.parentNode = null; return child; }
    append(...items: Array<FakeNode | string>) {
      for (const item of items) this.appendChild(typeof item === "string" ? Object.assign(new FakeNode("#text"), { textContent: item }) : item);
    }
    replaceChildren(...items: Array<FakeNode | string>) { this.children = []; this.append(...items); }
    addEventListener(event: string, fn: () => void) {
      const list = this.listeners.get(event) ?? [];
      list.push(fn);
      this.listeners.set(event, list);
    }
    click() { for (const fn of this.listeners.get("click") ?? []) fn(); }
    allText(): string { return [this.textContent, ...this.children.map(c => c.allText())].filter(Boolean).join(" "); }
    findAll(pred: (n: FakeNode) => boolean): FakeNode[] {
      const result: FakeNode[] = [];
      if (pred(this)) result.push(this);
      for (const child of this.children) result.push(...child.findAll(pred));
      return result;
    }
  }
  const head = new FakeNode("head");
  const root = new FakeNode("div");
  const prevDocument = (globalThis as Record<string, unknown>).document;
  (globalThis as Record<string, unknown>).document = {
    head,
    createElement: (tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => Object.assign(new FakeNode("#text"), { textContent: text }),
  };
  try {
    const sent: unknown[] = [];
    const baseCard = {
      el: root as unknown as HTMLElement,
      locale: "zh-CN",
      send: (message: unknown) => { sent.push(message); return true; },
      cancel: () => true,
    };
    const instance = mod.default({
      ...baseCard,
      props: { now: 1000, runningCount: 0, runningBackgroundCount: 0, totalCount: 0, jobs: [], selectedId: null, selected: null },
    });
    assert.match(root.allText(), /当前会话还没有 Bash 任务/);

    instance.update({
      ...baseCard,
      props: {
        now: 6000,
        runningCount: 1,
        runningBackgroundCount: 0,
        totalCount: 2,
        jobs: [
          { id: "job-00000001", command: "sleep 5", status: "running", background: false, started_at: 1000, output_bytes: 5, output_path: "/tmp/1.log" },
          { id: "job-00000002", command: "echo hi", status: "completed", background: true, started_at: 0, ended_at: 1000, exit_code: 0, output_bytes: 3, output_path: "/tmp/2.log" },
        ],
        selectedId: "job-00000001",
        selected: { id: "job-00000001", command: "sleep 5", cwd: "/tmp", status: "running", background: false, started_at: 1000, output_bytes: 5, output_path: "/tmp/1.log", output: "hello", truncated: false },
      },
    });
    assert.match(root.allText(), /1 运行中/);
    assert.match(root.allText(), /hello/);

    // 点击“转入后台”
    const bgBtn = root.findAll(n => n.tagName === "BUTTON" && n.textContent === "转入后台")[0]!;
    bgBtn.click();
    assert.deepEqual(sent.at(-1), { type: "background", id: "job-00000001" });

    // 点击“停止任务”先展开确认条，再点“确认停止”才发送 stop
    const stopBtn = root.findAll(n => n.tagName === "BUTTON" && n.textContent === "停止任务")[0]!;
    stopBtn.click();
    assert.equal(sent.length, 1);
    const confirmBtn = root.findAll(n => n.tagName === "BUTTON" && n.textContent === "确认停止")[0]!;
    confirmBtn.click();
    assert.deepEqual(sent.at(-1), { type: "stop", id: "job-00000001" });

    // 点击刷新按钮
    const refreshBtn = root.findAll(n => n.tagName === "BUTTON" && n.textContent === "刷新")[0]!;
    refreshBtn.click();
    assert.deepEqual(sent.at(-1), { type: "refresh" });

    instance.dispose();
    assert.equal(head.children.length, 0);
  } finally {
    if (prevDocument === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDocument;
  }
});
