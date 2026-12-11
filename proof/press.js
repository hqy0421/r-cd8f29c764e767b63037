import { newSurface, pngBlob } from '../raster/surface.js';
import { paintObjects, PAPER_COLOR } from '../raster/ink.js';

const EDGE_COLOR = '#839091';

function clipAndPaint(context, drawing, plan) {
  const { crop, scale, marginX, marginY } = plan;
  const contentWidth = crop.width * scale;
  const contentHeight = crop.height * scale;
  context.save();
  context.beginPath();
  context.rect(marginX, marginY, contentWidth, contentHeight);
  context.clip();
  context.fillStyle = PAPER_COLOR;
  context.fillRect(marginX, marginY, contentWidth, contentHeight);
  context.setTransform(scale, 0, 0, scale, marginX - crop.x * scale, marginY - crop.y * scale);
  const objects = drawing.index.candidates(crop);
  const count = paintObjects(context, objects, drawing.layers);
  context.restore();
  context.strokeStyle = EDGE_COLOR;
  context.lineWidth = 1;
  context.strokeRect(marginX + 0.5, marginY + 0.5, contentWidth - 1, contentHeight - 1);
  return count;
}

function drawRegistration(context, plan) {
  const { marginX, marginY, width, height } = plan;
  if (marginX <= 18 && marginY <= 18) {
    return;
  }
  const block = Math.min(width, height) * 0.028;
  context.strokeStyle = EDGE_COLOR;
  context.lineWidth = Math.max(1, block / 16);
  for (const [x, y] of [
    [block, block],
    [width - block, block],
    [block, height - block],
    [width - block, height - block]
  ]) {
    context.beginPath();
    context.moveTo(x - block / 3, y);
    context.lineTo(x + block / 3, y);
    context.moveTo(x, y - block / 3);
    context.lineTo(x, y + block / 3);
    context.stroke();
  }
}

function imageRect(plan, rect) {
  return {
    x: plan.marginX + (rect.x - plan.crop.x) * plan.scale,
    y: plan.marginY + (rect.y - plan.crop.y) * plan.scale,
    width: rect.width * plan.scale,
    height: rect.height * plan.scale
  };
}

const CJK_FONT_STACK = '"Noto Sans CJK SC", "Noto Sans CJK TC", "Source Han Sans SC", "WenQuanYi Zen Hei", "Microsoft YaHei", "PingFang SC", "Segoe UI", system-ui, sans-serif';

function drawFlag(context, x, y, text, color, fontSize, canvasWidth) {
  context.font = fontSize + 'px ' + CJK_FONT_STACK;
  const width = context.measureText(text).width + fontSize * 0.9;
  const height = fontSize * 1.45;
  let left = Math.min(Math.max(x, 4), canvasWidth - width - 4);
  let top = y - height - 6;
  if (top < 4) {
    top = y + 6;
  }
  context.fillStyle = 'rgba(255, 253, 245, 0.92)';
  context.fillRect(left, top, width, height);
  context.strokeStyle = color;
  context.lineWidth = 1;
  context.strokeRect(left + 0.5, top + 0.5, width - 1, height - 1);
  context.fillStyle = color;
  context.textBaseline = 'middle';
  context.fillText(text, left + fontSize * 0.45, top + height / 2 + 1);
  context.textBaseline = 'alphabetic';
}

// 替换印样专用：用虚线框与文字标出旧位、新位，帮助持旧版印样的人对位核对。
// 这些是交付标注，不是图纸笔迹；旧位框内不会补画移动线。
function drawReplacementMarks(context, plan) {
  const replacement = plan.replacement;
  if (!replacement) {
    return;
  }
  const fontSize = Math.max(15, Math.min(34, Math.round(plan.scale * 13)));
  const lineWidth = Math.max(1.5, Math.min(4, plan.scale * 1.6));
  const marks = [
    { rect: replacement.from.ink, color: '#146bad', text: '旧位 R' + replacement.editionFrom + ' · ' + replacement.title },
    { rect: replacement.to.ink, color: '#894393', text: '新位 R' + replacement.editionTo + ' · ' + replacement.title }
  ];
  context.save();
  context.lineJoin = 'round';
  for (const mark of marks) {
    const rect = imageRect(plan, mark.rect);
    context.strokeStyle = mark.color;
    context.lineWidth = lineWidth;
    context.setLineDash([fontSize * 0.55, fontSize * 0.38]);
    context.strokeRect(rect.x, rect.y, rect.width, rect.height);
    context.setLineDash([]);
    drawFlag(context, rect.x, rect.y, mark.text, mark.color, fontSize, plan.width);
  }
  context.restore();
}

export async function printProof(drawing, plan) {
  const start = performance.now();
  const surface = newSurface(plan.width, plan.height, 'dom');
  const { context } = surface;
  try {
    context.fillStyle = '#fffefa';
    context.fillRect(0, 0, plan.width, plan.height);
    const objects = clipAndPaint(context, drawing, plan);
    drawReplacementMarks(context, plan);
    drawRegistration(context, plan);
    const painted = performance.now();
    const blob = await pngBlob(surface);
    return {
      blob,
      rasterWork: {
        objects,
        paintMs: painted - start,
        encodeWaitMs: performance.now() - painted,
        estimatedBytes: plan.bytes
      }
    };
  } finally {
    surface.release();
  }
}
