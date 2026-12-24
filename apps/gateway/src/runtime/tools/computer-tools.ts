import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { executeWindowsAction, getWindowsComputerStatus } from './computer-windows.js';
import type { BuiltinTool, ToolExecutionContext } from './types.js';

const execFileAsync = promisify(execFile);
const OSASCRIPT = '/usr/bin/osascript';
const SCREENCAPTURE = '/usr/sbin/screencapture';
const SCREENSHOT_LIMIT = 40;

const ACCESSIBILITY_HINT =
  '缺少 macOS 辅助功能权限。请打开「系统设置 → 隐私与安全性 → 辅助功能」，允许 Glass Harness（开发模式通常是终端或 Electron），然后重试。';
const SCREEN_RECORDING_HINT =
  'macOS 截图失败或文件异常。请打开「系统设置 → 隐私与安全性 → 屏幕录制」，允许 Glass Harness（开发模式通常是终端或 Electron），然后重试。';

const STATE_SCRIPT = `
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
ObjC.import('ApplicationServices');
function run(argv) {
  const input = JSON.parse(argv[0] || '{}');
  const workspace = $.NSWorkspace.sharedWorkspace;
  const front = workspace.frontmostApplication;
  let activeApp = null;
  if (front) {
    let name = '';
    let bundle = '';
    try { name = ObjC.unwrap(front.localizedName) || ''; } catch (e) {}
    try { bundle = ObjC.unwrap(front.bundleIdentifier) || ''; } catch (e) {}
    activeApp = { name, bundleId: bundle || null, pid: Number(front.processIdentifier) };
  }
  const screens = $.NSScreen.screens;
  const screenList = [];
  for (let i = 0; i < screens.count; i += 1) {
    const screen = screens.objectAtIndex(i);
    const frame = screen.frame;
    const scale = Number(screen.backingScaleFactor) || 1;
    screenList.push({
      originX: Number(frame.origin.x) || 0,
      originY: Number(frame.origin.y) || 0,
      width: Number(frame.size.width) || 0,
      height: Number(frame.size.height) || 0,
      scale,
      pixelWidth: Math.round((Number(frame.size.width) || 0) * scale),
      pixelHeight: Math.round((Number(frame.size.height) || 0) * scale),
      main: i === 0,
    });
  }
  let mainScreen = screens.count > 0 ? screens.objectAtIndex(0) : null;
  try {
    const candidate = $.NSScreen.mainScreen;
    if (candidate) mainScreen = candidate;
  } catch (e) {}
  if (mainScreen) {
    const frame = mainScreen.frame;
    const scale = Number(mainScreen.backingScaleFactor) || 1;
    const main = {
      originX: Number(frame.origin.x) || 0,
      originY: Number(frame.origin.y) || 0,
      width: Number(frame.size.width) || 0,
      height: Number(frame.size.height) || 0,
      scale,
      pixelWidth: Math.round((Number(frame.size.width) || 0) * scale),
      pixelHeight: Math.round((Number(frame.size.height) || 0) * scale),
    };
    screenList.unshift(main);
  }
  let mouse = { x: 0, y: 0 };
  try {
    const location = $.CGEventGetLocation($.CGEventCreate(null));
    mouse = { x: Number(location.x) || 0, y: Number(location.y) || 0 };
  } catch (e) {}
  let accessibilityTrusted = false;
  try { accessibilityTrusted = Boolean($.AXIsProcessTrusted()); } catch (e) {}
  const running = [];
  if (input.includeApps) {
    try {
      const apps = workspace.runningApplications;
      for (let i = 0; i < apps.count; i += 1) {
        const app = apps.objectAtIndex(i);
        let policy = -1;
        let name = '';
        let bundle = '';
        try { policy = Number(app.activationPolicy); } catch (e) {}
        try { name = ObjC.unwrap(app.localizedName) || ''; } catch (e) {}
        try { bundle = ObjC.unwrap(app.bundleIdentifier) || ''; } catch (e) {}
        if (policy === 0 && name) running.push({ name, bundleId: bundle || null, pid: Number(app.processIdentifier) });
      }
    } catch (e) {}
  }
  return JSON.stringify({
    activeApp,
    screens: screenList,
    screen: screenList[0] || null,
    mouse,
    accessibilityTrusted,
    running,
  });
}
`;

