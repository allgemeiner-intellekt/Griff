// The committed icons are exactly what brand/griff-mark.mjs generates, and
// each one has the shape macOS and the app rely on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GENERATED_DIR,
  ICNS_ENTRIES,
  ARGB_TYPES,
  ICNS_FILE,
  TRAY_2X_FILE,
  TRAY_FILE,
  decodeIcns,
  decodeIcnsImage,
  decodePng,
  renderBrandAssets,
  renderIcon,
} from './lib/brand-render.mjs';

const dir = join(fileURLToPath(new URL('..', import.meta.url)), GENERATED_DIR);
const committed = (name) => readFileSync(join(dir, name));
const generated = renderBrandAssets();
const icnsPngs = new Map(decodeIcns(committed(ICNS_FILE)));

// PNG bytes depend on the zlib build, so compare what the images contain.
// The decoder is strict, so a malformed file fails even when its pixels match.
function assertSameImage(actual, expected, label, decode = decodePng) {
  const a = decode(actual);
  const b = decode(expected);
  assert.deepEqual([a.width, a.height], [b.width, b.height], label);
  assert.ok(a.rgba.equals(b.rgba), `${label}: pixels differ; run npm run generate:brand`);
}

test('brand/generated holds exactly the generator output', () => {
  assert.deepEqual(readdirSync(dir).sort(), [...generated.keys()].sort());
  for (const [name, data] of generated) {
    if (name.endsWith('.svg')) {
      assert.equal(committed(name).toString(), data.toString(), `${name} is stale; run npm run generate:brand`);
    } else if (name.endsWith('.png')) {
      assertSameImage(committed(name), data, name);
    } else {
      const fresh = decodeIcns(data);
      assert.deepEqual([...icnsPngs.keys()], fresh.map(([type]) => type), name);
      for (const [type, payload] of fresh) {
        assertSameImage(icnsPngs.get(type), payload, `${name} ${type}`, (buf) => decodeIcnsImage(type, buf));
      }
    }
  }
});

test('the .icns holds every icon size at the right dimensions, ARGB at 16/32 @1x and PNG elsewhere', () => {
  assert.deepEqual([...icnsPngs.keys()], ['ic04', 'ic11', 'ic05', 'ic12', 'ic07', 'ic13', 'ic08', 'ic14', 'ic09', 'ic10']);
  for (const [type, pixels] of ICNS_ENTRIES) {
    const payload = icnsPngs.get(type);
    const isPng = payload.subarray(1, 4).toString('ascii') === 'PNG';
    assert.equal(isPng, !ARGB_TYPES.has(type), `${type} payload format`);
    const { width, height } = decodeIcnsImage(type, payload);
    assert.deepEqual([width, height], [pixels, pixels], type);
  }
});

const inkPixels = ({ rgba }) => {
  let n = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] > 200 && rgba[i] + rgba[i + 1] + rgba[i + 2] < 3 * 110) n += 1;
  }
  return n;
};

test('16 and 32 pt icons use the bold silhouette, not a reduced 1024 drawing', () => {
  for (const [type, pixels, points] of ICNS_ENTRIES.filter(([, , pt]) => pt <= 32)) {
    const shipped = inkPixels(decodeIcnsImage(type, icnsPngs.get(type)));
    const reduced = inkPixels({ rgba: renderIcon(pixels, 1024) });
    assert.ok(shipped > reduced * 1.5, `${type} (${points} pt @ ${pixels} px): ${shipped} ink pixels vs ${reduced} when reduced`);
  }
});

test('malformed PNGs are rejected even when their pixels are intact', () => {
  const png = committed(TRAY_2X_FILE);
  assert.throws(() => decodePng(png.subarray(0, png.length - 12)), /Unexpected PNG chunks/);
  assert.throws(() => decodePng(Buffer.concat([png, png.subarray(png.length - 12)])), /Unexpected PNG chunks/);
});

test('menu bar template is black plus alpha with stems on whole pixels', () => {
  for (const [name, scale] of [[TRAY_FILE, 1], [TRAY_2X_FILE, 2]]) {
    const { width, height, rgba } = decodePng(committed(name));
    assert.deepEqual([width, height], [18 * scale, 18 * scale], name);
    for (let i = 0; i < rgba.length; i += 4) {
      assert.deepEqual([rgba[i], rgba[i + 1], rgba[i + 2]], [0, 0, 0], `${name}: colour at pixel ${i / 4}`);
    }
    // Rows 10–16 pt cross only the two stems: every pixel is fully on or off,
    // and the stems are exactly 2 pt wide at x 3–5 and 10–12.
    for (let y = 10 * scale; y < 16 * scale; y += 1) {
      const row = [];
      for (let x = 0; x < width; x += 1) row.push(rgba[(y * width + x) * 4 + 3]);
      const expected = row.map((_, x) => ((x >= 3 * scale && x < 5 * scale) || (x >= 10 * scale && x < 12 * scale) ? 255 : 0));
      assert.deepEqual(row, expected, `${name} row ${y}`);
    }
  }
});
