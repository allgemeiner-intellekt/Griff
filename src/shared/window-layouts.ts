/** Window layout presets shared by the main-process geometry and the renderer's icons and panel. */

/** Layouts as [x0, x1, y0, y1] in 24ths of the work area. */
export const WINDOW_LAYOUTS: Record<string, [number, number, number, number]> = {
  left: [0, 12, 0, 24], right: [12, 24, 0, 24], top: [0, 24, 0, 12], bottom: [0, 24, 12, 24], fill: [0, 24, 0, 24],
  'top-left': [0, 12, 0, 12], 'top-right': [12, 24, 0, 12], 'bottom-left': [0, 12, 12, 24], 'bottom-right': [12, 24, 12, 24],
  'first-third': [0, 8, 0, 24], 'center-third': [8, 16, 0, 24], 'last-third': [16, 24, 0, 24],
  'first-two-thirds': [0, 16, 0, 24], 'center-two-thirds': [4, 20, 0, 24], 'last-two-thirds': [8, 24, 0, 24],
  'first-fourth': [0, 6, 0, 24], 'second-fourth': [6, 12, 0, 24], 'third-fourth': [12, 18, 0, 24], 'last-fourth': [18, 24, 0, 24],
  'first-three-fourths': [0, 18, 0, 24], 'center-three-fourths': [3, 21, 0, 24], 'last-three-fourths': [6, 24, 0, 24],
  'top-left-sixth': [0, 8, 0, 12], 'top-center-sixth': [8, 16, 0, 12], 'top-right-sixth': [16, 24, 0, 12],
  'bottom-left-sixth': [0, 8, 12, 24], 'bottom-center-sixth': [8, 16, 12, 24], 'bottom-right-sixth': [16, 24, 12, 24],
};

/** Layouts computed from the work area and the window's current frame. */
export const SPECIAL_LAYOUTS = ['center', 'center-80', 'maximize-width', 'maximize-height'];

/** Nudges by 10% of the window's size. */
export const FINE_TUNE = [
  'increase-size-10', 'decrease-size-10',
  'increase-left-10', 'increase-right-10', 'increase-bottom-10', 'increase-top-10',
  'decrease-left-10', 'decrease-right-10', 'decrease-bottom-10', 'decrease-top-10',
  'move-up-10', 'move-down-10', 'move-left-10', 'move-right-10',
];

/** Every preset, in the window management panel's order. */
export const WINDOW_PRESETS = [
  'left', 'right', 'top', 'bottom', 'center', 'center-80', 'fill', 'maximize-width', 'maximize-height',
  'top-left', 'top-right', 'bottom-right', 'bottom-left',
  ...Object.keys(WINDOW_LAYOUTS).filter((id) => /third|fourth|sixth/.test(id)),
  ...FINE_TUNE,
];

export const WINDOW_COMMAND_PREFIX = 'system-window-management-';

const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const NAMED: Record<string, string> = { 'center-80': 'Almost Maximize', fill: 'Maximize' };

export function windowPresetLabel(id: string): string {
  if (NAMED[id]) return NAMED[id];
  const nudge = id.match(/^(increase|decrease|move)-(\w+)-10$/);
  if (nudge) {
    const [, verb, edge] = nudge;
    return verb === 'move' ? `Move ${edge} by 10%` : edge === 'size' ? `${cap(verb)} size by 10%` : `${cap(verb)} on ${edge} by 10%`;
  }
  return id.split('-').map(cap).join(' ');
}
