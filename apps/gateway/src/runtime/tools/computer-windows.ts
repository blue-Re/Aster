import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ToolExecutionContext } from './types.js';

const execFileAsync = promisify(execFile);
const SCREENSHOT_LIMIT = 40;

function powershellBinary(): string {
  return process.env.ASTER_POWERSHELL_BINARY?.trim() || process.env.HARNESS_POWERSHELL_BINARY?.trim() || 'powershell.exe';
}

async function runWindowsScript<T>(
  script: string,
  payload: Record<string, unknown> = {},
  timeoutMs = 15_000,
): Promise<T> {
  const dir = path.join(tmpdir(), 'aster-computer');
  mkdirSync(dir, { recursive: true });
  const id = randomUUID();
  const scriptFile = path.join(dir, `script-${id}.ps1`);
  const payloadFile = path.join(dir, `payload-${id}.json`);
  writeFileSync(scriptFile, `\uFEFF${script}`, 'utf8');
  writeFileSync(payloadFile, JSON.stringify(payload), 'utf8');
  try {
    let stdout = '';
    try {
      const result = await execFileAsync(
        powershellBinary(),
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          scriptFile,
          '-PayloadFile',
          payloadFile,
        ],
        { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      );
      stdout = String(result.stdout ?? '');
    } catch (error) {
      const record = error as { stdout?: unknown; stderr?: unknown; code?: unknown; message?: unknown };
      const text = [record.stdout, record.stderr, record.message]
        .filter(Boolean)
        .map(String)
        .join('\n')
        .trim();
      const parsed = parseLastJson(text);
      if (parsed && typeof parsed === 'object' && (parsed as { ok?: unknown }).ok === false) {
        throw new Error(String((parsed as { error?: unknown }).error ?? 'Windows Computer Use 执行失败'));
      }
      if ((record.code as string) === 'ENOENT') {
        throw new Error(`系统缺少 PowerShell（${powershellBinary()}），无法执行 Windows Computer Use。`);
      }
      throw new Error(`Windows Computer Use 执行失败：${text.slice(0, 900) || '未知错误'}`);
    }
    const parsed = parseLastJson(stdout);
    if (parsed === null) {
      throw new Error(`PowerShell 返回了无法解析的内容：${stdout.trim().slice(0, 300) || '空输出'}`);
    }
    return parsed as T;
  } finally {
    try {
      unlinkSync(scriptFile);
    } catch {
      // ignore cleanup failure
    }
    try {
      unlinkSync(payloadFile);
    } catch {
      // ignore cleanup failure
    }
  }
}

function parseLastJson(text: string): unknown | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.startsWith('{')) continue;
    try {
      return JSON.parse(line);
    } catch {
      // keep looking
    }
  }
  const start = text.lastIndexOf('{');
  if (start >= 0) {
    try {
      return JSON.parse(text.slice(start).trim());
    } catch {
      return null;
    }
  }
  return null;
}