const INPUT_SCRIPT = `
ObjC.import('Foundation');
ObjC.import('CoreGraphics');
ObjC.import('ApplicationServices');
function run(argv) {
  const input = JSON.parse(argv[0] || '{}');
  if (!$.AXIsProcessTrusted()) return JSON.stringify({ ok: false, error: 'accessibility' });
  function point(x, y) { return $.CGPointMake(x, y); }
  function sleep(ms) { $.NSThread.sleepForTimeInterval(ms / 1000); }
  function buttonInfo(name) {
    if (name === 'right') {
      return { down: $.kCGEventRightMouseDown, up: $.kCGEventRightMouseUp, drag: $.kCGEventRightMouseDragged, button: $.kCGMouseButtonRight };
    }
    if (name === 'middle') {
      return { down: $.kCGEventOtherMouseDown, up: $.kCGEventOtherMouseUp, drag: $.kCGEventOtherMouseDragged, button: $.kCGMouseButtonCenter };
    }
    return { down: $.kCGEventLeftMouseDown, up: $.kCGEventLeftMouseUp, drag: $.kCGEventLeftMouseDragged, button: $.kCGMouseButtonLeft };
  }
  function postMouse(type, x, y, button, clickState) {
    const event = $.CGEventCreateMouseEvent(null, type, point(x, y), button);
    if (clickState !== undefined && clickState !== null) {
      try { $.CGEventSetIntegerValueField(event, $.kCGMouseEventClickState, clickState); } catch (e) {}
    }
    $.CGEventPost($.kCGHIDEventTap, event);
  }
  if (input.kind === 'move') {
    postMouse($.kCGEventMouseMoved, input.x, input.y, $.kCGMouseButtonLeft, 0);
    return JSON.stringify({ ok: true });
  }
  if (input.kind === 'click') {
    const info = buttonInfo(input.button || 'left');
    const count = Math.max(1, Math.min(3, Number(input.count) || 1));
    postMouse($.kCGEventMouseMoved, input.x, input.y, $.kCGMouseButtonLeft, 0);
    sleep(35);
    for (let i = 1; i <= count; i += 1) {
      postMouse(info.down, input.x, input.y, info.button, i);
      sleep(35);
      postMouse(info.up, input.x, input.y, info.button, i);
      sleep(i < count ? 75 : 30);
    }
    return JSON.stringify({ ok: true });
  }
  if (input.kind === 'drag') {
    const info = buttonInfo('left');
    const steps = Math.max(6, Math.min(60, Number(input.steps) || 20));
    const duration = Math.max(100, Math.min(2000, Number(input.durationMs) || 350));
    postMouse($.kCGEventMouseMoved, input.fromX, input.fromY, $.kCGMouseButtonLeft, 0);
    sleep(30);
    postMouse(info.down, input.fromX, input.fromY, info.button, 1);
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      const x = input.fromX + (input.toX - input.fromX) * t;
      const y = input.fromY + (input.toY - input.fromY) * t;
      postMouse(info.drag, x, y, info.button, 1);
      sleep(duration / steps);
    }
    postMouse(info.up, input.toX, input.toY, info.button, 1);
    return JSON.stringify({ ok: true });
  }
  if (input.kind === 'scroll') {
    const unit = input.unit === 'line' ? $.kCGScrollEventUnitLine : $.kCGScrollEventUnitPixel;
    const event = $.CGEventCreateScrollWheelEvent2(
      null,
      unit,
      2,
      Math.round(Number(input.deltaY) || 0),
      Math.round(Number(input.deltaX) || 0),
      0,
    );
    $.CGEventSetLocation(event, point(input.x, input.y));
    $.CGEventPost($.kCGHIDEventTap, event);
    return JSON.stringify({ ok: true });
  }
  return JSON.stringify({ ok: false, error: 'unsupported input kind' });
}
`;

const KEYBOARD_SCRIPT = `
ObjC.import('Foundation');
ObjC.import('ApplicationServices');
function run(argv) {
  const input = JSON.parse(argv[0] || '{}');
  if (!$.AXIsProcessTrusted()) return JSON.stringify({ ok: false, error: 'accessibility' });
  const se = Application('System Events');
  const modifiers = Array.isArray(input.modifiers) ? input.modifiers : [];
  if (input.kind === 'key') {
    if (modifiers.length > 0) se.keyCode(Number(input.keyCode), { using: modifiers });
    else se.keyCode(Number(input.keyCode));
    return JSON.stringify({ ok: true });
  }
  if (input.kind === 'type') {
    const chars = Array.from(String(input.text || ''));
    let buffer = '';
    let buffered = 0;
    function flush() {
      if (!buffer) return;
      se.keystroke(buffer);
      buffer = '';
      buffered = 0;
    }
    for (const ch of chars) {
      if (ch === '\\n' || ch === '\\r') {
        flush();
        se.keyCode(36);
        continue;
      }
      if (ch === '\\t') {
        flush();
        se.keyCode(48);
        continue;
      }
      buffer += ch;
      buffered += 1;
      if (buffered >= 80) {
        flush();
        $.NSThread.sleepForTimeInterval(0.008);
      }
    }
    flush();
    return JSON.stringify({ ok: true });
  }
  return JSON.stringify({ ok: false, error: 'unsupported keyboard kind' });
}
`;

