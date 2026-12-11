import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpecimen } from '../drawing/catalog.js';
import { Drawing } from '../drawing/document.js';
import { Camera } from '../view/camera.js';
import { planProof } from '../proof/plan.js';
import { planReplacement } from '../proof/replacement.js';
import { makeReceipt } from '../proof/receipt.js';
import { TileCache } from '../raster/cache.js';
import { RasterEngine } from '../raster/engine.js';
import { damageCells, moveDamage } from '../raster/damage.js';
import { tileId } from '../raster/grid.js';

const PRIMARY = 'move-joint';
const DAMAGED = [
  { col: 10, row: 7 },
  { col: 11, row: 7 },
  { col: 12, row: 7 },
  { col: 13, row: 7 }
];

function exchangeDrawing() {
  return new Drawing(createSpecimen('exchange'));
}

function jointCamera() {
  const camera = new Camera(new Drawing(createSpecimen('exchange')).paper);
  camera.resize(884, 578, 1);
  camera.focus({ x: 2930, y: 1830 }, 0.9);
  return camera;
}

test('J-04 右移 320 的旧、新墨迹只触及第 7 行的四个图块', () => {
  const drawing = exchangeDrawing();
  const before = drawing.index.get(PRIMARY);
  const result = drawing.move(PRIMARY, 320, 0);
  assert.equal(result, true);
  const after = drawing.index.get(PRIMARY);

  assert.equal(before.bounds.x, 2780);
  assert.equal(after.bounds.x, 3100);

  const damage = moveDamage(before, after);
  assert.deepEqual(damage.cells, DAMAGED);

  // 只看旧位：10/11/12 列；只看新位：12/13 列；并集恰好四块。
  const oldOnly = damageCells([damage.regions[0]]);
  assert.deepEqual(oldOnly.map(cell => cell.col + ',' + cell.row), [
    '10,7', '11,7', '12,7'
  ]);
  const newOnly = damageCells([damage.regions[1]]);
  assert.deepEqual(newOnly.map(cell => cell.col + ',' + cell.row), [
    '12,7', '13,7'
  ]);
});

test('Drawing 记录旧/新位对照，对象撤销时给出同域的反向对照', () => {
  const drawing = exchangeDrawing();
  assert.equal(drawing.move(PRIMARY, 320, 0), true);
  const move = drawing.lastMove;
  assert.ok(move);
  assert.equal(move.editionFrom, 1);
  assert.equal(move.editionTo, 2);
  assert.equal(move.from.bounds.x, 2780);
  assert.equal(move.to.bounds.x, 3100);
  assert.equal(move.from.ink.x, 2769.5);
  assert.equal(move.to.ink.x, 3089.5);
  assert.deepEqual(move.regions, [move.from.ink, move.to.ink]);

  assert.equal(drawing.undo(), true);
  assert.equal(drawing.edition, 3);
  const reverse = drawing.lastUndoChange;
  assert.ok(reverse);
  assert.equal(reverse.reversed, true);
  assert.equal(reverse.editionFrom, 2);
  assert.equal(reverse.editionTo, 3);
  assert.equal(reverse.from.bounds.x, 3100);
  assert.equal(reverse.to.bounds.x, 2780);
  // 对象实例也已恢复到旧控制点。
  assert.equal(drawing.index.get(PRIMARY).bounds.x, 2780);
  // 撤销前后的损伤并集仍是同样四个单元。
  assert.deepEqual(damageCells(reverse.regions), DAMAGED);
});

test('TileCache 按单元定向释放，并把未受损条目改键到新版次', () => {
  const cache = new TileCache(64 * 1024 * 1024);
  const released = [];
  const seed = (edition, level, col, row) => {
    const key = tileId(col, row, level, edition);
    cache.retain({ key, col, row, level, edition, bytes: 1024 }, {
      release: () => released.push(key)
    });
  };
  for (let col = 9; col <= 13; col += 1) {
    for (let row = 5; row <= 8; row += 1) {
      seed(1, 1, col, row);
    }
  }
  assert.equal(cache.report().count, 20);

  const removed = cache.removeCells(DAMAGED);
  assert.equal(removed.length, 4);
  assert.equal(cache.has(tileId(10, 7, 1, 1)), false);
  assert.equal(cache.has(tileId(9, 7, 1, 1)), true);
  assert.deepEqual(released.sort(), removed.sort());

  const rekeyed = cache.rekeyEdition(1, 2);
  assert.equal(rekeyed.length, 16);
  assert.equal(cache.has(tileId(9, 7, 1, 2)), true);
  assert.equal(cache.has(tileId(9, 7, 1, 1)), false);
  assert.equal(cache.has(tileId(12, 7, 1, 2)), false);
  assert.equal(cache.report().count, 16);
});

