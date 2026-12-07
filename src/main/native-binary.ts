import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

/**
 * In packaged apps, dist/native/ lives in app.asar.unpacked (see asarUnpack in
 * package.json) because child_process.spawn is not asar-aware.
 */
export function resolvePackagedUnpackedPath(candidatePath: string): string {
  if (!app.isPackaged || !candidatePath.includes('app.asar')) return candidatePath;
  const unpackedPath = candidatePath.replace('app.asar', 'app.asar.unpacked');
  return fs.existsSync(unpackedPath) ? unpackedPath : candidatePath;
}

/** Path of a helper built by `npm run build:native` into dist/native/. */
export function getNativeBinaryPath(name: string): string {
  return resolvePackagedUnpackedPath(path.join(__dirname, '..', 'native', name));
}

/** The helper's path when it exists; logs once per missing helper otherwise. */
const reportedMissing = new Set<string>();
export function nativeBinary(name: string): string | null {
  const binary = getNativeBinaryPath(name);
  if (fs.existsSync(binary)) return binary;
  if (!reportedMissing.has(name)) {
    reportedMissing.add(name);
    console.warn(`[native] ${name} is missing; run \`npm run build:native\` or reinstall a complete build.`);
  }
  return null;
}

/**
 * The native-helpers N-API addon (activateAndPaste, window animation, process
 * memory). Loaded lazily once; null off macOS or when the build is missing.
 */
let addon: any | null | undefined;
export function getNativeHelpersAddon(): any | null {
  if (addon !== undefined) return addon;
  try {
    addon = require(path.join(__dirname, '..', 'native', 'native_helpers.node'));
  } catch (error: any) {
    addon = null;
    console.warn('[native-helpers] failed to load addon:', error?.message);
  }
  return addon;
}
