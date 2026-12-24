import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('branding: packaged metadata uses Aster and dev dock icon is applied', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.build.productName, 'Aster');
  assert.equal(pkg.build.appId, 'com.aster.workspace');
  assert.equal(pkg.build.mac.icon, 'build/icon.icns');
  assert.equal(pkg.build.win.icon, 'build/icon.ico');
  assert.equal(pkg.build.nsis.installerIcon, 'build/icon.ico');
  assert.equal(pkg.build.nsis.uninstallerIcon, 'build/icon.ico');
  assert.doesNotMatch(JSON.stringify(pkg), /glass[\s-]?harness/i);

  for (const file of ['icon.png', 'icon.icns', 'icon.ico']) {
    assert.ok(existsSync(join(ROOT, 'build', file)), `${file} should exist`);
  }

  const main = readFileSync(join(ROOT, 'src', 'main.mjs'), 'utf8');
  assert.match(main, /app\.setName\('Aster'\)/);
  assert.match(main, /app\.dock\.setIcon\(icon\)/);
  assert.match(main, /applyDesktopIcon\(\);/);
});
