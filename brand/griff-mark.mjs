// Griff brand geometry: the single design source for every icon and logo.
//
// The mark is a hand-built ff ligature (from "griff"). Nothing here uses a
// font: each f is a skeleton of cubic Béziers whose outline is expanded with a
// per-node width and stress bias, then slanted. scripts/generate-brand-assets.mjs
// turns this module into the committed files under brand/generated/.
//
// brand/prototype/griff-ff.html is the interactive design record for the same
// numbers (construction view, size previews). Keep the two in step when the
// drawing changes.
//
// Coordinates are a 1024 × 1024 design grid. Every function here is pure and
// deterministic.

export const PALETTE = Object.freeze({
  name: 'Bone',
  tileTop: '#f3f0ea',
  tileBottom: '#d9d4cb',
  ink: '#2b2926',
});

export const GLYPH = Object.freeze({ stem: 114, hair: 14, slant: 11 });

const SX1 = 360;
const SX2 = 580;

// Every node and control point placed by hand (upright, before the slant).
// w: width at each node as [unit, multiplier]; H hairline, S stem, B bracket.
// b: stress bias at each node; positive moves weight to the outside of a turn.
const STROKES = [
  {
    // second f: full letter, ball on the hook, short tucked tail
    segs: [
      [[SX2 + 176, 214], [SX2 + 171, 170], [SX2 + 138, 140], [SX2 + 92, 140]],
      [[SX2 + 92, 140], [SX2 + 34, 140], [SX2 + 2, 190], [SX2, 292]],
      [[SX2, 292], [SX2, 430], [SX2, 600], [SX2, 722]],
      [[SX2, 722], [SX2 - 2, 806], [SX2 - 28, 852], [SX2 - 76, 857]],
      [[SX2 - 76, 857], [SX2 - 100, 859], [SX2 - 117, 848], [SX2 - 124, 830]],
    ],
    w: [['H', 1.3], ['H', 1], ['S', 0.93], ['S', 1.02], ['H', 1.1], ['H', 1.5]],
    b: [0, 0.55, 0.22, -0.12, -0.6, 0],
    ballStart: 42,
    ballEnd: 33,
  },
  {
    // first f: lower ascender; its hook starts inside f2's stem as a bracket
    segs: [
      [[SX2 + 12, 352], [SX2 - 6, 262], [SX2 - 50, 198], [SX1 + 112, 196]],
      [[SX1 + 112, 196], [SX1 + 38, 196], [SX1 + 2, 244], [SX1, 336]],
      [[SX1, 336], [SX1, 470], [SX1, 610], [SX1, 722]],
      [[SX1, 722], [SX1 - 2, 814], [SX1 - 34, 868], [SX1 - 96, 871]],
      [[SX1 - 96, 871], [SX1 - 138, 873], [SX1 - 164, 852], [SX1 - 172, 818]],
    ],
    w: [['B', 1], ['H', 1], ['S', 0.93], ['S', 1.02], ['H', 1.1], ['H', 1.5]],
    b: [0.35, 0.55, 0.22, -0.12, -0.6, 0],
    ballStart: 0,
    ballEnd: 40,
  },
];

const BAR = Object.freeze({ x0: SX1 - 80, x1: SX2 + 120, y: 446 });

// Optical masters. `weight` thickens strokes and enlarges balls towards a
// silhouette; `height` is how tall the glyph stands in the tile; `shadow`
// draws the shadow line.
export const OPTICAL = Object.freeze({
  large: Object.freeze({ weight: 0, height: 630, shadow: true }),
  medium: Object.freeze({ weight: 0.45, height: 760, shadow: false }),
  silhouette: Object.freeze({ weight: 1, height: 780, shadow: false }),
});

/** The optical master for an icon drawn at `points` (not device pixels). */
export function opticalFor(points) {
  if (points <= 32) return OPTICAL.silhouette;
  if (points <= 64) return OPTICAL.medium;
  return OPTICAL.large;
}

// Shadow line: the glyph shifted down-right, minus a smaller shift, so a thin
// line runs beside the glyph with a gap between them.
export const SHADOW = Object.freeze({ outer: [15, 11], inner: [7, 5], opacity: 0.85 });

// Tile: superellipse n=5, 824 body on the 1024 grid.
export const TILE = Object.freeze({ cx: 512, cy: 512, r: 412, n: 5 });

export function squircle(steps = 720, inset = 0) {
  const { cx, cy, r, n } = TILE;
  const rr = r - inset;
  const points = [];
  for (let i = 0; i < steps; i += 1) {
    const t = (i / steps) * 2 * Math.PI;
    const c = Math.cos(t);
    const s = Math.sin(t);
    points.push([
      cx + rr * Math.sign(c) * Math.abs(c) ** (2 / n),
      cy + rr * Math.sign(s) * Math.abs(s) ** (2 / n),
    ]);
  }
  return points;
}

