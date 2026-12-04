#!/usr/bin/env node
// Regenerate every icon and logo under brand/generated/ from brand/griff-mark.mjs.
// Usage: npm run generate:brand
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENERATED_DIR, renderBrandAssets } from './lib/brand-render.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, GENERATED_DIR);
mkdirSync(out, { recursive: true });
for (const [name, data] of renderBrandAssets()) {
  writeFileSync(join(out, name), data);
  console.log(`${GENERATED_DIR}/${name}  ${data.length} bytes`);
}