type ScreenInfo = {
  originX: number;
  originY: number;
  width: number;
  height: number;
  scale: number;
  pixelWidth: number;
  pixelHeight: number;
};

type MacState = {
  activeApp: { name: string; bundleId: string | null; pid: number } | null;
  screens: Array<ScreenInfo & { main?: boolean }>;
  screen: ScreenInfo;
  mouse: { x: number; y: number };
  accessibilityTrusted: boolean;
  running: Array<{ name: string; bundleId: string | null; pid: number }>;
};

export type ComputerStatus = {
  supported: boolean;
  platform: NodeJS.Platform;
  backend?: 'macos' | 'windows' | 'unsupported';
  osascriptAvailable: boolean;
  screencaptureAvailable: boolean;
  powershellAvailable?: boolean;
  accessibilityTrusted: boolean | null;
  screen: ScreenInfo | null;
  activeApp: string | null;
  hint: string;
};

function ensureMac(): void {
  if (process.platform !== 'darwin') {
    throw new Error('当前操作需要 macOS 的 JXA / screencapture 实现；Windows 由独立适配器处理。');
  }
}

function humanizeMacError(error: unknown): Error {
  const record = error as { stderr?: unknown; stdout?: unknown; message?: unknown };
  const text = [record?.stderr, record?.stdout, record?.message]
    .filter((item) => item !== undefined && item !== null && String(item).trim())
    .map(String)
    .join('\n')
    .trim();
  if (/assistive|accessibility|not allowed|AXIsProcessTrusted/i.test(text)) {
    return new Error(ACCESSIBILITY_HINT);
  }
  if (/apple events|automation|not authorized/i.test(text)) {
    return new Error('缺少 macOS 自动化权限：请允许 Glass Harness（开发模式为终端或 Electron）控制 System Events。');
  }
  return new Error(`macOS 自动化执行失败：${text.slice(0, 900) || '未知错误'}`);
}

async function runJxa<T>(script: string, payload: Record<string, unknown> = {}, timeoutMs = 10_000): Promise<T> {
  ensureMac();
  if (!existsSync(OSASCRIPT)) throw new Error('系统缺少 /usr/bin/osascript，无法执行 Computer Use。');
  try {
    const result = await execFileAsync(
      OSASCRIPT,
      ['-l', 'JavaScript', '-e', script, JSON.stringify(payload)],
      { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
    );
    const text = String(result.stdout ?? '').trim();
    try {
      return JSON.parse(text || '{}') as T;
    } catch {
      throw new Error(`osascript 返回了无法解析的内容：${text.slice(0, 240)}`);
    }
  } catch (error) {
    throw humanizeMacError(error);
  }
}

async function readMacState(includeApps = false): Promise<MacState> {
  const state = await runJxa<MacState>(STATE_SCRIPT, { includeApps });
  if (!state.screen || !state.screen.width || !state.screen.height) {
    throw new Error('无法读取主屏幕尺寸；请确认当前存在可用的图形桌面会话。');
  }
  state.screen.scale = state.screen.scale || 1;
  state.screen.pixelWidth =
    state.screen.pixelWidth || Math.round(state.screen.width * state.screen.scale);
  state.screen.pixelHeight =
    state.screen.pixelHeight || Math.round(state.screen.height * state.screen.scale);
  return state;
}

async function requireAccessibility(): Promise<MacState> {
  const state = await readMacState(false);
  if (!state.accessibilityTrusted) throw new Error(ACCESSIBILITY_HINT);
  return state;
}

function toFiniteNumber(value: unknown, label: string): number {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`${label} 必须是数字`);
  return number;
}

export function mapComputerPoint(input: {
  x: number;
  y: number;
  coordinateSpace?: 'screenshot' | 'screen';
  screen: ScreenInfo;
}): { x: number; y: number; screenshotX: number | null; screenshotY: number | null } {
  const space = input.coordinateSpace === 'screen' ? 'screen' : 'screenshot';
  const scale = input.screen.scale || 1;
  const maxX = space === 'screenshot' ? input.screen.pixelWidth : input.screen.width;
  const maxY = space === 'screenshot' ? input.screen.pixelHeight : input.screen.height;
  if (input.x < 0 || input.y < 0 || input.x > maxX || input.y > maxY) {
    throw new Error(
      `坐标 (${input.x}, ${input.y}) 超出主屏幕范围（${space === 'screenshot' ? '截图像素' : '屏幕逻辑点'} 0..${maxX} × 0..${maxY}）。`,
    );
  }
  const logicalX = input.screen.originX + (space === 'screenshot' ? input.x / scale : input.x);
  const logicalY = input.screen.originY + (space === 'screenshot' ? input.y / scale : input.y);
  return {
    x: logicalX,
    y: logicalY,
    screenshotX: space === 'screenshot' ? input.x : Math.round((logicalX - input.screen.originX) * scale),
    screenshotY: space === 'screenshot' ? input.y : Math.round((logicalY - input.screen.originY) * scale),
  };
}

