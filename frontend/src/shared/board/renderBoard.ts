import type {
  BoardState,
  ConditionVisual,
  MapDivider,
  MapSurface,
  PieceInkMode,
} from "../types";
import { battleFire, drawLossGrain } from "./boardEffects";
import {
  compositeDarkness,
  drawSurface,
  type SurfaceDrawContext,
} from "./boardSurface";
import { FIRE_FADE_OUT_MS } from "./presentation";

export interface BoardImageEntry {
  image: HTMLImageElement;
  loaded: boolean;
  failed: boolean;
  dark: boolean;
  startedAt: number;
}

const BOARD_IMAGE_STALL_MS = 20000;

export const BOARD_GRID_COLOR = "#B8B8B8";
export const BOARD_SELECTION_COLOR = "#000000";
export const BOARD_HOVER_COLOR = "#AEAEB2";
export const BOARD_PIECE_INK_DARK = "#1C1C1E";
export const BOARD_PIECE_INK_WHITE = "#ffffff";
export const DEFAULT_PIECE_INK: PieceInkMode = "white";
export const BOARD_PREVIEW_COLOR = "#173d43";
export const BOARD_COMBAT_BORDER_COLOR = "#FF3B30";

const NUMBER_FONT =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

export const DEFAULT_SURFACE: MapSurface = {
  type: "cells",
  seed: null,
  version: null,
};

export const DEFAULT_DIVIDER: MapDivider = {
  type: "none",
  direction: null,
  assetId: null,
};

const imageCache = new Map<string, BoardImageEntry>();
const listeners = new Set<() => void>();
let imageVersion = 0;

export function subscribeBoardImages(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getBoardImageVersion(): number {
  return imageVersion;
}

function notifyBoardImages(): void {
  imageVersion += 1;
  for (const listener of listeners) listener();
}

function hexBrightness(color: string): number | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (match === null) return null;
  let hex = match[1];
  if (hex.length === 3) {
    hex = hex
      .split("")
      .map((part) => part + part)
      .join("");
  }
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000;
}

function imageIsDark(image: HTMLImageElement): boolean {
  try {
    const probe = document.createElement("canvas");
    probe.width = 16;
    probe.height = 16;
    const context = probe.getContext("2d");
    if (context === null) return true;
    context.drawImage(image, 0, 0, 16, 16);
    const data = context.getImageData(0, 0, 16, 16).data;
    let total = 0;
    for (let index = 0; index < data.length; index += 4) {
      total += data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114;
    }
    return total / (data.length / 4) < 140;
  } catch {
    return true;
  }
}

export function getBoardImage(assetId: string): BoardImageEntry {
  const cached = imageCache.get(assetId);
  if (cached !== undefined) return cached;
  const image = new Image();
  const entry: BoardImageEntry = {
    image,
    loaded: false,
    failed: false,
    dark: true,
    startedAt: performance.now(),
  };
  imageCache.set(assetId, entry);
  image.onload = () => {
    entry.loaded = true;
    entry.dark = imageIsDark(image);
    notifyBoardImages();
  };
  image.onerror = () => {
    entry.failed = true;
    notifyBoardImages();
  };
  image.src = `/media/${assetId}`;
  return entry;
}

function dividerAssetId(divider: MapDivider | null | undefined): string | null {
  if (divider === null || divider === undefined) return null;
  if (divider.type !== "image") return null;
  if (typeof divider.assetId !== "string" || divider.assetId === "") return null;
  return divider.assetId;
}

function imageEntryPending(entry: BoardImageEntry): boolean {
  return !entry.loaded && !entry.failed;
}

export function boardImagesReady(
  visuals: ConditionVisual[],
  divider?: MapDivider | null,
): boolean {
  for (const visual of visuals) {
    if (visual.backgroundAssetId === null) continue;
    if (imageEntryPending(getBoardImage(visual.backgroundAssetId))) return false;
  }
  const assetId = dividerAssetId(divider);
  if (assetId !== null && imageEntryPending(getBoardImage(assetId))) return false;
  return true;
}

export function boardImagesLoaded(
  visuals: ConditionVisual[],
  divider?: MapDivider | null,
): boolean {
  for (const visual of visuals) {
    if (visual.backgroundAssetId === null) continue;
    if (!getBoardImage(visual.backgroundAssetId).loaded) return false;
  }
  const assetId = dividerAssetId(divider);
  if (assetId !== null && !getBoardImage(assetId).loaded) return false;
  return true;
}