test('RasterEngine 移动失效后只把四个受损单元排入新版次队列', () => {
  const previousRAF = globalThis.requestAnimationFrame;
  const previousCAF = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  try {
    const drawing = exchangeDrawing();
    const camera = jointCamera();
    const engine = new RasterEngine(
      { getContext: () => ({}) }, camera, drawing, { frame() {} }, () => null
    );
    const seed = (col, row) => {
      const key = tileId(col, row, 1, 1);
      engine.cache.retain({ key, col, row, level: 1, edition: 1, bytes: 1024 }, {
        release() {}
      });
    };
    for (let col = 9; col <= 13; col += 1) {
      for (let row = 5; row <= 8; row += 1) {
        seed(col, row);
      }
    }

    drawing.move(PRIMARY, 320, 0);
    const cells = engine.invalidateMoveChange(drawing.lastMove, drawing.lastChange);
    assert.deepEqual(cells, DAMAGED);

    // 未受损的 16 块已改键到 R2，覆盖对账时直接命中缓存。
    assert.equal(engine.cache.has(tileId(9, 5, 1, 2)), true);
    assert.equal(engine.cache.has(tileId(11, 6, 1, 2)), true);
    assert.equal(engine.cache.has(tileId(10, 7, 1, 2)), false);
    assert.equal(engine.queue.size, 0);

    engine.cover();
    assert.equal(engine.queue.size, 4);
    const work = engine.queue.take(8);
    assert.deepEqual(
      work.map(item => item.task.key).sort(),
      DAMAGED.map(cell => tileId(cell.col, cell.row, 1, 2)).sort()
    );
    assert.ok(work.every(item => item.current === true));
    engine.destroy();
  } finally {
    if (previousRAF === undefined) {
      delete globalThis.requestAnimationFrame;
    } else {
      globalThis.requestAnimationFrame = previousRAF;
    }
    if (previousCAF === undefined) {
      delete globalThis.cancelAnimationFrame;
    } else {
      globalThis.cancelAnimationFrame = previousCAF;
    }
  }
});

test('替换印样裁域同时包含旧位与新位的控制点和墨迹范围', () => {
  const drawing = exchangeDrawing();
  const camera = jointCamera();
  const selected = drawing.index.get(PRIMARY);
  drawing.move(PRIMARY, 320, 0);
  const moved = drawing.index.get(PRIMARY);

  const plan = planProof(drawing, camera, {
    stock: 'field', scope: 'replacement', density: 4
  }, moved);
  assert.equal(plan.width, 1200);
  assert.equal(plan.height, 800);
  assert.equal(plan.scope, 'replacement');
  assert.ok(plan.replacement);
  assert.equal(plan.replacement.id, PRIMARY);
  assert.equal(plan.replacement.editionFrom, 1);
  assert.equal(plan.replacement.editionTo, 2);

  const { crop } = plan;
  // 旧线控制点 2780..3080、新线 3100..3400，以及各自含笔宽的墨迹。
  assert.ok(crop.x <= 2769.5, 'crop left should cover old ink left edge');
  assert.ok(crop.x + crop.width >= 3410.5, 'crop right should cover new ink right edge');
  assert.ok(crop.y <= 1819.5, 'crop top should cover joint ink top');
  assert.ok(crop.y + crop.height >= 1840.5, 'crop bottom should cover joint ink bottom');
  // 旧线左段（2780..3005 一带）不得再被裁掉。
  assert.ok(crop.x <= 2780 + 1);
  assert.ok(crop.x + crop.width >= 3080);

  const viaFacade = planReplacement(drawing, camera, { stock: 'field', density: 4 }, moved);
  assert.equal(viaFacade.scope, 'replacement');
  assert.deepEqual(viaFacade.crop, crop);

  // 对照之下，普通“选中线附近”只围绕新位，左缘确实在旧线左段右侧——问题的回归锁。
  const near = planProof(drawing, camera, { stock: 'field', scope: 'object', density: 4 }, moved);
  assert.ok(near.crop.x > 2780, 'object proof after move starts right of old left segment');
});

test('未移动过时选择替换范围会回退到选中线附近且不带对照元数据', () => {
  const drawing = exchangeDrawing();
  const camera = jointCamera();
  const selected = drawing.index.get(PRIMARY);
  const plan = planProof(drawing, camera, {
    stock: 'field', scope: 'replacement', density: 4
  }, selected);
  assert.equal(plan.replacement, null);
  assert.ok(plan.crop.x <= selected.bounds.x);
});

test('替换印样签单记录旧/新位矩形，文件名沿用版次纸型契约', () => {
  const drawing = exchangeDrawing();
  const camera = jointCamera();
  drawing.move(PRIMARY, 320, 0);
  const selected = drawing.index.get(PRIMARY);
  const plan = planProof(drawing, camera, {
    stock: 'field', scope: 'replacement', density: 4
  }, selected);
  const result = {
    blob: new Blob(['png']),
    rasterWork: { objects: 12, paintMs: 2, encodeWaitMs: 3, estimatedBytes: plan.bytes }
  };
  const receipt = makeReceipt(drawing.snapshot(), plan, result, selected);
  assert.equal(receipt.image.name, 'press-exchange-r2-field.png');
  assert.equal(receipt.paper.scope, 'replacement');
  assert.equal(receipt.paper.object, PRIMARY);
  assert.ok(receipt.paper.replacement);
  assert.equal(receipt.paper.replacement.editionFrom, 1);
  assert.equal(receipt.paper.replacement.editionTo, 2);
  assert.equal(receipt.paper.replacement.from.x, 2769.5);
  assert.equal(receipt.paper.replacement.from.y, 1819.5);
  assert.equal(receipt.paper.replacement.to.x, 3089.5);
  assert.equal(receipt.paper.replacement.to.y, 1819.5);
  assert.ok(receipt.paper.replacement.pairBounds.width >= 620);
});
