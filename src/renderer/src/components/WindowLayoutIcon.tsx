/** A screen-with-window glyph for each window layout preset (20×14 units). */
import React from 'react';
import { FINE_TUNE, WINDOW_LAYOUTS } from '../../../shared/window-layouts';

type Box = [number, number, number, number];
const BOXES: Record<string, Box> = {
  'maximize-width': [1, 4, 18, 6], 'maximize-height': [7, 1, 6, 12], center: [4, 3, 12, 8], 'center-80': [3, 2, 14, 10],
  'increase-left-10': [4, 2, 12, 10], 'decrease-left-10': [4, 2, 12, 10], 'increase-right-10': [4, 2, 12, 10], 'decrease-right-10': [4, 2, 12, 10],
  'increase-top-10': [3, 3, 14, 9], 'decrease-top-10': [3, 3, 14, 9], 'increase-bottom-10': [3, 2, 14, 9], 'decrease-bottom-10': [3, 2, 14, 9],
};
const ARROWS: Record<string, Box> = {
  'increase-left-10': [6.6, 7, 2, 7], 'decrease-left-10': [2, 7, 6.6, 7], 'increase-right-10': [13.4, 7, 18, 7], 'decrease-right-10': [18, 7, 13.4, 7],
  'increase-top-10': [10, 5.5, 10, 1.2], 'decrease-top-10': [10, 1.2, 10, 5.5], 'increase-bottom-10': [10, 8.5, 10, 12.8], 'decrease-bottom-10': [10, 12.8, 10, 8.5],
  'move-up-10': [10, 10.5, 10, 2.2], 'move-down-10': [10, 3.2, 10, 11.8], 'move-left-10': [14.8, 7, 4.2, 7], 'move-right-10': [5.2, 7, 15.8, 7],
};
const STROKES: Record<string, string> = { 'increase-size-10': 'M10 4.6V9.4M7.6 7H12.4', 'decrease-size-10': 'M7.6 7H12.4' };

function boxOf(id: string): Box {
  const layout = WINDOW_LAYOUTS[id];
  if (layout) return [1 + layout[0] * 0.75, 1 + layout[2] * 0.5, (layout[1] - layout[0]) * 0.75, (layout[3] - layout[2]) * 0.5];
  return BOXES[id] || (FINE_TUNE.includes(id) ? [4, 3, 12, 8] : [1, 1, 18, 12]);
}

/** Arrow path from (x1,y1) to (x2,y2) with a head at the end. */
function arrowPath([x1, y1, x2, y2]: Box, size = 1.7): string {
  const length = Math.hypot(x2 - x1, y2 - y1) || 1;
  const [ux, uy] = [(x2 - x1) / length, (y2 - y1) / length];
  const [px, py] = [-uy * size * 0.72, ux * size * 0.72];
  return `M${x1} ${y1}L${x2} ${y2}M${x2 - ux * size + px} ${y2 - uy * size + py}L${x2} ${y2}L${x2 - ux * size - px} ${y2 - uy * size - py}`;
}

export const WindowLayoutIcon: React.FC<{ id: string; width?: number; height?: number; frameOpacity?: number; fillOpacity?: number }> = ({
  id, width = 16, height = 16, frameOpacity = 0.75, fillOpacity = 0.92,
}) => {
  const [x, y, w, h] = boxOf(id);
  const stroke = STROKES[id] || (ARROWS[id] && arrowPath(ARROWS[id]));
  return (
    <svg width={width} height={height} viewBox="0 0 20 14" fill="none" aria-hidden="true">
      <rect x={0.75} y={0.75} width={18.5} height={12.5} rx={2} stroke="currentColor" strokeWidth={1.1} strokeOpacity={frameOpacity} />
      <rect x={x} y={y} width={w} height={h} rx={1} fill="currentColor" fillOpacity={fillOpacity} />
      {stroke && <path d={stroke} stroke="currentColor" strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  );
};
