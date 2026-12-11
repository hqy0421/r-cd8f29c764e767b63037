import { unionBox } from '../drawing/geometry.js';
import { inkBounds } from '../drawing/primitives.js';
import { TILE_UNITS, tileCellKey, tileCellsForRect } from './grid.js';

// 光栅化在笔锋边缘有抗锯齿溢出，按图块粒度失效时再留 1 个图面单位的余量。
export const DAMAGE_PADDING = 1;

export function cellSetKey(cell) {
  return typeof cell === 'string' ? cell : tileCellKey(cell.col, cell.row);
}

export function uniqueCells(cells) {
  const seen = new Set();
  const result = [];
  for (const cell of cells) {
    const key = cellSetKey(cell);
    if (!seen.has(key)) {
      seen.add(key);
      result.push({ col: cell.col, row: cell.row });
    }
  }
  return result;
}

// 若干图面矩形（旧笔迹、新笔迹……）实际触及的图块单元，并集去重。
export function damageCells(regions, tileSize = TILE_UNITS, padding = 0) {
  const rect = unionBox(regions.map(region => padding > 0
    ? {
      x: region.x - padding,
      y: region.y - padding,
      width: region.width + padding * 2,
      height: region.height + padding * 2
    }
    : region));
  return rect ? uniqueCells(tileCellsForRect(rect, tileSize)) : [];
}

// 一次移动的完整损伤计划：旧位与新位的真实墨迹包围盒、并集裁域和受影响单元。
export function moveDamage(before, after, options = {}) {
  const padding = options.padding ?? DAMAGE_PADDING;
  const tileSize = options.tileSize ?? TILE_UNITS;
  const fromInk = inkBounds(before, padding);
  const toInk = inkBounds(after, padding);
  const regions = [fromInk, toInk];
  return {
    regions,
    rect: unionBox(regions),
    cells: damageCells(regions, tileSize, 0)
  };
}

// 便于把单元集合传给缓存/队列的键集合。
export function cellKeySet(cells) {
  return new Set(cells.map(cellSetKey));
}
