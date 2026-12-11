import { planProof } from './plan.js';

// 替换印样固定使用“替换印样（旧位＋新位）”裁域；纸型与密度沿用纸面交付设定。
export function planReplacement(drawing, camera, config, selected) {
  return planProof(drawing, camera, { ...config, scope: 'replacement' }, selected);
}
