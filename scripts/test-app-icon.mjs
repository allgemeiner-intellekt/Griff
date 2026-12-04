// The menu bar icon comes from one generated template image and nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importBundle } from './lib/bundle-import.mjs';

const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const { createAppTray } = await importBundle(fileURLToPath(new URL('../src/main/app-icon.ts', import.meta.url)), {
  external: ['electron'],
});

const RESOURCES = '/Applications/Griff.app/Contents/Resources';

// `files` lists the readable @1x paths; their @2x siblings are readable unless
// listed in `missing2x`, mirroring how Electron loads `name@2x.png` alongside.
function fakeElectron({ packaged, files = new Set(), missing2x = new Set() }) {
  const loaded = [];
  const trays = [];
  const electron = {
    app: { isPackaged: packaged, getAppPath: () => (packaged ? `${RESOURCES}/app.asar` : root) },
    nativeImage: {
      createFromPath(file) {
        loaded.push(file);
        const image = { file, template: false };
        return Object.assign(image, {
          isEmpty: () => !files.has(file) && !missing2x.has(file),
          getScaleFactors: () => [files.has(file) ? 1 : null, missing2x.has(file) ? null : 2].filter(Boolean),
          setTemplateImage: (value) => { image.template = value; },
        });
      },
    },
    Tray: class {
      constructor(image) { this.image = image; trays.push(this); }
      setToolTip(text) { this.toolTip = text; }
      setContextMenu(menu) { this.menu = menu; }
      destroy() {}
    },
    Menu: { buildFromTemplate: (template) => template },
  };
  return { electron, loaded, trays };
}

const options = (electron, overrides = {}) => ({
  electron,
  resourcesPath: RESOURCES,
  platform: 'darwin',
  showMenuBarIcon: true,
  onOpen() {},
  onQuit() {},
  ...overrides,
});

test('a packaged app loads the tray template from Resources', () => {
  const file = `${RESOURCES}/griffTrayTemplate.png`;
  const { electron, loaded, trays } = fakeElectron({ packaged: true, files: new Set([file]) });
  const tray = createAppTray(options(electron));
  assert.deepEqual(loaded, [file]);
  assert.equal(trays.length, 1);
  assert.equal(tray.image.file, file);
  assert.equal(tray.image.template, true);
  assert.equal(tray.toolTip, 'Griff');
  assert.deepEqual(tray.menu.map((item) => item.label ?? item.type), ['Open Griff', 'separator', 'Quit Griff']);
});

test('packaging ships the template under the name the app loads', () => {
  const shipped = pkg.build.extraResources.map(({ from, to }) => [from, to]);
  for (const name of ['griffTrayTemplate.png', 'griffTrayTemplate@2x.png']) {
    const entry = shipped.find(([, to]) => to === name);
    assert.ok(entry, `${name} is not in extraResources`);
    assert.ok(existsSync(new URL(`../${entry[0]}`, import.meta.url)), entry[0]);
  }
});

test('development loads the committed generated template from the checkout', () => {
  const file = join(root, 'brand', 'generated', 'griffTrayTemplate.png');
  const { electron, loaded, trays } = fakeElectron({ packaged: false, files: new Set([file]) });
  createAppTray(options(electron));
  assert.deepEqual(loaded, [file]);
  assert.ok(existsSync(file));
  assert.equal(trays.length, 1);
});

test('a missing tray image is an error and no other icon is substituted', () => {
  const { electron, loaded, trays } = fakeElectron({ packaged: true });
  assert.throws(() => createAppTray(options(electron)), /Menu bar icon is missing or unreadable: .*griffTrayTemplate\.png/);
  assert.equal(loaded.length, 1);
  assert.equal(trays.length, 0);
});

test('either missing scale is an error, not a resampled icon', () => {
  const file = `${RESOURCES}/griffTrayTemplate.png`;
  for (const fake of [
    fakeElectron({ packaged: true, files: new Set([file]), missing2x: new Set([file]) }),
    fakeElectron({ packaged: true, files: new Set(), missing2x: new Set() }),
  ]) {
    assert.throws(() => createAppTray(options(fake.electron)), /Menu bar icon is missing or unreadable/);
    assert.equal(fake.trays.length, 0);
  }
});

test('the macOS "Show menu bar icon" setting is respected', () => {
  const { electron, loaded, trays } = fakeElectron({ packaged: true });
  assert.equal(createAppTray(options(electron, { showMenuBarIcon: false })), null);
  assert.deepEqual(loaded, []);
  assert.equal(trays.length, 0);
});

test('menu items open the launcher and quit', () => {
  const file = `${RESOURCES}/griffTrayTemplate.png`;
  const { electron } = fakeElectron({ packaged: true, files: new Set([file]) });
  const calls = [];
  const tray = createAppTray(options(electron, { onOpen: () => calls.push('open'), onQuit: () => calls.push('quit') }));
  tray.menu[0].click();
  tray.menu[2].click();
  assert.deepEqual(calls, ['open', 'quit']);
});

test('packaging uses the generated app icon', () => {
  assert.equal(pkg.build.icon, 'brand/generated/griff.icns');
  assert.equal(pkg.build.mac.icon, 'brand/generated/griff.icns');
  for (const file of [pkg.build.icon, pkg.build.linux.icon]) {
    assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), file);
  }
});