const NAMED_KEYS: Record<string, number> = {
  return: 36,
  enter: 36,
  tab: 48,
  space: 49,
  backspace: 51,
  delete: 51,
  forwarddelete: 117,
  del: 117,
  escape: 53,
  esc: 53,
  left: 123,
  arrowleft: 123,
  right: 124,
  arrowright: 124,
  down: 125,
  arrowdown: 125,
  up: 126,
  arrowup: 126,
  home: 115,
  end: 119,
  pageup: 116,
  pagedown: 121,
  f1: 122,
  f2: 120,
  f3: 99,
  f4: 118,
  f5: 96,
  f6: 97,
  f7: 98,
  f8: 100,
  f9: 101,
  f10: 109,
  f11: 103,
  f12: 111,
};

const LETTER_CODES: Record<string, number> = {
  a: 0,
  s: 1,
  d: 2,
  f: 3,
  h: 4,
  g: 5,
  z: 6,
  x: 7,
  c: 8,
  v: 9,
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  o: 31,
  u: 32,
  i: 34,
  p: 35,
  l: 37,
  j: 38,
  k: 40,
  n: 45,
  m: 46,
};

const DIGIT_CODES: Record<string, number> = {
  '1': 18,
  '2': 19,
  '3': 20,
  '4': 21,
  '5': 23,
  '6': 22,
  '7': 26,
  '8': 28,
  '9': 25,
  '0': 29,
};

const SYMBOL_KEYS: Record<string, { code: number; shift?: boolean }> = {
  '=': { code: 24 },
  '-': { code: 27 },
  '[': { code: 33 },
  ']': { code: 30 },
  '\\': { code: 42 },
  ';': { code: 41 },
  "'": { code: 39 },
  ',': { code: 43 },
  '.': { code: 47 },
  '/': { code: 44 },
  '`': { code: 50 },
  '!': { code: 18, shift: true },
  '@': { code: 19, shift: true },
  '#': { code: 20, shift: true },
  $: { code: 21, shift: true },
  '%': { code: 23, shift: true },
  '^': { code: 22, shift: true },
  '&': { code: 26, shift: true },
  '*': { code: 28, shift: true },
  '(': { code: 25, shift: true },
  ')': { code: 29, shift: true },
  _: { code: 27, shift: true },
  '+': { code: 24, shift: true },
  '{': { code: 33, shift: true },
  '}': { code: 30, shift: true },
  '|': { code: 42, shift: true },
  ':': { code: 41, shift: true },
  '"': { code: 39, shift: true },
  '<': { code: 43, shift: true },
  '>': { code: 47, shift: true },
  '?': { code: 44, shift: true },
  '~': { code: 50, shift: true },
};

export function resolveKeySpec(rawKey: string): { code: number; needsShift: boolean } {
  const original = rawKey.trim();
  if (!original) throw new Error('key 不能为空');
  if (original.length === 1) {
    const lower = original.toLowerCase();
    if (LETTER_CODES[lower] !== undefined) {
      return { code: LETTER_CODES[lower], needsShift: original !== lower };
    }
    if (DIGIT_CODES[original] !== undefined) return { code: DIGIT_CODES[original], needsShift: false };
    const symbol = SYMBOL_KEYS[original];
    if (symbol) return { code: symbol.code, needsShift: Boolean(symbol.shift) };
  }
  const normalized = original.toLowerCase().replace(/[\s_-]/g, '');
  if (NAMED_KEYS[normalized] !== undefined) return { code: NAMED_KEYS[normalized], needsShift: false };
  throw new Error(`不支持的按键：${rawKey}。可用字母、数字、符号、方向键、Enter、Esc、Tab、Backspace、Home/End、PageUp/PageDown、F1-F12。`);
}

