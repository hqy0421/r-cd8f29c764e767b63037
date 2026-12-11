import { box, centerOf } from './geometry.js';
import { DrawingIndex } from './index.js';
import { inkBounds, translatedWithin } from './primitives.js';

function layersById(layers) {
  return new Map(layers.map(layer => [layer.id, {
    ...layer,
    visible: layer.visible ?? true,
    opacity: layer.opacity ?? 1
  }]));
}

// 一份可交付的“旧位 / 新位”记录：同时保存控制点包围盒与含笔宽的墨迹范围。
function positionSnapshot(object) {
  return {
    bounds: { ...object.bounds },
    ink: { ...inkBounds(object) }
  };
}

function moveRecord(id, title, editionFrom, editionTo, before, after, reversed) {
  const from = positionSnapshot(before);
  const to = positionSnapshot(after);
  return {
    id,
    title,
    kind: 'object-move',
    reversed: Boolean(reversed),
    editionFrom,
    editionTo,
    dx: to.bounds.x - from.bounds.x,
    dy: to.bounds.y - from.bounds.y,
    from,
    to,
    regions: [from.ink, to.ink]
  };
}

export class Drawing {
  constructor(specimen) {
    this.specimen = specimen;
    this.id = specimen.id;
    this.edition = 1;
    this.paper = box(0, 0, specimen.width, specimen.height);
    this.layers = layersById(specimen.layers);
    this.objects = specimen.objects;
    this.index = new DrawingIndex(this.objects);
    this.lastChange = '开卷';
    this.undoItems = [];
    // 最近一次对象移动的旧/新位对照，供定向失效与“替换印样”使用。
    this.lastMove = null;
    // 最近一次 undo 实际回退的对象移动（图层撤销时为 null）。
    this.lastUndoChange = null;
  }

  get paperCenter() {
    return centerOf(this.paper);
  }

  move(id, dx, dy) {
    const object = this.index.get(id);
    if (!object?.editable) {
      return false;
    }
    const next = translatedWithin(object, dx, dy, this.paper);
    if (next === object) {
      return false;
    }
    const editionFrom = this.edition;
    this.undoItems.push({ kind: 'objects', id, value: this.objects, title: object.title });
    this.objects = this.objects.map(item => item.id === id ? next : item);
    this.index = new DrawingIndex(this.objects);
    this.changed('移动 ' + object.title);
    this.lastMove = moveRecord(id, object.title, editionFrom, this.edition, object, next, false);
    this.lastUndoChange = null;
    return true;
  }

  changeLayer(id, changes) {
    const current = this.layers.get(id);
    if (!current) {
      return false;
    }
    const next = { ...current, ...changes };
    if (current.opacity === next.opacity && current.visible === next.visible) {
      return false;
    }
    this.undoItems.push({ kind: 'layers', value: this.layers, title: current.title });
    this.layers = new Map(this.layers).set(id, next);
    this.changed('调整 ' + current.title);
    return true;
  }

  changed(description) {
    this.edition += 1;
    this.lastChange = description;
    if (this.undoItems.length > 24) {
      this.undoItems.shift();
    }
  }

  undo() {
    const item = this.undoItems.pop();
    if (!item) {
      return false;
    }
    const editionFrom = this.edition;
    if (item.kind === 'objects') {
      const current = item.id ? this.index.get(item.id) : null;
      const restored = item.id ? item.value.find(candidate => candidate.id === item.id) : null;
      this.objects = item.value;
      this.index = new DrawingIndex(this.objects);
      this.changed('撤销 ' + item.title);
      if (current && restored) {
        // 回退移动：旧/新位对调，损伤并集与正向移动完全相同。
        this.lastMove = moveRecord(
          item.id, item.title, editionFrom, this.edition, current, restored, true
        );
        this.lastUndoChange = this.lastMove;
      } else {
        this.lastUndoChange = null;
      }
    } else {
      this.layers = item.value;
      this.changed('撤销 ' + item.title);
      this.lastUndoChange = null;
    }
    return true;
  }

  snapshot() {
    return {
      id: this.id,
      title: this.specimen.title,
      edition: this.edition,
      paper: this.paper,
      millimeters: this.specimen.millimeters,
      objects: this.objects,
      index: this.index,
      layers: this.layers
    };
  }
}
