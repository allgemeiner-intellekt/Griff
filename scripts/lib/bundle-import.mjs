// Import a production TypeScript module together with its relative imports.

import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function importBundle(entry, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supercmd-bundle-'));
  try {
    const outfile = path.join(dir, 'bundle.mjs');
    await build({ entryPoints: [entry], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent', ...options });
    return await import(pathToFileURL(outfile).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
