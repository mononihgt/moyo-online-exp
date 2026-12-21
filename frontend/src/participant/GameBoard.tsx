import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from "react";

import { BoardCanvas } from "../shared/board/BoardCanvas";
import {
  boardImagesFailed,
  boardImagesLoaded,
  cellIndexFromPoint,
  getBoardImageVersion,
  retryFailedBoardImages,
  retryStalledBoardImages,
  subscribeBoardImages,
  type BoardResultAnimation,
  type SegmentRenderMark,
} from "../shared/board/renderBoard";
import type {
  BoardState,
  ConditionVisual,
  MapDivider,
  MapSurface,
  PieceInkMode,
} from "../shared/types";

export interface GameBoardLayout {
  boardWidth: number;
  boardHeight: number;
  areaWidth: number;
  areaHeight: number;
}

export function GameBoard({
  board,
  visuals,
  pieceInk,
  surface,
  divider,
  selectionLimit = null,
  selected,
  segments,
  pendingStart = null,
  warCells,
  flashKey,
  disabled = false,
  topRightOverlay = null,
  resultAnimation = null,
  animationPaused = false,
  ariaLabel,
  onToggle,
  onClear,
  onLayout,
}: {
  board: BoardState;
  visuals: ConditionVisual[];
  pieceInk: PieceInkMode;
  surface?: MapSurface;
  divider?: MapDivider;
  selectionLimit?: number | null;
  selected: number[];
  segments?: SegmentRenderMark[];
  pendingStart?: number | null;
  warCells: number[];
  flashKey: string | number;
  disabled?: boolean;
  topRightOverlay?: ReactNode;
  resultAnimation?: BoardResultAnimation | null;
  animationPaused?: boolean;
  ariaLabel?: string;
  onToggle: (cellIndex: number) => void;
  onClear: () => void;
  onLayout?: (layout: GameBoardLayout) => void;
}) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const onLayoutRef = useRef(onLayout);
  const lastLayoutRef = useRef<GameBoardLayout | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hovered, setHovered] = useState<number | null>(null);
  const imageVersion = useSyncExternalStore(
    subscribeBoardImages,
    getBoardImageVersion,
    () => 0,
  );
  const mapLoaded = useMemo(
    () => boardImagesLoaded(visuals, divider),
    [visuals, divider, imageVersion],
  );
  const mapFailed = useMemo(
    () => boardImagesFailed(visuals, divider),
    [visuals, divider, imageVersion],
  );
  const interactionDisabled = disabled || !mapLoaded;

  const { rows, cols } = board;

  useEffect(() => {
    onLayoutRef.current = onLayout;
  }, [onLayout]);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (wrapper === null) return;
    const measure = () => {
      const rect = wrapper.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const cell = Math.min(rect.width / cols, rect.height / rows);
      const width = Math.max(1, Math.floor(cell * cols));
      const height = Math.max(1, Math.floor(cell * rows));
      setSize((current) =>
        current.width === width && current.height === height ? current : { width, height },
      );
      const previous = lastLayoutRef.current;
      if (
        previous === null ||
        previous.boardWidth !== width ||
        previous.boardHeight !== height ||
        previous.areaWidth !== rect.width ||
        previous.areaHeight !== rect.height
      ) {
        const layout = {
          boardWidth: width,
          boardHeight: height,
          areaWidth: rect.width,
          areaHeight: rect.height,
        };
        lastLayoutRef.current = layout;
        onLayoutRef.current?.(layout);
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(wrapper);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [cols, rows]);

  useEffect(() => {
    if (interactionDisabled) setHovered(null);
  }, [interactionDisabled]);

  useEffect(() => {
    if (mapLoaded) return;
    const timer = window.setInterval(() => {
      retryFailedBoardImages();
      retryStalledBoardImages();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [mapLoaded]);

  useEffect(() => {
    setHovered(null);
  }, [size.height, size.width]);

  const cellFromEvent = (event: MouseEvent<HTMLDivElement>): number | null => {
    if (size.width <= 0 || size.height <= 0) return null;
    return cellIndexFromPoint(
      event.clientX,
      event.clientY,
      event.currentTarget.getBoundingClientRect(),
      rows,
      cols,
    );
  };

  const resolvedAriaLabel =
    ariaLabel ??
    `棋盘，共 ${rows} 行 ${cols} 列，已选择 ${selected.length} 个格子${selectionLimit === null ? "" : `，本回合最多选择 ${selectionLimit} 个格子`}。左键切换选择，右键清除选择，空格键提交。`;

  return (
    <div className="exp-board-wrap" ref={wrapperRef}>
      <div
        className="exp-board-stage"
        style={{ width: `${size.width}px`, height: `${size.height}px` }}
        onClick={(event) => {
          if (interactionDisabled) return;
          const index = cellFromEvent(event);
          if (index !== null) onToggle(index);
        }}
        onMouseMove={(event) => {
          if (interactionDisabled) return;
          const index = cellFromEvent(event);
          setHovered((current) => (current === index ? current : index));
        }}
        onMouseLeave={() => setHovered(null)}
        onContextMenu={(event) => {
          event.preventDefault();
          if (!interactionDisabled) onClear();
        }}
        onDragStart={(event) => event.preventDefault()}
        data-testid="game-canvas-wrap"
      >
        <BoardCanvas
          width={size.width}
          height={size.height}
          rows={rows}
          cols={cols}
          visuals={visuals}
          pieceInk={pieceInk}
          surface={surface}
          divider={divider}
          board={board}
          selected={selected}
          segments={segments}
          pendingStart={pendingStart}
          hovered={hovered}
          disabled={interactionDisabled}
          drawPieces
          drawInteraction
          resultAnimation={resultAnimation}
          animationPaused={animationPaused}
          className={
            interactionDisabled
              ? "exp-canvas exp-canvas-disabled"
              : "exp-canvas"
          }
          testId="game-canvas"
          ariaLabel={resolvedAriaLabel}
        />
        {warCells.length > 0 ? (
          <div
            key={flashKey}
            className="exp-war-overlay"
            aria-hidden="true"
            style={{
              gridTemplateColumns: `repeat(${cols}, 1fr)`,
              gridTemplateRows: `repeat(${rows}, 1fr)`,
            }}
          >
            {warCells.map((index) => {
              if (index < 0 || index >= rows * cols) return null;
              return (
                <span
                  key={index}
                  className="exp-war-cell"
                  style={{
                    gridColumn: `${(index % cols) + 1}`,
                    gridRow: `${Math.floor(index / cols) + 1}`,
                  }}
                />
              );
            })}
          </div>
        ) : null}
        {!mapLoaded ? (
          <div
            className="exp-board-loading"
            role="status"
            data-testid="board-loading"
          >
            {mapFailed ? "地图加载失败，正在重试…" : "正在加载地图…"}
          </div>
        ) : null}
      </div>
      {topRightOverlay !== null ? (
        <div className="exp-board-top-right">{topRightOverlay}</div>
      ) : null}
    </div>
  );
}