export function boardImagesFailed(
  visuals: ConditionVisual[],
  divider?: MapDivider | null,
): boolean {
  for (const visual of visuals) {
    if (visual.backgroundAssetId === null) continue;
    if (getBoardImage(visual.backgroundAssetId).failed) return true;
  }
  const assetId = dividerAssetId(divider);
  if (assetId !== null && getBoardImage(assetId).failed) return true;
  return false;
}

export function waitForBoardImage(assetId: string, timeoutMs: number): Promise<boolean> {
  const entry = getBoardImage(assetId);
  if (entry.loaded) return Promise.resolve(true);
  if (entry.failed) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    let unsubscribe = () => {};
    let timer = 0;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      unsubscribe();
      window.clearTimeout(timer);
      resolve(ok);
    };
    unsubscribe = subscribeBoardImages(() => {
      if (entry.loaded) finish(true);
      else if (entry.failed) finish(false);
    });
    timer = window.setTimeout(() => finish(false), timeoutMs);
  });
}

export function resetBoardImage(assetId: string): void {
  const entry = imageCache.get(assetId);
  if (entry === undefined) return;
  entry.image.onload = null;
  entry.image.onerror = null;
  imageCache.delete(assetId);
  notifyBoardImages();
}

export function retryFailedBoardImages(): void {
  let changed = false;
  for (const [assetId, entry] of imageCache) {
    if (!entry.failed) continue;
    entry.image.onload = null;
    entry.image.onerror = null;
    imageCache.delete(assetId);
    changed = true;
  }
  if (changed) notifyBoardImages();
}

export function retryStalledBoardImages(): void {
  const now = performance.now();
  let changed = false;
  for (const [assetId, entry] of imageCache) {
    if (entry.loaded || entry.failed) continue;
    if (now - entry.startedAt < BOARD_IMAGE_STALL_MS) continue;
    entry.image.onload = null;
    entry.image.onerror = null;
    imageCache.delete(assetId);
    changed = true;
  }
  if (changed) notifyBoardImages();
}

export interface SegmentRenderMark {
  cells: number[];
  color: string;
  label: string;
  highlighted?: boolean;
}

export function expandSegment(
  start: number,
  end: number,
  rows: number,
  cols: number,
): number[] {
  const total = rows * cols;
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < 0 ||
    start >= total ||
    end >= total
  ) {
    return [];
  }
  const startRow = Math.floor(start / cols);
  const startCol = start % cols;
  const endRow = Math.floor(end / cols);
  const endCol = end % cols;
  if (startRow !== endRow && startCol !== endCol) return [];
  const cells: number[] = [];
  if (startRow === endRow) {
    const step = endCol >= startCol ? 1 : -1;
    for (let col = startCol; ; col += step) {
      cells.push(startRow * cols + col);
      if (col === endCol) break;
    }
  } else {
    const step = endRow >= startRow ? 1 : -1;
    for (let row = startRow; ; row += step) {
      cells.push(row * cols + startCol);
      if (row === endRow) break;
    }
  }
  return cells;
}

export function filterPlayerLogisticsByCell(
  logisticsByCell: number[],
  postCombatBoard: BoardState,
  finalBoard: BoardState,
  role: 1 | 2,
): number[] {
  return logisticsByCell.map((loss, index) => {
    if (loss <= 0) return 0;
    if (postCombatBoard.owners[index] !== role) return 0;
    if (finalBoard.owners[index] !== role) return 0;
    return loss;
  });
}

export interface BoardResultAnimation {
  startClientMs: number;
  totalMs: number;
  combatMs: number;
  holdMs: number;
  lossMs: number;
  fire: boolean;
  grain: boolean;
  warCells: number[];
  postCombatBoard: BoardState;
  finalBoard: BoardState;
  logisticsByCell: number[];
  peak: number;
}

export interface DrawBoardOptions {
  width: number;
  height: number;
  rows: number;
  cols: number;
  visuals: ConditionVisual[];
  board?: BoardState | null;
  selected?: number[];
  hovered?: number | null;
  disabled?: boolean;
  drawPieces?: boolean;
  drawInteraction?: boolean;
  pieceInk?: PieceInkMode;
  surface?: MapSurface;
  divider?: MapDivider;
  pixelRatio?: number;
  segments?: SegmentRenderMark[];
  pendingStart?: number | null;
  animationSeconds?: number;
  resultAnimation?: BoardResultAnimation | null;
  resultElapsedMs?: number;
}