const bez = (s, t) => {
  const u = 1 - t;
  return [0, 1].map((i) => u * u * u * s[0][i] + 3 * u * u * t * s[1][i] + 3 * u * t * t * s[2][i] + t * t * t * s[3][i]);
};
const dbez = (s, t) => {
  const u = 1 - t;
  return [0, 1].map((i) => 3 * u * u * (s[1][i] - s[0][i]) + 6 * u * t * (s[2][i] - s[1][i]) + 3 * t * t * (s[3][i] - s[2][i]));
};
const ease = (t) => t * t * (3 - 2 * t);

function circle(cx, cy, r, steps = 96) {
  const points = [];
  for (let i = 0; i < steps; i += 1) {
    const t = (i / steps) * 2 * Math.PI;
    points.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
  }
  return points;
}

/** Signed area; positive is clockwise in a y-down grid. */
function signedArea(points) {
  let a = 0;
  for (let i = 0; i < points.length; i += 1) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % points.length];
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

/** Orient every contour the same way so a nonzero fill is their union. */
export function oriented(points) {
  return signedArea(points) < 0 ? [...points].reverse() : points;
}

/**
 * The ff glyph as closed contours (union under the nonzero rule), fitted to the
 * tile for the given optical master.
 */
export function glyphContours(optical) {
  const small = optical.weight;
  const H = GLYPH.hair + small * 46;
  const S = GLYPH.stem + small * 40;
  const B = Math.max(H * 2.6, 46 + small * 20);
  const k = Math.tan((GLYPH.slant * Math.PI) / 180);
  const skew = ([x, y]) => [x - k * (y - 520), y];
  const contours = [];

  for (const stroke of STROKES) {
    const widths = stroke.w.map(([unit, m]) => ({ H, S, B })[unit] * m);
    const left = [];
    const right = [];
    stroke.segs.forEach((seg, si) => {
      const N = 56;
      for (let i = si ? 1 : 0; i <= N; i += 1) {
        const t = i / N;
        const p = bez(seg, t);
        const d = dbez(seg, t);
        const len = Math.hypot(d[0], d[1]) || 1;
        const nx = -d[1] / len;
        const ny = d[0] / len;
        const e = ease(t);
        const w = widths[si] + (widths[si + 1] - widths[si]) * e;
        const b = stroke.b[si] + (stroke.b[si + 1] - stroke.b[si]) * e;
        const wl = (w / 2) * (1 + b);
        const wr = (w / 2) * (1 - b);
        left.push(skew([p[0] + nx * wl, p[1] + ny * wl]));
        right.push(skew([p[0] - nx * wr, p[1] - ny * wr]));
      }
    });
    contours.push(left.concat(right.reverse()));
    const grow = 1 + small * 0.55;
    const first = skew(stroke.segs[0][0]);
    const last = skew(stroke.segs.at(-1)[3]);
    if (stroke.ballStart) contours.push(circle(first[0], first[1], stroke.ballStart * grow));
    if (stroke.ballEnd) contours.push(circle(last[0], last[1], stroke.ballEnd * grow));
  }

  // Shared crossbar: hairline weight, ends cut along the slant, a hair thicker
  // on the right.
  const t0 = Math.max(H * 1.35, 24) + small * 8;
  const t1 = Math.max(H * 1.55, 28) + small * 8;
  contours.push([
    [BAR.x0, BAR.y - t0 / 2],
    [BAR.x1, BAR.y - t1 / 2],
    [BAR.x1, BAR.y + t1 / 2],
    [BAR.x0, BAR.y + t0 / 2],
  ].map(skew));

  // Fit: scale to the optical height and centre in the tile.
  const all = contours.flat();
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  const s = optical.height / (y1 - y0);
  const ox = 512 - ((x0 + x1) / 2) * s;
  const oy = 520 - ((y0 + y1) / 2) * s;
  return contours.map((c) => oriented(c.map(([x, y]) => [ox + x * s, oy + y * s])));
}

// ─── Menu bar ───────────────────────────────────────────────────────
// Not a scaled app icon: two upright f's drawn on the 18 pt grid. Stems and
// hooks sit on whole pixels at @1x and @2x. Shoulder is a quarter ring (outer
// r 4.5, inner r 2.5); one shared 1.5 pt crossbar.

export const TRAY = Object.freeze({
  size: 18,
  letters: Object.freeze([Object.freeze({ x: 3, hookEnd: 9 }), Object.freeze({ x: 10, hookEnd: 16 })]),
  bar: Object.freeze({ x0: 2, x1: 14, y0: 8, y1: 9.5 }),
});

/** The same menu bar glyph as closed contours for rasterising. */
export function trayContours() {
  const arc = (cx, cy, r, from, to, steps = 32) => {
    const points = [];
    for (let i = 0; i <= steps; i += 1) {
      const t = from + ((to - from) * i) / steps;
      points.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
    }
    return points;
  };
  const letters = TRAY.letters.map(({ x, hookEnd }) => {
    const cx = x + 4.5;
    const cy = 6.5;
    return [
      [x, 16],
      ...arc(cx, cy, 4.5, Math.PI, 1.5 * Math.PI),
      [hookEnd, 2],
      [hookEnd, 4],
      ...arc(cx, cy, 2.5, 1.5 * Math.PI, Math.PI),
      [x + 2, 16],
    ];
  });
  const { x0, x1, y0, y1 } = TRAY.bar;
  return [...letters, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]].map(oriented);
}