const COMMON_NATIVE = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class HarnessNative {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extraInfo);
  [DllImport("user32.dll")] public static extern void keybd_event(byte virtualKey, byte scanCode, uint flags, UIntPtr extraInfo);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
}
"@
`;

const STATE_SCRIPT = `
param([string]$PayloadFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$payload = Get-Content -LiteralPath $PayloadFile -Raw -Encoding UTF8 | ConvertFrom-Json
${COMMON_NATIVE}
try { [HarnessNative]::SetProcessDPIAware() | Out-Null } catch {}
Add-Type -AssemblyName System.Windows.Forms
try {
  $screen = [System.Windows.Forms.Screen]::PrimaryScreen
  $bounds = $screen.Bounds
  $point = New-Object HarnessNative+POINT
  [void][HarnessNative]::GetCursorPos([ref]$point)
  $hwnd = [HarnessNative]::GetForegroundWindow()
  [uint32]$foregroundPid = 0
  [void][HarnessNative]::GetWindowThreadProcessId($hwnd, [ref]$foregroundPid)
  $active = $null
  if ($foregroundPid -gt 0) {
    $process = Get-Process -Id $foregroundPid -ErrorAction SilentlyContinue
    if ($null -ne $process) {
      $active = [ordered]@{
        name = [string]$process.ProcessName
        bundleId = [string]$process.Path
        pid = [int]$foregroundPid
        title = [string]$process.MainWindowTitle
      }
    }
  }
  $running = @()
  if ($payload.includeApps) {
    $running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object {
      [ordered]@{
        name = [string]$_.ProcessName
        bundleId = [string]$_.Path
        pid = [int]$_.Id
        title = [string]$_.MainWindowTitle
      }
    })
  }
  $screenInfo = [ordered]@{
    originX = [int]$bounds.X
    originY = [int]$bounds.Y
    width = [int]$bounds.Width
    height = [int]$bounds.Height
    scale = 1
    pixelWidth = [int]$bounds.Width
    pixelHeight = [int]$bounds.Height
    main = $true
  }
  [ordered]@{
    ok = $true
    activeApp = $active
    screens = @($screenInfo)
    screen = $screenInfo
    mouse = [ordered]@{ x = [int]$point.X; y = [int]$point.Y }
    accessibilityTrusted = $true
    running = $running
  } | ConvertTo-Json -Compress -Depth 8
} catch {
  [ordered]@{ ok = $false; error = [string]$_.Exception.Message } | ConvertTo-Json -Compress
}
`;

const LIST_INSTALLED_SCRIPT = `
param([string]$PayloadFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$payload = Get-Content -LiteralPath $PayloadFile -Raw -Encoding UTF8 | ConvertFrom-Json
try {
  $items = @()
  try {
    $items = @(Get-StartApps -ErrorAction Stop | ForEach-Object {
      [ordered]@{ name = [string]$_.Name; path = [string]$_.AppID }
    })
  } catch {}
  if ($items.Count -eq 0) {
    $roots = @(
      [Environment]::GetFolderPath('StartMenu'),
      [Environment]::GetFolderPath('CommonStartMenu')
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
    $items = @()
    foreach ($root in $roots) {
      Get-ChildItem -LiteralPath $root -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
        $items += [ordered]@{ name = $_.BaseName; path = $_.FullName }
      }
    }
  }
  $filter = [string]$payload.filter
  if ($filter) {
    $items = @($items | Where-Object { $_.name -like ('*' + $filter + '*') })
  }
  $ordered = @($items | Sort-Object { $_.name } | Select-Object -First 300)
  [ordered]@{ ok = $true; items = $ordered } | ConvertTo-Json -Compress -Depth 6
} catch {
  [ordered]@{ ok = $false; error = [string]$_.Exception.Message } | ConvertTo-Json -Compress
}
`;

const OPEN_SCRIPT = `
param([string]$PayloadFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$payload = Get-Content -LiteralPath $PayloadFile -Raw -Encoding UTF8 | ConvertFrom-Json
try {
  if ($payload.url) {
    Start-Process -FilePath ([string]$payload.url)
  } elseif ($payload.app) {
    $app = [string]$payload.app
    if (Test-Path -LiteralPath $app) {
      Start-Process -FilePath $app
    } elseif ($app -match '!') {
      Start-Process -FilePath 'explorer.exe' -ArgumentList ('shell:AppsFolder\\' + $app)
    } else {
      Start-Process -FilePath $app
    }
  } else {
    throw '缺少 app 或 url'
  }
  [ordered]@{ ok = $true } | ConvertTo-Json -Compress
} catch {
  [ordered]@{ ok = $false; error = [string]$_.Exception.Message } | ConvertTo-Json -Compress
}
`;

const SCREENSHOT_SCRIPT = `
param([string]$PayloadFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$payload = Get-Content -LiteralPath $PayloadFile -Raw -Encoding UTF8 | ConvertFrom-Json
${COMMON_NATIVE}
try { [HarnessNative]::SetProcessDPIAware() | Out-Null } catch {}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
try {
  $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  try {
    $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $bitmap.Save([string]$payload.output, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $graphics.Dispose()
    $bitmap.Dispose()
  }
  [ordered]@{
    ok = $true
    width = [int]$bounds.Width
    height = [int]$bounds.Height
    originX = [int]$bounds.X
    originY = [int]$bounds.Y
    scale = 1
  } | ConvertTo-Json -Compress
} catch {
  [ordered]@{ ok = $false; error = [string]$_.Exception.Message } | ConvertTo-Json -Compress
}
`;

const INPUT_SCRIPT = `
param([string]$PayloadFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$payload = Get-Content -LiteralPath $PayloadFile -Raw -Encoding UTF8 | ConvertFrom-Json
${COMMON_NATIVE}
function Move-Cursor([int]$x, [int]$y) { [void][HarnessNative]::SetCursorPos($x, $y) }
function Mouse([uint32]$flags, [uint32]$data = 0) { [HarnessNative]::mouse_event($flags, 0, 0, $data, [UIntPtr]::Zero) }
try {
  $kind = [string]$payload.kind
  if ($kind -eq 'move') {
    Move-Cursor ([int]$payload.x) ([int]$payload.y)
  } elseif ($kind -eq 'click') {
    $button = [string]$payload.button
    if ($button -eq 'right') { $down = 0x0008; $up = 0x0010 }
    elseif ($button -eq 'middle') { $down = 0x0020; $up = 0x0040 }
    else { $down = 0x0002; $up = 0x0004 }
    Move-Cursor ([int]$payload.x) ([int]$payload.y)
    Start-Sleep -Milliseconds 35
    $count = [Math]::Max(1, [Math]::Min(3, [int]$payload.count))
    for ($i = 1; $i -le $count; $i += 1) {
      Mouse ([uint32]$down)
      Start-Sleep -Milliseconds 35
      Mouse ([uint32]$up)
      if ($i -lt $count) { Start-Sleep -Milliseconds 80 }
    }
  } elseif ($kind -eq 'drag') {
    $fromX = [int]$payload.fromX; $fromY = [int]$payload.fromY
    $toX = [int]$payload.toX; $toY = [int]$payload.toY
    $steps = [Math]::Max(6, [Math]::Min(60, [int]$payload.steps))
    $duration = [Math]::Max(100, [Math]::Min(2000, [int]$payload.durationMs))
    Move-Cursor $fromX $fromY
    Start-Sleep -Milliseconds 30
    Mouse 0x0002
    for ($i = 1; $i -le $steps; $i += 1) {
      $t = $i / $steps
      $x = [int]($fromX + ($toX - $fromX) * $t)
      $y = [int]($fromY + ($toY - $fromY) * $t)
      Move-Cursor $x $y
      Start-Sleep -Milliseconds ([Math]::Max(1, [int]($duration / $steps)))
    }
    Mouse 0x0004
  } elseif ($kind -eq 'scroll') {
    Move-Cursor ([int]$payload.x) ([int]$payload.y)
    $deltaX = [double]$payload.deltaX
    $deltaY = [double]$payload.deltaY
    $unit = [string]$payload.unit
    if ($unit -eq 'line') {
      $wheelY = [int]($deltaY * 120)
      $wheelX = [int]($deltaX * 120)
    } else {
      $wheelY = [int]([Math]::Sign($deltaY) * [Math]::Max(120, [Math]::Round([Math]::Abs($deltaY) * 1.2)))
      $wheelX = [int]([Math]::Sign($deltaX) * [Math]::Max(120, [Math]::Round([Math]::Abs($deltaX) * 1.2)))
    }
    if ($wheelY -ne 0) { Mouse ([uint32]0x0800) ([uint32]([BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$wheelY), 0))) }
    if ($wheelX -ne 0) { Mouse ([uint32]0x1000) ([uint32]([BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$wheelX), 0))) }
  } else {
    throw ('不支持的输入动作：' + $kind)
  }
  [ordered]@{ ok = $true } | ConvertTo-Json -Compress
} catch {
  [ordered]@{ ok = $false; error = [string]$_.Exception.Message } | ConvertTo-Json -Compress
}
`;

const KEYBOARD_SCRIPT = `
param([string]$PayloadFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$payload = Get-Content -LiteralPath $PayloadFile -Raw -Encoding UTF8 | ConvertFrom-Json
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class HarnessKeyboard {
  [DllImport("user32.dll")] public static extern void keybd_event(byte virtualKey, byte scanCode, uint flags, UIntPtr extraInfo);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION U; }
  public static void KeyDown(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); }
  public static void KeyUp(byte vk) { keybd_event(vk, 0, 2, UIntPtr.Zero); }
  public static void Tap(byte vk) { KeyDown(vk); KeyUp(vk); }
  public static void SendText(string text) {
    foreach (char ch in text) {
      if (ch == '\\r') continue;
      if (ch == '\\n') { Tap(0x0D); continue; }
      if (ch == '\\t') { Tap(0x09); continue; }
      INPUT[] inputs = new INPUT[2];
      inputs[0].type = 1;
      inputs[0].U.ki.wScan = (ushort)ch;
      inputs[0].U.ki.dwFlags = 0x0004;
      inputs[1].type = 1;
      inputs[1].U.ki.wScan = (ushort)ch;
      inputs[1].U.ki.dwFlags = 0x0006;
      SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
    }
  }
}
"@
try {
  $kind = [string]$payload.kind
  if ($kind -eq 'type') {
    $text = [string]$payload.text
    [HarnessKeyboard]::SendText($text)
  } elseif ($kind -eq 'key') {
    $modifiers = @($payload.modifiers | ForEach-Object { [byte]$_ })
    $key = [byte]$payload.vk
    foreach ($modifier in $modifiers) { [HarnessKeyboard]::KeyDown($modifier); Start-Sleep -Milliseconds 15 }
    [HarnessKeyboard]::KeyDown($key); Start-Sleep -Milliseconds 25; [HarnessKeyboard]::KeyUp($key)
    [array]::Reverse($modifiers)
    foreach ($modifier in $modifiers) { [HarnessKeyboard]::KeyUp($modifier); Start-Sleep -Milliseconds 15 }
  } else {
    throw ('不支持的键盘动作：' + $kind)
  }
  [ordered]@{ ok = $true } | ConvertTo-Json -Compress
} catch {
  [ordered]@{ ok = $false; error = [string]$_.Exception.Message } | ConvertTo-Json -Compress
}
`;

export type WindowsScreenInfo = {
  originX: number;
  originY: number;
  width: number;
  height: number;
  scale: number;
  pixelWidth: number;
  pixelHeight: number;
};

export type WindowsState = {
  ok?: boolean;
  activeApp: { name: string; bundleId: string | null; pid: number; title?: string } | null;
  screens: Array<WindowsScreenInfo & { main?: boolean }>;
  screen: WindowsScreenInfo;
  mouse: { x: number; y: number };
  accessibilityTrusted: boolean;
  running: Array<{ name: string; bundleId: string | null; pid: number; title?: string }>;
};

function asArray<T>(value: T | T[] | null | undefined): T[] {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

async function readWindowsState(includeApps = false): Promise<WindowsState> {
  const raw = await runWindowsScript<WindowsState & { ok?: boolean; error?: string }>(STATE_SCRIPT, { includeApps });
  if (raw.ok === false) throw new Error(raw.error || '无法读取 Windows 桌面状态');
  const screens = asArray(raw.screens).map((screen) => ({
    ...screen,
    scale: Number(screen.scale) || 1,
    width: Number(screen.width) || 0,
    height: Number(screen.height) || 0,
    originX: Number(screen.originX) || 0,
    originY: Number(screen.originY) || 0,
    pixelWidth: Math.round((Number(screen.pixelWidth) || Number(screen.width) || 0) * (Number(screen.scale) || 1)),
    pixelHeight: Math.round((Number(screen.pixelHeight) || Number(screen.height) || 0) * (Number(screen.scale) || 1)),
  }));
  const screen = raw.screen
    ? screens.find((item, index) => index === 0) ?? screens[0]
    : screens[0];
  if (!screen || !screen.width || !screen.height) {
    throw new Error('无法读取 Windows 主屏幕尺寸；请确认当前存在可用的交互式桌面会话。');
  }
  return {
    activeApp: raw.activeApp ?? null,
    screens,
    screen,
    mouse: {
      x: Number(raw.mouse?.x) || 0,
      y: Number(raw.mouse?.y) || 0,
    },
    accessibilityTrusted: raw.accessibilityTrusted !== false,
    running: asArray(raw.running),
  };
}

export function mapWindowsPoint(input: {
  x: number;
  y: number;
  coordinateSpace?: 'screenshot' | 'screen';
  screen: WindowsScreenInfo;
}): { x: number; y: number; screenshotX: number | null; screenshotY: number | null } {
  const space = input.coordinateSpace === 'screen' ? 'screen' : 'screenshot';
  const scale = input.screen.scale || 1;
  const maxX = space === 'screenshot' ? input.screen.pixelWidth : input.screen.width;
  const maxY = space === 'screenshot' ? input.screen.pixelHeight : input.screen.height;
  if (input.x < 0 || input.y < 0 || input.x > maxX || input.y > maxY) {
    throw new Error(
      `坐标 (${input.x}, ${input.y}) 超出主屏幕范围（${space === 'screenshot' ? '截图像素' : '屏幕像素'} 0..${maxX} × 0..${maxY}）。`,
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

const WINDOWS_NAMED_KEYS: Record<string, number> = {
  return: 0x0d, enter: 0x0d, tab: 0x09, space: 0x20,
  backspace: 0x08, delete: 0x08, forwarddelete: 0x2e, del: 0x2e,
  escape: 0x1b, esc: 0x1b, insert: 0x2d, ins: 0x2d,
  left: 0x25, arrowleft: 0x25, up: 0x26, arrowup: 0x26,
  right: 0x27, arrowright: 0x27, down: 0x28, arrowdown: 0x28,
  home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  capslock: 0x14, numlock: 0x90, scrolllock: 0x91, printscreen: 0x2c, pause: 0x13,
};
for (let i = 1; i <= 12; i += 1) WINDOWS_NAMED_KEYS[`f${i}`] = 111 + i;

const WINDOWS_SYMBOL_KEYS: Record<string, { vk: number; shift?: boolean }> = {
  '-': { vk: 0xbd }, '=': { vk: 0xbb }, '[': { vk: 0xdb }, ']': { vk: 0xdd },
  '\\': { vk: 0xdc }, ';': { vk: 0xba }, "'": { vk: 0xde }, ',': { vk: 0xbc },
  '.': { vk: 0xbe }, '/': { vk: 0xbf }, '`': { vk: 0xc0 },
  '!': { vk: 0x31, shift: true }, '@': { vk: 0x32, shift: true }, '#': { vk: 0x33, shift: true },
  '$': { vk: 0x34, shift: true }, '%': { vk: 0x35, shift: true }, '^': { vk: 0x36, shift: true },
  '&': { vk: 0x37, shift: true }, '*': { vk: 0x38, shift: true }, '(': { vk: 0x39, shift: true },
  ')': { vk: 0x30, shift: true }, '_': { vk: 0xbd, shift: true }, '+': { vk: 0xbb, shift: true },
  '{': { vk: 0xdb, shift: true }, '}': { vk: 0xdd, shift: true }, '|': { vk: 0xdc, shift: true },
  ':': { vk: 0xba, shift: true }, '"': { vk: 0xde, shift: true }, '<': { vk: 0xbc, shift: true },
  '>': { vk: 0xbe, shift: true }, '?': { vk: 0xbf, shift: true }, '~': { vk: 0xc0, shift: true },
};

export function resolveWindowsKeySpec(rawKey: string): { vk: number; needsShift: boolean } {
  const original = rawKey.trim();
  if (!original) throw new Error('key 不能为空');
  if (original.length === 1) {
    const char = original.toUpperCase();
    if (/[A-Z]/.test(char)) return { vk: char.charCodeAt(0), needsShift: false };
    if (/[0-9]/.test(char)) return { vk: char.charCodeAt(0), needsShift: false };
    const symbol = WINDOWS_SYMBOL_KEYS[original];
    if (symbol) return { vk: symbol.vk, needsShift: Boolean(symbol.shift) };
  }
  const normalized = original.toLowerCase().replace(/[\s_-]/g, '');
  if (WINDOWS_NAMED_KEYS[normalized] !== undefined) {
    return { vk: WINDOWS_NAMED_KEYS[normalized], needsShift: false };
  }
  throw new Error(`不支持的按键：${rawKey}。可用字母、数字、符号、方向键、Enter、Esc、Tab、Backspace、Home/End、PageUp/PageDown、F1-F12。`);
}

function parseWindowsInlineKey(rawKey: string): { key: string; inlineModifiers: string[] } {
  if (rawKey === '+') return { key: '+', inlineModifiers: [] };
  if (!rawKey.includes('+')) return { key: rawKey, inlineModifiers: [] };
  const parts = rawKey.split('+');
  const key = parts.pop() || '';
  return { key, inlineModifiers: parts.filter(Boolean) };
}

function normalizeWindowsModifiers(input: unknown, inline: string[] = []): number[] {
  const raw = Array.isArray(input) ? input.map(String) : [];
  const mapped = new Set<number>();
  for (const item of [...inline, ...raw]) {
    const value = item.trim().toLowerCase();
    if (!value) continue;
    if (['cmd', 'command', 'meta', 'win', 'windows', '⌘'].includes(value)) mapped.add(0x5b);
    else if (['ctrl', 'control', '⌃'].includes(value)) mapped.add(0x11);
    else if (['alt', 'option', 'opt', '⌥'].includes(value)) mapped.add(0x12);
    else if (['shift', '⇧'].includes(value)) mapped.add(0x10);
    else throw new Error(`不支持的修饰键：${item}`);
  }
  if (mapped.size > 4) throw new Error('修饰键过多');
  return [...mapped];
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clampWait(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(5_000, Math.round(number))) : 0;
}

function toFiniteNumber(value: unknown, label: string): number {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`${label} 必须是数字`);
  return number;
}