function resolveAutoInkDarkness(
  options: DrawBoardOptions,
  surface: MapSurface,
  divider: MapDivider,
  dividerImage: HTMLImageElement | null,
): boolean[] {
  const { width, height, rows, cols, visuals } = options;
  if (surface.type === "grass") {
    return compositeDarkness(
      width,
      height,
      rows,
      cols,
      visuals,
      surface,
      divider,
      dividerImage,
      getBoardImageVersion(),
    );
  }
  const result: boolean[] = [];
  for (let index = 0; index < rows * cols; index += 1) {
    const visual = visuals[index] ?? { color: null, backgroundAssetId: null };
    let dark = false;
    if (visual.color) {
      const brightness = hexBrightness(visual.color);
      dark = brightness === null ? true : brightness < 140;
    }
    if (visual.backgroundAssetId) {
      const entry = getBoardImage(visual.backgroundAssetId);
      if (entry.loaded && !entry.failed) dark = entry.dark;
    }
    result.push(dark);
  }
  return result;
}

function drawPiece(
  context: CanvasRenderingContext2D,
  owner: number,
  soldiers: number,
  centerX: number,
  centerY: number,
  cellSize: number,
  ink: string,
  alpha: number,
): void {
  if (alpha <= 0) return;
  const radius = cellSize * 0.31;
  const fontSize = Math.max(10, cellSize * 0.19);
  context.save();
  context.globalAlpha *= alpha;
  if (ink === BOARD_PIECE_INK_WHITE) {
    context.shadowColor = "rgba(0,0,0,.55)";
    context.shadowBlur = 4;
  }
  context.beginPath();
  if (owner === 1) {
    context.arc(centerX, centerY, radius, 0, Math.PI * 2);
  } else {
    context.moveTo(centerX, centerY - radius);
    context.lineTo(centerX + radius, centerY);
    context.lineTo(centerX, centerY + radius);
    context.lineTo(centerX - radius, centerY);
    context.closePath();
  }
  context.lineWidth = 1.5;
  context.strokeStyle = ink;
  context.lineJoin = "round";
  context.stroke();
  context.fillStyle = ink;
  context.font = `600 ${fontSize}px ${NUMBER_FONT}`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(String(soldiers), centerX, centerY);
  context.restore();
}

function inkForCell(
  pieceInk: PieceInkMode,
  dark: boolean,
): string {
  if (pieceInk === "auto") {
    return dark ? BOARD_PIECE_INK_WHITE : BOARD_PIECE_INK_DARK;
  }
  if (pieceInk === "dark") return BOARD_PIECE_INK_DARK;
  return BOARD_PIECE_INK_WHITE;
}

