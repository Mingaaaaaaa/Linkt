export { extractJson, generateDrawPlan } from './aiService';
export {
  createElementFromAI,
  isHidden,
  makeElementId,
  markHidden,
  markVisible,
} from './elementFactory';
export {
  buildCanvasContext,
  defaultNarration,
  normalizePlan,
} from './normalize';
export { PenOverlay } from './PenOverlay';
export { PlaybackPanel } from './PlaybackPanel';
export {
  estimateDrawDuration,
  getElementDrawPaths,
  pathLength,
  slicePath,
} from './pathSampler';
export type { PlayerOptions } from './player';
export { AIPlanPlayer, createPlayer } from './player';
export * from './types';
export type { FramePlaybackController } from './useFramePlayback';
export { useFramePlayback } from './useFramePlayback';
