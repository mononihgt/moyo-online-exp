import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import type { CSSProperties } from "react";

import type {
  BoardState,
  ConditionVisual,
  MapDivider,
  MapSurface,
  PieceInkMode,
} from "../types";
import {
  boardImagesReady,
  drawBoard,
  getBoardImageVersion,
  retryFailedBoardImages,
  subscribeBoardImages,
  type BoardResultAnimation,
  type SegmentRenderMark,
} from "./renderBoard";

export interface BoardCanvasProps {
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
  segments?: SegmentRenderMark[];
  pendingStart?: number | null;
  resultAnimation?: BoardResultAnimation | null;
  animationPaused?: boolean;
  className?: string;
  style?: CSSProperties;
  ariaLabel?: string;
  testId?: string;
}

export function BoardCanvas({
  width,
  height,
  rows,
  cols,
  visuals,
  board = null,
  selected = [],
  hovered = null,
  disabled = false,
  drawPieces = true,
  drawInteraction = true,
  pieceInk,
  surface,
  divider,
  segments,
  pendingStart = null,
  resultAnimation = null,
  animationPaused = false,
  className,
  style,
  ariaLabel,
  testId,
}: BoardCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const version = useSyncExternalStore(
    subscribeBoardImages,
    getBoardImageVersion,
    () => 0,
  );
  const imagesReady = useMemo(
    () => boardImagesReady(visuals, divider),
    [visuals, divider, version],
  );
  const animationSecondsRef = useRef(0);
  const previousFrameRef = useRef<number | null>(null);
  const pausedElapsedRef = useRef(0);
  const lastAnimationRef = useRef<BoardResultAnimation | null>(null);
  const propsRef = useRef({
    width,
    height,
    rows,
    cols,
    visuals,
    board,
    selected,
    hovered,
    disabled,
    drawPieces,
    drawInteraction,
    pieceInk,
    surface,
    divider,
    segments,
    pendingStart,
    resultAnimation,
    animationPaused,
  });
  propsRef.current = {
    width,
    height,
    rows,
    cols,
    visuals,
    board,
    selected,
    hovered,
    disabled,
    drawPieces,
    drawInteraction,
    pieceInk,
    surface,
    divider,
    segments,
    pendingStart,
    resultAnimation,
    animationPaused,
  };

  useEffect(() => {
    retryFailedBoardImages();
  }, [board, visuals]);

  useEffect(() => {
    const handleOnline = () => {
      retryFailedBoardImages();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") retryFailedBoardImages();
    };
    window.addEventListener("online", handleOnline);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("online", handleOnline);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  const renderFrame = useCallback((timestamp: number) => {
    const canvas = canvasRef.current;
    const current = propsRef.current;
    if (canvas === null || current.width <= 0 || current.height <= 0) return;
    const context = canvas.getContext("2d");
    if (context === null) return;
    const dpr = window.devicePixelRatio || 1;
    const targetWidth = Math.round(current.width * dpr);
    const targetHeight = Math.round(current.height * dpr);
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      canvas.width = targetWidth;
      canvas.height = targetHeight;
    }
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    let elapsedMs = 0;
    if (current.resultAnimation !== null) {
      if (current.animationPaused) {
        if (lastAnimationRef.current !== current.resultAnimation) {
          lastAnimationRef.current = current.resultAnimation;
          pausedElapsedRef.current = Math.max(
            0,
            Date.now() - current.resultAnimation.startClientMs,
          );
        }
        elapsedMs = pausedElapsedRef.current;
      } else {
        lastAnimationRef.current = current.resultAnimation;
        elapsedMs = Math.max(0, Date.now() - current.resultAnimation.startClientMs);
        pausedElapsedRef.current = elapsedMs;
      }
    } else {
      lastAnimationRef.current = null;
      pausedElapsedRef.current = 0;
    }
    drawBoard(context, {
      width: current.width,
      height: current.height,
      rows: current.rows,
      cols: current.cols,
      visuals: current.visuals,
      board: current.board,
      selected: current.selected,
      hovered: current.hovered,
      disabled: current.disabled,
      drawPieces: current.drawPieces,
      drawInteraction: current.drawInteraction,
      pieceInk: current.pieceInk,
      surface: current.surface,
      divider: current.divider,
      segments: current.segments,
      pendingStart: current.pendingStart,
      pixelRatio: dpr,
      animationSeconds: animationSecondsRef.current,
      resultAnimation: current.resultAnimation,
      resultElapsedMs: elapsedMs,
    });
    void timestamp;
  }, []);

  useLayoutEffect(() => {
    previousFrameRef.current = null;
    renderFrame(performance.now());
  }, [
    animationPaused,
    board,
    cols,
    disabled,
    divider,
    drawInteraction,
    drawPieces,
    height,
    hovered,
    pendingStart,
    pieceInk,
    renderFrame,
    resultAnimation,
    rows,
    segments,
    selected,
    surface,
    version,
    visuals,
    width,
  ]);

  const hasRiverAnimation = divider?.type === "river";
  const hasResultAnimation = resultAnimation !== null;

  useEffect(() => {
    if (!hasRiverAnimation && !hasResultAnimation) return;
    let frame = 0;
    const tick = (timestamp: number) => {
      const previous = previousFrameRef.current;
      if (previous !== null) {
        const delta = Math.min(80, Math.max(0, timestamp - previous));
        animationSecondsRef.current += delta / 1000;
      }
      previousFrameRef.current = timestamp;
      renderFrame(timestamp);
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(frame);
      previousFrameRef.current = null;
    };
  }, [hasRiverAnimation, hasResultAnimation, renderFrame]);

  return (
    <canvas
      ref={canvasRef}
      className={className}
      style={{ width: `${width}px`, height: `${height}px`, ...style }}
      role="img"
      aria-label={ariaLabel}
      data-testid={testId}
      data-images-ready={imagesReady ? "true" : "false"}
    />
  );
}
