import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));

async function importBundled(relativePath) {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(relativePath, import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
  });
  const code = result.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const identity = await importBundled('../src/shared/app-identity.ts');
const deeplinks = await importBundled('../src/main/app-deeplinks.ts');

test('package identity is Griff and matches the runtime identity', () => {
  assert.equal(pkg.name, 'griff');
  assert.equal(pkg.version, lock.version);
  assert.equal(pkg.version, lock.packages[''].version);
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.build.productName, identity.APP_NAME);
  assert.equal(pkg.build.appId, identity.APP_BUNDLE_ID);
  assert.equal(pkg.build.appId, 'io.github.allgemeiner-intellekt.griff');
  assert.deepEqual(pkg.build.protocols.flatMap((p) => p.schemes), [...identity.APP_URL_SCHEMES]);
  assert.deepEqual(identity.APP_URL_SCHEMES, ['griff', 'supercmd']);
  assert.equal(pkg.griff.updatesEnabled, false);
  assert.equal('supercmd' in pkg, false);
});

test('installer is named Griff-<version>-arm64.dmg', () => {
  const name = pkg.build.artifactName
    .replace('${productName}', pkg.build.productName)
    .replace('${version}', pkg.version)
    .replace('${arch}', 'arm64')
    .replace('${ext}', 'dmg');
  assert.equal(name, `Griff-${pkg.version}-arm64.dmg`);
});

test('no telemetry client is shipped', () => {
  const dependencies = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies };
  assert.deepEqual(Object.keys(dependencies).filter((name) => /aptabase/i.test(name)), []);
});

test('macOS permission prompts name Griff', () => {
  for (const [key, text] of Object.entries(pkg.build.mac.extendInfo)) {
    if (!key.endsWith('UsageDescription')) continue;
    assert.match(text, /^Griff /, key);
    assert.doesNotMatch(text, /SuperCmd/, key);
  }
});

test('generated deeplinks use griff:// and encode each segment', () => {
  assert.equal(identity.buildAppDeepLink('notes', 'abc-123'), 'griff://notes/abc-123');
  assert.equal(identity.buildAppDeepLink('script-commands', 'my script/now'), 'griff://script-commands/my%20script%2Fnow');
  assert.equal(identity.buildAppDeepLink('commands', 'quicklink-1'), 'griff://commands/quicklink-1');
});

test('generated links parse back to the same target', () => {
  assert.deepEqual(
    deeplinks.parseCommandDeepLink(identity.buildAppDeepLink('script-commands', 'my script')),
    { type: 'scriptCommand', commandName: 'my script', arguments: [] },
  );
  assert.deepEqual(
    deeplinks.parseCommandDeepLink(identity.buildAppDeepLink('commands', 'quicklink-1')),
    { type: 'command', commandId: 'quicklink-1' },
  );
  assert.deepEqual(deeplinks.parseResourceDeepLink(identity.buildAppDeepLink('notes', 'n1')), { type: 'note', noteId: 'n1' });
  assert.deepEqual(deeplinks.parseResourceDeepLink(identity.buildAppDeepLink('canvas', 'c1')), { type: 'canvas', canvasId: 'c1' });
});

test('griff://, supercmd:// and raycast:// script command links resolve identically', () => {
  const script = deeplinks.parseCommandDeepLink('griff://script-commands/hello?arguments=a&arguments=b');
  assert.deepEqual(script, { type: 'scriptCommand', commandName: 'hello', arguments: ['a', 'b'] });
  for (const scheme of ['supercmd', 'raycast']) {
    const url = `${scheme}://script-commands/hello?arguments=a&arguments=b`;
    assert.deepEqual(deeplinks.parseCommandDeepLink(url), script, scheme);
    assert.equal(deeplinks.isCommandDeepLink(url), true, scheme);
  }
});

test('extension links are no longer routed', () => {
  for (const url of ['griff://extensions/me/sample/run', 'supercmd://extensions/sample/run', 'raycast://extensions/me/sample/run']) {
    assert.equal(deeplinks.parseCommandDeepLink(url), null, url);
  }
  assert.equal(deeplinks.isCommandDeepLink('griff://extensions/me/sample/run'), false);
  assert.equal(deeplinks.isCommandDeepLink('supercmd://oauth/callback?provider=linear'), false);
});

test('commands/<id> links accept the app schemes but not raycast://', () => {
  const expected = { type: 'command', commandId: 'system-open-settings' };
  assert.deepEqual(deeplinks.parseCommandDeepLink('griff://commands/system-open-settings'), expected);
  assert.deepEqual(deeplinks.parseCommandDeepLink('supercmd://commands/system-open-settings'), expected);
  assert.equal(deeplinks.parseCommandDeepLink('raycast://commands/system-open-settings'), null);
});

test('note and canvas links saved under supercmd:// still resolve', () => {
  assert.deepEqual(deeplinks.parseResourceDeepLink('supercmd://notes/n1'), { type: 'note', noteId: 'n1' });
  assert.deepEqual(deeplinks.parseResourceDeepLink('supercmd://canvas/c1'), { type: 'canvas', canvasId: 'c1' });
  assert.equal(deeplinks.parseResourceDeepLink('raycast://notes/n1'), null);
});

test('other schemes and malformed links are rejected', () => {
  for (const url of ['https://notes/n1', 'griffin://notes/n1', 'file:///notes/n1', 'not a url', '', 'griff://notes/']) {
    assert.equal(deeplinks.parseResourceDeepLink(url), null, url);
    assert.equal(deeplinks.parseCommandDeepLink(url), null, url);
    assert.equal(deeplinks.isCommandDeepLink(url), false, url);
  }
  assert.equal(deeplinks.isCommandDeepLink('griff://notes/n1'), false);
});