function drawSelection(
  context: CanvasRenderingContext2D,
  options: DrawBoardOptions,
  cellWidth: number,
  cellHeight: number,
): void {
  const { rows, cols, selected = [], hovered, disabled } = options;
  const segments = options.segments ?? [];
  const cellSize = Math.min(cellWidth, cellHeight);

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const index = row * cols + col;
      const x = col * cellWidth;
      const y = row * cellHeight;
      if (selected.includes(index)) {
        context.lineWidth = 4;
        context.strokeStyle = BOARD_SELECTION_COLOR;
        context.strokeRect(x + 2, y + 2, cellWidth - 4, cellHeight - 4);
      } else if (!disabled && hovered === index && options.pendingStart == null) {
        context.lineWidth = 1;
        context.strokeStyle = BOARD_HOVER_COLOR;
        context.strokeRect(x + 0.5, y + 0.5, cellWidth - 1, cellHeight - 1);
      }
    }
  }

  if (segments.length > 0) {
    const ordered = segments
      .map((segment, index) => ({ segment, index }))
      .sort((left, right) => {
        const leftWeight = left.segment.highlighted ? 1 : 0;
        const rightWeight = right.segment.highlighted ? 1 : 0;
        return leftWeight - rightWeight || left.index - right.index;
      });
    const badgeRadius = Math.max(7, Math.min(14, cellSize * 0.13));
    for (const { segment } of ordered) {
      const width = segment.highlighted ? 6 : 4;
      for (const index of segment.cells) {
        const row = Math.floor(index / cols);
        const col = index % cols;
        const x = col * cellWidth;
        const y = row * cellHeight;
        context.save();
        context.fillStyle = `${segment.color}${segment.highlighted ? "30" : "18"}`;
        context.fillRect(x + 2, y + 2, cellWidth - 4, cellHeight - 4);
        context.lineWidth = width;
        context.strokeStyle = segment.color;
        context.strokeRect(
          x + width / 2,
          y + width / 2,
          cellWidth - width,
          cellHeight - width,
        );
        context.restore();
      }
    }
    for (const { segment } of ordered) {
      if (segment.cells.length === 0) continue;
      const startIndex = segment.cells[0];
      const row = Math.floor(startIndex / cols);
      const col = startIndex % cols;
      const cx = col * cellWidth + badgeRadius + 4;
      const cy = row * cellHeight + badgeRadius + 4;
      context.save();
      context.beginPath();
      context.arc(cx, cy, badgeRadius, 0, Math.PI * 2);
      context.fillStyle = segment.color;
      context.fill();
      context.fillStyle = "#ffffff";
      context.font = `700 ${Math.max(10, badgeRadius * 1.25)}px Arial, sans-serif`;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(segment.label, cx, cy + 0.5);
      context.restore();
    }
  }

  if (options.pendingStart != null && !disabled) {
    const start = options.pendingStart;
    const total = rows * cols;
    let previewCells = [start];
    if (
      hovered != null &&
      hovered >= 0 &&
      hovered < total &&
      hovered !== start
    ) {
      const expanded = expandSegment(start, hovered, rows, cols);
      if (expanded.length > 0) previewCells = expanded;
    }
    const preview = previewCells.filter(
      (value) => value >= 0 && value < total,
    );
    if (preview.length > 0) {
      let minRow = rows;
      let maxRow = -1;
      let minCol = cols;
      let maxCol = -1;
      for (const index of preview) {
        const row = Math.floor(index / cols);
        const col = index % cols;
        minRow = Math.min(minRow, row);
        maxRow = Math.max(maxRow, row);
        minCol = Math.min(minCol, col);
        maxCol = Math.max(maxCol, col);
      }
      const boxX = minCol * cellWidth + 3;
      const boxY = minRow * cellHeight + 3;
      const boxWidth = (maxCol - minCol + 1) * cellWidth - 6;
      const boxHeight = (maxRow - minRow + 1) * cellHeight - 6;
      context.save();
      context.strokeStyle = BOARD_PREVIEW_COLOR;
      context.fillStyle = `${BOARD_PREVIEW_COLOR}18`;
      context.lineWidth = 4;
      context.setLineDash([8, 5]);
      context.fillRect(boxX, boxY, boxWidth, boxHeight);
      context.strokeRect(boxX, boxY, boxWidth, boxHeight);
      context.restore();
    }
  }
}

function drawGrid(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  rows: number,
  cols: number,
): void {
  context.lineWidth = 1;
  context.strokeStyle = BOARD_GRID_COLOR;
  context.beginPath();
  for (let col = 0; col <= cols; col += 1) {
    const lineX = col === cols ? width - 0.5 : Math.round((width * col) / cols) + 0.5;
    context.moveTo(lineX, 0);
    context.lineTo(lineX, height);
  }
  for (let row = 0; row <= rows; row += 1) {
    const lineY = row === rows ? height - 0.5 : Math.round((height * row) / rows) + 0.5;
    context.moveTo(0, lineY);
    context.lineTo(width, lineY);
  }
  context.stroke();
}

