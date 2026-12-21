import type { GameBoardLayout } from "./GameBoard";

export const TRIAL_INFO_REFERENCE_WIDTH = 80;
export const TRIAL_INFO_REFERENCE_HEIGHT = 104;
export const TRIAL_INFO_MIN_SCALE = 0.6;

// 参考实现的游戏区域宽度为 600，浮层在该尺度下宽 80 高 104
const REFERENCE_BOARD_EDGE = 600;

export interface TrialInfoPlacement {
  scale: number;
  width: number;
  height: number;
}

export function trialInfoPlacement(layout: GameBoardLayout): TrialInfoPlacement {
  const boardEdge = Math.min(layout.boardWidth, layout.boardHeight);
  const scale = Math.max(TRIAL_INFO_MIN_SCALE, boardEdge / REFERENCE_BOARD_EDGE);
  const width = TRIAL_INFO_REFERENCE_WIDTH * scale;
  const height = TRIAL_INFO_REFERENCE_HEIGHT * scale;
  return { scale, width, height };
}
