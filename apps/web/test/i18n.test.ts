import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import zhCN from '../src/locales/zh-CN';
import enUS from '../src/locales/en-US';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_ROOT = path.join(WEB_ROOT, 'src');
const LOCALE_ROOT = path.join(SRC_ROOT, 'locales');
const DESKTOP_SRC = path.resolve(WEB_ROOT, '..', 'desktop', 'src');
const HAN = /[\u3400-\u9fff]/u;
const ALLOWED_EMPTY_KEYS = new Set(['slash.new.hint', 'slash.compact.hint', 'slash.clear.hint']);
const ALLOWED_ENGLISH_HAN_KEYS = new Set(['general.lang.zh']);

const ALLOWED_JSX_TEXT = new Set([
  '.claude',
  'Computer Use',
  'Gateway',
  'GH',
  'Glass Harness',
  'JSON',
  'MD',
  'SSH',
  'ms',
  'pnpm eval -- --suite',
  'v',
]);

const ALLOWED_LITERAL_ATTRS: Record<string, Set<string>> = {
  placeholder: new Set([
    'sk-…',
    '/Users/you/projects',
    'https://api.deepseek.com/v1',
    'default',
    'API_KEY=...',
    '/path/to/project',
    'https://example.com/mcp',
    'Authorization: Bearer ...',
    'code-review',
    'review',
  ]),
  title: new Set(),
  'aria-label': new Set(),
  ariaLabel: new Set(),
  alt: new Set(),
};

function walkSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      if (full !== LOCALE_ROOT) walkSourceFiles(full, acc);
    } else if (/\.(ts|tsx)$/.test(name)) {
      acc.push(full);
    }
  }
  return acc;
}

function walkDesktopFiles(dir: string, acc: string[] = []): string[] {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) walkDesktopFiles(full, acc);
    else if (/\.(mjs|cjs|js)$/.test(name) && name !== 'i18n.mjs') acc.push(full);
  }
  return acc;
}

function isPunctuationOrNumber(text: string): boolean {
  return /^[\s\d.,:;!?[\](){}<>/\\|+−×÷=~*#·•…—–\-✓✗●○↑↓$%⎇]+$/u.test(text);
}

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]).sort();
}

test('i18n：中英文 key 集合和插值变量完全一致', () => {
  const zhKeys = Object.keys(zhCN).sort();
  const enKeys = Object.keys(enUS).sort();
  assert.deepEqual(enKeys, zhKeys);

  for (const key of zhKeys) {
    const zhValue = zhCN[key as keyof typeof zhCN];
    const enValue = enUS[key as keyof typeof enUS];
    if (!ALLOWED_EMPTY_KEYS.has(key)) {
      assert.ok(zhValue.trim().length > 0, `${key} 的中文文案为空`);
      assert.ok(enValue.trim().length > 0, `${key} 的英文文案为空`);
    }
    if (!ALLOWED_ENGLISH_HAN_KEYS.has(key)) {
      assert.ok(!HAN.test(enValue), `${key} 的英文文案仍包含中文`);
    }
    assert.deepEqual(placeholders(enValue), placeholders(zhValue), `${key} 的插值变量不一致`);
  }
});