export function drawBoard(context: CanvasRenderingContext2D, options: DrawBoardOptions): void {
  const {
    width,
    height,
    rows,
    cols,
    visuals,
    board = null,
    hovered = null,
    disabled = false,
    drawPieces = true,
    drawInteraction = true,
    pieceInk = DEFAULT_PIECE_INK,
  } = options;
  if (width <= 0 || height <= 0) return;

  const surface = options.surface ?? DEFAULT_SURFACE;
  const divider = options.divider ?? DEFAULT_DIVIDER;
  const pixelRatio = options.pixelRatio ?? 1;
  const cellWidth = width / cols;
  const cellHeight = height / rows;
  const cellSize = Math.min(cellWidth, cellHeight);
  const dividerEntry =
    divider.type === "image" && typeof divider.assetId === "string" && divider.assetId !== ""
      ? getBoardImage(divider.assetId)
      : null;
  const dividerImage =
    dividerEntry !== null && dividerEntry.loaded && !dividerEntry.failed
      ? dividerEntry.image
      : null;

  const animation = options.resultAnimation ?? null;
  const elapsed = options.resultElapsedMs ?? 0;
  const animationActive = animation !== null && elapsed < animation.totalMs;
  const activeBoard: BoardState | null =
    animation !== null
      ? animationActive
        ? animation.postCombatBoard
        : animation.finalBoard
      : board;
  const darkness = drawPieces && pieceInk === "auto"
    ? resolveAutoInkDarkness(options, surface, divider, dividerImage)
    : null;

  context.clearRect(0, 0, width, height);

  const surfaceContext: SurfaceDrawContext = {
    width,
    height,
    pixelRatio,
    rows,
    cols,
    visuals,
    surface,
    divider,
    dividerImage,
    animationSeconds: options.animationSeconds ?? 0,
    getImage: getBoardImage,
  };
  drawSurface(context, surfaceContext);
  drawGrid(context, width, height, rows, cols);

  const warSet = new Set(animation?.warCells ?? []);
  const combatActive =
    animationActive &&
    animation !== null &&
    animation.fire &&
    animation.combatMs > 0 &&
    elapsed < animation.combatMs;
  const holdEnd =
    animation !== null ? animation.combatMs + animation.holdMs : 0;
  const lossActive =
    animationActive &&
    animation !== null &&
    animation.lossMs > 0 &&
    elapsed >= holdEnd;
  const lossT =
    animation !== null && animation.lossMs > 0
      ? Math.max(0, (elapsed - holdEnd) / animation.lossMs)
      : 0;

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const index = row * cols + col;
      const x = col * cellWidth;
      const y = row * cellHeight;
      const centerX = x + cellWidth / 2;
      const centerY = y + cellHeight / 2;
      const owner = activeBoard?.owners[index] ?? 0;
      const soldiers = activeBoard?.soldiers[index] ?? 0;
      const burning =
        combatActive && animation !== null && warSet.has(index);

      if (burning && animation !== null) {
        const unit = cellSize / 100;
        context.save();
        context.globalAlpha = Math.max(
          0,
          Math.min(1, (animation.combatMs - elapsed) / FIRE_FADE_OUT_MS),
        );
        context.strokeStyle = BOARD_COMBAT_BORDER_COLOR;
        context.lineWidth = 4;
        context.strokeRect(
          x + 2,
          y + 2,
          cellWidth - 4,
          cellHeight - 4,
        );
        context.restore();
        context.save();
        context.translate(centerX, centerY);
        context.scale(unit, unit);
        battleFire(context, index, elapsed);
        context.restore();
        if (owner !== 0 && elapsed > animation.combatMs - 200) {
          const alpha = 1 - (animation.combatMs - elapsed) / 200;
          const ink = inkForCell(pieceInk, darkness?.[index] ?? true);
          drawPiece(context, owner, soldiers, centerX, centerY, cellSize, ink, alpha);
        }
        continue;
      }

      if (!drawPieces || activeBoard === null) continue;
      const ink = inkForCell(pieceInk, darkness?.[index] ?? true);

      if (lossActive && animation !== null) {
        const lossAmount = animation.logisticsByCell[index] ?? 0;
        if (lossAmount > 0) {
          const unit = cellSize / 100;
          const fadeIn = Math.min(1, lossT / 0.12);
          const opacity = fadeIn * Math.min(1, (1 - lossT) / 0.18);
          context.save();
          context.translate(centerX, centerY);
          context.scale(unit, unit);
          context.fillStyle = `rgba(248,226,169,${0.14 * opacity})`;
          context.fillRect(-49, -49, 98, 98);
          context.restore();
          if (fadeIn < 1 && owner !== 0) {
            drawPiece(
              context,
              owner,
              soldiers,
              centerX,
              centerY,
              cellSize,
              ink,
              1 - fadeIn,
            );
          }
          context.save();
          context.translate(centerX, centerY);
          context.scale(unit, unit);
          drawLossGrain(context, lossAmount, animation.peak, lossT, opacity);
          context.restore();
          continue;
        }
      }

      if (owner === 0) continue;
      drawPiece(context, owner, soldiers, centerX, centerY, cellSize, ink, 1);
    }
  }

  if (!drawInteraction || animationActive) return;
  drawSelection(context, options, cellWidth, cellHeight);
}

export function cellIndexFromPoint(
  clientX: number,
  clientY: number,
  rect: DOMRect,
  rows: number,
  cols: number,
): number | null {
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return null;
  const col = Math.min(cols - 1, Math.floor((x / rect.width) * cols));
  const row = Math.min(rows - 1, Math.floor((y / rect.height) * rows));
  return row * cols + col;
}