function normalizeModifiers(input: unknown, inline: string[] = []): string[] {
  const raw = Array.isArray(input) ? input.map(String) : [];
  const mapped = new Set<string>();
  for (const item of [...inline, ...raw]) {
    const value = item.trim().toLowerCase();
    if (!value) continue;
    if (['cmd', 'command', 'meta', '⌘'].includes(value)) mapped.add('command down');
    else if (['ctrl', 'control', '⌃'].includes(value)) mapped.add('control down');
    else if (['alt', 'option', 'opt', '⌥'].includes(value)) mapped.add('option down');
    else if (['shift', '⇧'].includes(value)) mapped.add('shift down');
    else throw new Error(`不支持的修饰键：${item}`);
  }
  if (mapped.size > 4) throw new Error('修饰键过多');
  return [...mapped];
}

function parseKeyAndInlineModifiers(rawKey: string): { key: string; inlineModifiers: string[] } {
  if (rawKey === '+') return { key: '+', inlineModifiers: [] };
  if (!rawKey.includes('+')) return { key: rawKey, inlineModifiers: [] };
  const parts = rawKey.split('+');
  const key = parts.pop() || '';
  return { key, inlineModifiers: parts.filter(Boolean) };
}

async function delay(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function clampWait(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(5000, Math.round(number)));
}

function screenshotDir(context: ToolExecutionContext): string {
  const base = context.dataDir || path.join(tmpdir(), 'agent-harness');
  const dir = path.join(base, 'computer-screenshots');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function pngSize(buffer: Buffer): { width: number; height: number } {
  const signature = '89504e470d0a1a0a';
  if (buffer.length >= 24 && buffer.subarray(0, 8).toString('hex') === signature) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  return { width: 0, height: 0 };
}

function pruneScreenshots(dir: string): void {
  try {
    const files = readdirSync(dir)
      .filter((name) => /^shot-[a-zA-Z0-9-]+\.png$/.test(name))
      .map((name) => {
        const full = path.join(dir, name);
        try {
          return { full, mtime: statSync(full).mtimeMs };
        } catch {
          return { full, mtime: 0 };
        }
      })
      .sort((a, b) => b.mtime - a.mtime);
    for (const file of files.slice(SCREENSHOT_LIMIT)) {
      try {
        unlinkSync(file.full);
      } catch {
        // 忽略清理失败
      }
    }
  } catch {
    // 忽略清理失败
  }
}

function installedApps(): Array<{ name: string; path: string }> {
  const dirs = ['/Applications', '/System/Applications', path.join(homedir(), 'Applications')];
  const found = new Map<string, { name: string; path: string }>();
  const visit = (dir: string, depth: number): void => {
    if (depth > 2 || !existsSync(dir)) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.name.toLowerCase().endsWith('.app')) {
        const name = entry.name.slice(0, -4);
        if (!found.has(name.toLowerCase())) found.set(name.toLowerCase(), { name, path: full });
        continue;
      }
      if (entry.isDirectory()) visit(full, depth + 1);
    }
  };
  for (const dir of dirs) visit(dir, 1);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

async function takeScreenshot(context: ToolExecutionContext): Promise<Record<string, unknown>> {
  if (!existsSync(SCREENCAPTURE)) throw new Error('系统缺少 /usr/sbin/screencapture，无法截图。');
  const raw = await readMacState(false);
  const dir = screenshotDir(context);
  const file = `shot-${Date.now()}-${randomUUID().slice(0, 8)}.png`;
  const output = path.join(dir, file);
  try {
    await execFileAsync(SCREENCAPTURE, ['-x', '-m', '-t', 'png', output], {
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
    });
  } catch (error) {
    const detail = String((error as { stderr?: unknown; message?: unknown })?.stderr ?? (error as Error)?.message ?? '').trim();
    throw new Error(`${SCREEN_RECORDING_HINT}${detail ? `（${detail.slice(0, 240)}）` : ''}`);
  }
  if (!existsSync(output)) throw new Error(SCREEN_RECORDING_HINT);
  const buffer = readFileSync(output);
  if (buffer.length < 1000) throw new Error(SCREEN_RECORDING_HINT);
  const size = pngSize(buffer);
  if (!size.width || !size.height) throw new Error('截图文件不是有效的 PNG；请重试或检查屏幕录制权限。');
  pruneScreenshots(dir);
  const warning =
    buffer.length < 5000
      ? '截图文件异常小，可能是屏幕录制权限未授权，或当前屏幕内容几乎为空。'
      : undefined;
  return {
    action: 'screenshot',
    file,
    previewPath: `/computer/screenshots/${file}`,
    width: size.width,
    height: size.height,
    screenWidth: raw.screen.width,
    screenHeight: raw.screen.height,
    scale: raw.screen.scale,
    originX: raw.screen.originX,
    originY: raw.screen.originY,
    activeApp: raw.activeApp,
    capturedAt: new Date().toISOString(),
    bytes: buffer.length,
    coordinateHint: '后续点击 / 拖拽默认可直接使用这张截图的像素坐标（coordinate_space=screenshot）。',
    ...(warning ? { warning } : {}),
    dataUrl: `data:image/png;base64,${buffer.toString('base64')}`,
  };
}

