import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, unlink } from 'node:fs/promises';
import zlib from 'node:zlib';
import { startServer } from '../tools/static.mjs';
import { click, choose, openChromium, stageReady, until } from './chromium.mjs';

// 换热站 specimen「exchange」中 move-joint（J-04）右移 320 后，
// 旧墨迹（控制点 2780..3080）与新墨迹（3100..3400）共同触及的网格单元。
const DAMAGED_CELLS = ['10:7', '11:7', '12:7', '13:7'].sort();
const PAPER = [250, 248, 239]; // #faf8ef
const RUST = [182, 74, 39];    // #b64a27，review 核样线颜色

// 最小 8 位 PNG 解码器（Chromium 导出的印样为 8 位 RGBA/RGB），
// 让浏览器回归测试能对“旧位擦净 / 新位有墨”做像素级断言。
function decodePng(buffer) {
  if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error('not a PNG');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    offset += 12 + length;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) {
    throw new Error('unsupported PNG color type ' + colorType);
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  let pos = 0;
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };
  for (let y = 0; y < height; y += 1) {
    const filter = raw[pos++];
    const dstStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const current = raw[pos++];
      const left = x >= channels ? pixels[dstStart + x - channels] : 0;
      const up = y > 0 ? pixels[dstStart - stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? pixels[dstStart - stride + x - channels] : 0;
      let value;
      switch (filter) {
        case 0: value = current; break;
        case 1: value = current + left; break;
        case 2: value = current + up; break;
        case 3: value = current + ((left + up) >> 1); break;
        case 4: value = current + paeth(left, up, upLeft); break;
        default: throw new Error('unsupported PNG filter ' + filter);
      }
      pixels[dstStart + x] = value & 255;
    }
  }
  return {
    width,
    height,
    at(x, y) {
      const i = (y * width + x) * channels;
      return [pixels[i], pixels[i + 1], pixels[i + 2]];
    }
  };
}

function isRust(pixel) {
  return pixel[0] > 140 && pixel[1] < 125 && pixel[2] < 105
    && (pixel[0] - pixel[1]) > 40 && (pixel[0] - pixel[2]) > 60;
}

function countRust(image, x0, y0, x1, y1) {
  let count = 0;
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      if (isRust(image.at(x, y))) count += 1;
    }
  }
  return count;
}

// CDP 允许下载时目录条目可能先于数据落盘可见；轮询直到文件可读且内容完整。
async function readDownloaded(path, kind = 'any') {
  const deadline = Date.now() + 10000;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const data = await readFile(path);
      let ready = data.length > 0;
      if (ready && kind === 'png') {
        ready = data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && data.length >= 24;
      } else if (ready && kind === 'json') {
        JSON.parse(data.toString('utf8'));
      }
      if (ready) {
        return data;
      }
      lastError = new Error('download still incomplete, bytes=' + data.length);
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('download not ready at ' + path + ': ' + (lastError?.message ?? lastError));
}

function traceCells(packet, predicate) {
  const frames = packet.savedFrame.trail.frames.filter(frame => predicate(String(frame.reason)));
  const cells = new Set();
  for (const frame of frames) {
    for (const tile of frame.tiles) {
      cells.add(tile.col + ':' + tile.row);
    }
  }
  return { frames, cells: [...cells].sort() };
}

