#!/usr/bin/env node
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const brandDir = join(root, 'assets', 'brand');
const desktopBuildDir = join(root, 'apps', 'desktop', 'build');
const webPublicDir = join(root, 'apps', 'web', 'public');
const macSvg = join(brandDir, 'aster-icon-mac.svg');
const winSvg = join(brandDir, 'aster-icon-win.svg');
const markSvg = join(brandDir, 'aster-mark.svg');

const requireTool = (name) => {
  try {
    execFileSync('which', [name], { stdio: 'ignore' });
  } catch {
    throw new Error(`缺少 ${name}。品牌图标脚本依赖 macOS 自带的 sips 与 iconutil。`);
  }
};

const run = (command, args) => execFileSync(command, args, { stdio: 'pipe' });

const renderPng = (svg, size, out) => {
  mkdirSync(dirname(out), { recursive: true });
  run('sips', ['-s', 'format', 'png', '-z', String(size), String(size), svg, '--out', out]);
};

const parseSingleIco = (file) => {
  const data = readFileSync(file);
  if (data.length < 22 || data.readUInt16LE(0) !== 0 || data.readUInt16LE(2) !== 1 || data.readUInt16LE(4) !== 1) {
    throw new Error(`无法解析 ICO：${file}`);
  }
  const size = data.readUInt32LE(14);
  const offset = data.readUInt32LE(18);
  return {
    width: data[6] === 0 ? 256 : data[6],
    height: data[7] === 0 ? 256 : data[7],
    colors: data[8],
    planes: data.readUInt16LE(10) || 1,
    bits: data.readUInt16LE(12) || 32,
    payload: data.subarray(offset, offset + size),
  };
};

const buildIco = (svg, sizes, out, tempDir, prefix) => {
  const entries = sizes.map((size) => {
    const png = join(tempDir, `${prefix}-${size}.png`);
    const single = join(tempDir, `${prefix}-${size}.ico`);
    renderPng(svg, size, png);
    run('sips', ['-s', 'format', 'ico', png, '--out', single]);
    return parseSingleIco(single);
  });

  const header = Buffer.alloc(6 + entries.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);

  let offset = header.length;
  entries.forEach((entry, index) => {
    const at = 6 + index * 16;
    header.writeUInt8(entry.width >= 256 ? 0 : entry.width, at);
    header.writeUInt8(entry.height >= 256 ? 0 : entry.height, at + 1);
    header.writeUInt8(entry.colors, at + 2);
    header.writeUInt8(0, at + 3);
    header.writeUInt16LE(entry.planes, at + 4);
    header.writeUInt16LE(entry.bits, at + 6);
    header.writeUInt32LE(entry.payload.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += entry.payload.length;
  });

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.concat([header, ...entries.map((entry) => entry.payload)]));
};

const main = () => {
  requireTool('sips');
  requireTool('iconutil');

  mkdirSync(desktopBuildDir, { recursive: true });
  mkdirSync(webPublicDir, { recursive: true });
  const tempDir = mkdtempSync(join(tmpdir(), 'aster-brand-'));

  try {
    // macOS: build a full iconset from vector renders and convert to ICNS.
    const iconset = join(tempDir, 'Aster.iconset');
    mkdirSync(iconset, { recursive: true });
    const iconsetSizes = [
      ['icon_16x16.png', 16],
      ['icon_16x16@2x.png', 32],
      ['icon_32x32.png', 32],
      ['icon_32x32@2x.png', 64],
      ['icon_128x128.png', 128],
      ['icon_128x128@2x.png', 256],
      ['icon_256x256.png', 256],
      ['icon_256x256@2x.png', 512],
      ['icon_512x512.png', 512],
      ['icon_512x512@2x.png', 1024],
    ];
    for (const [name, size] of iconsetSizes) renderPng(macSvg, size, join(iconset, name));
    run('iconutil', ['-c', 'icns', iconset, '-o', join(desktopBuildDir, 'icon.icns')]);

    // Windows: multi-resolution ICO (DIB 16-128, PNG 256 from sips), plus 1024 PNG fallback.
    buildIco(winSvg, [16, 24, 32, 48, 64, 128, 256], join(desktopBuildDir, 'icon.ico'), tempDir, 'win');
    renderPng(winSvg, 1024, join(desktopBuildDir, 'icon.png'));

    // Web favicon / touch icon set.
    buildIco(winSvg, [16, 32, 48], join(webPublicDir, 'favicon.ico'), tempDir, 'web');
    renderPng(winSvg, 16, join(webPublicDir, 'favicon-16x16.png'));
    renderPng(winSvg, 32, join(webPublicDir, 'favicon-32x32.png'));
    renderPng(winSvg, 180, join(webPublicDir, 'apple-touch-icon.png'));
    copyFileSync(winSvg, join(webPublicDir, 'favicon.svg'));
    copyFileSync(markSvg, join(webPublicDir, 'aster-mark.svg'));

    console.log('Aster brand assets built:');
    console.log('  apps/desktop/build/icon.icns');
    console.log('  apps/desktop/build/icon.ico');
    console.log('  apps/desktop/build/icon.png (1024)');
    console.log('  apps/web/public/favicon.* + apple-touch-icon.png');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
};

main();