test('i18n：源码中不存在未接入翻译的中文 UI 文案', () => {
  const violations: string[] = [];
  for (const file of walkSourceFiles(SRC_ROOT).sort()) {
    const source = fs.readFileSync(file, 'utf8');
    const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
    const visit = (node: ts.Node): void => {
      let text: string | null = null;
      let kindLabel = '';
      if (ts.isJsxText(node)) {
        text = node.getText(sf).replace(/\s+/g, ' ').trim();
        kindLabel = 'JSX 文本';
      } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        text = node.text;
        kindLabel = '字符串字面量';
      } else if (ts.isTemplateExpression(node)) {
        text = node.getText(sf);
        kindLabel = '模板字符串';
      }
      if (text && HAN.test(text)) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        violations.push(`${path.relative(WEB_ROOT, file)}:${pos.line + 1} [${kindLabel}] ${JSON.stringify(text)}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  assert.deepEqual(violations, [], `发现未国际化的中文文案：\n${violations.join('\n')}`);
});

test('i18n：JSX 可见文案和可见属性没有绕过翻译', () => {
  const violations: string[] = [];
  for (const file of walkSourceFiles(SRC_ROOT).sort()) {
    const source = fs.readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const rel = path.relative(WEB_ROOT, file);
    const visit = (node: ts.Node): void => {
      if (ts.isJsxText(node)) {
        const text = node.getText(sf).replace(/\s+/g, ' ').trim();
        if (text && !ALLOWED_JSX_TEXT.has(text) && !isPunctuationOrNumber(text)) {
          const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          violations.push(`${rel}:${pos.line + 1} JSX 文本 ${JSON.stringify(text)}`);
        }
      }
      if (ts.isJsxAttribute(node) && node.initializer && ts.isStringLiteral(node.initializer)) {
        const name = node.name.getText(sf);
        const allowed = ALLOWED_LITERAL_ATTRS[name];
        if (allowed) {
          const value = node.initializer.text;
          if (!allowed.has(value)) {
            const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            violations.push(`${rel}:${pos.line + 1} ${name}=${JSON.stringify(value)}`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  assert.deepEqual(violations, [], `发现绕过 i18n 的界面文案：\n${violations.join('\n')}`);
});

test('i18n：所有静态 translate()/t() 调用都有中英文资源', () => {
  const keys = new Set(Object.keys(zhCN));
  const violations: string[] = [];
  for (const file of walkSourceFiles(SRC_ROOT).sort()) {
    const source = fs.readFileSync(file, 'utf8');
    const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const name = node.expression.text;
        if ((name === 't' || name === 'translate') && node.arguments.length > 0) {
          const first = node.arguments[0];
          if (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) {
            if (!keys.has(first.text)) {
              const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
              violations.push(`${path.relative(WEB_ROOT, file)}:${pos.line + 1} ${name}('${first.text}')`);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  assert.deepEqual(violations, [], `发现缺失的翻译 key：\n${violations.join('\n')}`);
});

test('i18n：CSS 不通过 content 硬编码界面文案', () => {
  const css = fs.readFileSync(path.join(SRC_ROOT, 'styles.css'), 'utf8');
  const hardcoded = [...css.matchAll(/content\s*:\s*(['"])(.*?)\1/g)]
    .map((match) => match[2])
    .filter(Boolean);
  assert.deepEqual(hardcoded, [], `发现 CSS 硬编码文案：${hardcoded.join(', ')}`);
});

test('i18n：Electron 主进程除 i18n 资源外没有硬编码中文', () => {
  const violations: string[] = [];
  for (const file of walkDesktopFiles(DESKTOP_SRC).sort()) {
    const source = fs.readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const visit = (node: ts.Node): void => {
      let text: string | null = null;
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) text = node.text;
      else if (ts.isTemplateExpression(node)) text = node.getText(sf);
      if (text && HAN.test(text)) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        violations.push(`${path.relative(DESKTOP_SRC, file)}:${pos.line + 1} ${JSON.stringify(text)}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  assert.deepEqual(violations, [], `发现 Electron 主进程硬编码中文：\n${violations.join('\n')}`);
});

test('i18n：Electron 主进程资源中英文完整且插值一致', async () => {
  const desktopI18n = await import('../../desktop/src/i18n.mjs');
  const { zh, en } = desktopI18n.desktopResources;
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  for (const key of Object.keys(zh)) {
    assert.ok(zh[key].trim().length > 0, `desktop ${key} 中文为空`);
    assert.ok(en[key].trim().length > 0, `desktop ${key} 英文为空`);
    assert.deepEqual(placeholders(en[key]), placeholders(zh[key]), `desktop ${key} 插值不一致`);
  }
});