function screenshotDir(context: ToolExecutionContext): string {
  const base = context.dataDir || path.join(tmpdir(), 'aster');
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
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

async function takeWindowsScreenshot(context: ToolExecutionContext): Promise<Record<string, unknown>> {
  const raw = await readWindowsState(false);
  const dir = screenshotDir(context);
  const file = `shot-${Date.now()}-${randomUUID().slice(0, 8)}.png`;
  const output = path.join(dir, file);
  const result = await runWindowsScript<{ ok: boolean; error?: string; width?: number; height?: number }>(
    SCREENSHOT_SCRIPT,
    { output },
    20_000,
  );
  if (!result.ok) throw new Error(`Windows 截图失败：${result.error || '请确认当前处于交互式桌面会话'}`);
  if (!existsSync(output)) throw new Error('Windows 截图失败：没有生成 PNG 文件');
  const buffer = readFileSync(output);
  const size = pngSize(buffer);
  if (!size.width || !size.height) throw new Error('Windows 截图文件不是有效的 PNG');
  pruneScreenshots(dir);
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
    dataUrl: `data:image/png;base64,${buffer.toString('base64')}`,
  };
}

export async function getWindowsComputerStatus() {
  if (process.platform !== 'win32') {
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
      hint: 'Windows Computer Use 适配器仅在 Windows 上启用。',
    };
  }
  try {
    const state = await readWindowsState(false);
    return {
      supported: true,
      platform: process.platform,
      backend: 'windows' as const,
      osascriptAvailable: false,
      screencaptureAvailable: true,
      powershellAvailable: true,
      accessibilityTrusted: true,
      screen: state.screen,
      activeApp: state.activeApp?.name ?? null,
      hint: 'Windows 桌面控制已就绪。普通桌面无需辅助功能授权；锁屏、安全桌面和 UAC 提权窗口可能拒绝输入，这是 Windows UIPI 限制。',
    };
  } catch (error) {
    return {
      supported: true,
      platform: process.platform,
      backend: 'windows' as const,
      osascriptAvailable: false,
      screencaptureAvailable: true,
      powershellAvailable: false,
      accessibilityTrusted: null,
      screen: null,
      activeApp: null,
      hint: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function executeWindowsAction(
  args: Record<string, unknown>,
  context: ToolExecutionContext,
): Promise<unknown> {
  if (process.platform !== 'win32') throw new Error('Windows Computer Use 只能在 Windows 上执行。');
  const action = String(args.action ?? '').trim();
  switch (action) {
    case 'state': {
      const state = await readWindowsState(false);
      return {
        action: 'state',
        platform: process.platform,
        backend: 'windows',
        activeApp: state.activeApp,
        accessibilityTrusted: true,
        screen: state.screen,
        cursor: state.mouse,
        supports: { screenshot: true, input: true, powershell: true },
        hint: 'Windows 普通桌面可控制；UAC 提权窗口、锁屏和安全桌面受系统限制。',
      };
    }
    case 'list_apps': {
      const scope = String(args.scope ?? 'running');
      const filter = String(args.filter ?? '').trim().toLowerCase();
      const state = await readWindowsState(scope === 'running' || scope === 'both');
      const running = state.running
        .filter((item) => !filter || item.name.toLowerCase().includes(filter) || (item.bundleId ?? '').toLowerCase().includes(filter) || (item.title ?? '').toLowerCase().includes(filter))
        .slice(0, 300);
      let installed: Array<{ name: string; path: string }> = [];
      if (scope === 'installed' || scope === 'both') {
        const result = await runWindowsScript<{ ok: boolean; error?: string; items?: Array<{ name: string; path: string }> }>(
          LIST_INSTALLED_SCRIPT,
          { filter },
        );
        if (!result.ok) throw new Error(`读取 Windows 应用列表失败：${result.error || '未知错误'}`);
        installed = asArray(result.items).slice(0, 300);
      }
      return {
        action: 'list_apps',
        scope,
        activeApp: state.activeApp,
        running,
        installed,
        counts: { running: running.length, installed: installed.length },
      };
    }
    case 'open_app': {
      const app = String(args.app ?? '').trim();
      if (!app || app.length > 240) throw new Error('app 不能为空，且长度不能超过 240');
      const result = await runWindowsScript<{ ok: boolean; error?: string }>(OPEN_SCRIPT, { app });
      if (!result.ok) throw new Error(`无法打开应用「${app}」：${result.error || '未知错误'}`);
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
      const result = await runWindowsScript<{ ok: boolean; error?: string }>(OPEN_SCRIPT, { url: parsed.href });
      if (!result.ok) throw new Error(`无法打开 URL：${result.error || '未知错误'}`);
      await delay(250 + clampWait(args.wait_ms));
      return { action: 'open_url', url: parsed.href, opened: true };
    }
    case 'screenshot':
      return takeWindowsScreenshot(context);
    case 'click': {
      const state = await readWindowsState(false);
      const x = toFiniteNumber(args.x, 'x');
      const y = toFiniteNumber(args.y, 'y');
      const space = args.coordinate_space === 'screen' ? 'screen' : 'screenshot';
      const point = mapWindowsPoint({ x, y, coordinateSpace: space, screen: state.screen });
      const button = ['left', 'right', 'middle'].includes(String(args.button)) ? String(args.button) : 'left';
      const count = Math.max(1, Math.min(3, Math.round(Number(args.count) || 1)));
      const result = await runWindowsScript<{ ok: boolean; error?: string }>(INPUT_SCRIPT, {
        kind: 'click', x: point.x, y: point.y, button, count,
      });
      if (!result.ok) throw new Error(`点击失败：${result.error || '未知错误'}`);
      await delay(120 + clampWait(args.wait_ms));
      return { action: 'click', button, count, coordinateSpace: space, input: { x, y }, logical: { x: point.x, y: point.y }, screenshot: { x: point.screenshotX, y: point.screenshotY } };
    }
    case 'drag': {
      const state = await readWindowsState(false);
      const space = args.coordinate_space === 'screen' ? 'screen' : 'screenshot';
      const from = mapWindowsPoint({
        x: toFiniteNumber(args.from_x, 'from_x'),
        y: toFiniteNumber(args.from_y, 'from_y'),
        coordinateSpace: space,
        screen: state.screen,
      });
      const to = mapWindowsPoint({
        x: toFiniteNumber(args.to_x, 'to_x'),
        y: toFiniteNumber(args.to_y, 'to_y'),
        coordinateSpace: space,
        screen: state.screen,
      });
      const durationMs = Math.max(100, Math.min(2_000, Math.round(Number(args.duration_ms) || 350)));
      const result = await runWindowsScript<{ ok: boolean; error?: string }>(INPUT_SCRIPT, {
        kind: 'drag', fromX: from.x, fromY: from.y, toX: to.x, toY: to.y,
        durationMs, steps: Math.max(8, Math.min(40, Math.round(durationMs / 18))),
      });
      if (!result.ok) throw new Error(`拖拽失败：${result.error || '未知错误'}`);
      await delay(clampWait(args.wait_ms));
      return { action: 'drag', coordinateSpace: space, from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, durationMs };
    }
    case 'scroll': {
      const state = await readWindowsState(false);
      const deltaX = toFiniteNumber(args.delta_x ?? 0, 'delta_x');
      const deltaY = toFiniteNumber(args.delta_y ?? 0, 'delta_y');
      if (!deltaX && !deltaY) throw new Error('delta_x 和 delta_y 不能同时为 0');
      if (Math.abs(deltaX) > 5_000 || Math.abs(deltaY) > 5_000) throw new Error('单次滚动幅度过大（最大 5000）');
      const space = args.coordinate_space === 'screen' ? 'screen' : 'screenshot';
      let logical = state.mouse;
      if (args.x !== undefined || args.y !== undefined) {
        logical = mapWindowsPoint({
          x: toFiniteNumber(args.x, 'x'), y: toFiniteNumber(args.y, 'y'),
          coordinateSpace: space, screen: state.screen,
        });
      }
      const unit = args.unit === 'line' ? 'line' : 'pixel';
      const result = await runWindowsScript<{ ok: boolean; error?: string }>(INPUT_SCRIPT, {
        kind: 'scroll', x: logical.x, y: logical.y, deltaX, deltaY, unit,
      });
      if (!result.ok) throw new Error(`滚动失败：${result.error || '未知错误'}`);
      await delay(100 + clampWait(args.wait_ms));
      return { action: 'scroll', deltaX, deltaY, unit, logical: { x: logical.x, y: logical.y } };
    }
    case 'type': {
      const text = String(args.text ?? '');
      if (!text) throw new Error('text 不能为空');
      if (text.length > 8_000) throw new Error('单次输入文本过长（上限 8000 字符），请拆分');
      const result = await runWindowsScript<{ ok: boolean; error?: string }>(KEYBOARD_SCRIPT, { kind: 'type', text }, 25_000);
      if (!result.ok) throw new Error(`文本输入失败：${result.error || '未知错误'}`);
      await delay(100 + clampWait(args.wait_ms));
      return { action: 'type', characters: Array.from(text).length };
    }
    case 'key': {
      const parsed = parseWindowsInlineKey(String(args.key ?? ''));
      const resolved = resolveWindowsKeySpec(parsed.key);
      const modifiers = normalizeWindowsModifiers(args.modifiers, parsed.inlineModifiers);
      if (resolved.needsShift && !modifiers.includes(0x10)) modifiers.push(0x10);
      const result = await runWindowsScript<{ ok: boolean; error?: string }>(KEYBOARD_SCRIPT, {
        kind: 'key', vk: resolved.vk, modifiers,
      });
      if (!result.ok) throw new Error(`按键操作失败：${result.error || '未知错误'}`);
      await delay(70 + clampWait(args.wait_ms));
      return { action: 'key', key: parsed.key, modifiers };
    }
    default:
      throw new Error(
        `不支持的电脑动作：${action || '空'}。可用动作：state、screenshot、list_apps、open_app、open_url、click、type、key、scroll、drag。`,
      );
  }
}
