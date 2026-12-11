import { box, centerOf, clamp, inflate, intersection, unionBox } from '../drawing/geometry.js';

export const STOCKS = [
  { id: 'field', title: '现场横样', width: 300, height: 200 },
  { id: 'portrait', title: '纵向纸', width: 200, height: 300 },
  { id: 'square', title: '方格纸', width: 240, height: 240 }
];

export const SCOPES = [
  { id: 'viewport', title: '当前视野' },
  { id: 'drawing', title: '整卷' },
  { id: 'object', title: '选中线附近' },
  { id: 'replacement', title: '替换印样（旧位＋新位）' }
];

const MIN_CROP = 40;
const MAX_SIDE = 4000;
// 与“选中线附近”相同的边距约定：围绕控制点包围盒外扩。
export const OBJECT_MARGIN = 95;
export const REPLACEMENT_MARGIN = OBJECT_MARGIN;

function fitInside(rect, aspect, paper) {
  let width = Math.max(rect.width, Math.max(rect.height, MIN_CROP) * aspect, MIN_CROP);
  let height = width / aspect;
  if (width > paper.width || height > paper.height) {
    const scale = Math.min(paper.width / width, paper.height / height);
    width *= scale;
    height *= scale;
  }
  const anchor = centerOf(rect);
  return box(
    clamp(anchor.x - width / 2, paper.x, paper.x + paper.width - width),
    clamp(anchor.y - height / 2, paper.y, paper.y + paper.height - height),
    width,
    height
  );
}

function proofDimensions(stock, density) {
  const width = stock.width * density;
  const height = stock.height * density;
  const factor = Math.min(1, MAX_SIDE / Math.max(width, height));
  return {
    width: Math.round(width * factor),
    height: Math.round(height * factor),
    density,
    reduced: factor < 1
  };
}

function scopeArea(scope, drawing, viewport, object) {
  if (scope === 'drawing') {
    return drawing.paper;
  }
  if (scope === 'replacement') {
    return replacementCoverage(drawing, object)
      ?? (object
        ? intersection(inflate(object.bounds, OBJECT_MARGIN), drawing.paper) ?? drawing.paper
        : intersection(viewport, drawing.paper) ?? drawing.paper);
  }
  if (scope === 'object' && object) {
    return intersection(inflate(object.bounds, OBJECT_MARGIN), drawing.paper) ?? drawing.paper;
  }
  return intersection(viewport, drawing.paper) ?? drawing.paper;
}

// 替换印样的裁域必须同时盖住活动线移动前、后的位置，
// 让持旧版印样的人能在同一张新印样上核对旧处已擦净、新处有笔迹。
export function replacementCoverage(drawing, selected) {
  const move = drawing?.lastMove;
  if (!move) {
    return null;
  }
  if (selected && move.id !== selected.id) {
    return null;
  }
  const pair = unionBox([move.from?.bounds, move.to?.bounds]);
  if (!pair) {
    return null;
  }
  return intersection(inflate(pair, REPLACEMENT_MARGIN), drawing.paper) ?? drawing.paper;
}

function replacementDescriptor(drawing, selected, requested) {
  const move = drawing?.lastMove;
  if (!move || (selected && move.id !== selected.id)) {
    return null;
  }
  return {
    id: move.id,
    title: move.title,
    reversed: Boolean(move.reversed),
    editionFrom: move.editionFrom,
    editionTo: move.editionTo,
    from: move.from,
    to: move.to,
    requested: { ...requested }
  };
}

export function planProof(drawing, camera, config, selected) {
  const stock = STOCKS.find(candidate => candidate.id === config.stock) ?? STOCKS[0];
  const requested = scopeArea(config.scope, drawing, camera.viewport(), selected);
  const size = proofDimensions(stock, config.density);
  const crop = config.scope === 'drawing'
    ? requested
    : fitInside(requested, stock.width / stock.height, drawing.paper);
  const scale = Math.min(size.width / crop.width, size.height / crop.height);
  return {
    ...size,
    stock,
    crop,
    scope: config.scope,
    requestedObject: selected?.id ?? null,
    replacement: config.scope === 'replacement'
      ? replacementDescriptor(drawing, selected, requested)
      : null,
    scale,
    bytes: size.width * size.height * 4,
    marginX: (size.width - crop.width * scale) / 2,
    marginY: (size.height - crop.height * scale) / 2
  };
}