export async function getComputerStatus(): Promise<ComputerStatus> {
  if (process.platform === 'win32') {
    return (await getWindowsComputerStatus()) as ComputerStatus;
  }
  if (process.platform !== 'darwin') {
    return {
      supported: false,
      platform: process.platform,
      backend: 'unsupported',
      osascriptAvailable: false,
      screencaptureAvailable: false,
      powershellAvailable: false,
      accessibilityTrusted: null,
      screen: null,
      activeApp: null,
      hint: 'Computer Use 当前支持 macOS 和 Windows；此平台暂不支持。',
    };
  }
  try {
    const state = await readMacState(false);
    return {
      supported: true,
      platform: process.platform,
      backend: 'macos',
      osascriptAvailable: existsSync(OSASCRIPT),
      screencaptureAvailable: existsSync(SCREENCAPTURE),
      powershellAvailable: false,
      accessibilityTrusted: state.accessibilityTrusted,
      screen: state.screen,
      activeApp: state.activeApp?.name ?? null,
      hint: state.accessibilityTrusted
        ? '辅助功能权限已授权。截图仍可能需要「屏幕录制」权限；首次截图时如失败，请按提示到系统设置中授权。'
        : ACCESSIBILITY_HINT,
    };
  } catch (error) {
    return {
      supported: true,
      platform: process.platform,
      backend: 'macos',
      osascriptAvailable: existsSync(OSASCRIPT),
      screencaptureAvailable: existsSync(SCREENCAPTURE),
      powershellAvailable: false,
      accessibilityTrusted: null,
      screen: null,
      activeApp: null,
      hint: error instanceof Error ? error.message : String(error),
    };
  }
}