test('移线后仅重绘旧/新笔迹触及的四块，替换印样覆盖双位且旧处擦净，撤销同域', { timeout: 90000 }, async t => {
  const server = await startServer(0);
  t.after(() => server.close());
  const browser = await openChromium();
  t.after(() => browser.close());

  await browser.navigate(server.url + '/');
  assert.ok(await stageReady(browser));

  await click(browser, 'select-active');
  await until(() => browser.evaluate("document.querySelector('#frame-marker').textContent.includes('定位活动线')"));
  await stageReady(browser);
  assert.match(await browser.evaluate("document.querySelector('#selection').textContent"), /J-04/);

  await click(browser, 'nudge');
  await until(() => browser.evaluate("document.querySelector('#frame-marker').textContent.includes('移动')"));
  await stageReady(browser);
  assert.match(await browser.evaluate("document.querySelector('#view-state').textContent"), /R2/);
  await new Promise(resolve => setTimeout(resolve, 300));

  // 栅格记录：移动帧必须只新绘四个损伤单元，其余 16 块以 R2 键复用并合成。
  await click(browser, 'sample-frame');
  await click(browser, 'trace');
  const tracePath = await browser.getDownload(name => name === 'raster-frames.json');
  const movePacket = JSON.parse((await readDownloaded(tracePath, 'json')).toString('utf8'));
  const move = traceCells(movePacket, reason => reason.includes('移动'));
  assert.ok(move.frames.length >= 1, '应有移动帧');
  for (const frame of move.frames) {
    assert.equal(frame.edition, 2);
    assert.equal(frame.needed, 20);
    assert.equal(frame.visible, 20);
    assert.equal(frame.tiles.length, 4, '移动帧新绘块数应为 4');
    assert.equal(frame.drawn.length, 20, '一屏 20 块都应参与合成（复用+新绘）');
    assert.deepEqual(
      (frame.damageCells ?? []).map(cell => cell.col + ':' + cell.row).sort(),
      DAMAGED_CELLS
    );
  }
  assert.deepEqual(move.cells, DAMAGED_CELLS, '移动帧新绘单元并集必须恰为四个损伤块');
  await unlink(tracePath).catch(() => {});

  // 替换印样计划：裁域 2685,1560 / 810×540，对照行 R1 旧位 → R2 新位。
  await choose(browser, 'scope', 'replacement');
  await until(() => browser.evaluate(
    "document.querySelector('#paper-plan').textContent.includes('R1 旧位')"
  ));
  const planText = await browser.evaluate(
    "document.querySelector('#paper-plan').textContent.replace(/\\s+/g,' ')"
  );
  assert.match(planText, /替换对照\s*R1 旧位 → R2 新位/);
  assert.match(planText, /2685,\s*1560/);
  assert.match(planText, /810\s*×\s*540/);

  // 一键出替换印样：文件名沿用版次纸型契约。
  await click(browser, 'print-replacement');
  const pngPath = await browser.getDownload(name => name === 'press-exchange-r2-field.png');
  const png = await readDownloaded(pngPath, 'png');
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 800);

  // 像素取证：旧位中点是纸色、旧线段无锈色；新位中点是 #b64a27、新线段满幅锈色。
  const image = decodePng(png);
  assert.deepEqual(image.at(363, 400), PAPER, '旧接缝中点应为纸色（已擦净）');
  const newCenter = image.at(837, 400);
  assert.ok(isRust(newCenter), '新接缝中点应为锈色笔迹，实际 ' + JSON.stringify(newCenter));
  assert.equal(countRust(image, 165, 390, 565, 410), 0, '旧位带状区域不得残留锈色笔迹');
  assert.ok(countRust(image, 645, 390, 1045, 410) > 1000, '新位带状区域应有大量锈色笔迹');

  // 签单元数据区分替换印样并记录旧/新位。
  await click(browser, 'receipt');
  const receiptPath = await browser.getDownload(name => name.endsWith('-proof.json'));
  const receipt = JSON.parse((await readDownloaded(receiptPath, 'json')).toString('utf8'));
  assert.equal(receipt.image.name, 'press-exchange-r2-field.png');
  assert.equal(receipt.paper.scope, 'replacement');
  assert.equal(receipt.paper.object, 'move-joint');
  assert.equal(receipt.paper.crop.x, 2685);
  assert.equal(receipt.paper.crop.y, 1560);
  assert.equal(receipt.paper.replacement.editionFrom, 1);
  assert.equal(receipt.paper.replacement.editionTo, 2);
  assert.equal(receipt.paper.replacement.from.x, 2769.5);
  assert.equal(receipt.paper.replacement.to.x, 3089.5);

  // 撤销回到 R3：反向对照的损伤并集仍是同样四块。
  await click(browser, 'undo');
  await until(() => browser.evaluate("document.querySelector('#frame-marker').textContent.includes('撤销')"));
  await stageReady(browser);
  assert.match(await browser.evaluate("document.querySelector('#view-state').textContent"), /R3/);
  await new Promise(resolve => setTimeout(resolve, 300));
  await click(browser, 'sample-frame');
  await click(browser, 'trace');
  const undoTracePath = await browser.getDownload(name => name === 'raster-frames.json');
  const undoPacket = JSON.parse((await readDownloaded(undoTracePath, 'json')).toString('utf8'));
  const undo = traceCells(undoPacket, reason => reason.includes('撤销'));
  assert.ok(undo.frames.length >= 1, '应有撤销帧');
  for (const frame of undo.frames) {
    assert.equal(frame.edition, 3);
    assert.equal(frame.tiles.length, 4);
  }
  assert.deepEqual(undo.cells, DAMAGED_CELLS);

  assert.deepEqual(browser.exceptions, [], '浏览器不应有未捕获异常');
});
