export class TileCache {
  constructor(budget) {
    this.budget = budget;
    this.entries = new Map();
    this.bytes = 0;
    this.highWater = 0;
    this.evictions = 0;
  }

  has(key) {
    return this.entries.has(key);
  }

  lookup(key) {
    const tile = this.entries.get(key);
    if (!tile) {
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, tile);
    return tile;
  }

  peek(key) {
    return this.entries.get(key) ?? null;
  }

  // 定向失效：释放所有坐标单元落在 cells 内的驻留图块（跨分辨率档、跨版次）。
  // 这是内容失效而不是 LRU 驱逐，不计入 evictions。
  removeCells(cells) {
    const wanted = new Set(cells.map(cell => (
      typeof cell === 'string' ? cell : cell.col + ':' + cell.row
    )));
    const removed = [];
    for (const key of [...this.entries.keys()]) {
      const parts = String(key).split('/');
      if (parts.length === 4 && wanted.has(parts[2] + ':' + parts[3])) {
        this.remove(key, false);
        removed.push(key);
      }
    }
    return removed;
  }

  // 图版版次前进后，未受移动影响的图块仍可复用：把旧版次前缀的键整体改到新版次，
  // 使 coveringTiles 生成的新键能直接命中这些表面。
  rekeyEdition(fromEdition, toEdition) {
    const fromPrefix = fromEdition + '/';
    const rekeyed = [];
    for (const oldKey of [...this.entries.keys()]) {
      if (!String(oldKey).startsWith(fromPrefix)) {
        continue;
      }
      const parts = oldKey.split('/');
      const nextKey = toEdition + '/' + parts[1] + '/' + parts[2] + '/' + parts[3];
      if (nextKey === oldKey || this.entries.has(nextKey)) {
        continue;
      }
      const entry = this.entries.get(oldKey);
      this.entries.delete(oldKey);
      entry.key = nextKey;
      if (Number.isFinite(Number(toEdition))) {
        entry.edition = Number(toEdition);
      } else {
        entry.edition = toEdition;
      }
      this.entries.set(nextKey, entry);
      rekeyed.push({ oldKey, nextKey });
    }
    return rekeyed;
  }

  retain(task, surface) {
    this.remove(task.key, false);
    if (task.bytes > this.budget) {
      surface.release();
      return false;
    }
    this.evictTo(this.budget - task.bytes);
    this.entries.set(task.key, { ...task, surface });
    this.bytes += task.bytes;
    this.highWater = Math.max(this.bytes, this.highWater);
    return true;
  }

  remove(key, countEviction) {
    const entry = this.entries.get(key);
    if (!entry) {
      return;
    }
    entry.surface.release();
    this.entries.delete(key);
    this.bytes -= entry.bytes;
    if (countEviction) {
      this.evictions += 1;
    }
  }

  evictTo(bytes) {
    for (const key of this.entries.keys()) {
      if (this.bytes <= bytes) {
        break;
      }
      this.remove(key, true);
    }
  }

  resizeBudget(bytes) {
    this.budget = bytes;
    this.evictTo(bytes);
  }

  clear() {
    for (const key of this.entries.keys()) {
      this.remove(key, false);
    }
  }

  report() {
    return {
      count: this.entries.size,
      bytes: this.bytes,
      budget: this.budget,
      peak: this.highWater,
      evictions: this.evictions
    };
  }
}