async function executeAction(args: Record<string, unknown>, context: ToolExecutionContext): Promise<unknown> {
  if (process.platform === 'win32') return executeWindowsAction(args, context);
  if (process.platform !== 'darwin') {
    throw new Error('Computer Use 当前支持 macOS 和 Windows；此平台暂不支持。');
  }
  const action = String(args.action ?? '').trim();
  switch (action) {
    case 'state': {
      const state = await readMacState(false);
      return {
        action: 'state',
        platform: process.platform,
        activeApp: state.activeApp,
        accessibilityTrusted: state.accessibilityTrusted,
        screen: state.screen,
        cursor: state.mouse,
        supports: {
          screenshot: existsSync(SCREENCAPTURE),
          input: state.accessibilityTrusted,
          osascript: existsSync(OSASCRIPT),
        },
        ...(state.accessibilityTrusted ? {} : { hint: ACCESSIBILITY_HINT }),
      };
    }
    case 'list_apps': {
      const scope = String(args.scope ?? 'running');
      const filter = String(args.filter ?? '').trim().toLowerCase();
      const raw = await readMacState(scope === 'running' || scope === 'both');
      const running = raw.running
        .filter((item) =>
          !filter ||
          item.name.toLowerCase().includes(filter) ||
          (item.bundleId ?? '').toLowerCase().includes(filter),
        )
        .slice(0, 300);
      const installed =
        scope === 'installed' || scope === 'both'
          ? installedApps()
              .filter((item) => !filter || item.name.toLowerCase().includes(filter))
              .slice(0, 300)
          : [];
      return {
        action: 'list_apps',
        scope,
        activeApp: raw.activeApp,
        running,
        installed,
        counts: { running: running.length, installed: installed.length },
      };
    }
    case 'open_app': {
      const app = String(args.app ?? '').trim();
      if (!app || app.length > 240) throw new Error('app 不能为空，且长度不能超过 240');
      if (app.startsWith('/') ? !existsSync(app) : app.includes('/')) {
        throw new Error('open_app 请传应用名称（如 Safari）或存在的 .app 绝对路径');
      }
      try {
        await execFileAsync('/usr/bin/open', ['-a', app], { timeout: 10_000 });
      } catch (error) {
        const detail = String((error as { stderr?: unknown; message?: unknown })?.stderr ?? (error as Error)?.message ?? '').trim();
        throw new Error(`无法打开应用「${app}」：${detail.slice(0, 400) || '请确认应用名称是否正确'}`);
      }
      await delay(350 + clampWait(args.wait_ms));
      return { action: 'open_app', app, opened: true };
    }
    case 'open_url': {
      const input = String(args.url ?? '').trim();
      let parsed: URL;
      try {
        parsed = new URL(input);
      } catch {
        throw new Error('url 不是合法 URL');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('open_url 只允许 http / https URL');
      }
      await execFileAsync('/usr/bin/open', [parsed.href], { timeout: 10_000 });
      await delay(250 + clampWait(args.wait_ms));
      return { action: 'open_url', url: parsed.href, opened: true };
    }
    case 'screenshot':
      return takeScreenshot(context);
    case 'click': {
      const state = await requireAccessibility();
      const x = toFiniteNumber(args.x, 'x');
      const y = toFiniteNumber(args.y, 'y');
      const space = args.coordinate_space === 'screen' ? 'screen' : 'screenshot';
      const point = mapComputerPoint({ x, y, coordinateSpace: space, screen: state.screen });
      const button = ['left', 'right', 'middle'].includes(String(args.button)) ? String(args.button) : 'left';
      const count = Math.max(1, Math.min(3, Math.round(Number(args.count) || 1)));
      const response = await runJxa<{ ok: boolean; error?: string }>(INPUT_SCRIPT, {
        kind: 'click',
        x: point.x,
        y: point.y,
        button,
        count,
      });
      if (!response.ok) {
        throw new Error(response.error === 'accessibility' ? ACCESSIBILITY_HINT : '点击操作执行失败');
      }
      await delay(120 + clampWait(args.wait_ms));
      return {
        action: 'click',
        button,
        count,
        coordinateSpace: space,
        input: { x, y },
        logical: { x: point.x, y: point.y },
        screenshot: { x: point.screenshotX, y: point.screenshotY },
      };
    }
    case 'drag': {
      const state = await requireAccessibility();
      const space = args.coordinate_space === 'screen' ? 'screen' : 'screenshot';
      const fromX = toFiniteNumber(args.from_x, 'from_x');
      const fromY = toFiniteNumber(args.from_y, 'from_y');
      const toX = toFiniteNumber(args.to_x, 'to_x');
      const toY = toFiniteNumber(args.to_y, 'to_y');
      const from = mapComputerPoint({ x: fromX, y: fromY, coordinateSpace: space, screen: state.screen });
      const to = mapComputerPoint({ x: toX, y: toY, coordinateSpace: space, screen: state.screen });
      const durationMs = Math.max(100, Math.min(2000, Math.round(Number(args.duration_ms) || 350)));
      const response = await runJxa<{ ok: boolean; error?: string }>(INPUT_SCRIPT, {
        kind: 'drag',
        fromX: from.x,
        fromY: from.y,
        toX: to.x,
        toY: to.y,
        durationMs,
        steps: Math.max(8, Math.min(40, Math.round(durationMs / 18))),
      });
      if (!response.ok) {
        throw new Error(response.error === 'accessibility' ? ACCESSIBILITY_HINT : '拖拽操作执行失败');
      }
      await delay(clampWait(args.wait_ms));
      return {
        action: 'drag',
        coordinateSpace: space,
        from: { x: from.x, y: from.y },
        to: { x: to.x, y: to.y },
        durationMs,
      };
    }
    case 'scroll': {
      const state = await requireAccessibility();
      const deltaX = toFiniteNumber(args.delta_x ?? 0, 'delta_x');
      const deltaY = toFiniteNumber(args.delta_y ?? 0, 'delta_y');
      if (!deltaX && !deltaY) throw new Error('delta_x 和 delta_y 不能同时为 0');
      if (Math.abs(deltaX) > 5000 || Math.abs(deltaY) > 5000) throw new Error('单次滚动幅度过大（最大 5000）');
      const space = args.coordinate_space === 'screen' ? 'screen' : 'screenshot';
      let x = state.mouse.x;
      let y = state.mouse.y;
      let logical: { x: number; y: number };
      if (args.x !== undefined || args.y !== undefined) {
        const mapped = mapComputerPoint({
          x: toFiniteNumber(args.x, 'x'),
          y: toFiniteNumber(args.y, 'y'),
          coordinateSpace: space,
          screen: state.screen,
        });
        logical = { x: mapped.x, y: mapped.y };
        x = mapped.x;
        y = mapped.y;
      } else {
        logical = { x, y };
      }
      const unit = args.unit === 'line' ? 'line' : 'pixel';
      const response = await runJxa<{ ok: boolean; error?: string }>(INPUT_SCRIPT, {
        kind: 'scroll',
        x,
        y,
        deltaX,
        deltaY,
        unit,
      });
      if (!response.ok) {
        throw new Error(response.error === 'accessibility' ? ACCESSIBILITY_HINT : '滚动操作执行失败');
      }
      await delay(100 + clampWait(args.wait_ms));
      return {
        action: 'scroll',
        deltaX,
        deltaY,
        unit,
        logical,
      };
    }
    case 'type': {
      await requireAccessibility();
      const text = String(args.text ?? '');
      if (!text) throw new Error('text 不能为空');
      if (text.length > 8000) throw new Error('单次输入文本过长（上限 8000 字符），请拆分');
      const response = await runJxa<{ ok: boolean; error?: string }>(KEYBOARD_SCRIPT, { kind: 'type', text }, 20_000);
      if (!response.ok) {
        throw new Error(response.error === 'accessibility' ? ACCESSIBILITY_HINT : '文本输入失败');
      }
      await delay(100 + clampWait(args.wait_ms));
      return { action: 'type', characters: Array.from(text).length };
    }
    case 'key': {
      await requireAccessibility();
      const parsed = parseKeyAndInlineModifiers(String(args.key ?? ''));
      const resolved = resolveKeySpec(parsed.key);
      const modifiers = normalizeModifiers(args.modifiers, parsed.inlineModifiers);
      if (resolved.needsShift && !modifiers.includes('shift down')) modifiers.push('shift down');
      const response = await runJxa<{ ok: boolean; error?: string }>(KEYBOARD_SCRIPT, {
        kind: 'key',
        keyCode: resolved.code,
        modifiers,
      });
      if (!response.ok) {
        throw new Error(response.error === 'accessibility' ? ACCESSIBILITY_HINT : '按键操作执行失败');
      }
      await delay(70 + clampWait(args.wait_ms));
      return { action: 'key', key: parsed.key, modifiers };
    }
    default:
      throw new Error(
        `不支持的电脑动作：${action || '空'}。可用动作：state、screenshot、list_apps、open_app、open_url、click、type、key、scroll、drag。`,
      );
  }
}

