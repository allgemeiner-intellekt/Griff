const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const { access } = require('node:fs/promises');
const { signAsync } = require('@electron/osx-sign');
const { build } = require('../package.json');

const execute = promisify(execFile);
const appId = build.appId;
const productName = build.productName;
const urlSchemes = build.protocols.flatMap((protocol) => protocol.schemes);

async function readInfoPlist(app, key, format) {
  const plist = path.join(app, 'Contents', 'Info.plist');
  const { stdout } = await execute('plutil', ['-extract', key, format, '-o', '-', plist]);
  return format === 'json' ? JSON.parse(stdout) : stdout.trim();
}

async function verifyInfoPlist(app) {
  const identifier = await readInfoPlist(app, 'CFBundleIdentifier', 'raw');
  const name = await readInfoPlist(app, 'CFBundleName', 'raw');
  const displayName = await readInfoPlist(app, 'CFBundleDisplayName', 'raw');
  const schemes = (await readInfoPlist(app, 'CFBundleURLTypes', 'json')).flatMap((type) => type.CFBundleURLSchemes || []);
  if (identifier !== appId || name !== productName || displayName !== productName) {
    throw new Error(`Info.plist identity is ${identifier} / ${name} / ${displayName}; expected ${appId} / ${productName}.`);
  }
  const missing = urlSchemes.filter((scheme) => !schemes.includes(scheme));
  if (missing.length > 0) throw new Error(`Info.plist does not register URL schemes: ${missing.join(', ')}.`);
  console.log(`Verified Info.plist: ${identifier}, ${name}, schemes ${schemes.join(', ')}`);
}

async function verifyBundle(app) {
  const hyperKeyMonitor = path.join(app, 'Contents', 'Resources', 'app.asar.unpacked', 'dist', 'native', 'hyper-key-monitor');
  await access(hyperKeyMonitor);
  await execute('lipo', [hyperKeyMonitor, '-verify_arch', 'arm64']);
  await execute('codesign', ['--verify', '--deep', '--strict', app]);
  const { stderr } = await execute('codesign', ['--display', '--verbose=2', app]);
  if (!stderr.split('\n').includes(`Identifier=${appId}`)
      || !stderr.includes('Signature=adhoc')
      || stderr.includes('Info.plist=not bound')
      || stderr.includes('Sealed Resources=none')) {
    throw new Error(`The app must have a valid ad-hoc bundle signature bound to ${appId} and its resources.`);
  }
  console.log(`Verified ad-hoc bundle identity: ${appId}`);
  await verifyInfoPlist(app);
}

async function signBundle(app) {
  await signAsync({
    app,
    platform: 'darwin',
    identity: '-',
    identityValidation: false,
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    optionsForFile: () => ({
      entitlements: path.join(__dirname, '..', 'entitlements.mac.plist'),
      hardenedRuntime: true,
      timestamp: 'none',
    }),
  });
  await verifyBundle(app);
}

// electron-builder 24 skips certificate signing when mac.identity is null.
// Seal the complete prepared bundle before DMG creation instead of leaving
// Electron's linker signature and Identifier=Electron on the renamed app.
module.exports = async (context) => {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  await signBundle(app);
};

if (require.main === module) {
  const [mode, app] = process.argv.slice(2);
  if (!app || !['--sign', '--verify'].includes(mode)) {
    console.error('Usage: node scripts/sign-macos.cjs --sign|--verify <Griff.app>');
    process.exitCode = 1;
  } else {
    (mode === '--sign' ? signBundle(app) : verifyBundle(app)).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  }
}
