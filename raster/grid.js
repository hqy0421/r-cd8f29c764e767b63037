import { box, bottomOf, edgeCells, intersection, rightOf } from '../drawing/geometry.js';

export const TILE_UNITS = 256;
const LEVELS = [0.125, 0.25, 0.5, 1, 2, 4];

export function rasterLevel(zoom, ratio) {
  const sampleRate = zoom * ratio;
  return LEVELS.find(level => level >= sampleRate) ?? LEVELS.at(-1);
}

export function tileBounds(col, row) {
  return box(col * TILE_UNITS, row * TILE_UNITS, TILE_UNITS, TILE_UNITS);
}

export function tileId(col, row, level, edition) {
  return edition + '/' + level + '/' + col + '/' + row;
}

export function tileCellKey(col, row) {
  return col + ':' + row;
}

// 与 tileBounds 同一套 256u 网格，返回与矩形相交（含边界上的保守单元）的全部单元。
export function tileCellsForRect(rect, tileSize = TILE_UNITS) {
  const { colFrom, colTo, rowFrom, rowTo } = edgeCells(rect, tileSize);
  const cells = [];
  for (let row = rowFrom; row <= rowTo; row += 1) {
    for (let col = colFrom; col <= colTo; col += 1) {
      cells.push({ col, row });
    }
  }
  return cells;
}

// 从 tileId 形式的缓存键解析网格单元；非标准键返回 null。
export function cellFromTileKey(key) {
  const parts = String(key).split('/');
  if (parts.length !== 4) {
    return null;
  }
  const col = Number(parts[2]);
  const row = Number(parts[3]);
  if (!Number.isInteger(col) || !Number.isInteger(row)) {
    return null;
  }
  return { col, row };
}

export function coveringTiles(viewport, paper, level, edition) {
  const visible = intersection(viewport, paper);
  if (!visible) {
    return [];
  }
  const startCol = Math.floor(visible.x / TILE_UNITS);
  const startRow = Math.floor(visible.y / TILE_UNITS);
  const endCol = Math.ceil(rightOf(visible) / TILE_UNITS);
  const endRow = Math.ceil(bottomOf(visible) / TILE_UNITS);
  const tilePixels = Math.ceil(TILE_UNITS * level);
  const tasks = [];
  for (let row = startRow; row < endRow; row += 1) {
    for (let col = startCol; col < endCol; col += 1) {
      tasks.push({
        key: tileId(col, row, level, edition),
        col,
        row,
        level,
        edition,
        bounds: tileBounds(col, row),
        pixels: tilePixels,
        bytes: tilePixels * tilePixels * 4
      });
    }
  }
  return tasks;
}