export const computerTool: BuiltinTool = {
  name: 'computer',
  description:
    '根据对话直接操作当前电脑（支持 macOS / Windows）。先用 state 或 screenshot 观察当前屏幕和前台应用，再执行 open_app / open_url / click / type / key / scroll / drag。坐标默认使用最近一次截图的像素坐标（coordinate_space=screenshot），也可传 screen 使用屏幕逻辑点。macOS 需要辅助功能与屏幕录制权限，Windows 普通桌面无需辅助功能授权但对 UAC 提权窗口/锁屏有限制；只有声明 vision 能力的模型才能看懂截图。每次 GUI 操作都应先观察、再小步执行、再截图确认。',
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['state', 'screenshot', 'list_apps', 'open_app', 'open_url', 'click', 'type', 'key', 'scroll', 'drag'],
        description: '要执行的电脑动作',
      },
      app: { type: 'string', description: 'open_app 的应用名称，例如 Safari' },
      url: { type: 'string', description: 'open_url 的 http/https URL' },
      scope: { type: 'string', enum: ['running', 'installed', 'both'], description: 'list_apps 的查询范围' },
      filter: { type: 'string', description: 'list_apps 的名称过滤（可选）' },
      x: { type: 'number', description: 'click / scroll 的 x 坐标' },
      y: { type: 'number', description: 'click / scroll 的 y 坐标' },
      from_x: { type: 'number', description: 'drag 起点 x' },
      from_y: { type: 'number', description: 'drag 起点 y' },
      to_x: { type: 'number', description: 'drag 终点 x' },
      to_y: { type: 'number', description: 'drag 终点 y' },
      coordinate_space: {
        type: 'string',
        enum: ['screenshot', 'screen'],
        description: '坐标空间：screenshot（截图像素，默认）或 screen（屏幕逻辑点）',
      },
      button: { type: 'string', enum: ['left', 'right', 'middle'], description: '鼠标按键（默认 left）' },
      count: { type: 'integer', description: '点击次数 1-3（默认 1）' },
      text: { type: 'string', description: 'type 要输入的文本' },
      key: { type: 'string', description: 'key 的按键名，如 a、Enter、Escape、Tab、Left、F5' },
      modifiers: {
        type: 'array',
        description: '修饰键列表，如 ["command","shift"]',
        items: { type: 'string' },
      },
      delta_x: { type: 'number', description: 'scroll 的水平滚动量' },
      delta_y: { type: 'number', description: 'scroll 的垂直滚动量（正值向上 / 负值向下）' },
      unit: { type: 'string', enum: ['pixel', 'line'], description: '滚动单位（默认 pixel）' },
      duration_ms: { type: 'number', description: 'drag 持续时间 100-2000ms' },
      wait_ms: { type: 'number', description: '动作后额外等待 0-5000ms，便于界面响应' },
    },
    required: ['action'],
  },
  timeoutMs: 45_000,
  kind: 'execute',
  requiresWorkspace: false,
  execute(args, context) {
    return executeAction(args, context);
  },
};
