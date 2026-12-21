import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import {
  expandSegment,
  filterPlayerLogisticsByCell,
  ownedTerritoryCells,
  type BoardResultAnimation,
  type SegmentRenderMark,
} from "../shared/board/renderBoard";
import {
  normalizeDivider,
  normalizeGameRuleProfile,
  normalizePresentation,
  normalizeSurface,
  parseIsoMs,
  resultTimings,
  segmentColor,
} from "../shared/board/presentation";
import { TrialInfoBadge } from "../shared/board/TrialInfoBadge";
import type {
  BoardState,
  GameState,
  PartnerState,
  SelectionSegment,
  TurnMessage,
  TurnResultMessage,
  WeightMode,
} from "../shared/types";
import { ExitControl } from "./ExitControl";
import { TURN_SELF_DISCONNECTED } from "./flowCopy";
import { GameBoard } from "./GameBoard";
import type { GameBoardLayout } from "./GameBoard";
import type { SocketStatus } from "./RoomSocket";
import { formatClock, secondsLeft, useNow } from "./time";
import {
  TRIAL_INFO_MIN_SCALE,
  trialInfoPlacement,
  type TrialInfoPlacement,
} from "./trialInfo";

export type SelectionSubmission =
  | { mode: "discrete"; cells: number[] }
  | { mode: "continuous"; segments: SelectionSegment[] };

interface SegmentDraft {
  start: number;
  end: number;
  weight: string;
}

function sameCells(left: number[], right: number[]): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function parseWeightInput(value: string): number | null {
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) return null;
  return parsed;
}

function defaultWeightString(count: number): string {
  if (count <= 1) return "100";
  if (count === 2) return "50";
  if (count === 3) return "33";
  return String(Math.max(1, Math.floor(100 / count)));
}

function rebalanceSegments(
  segments: SegmentDraft[],
  weightMode: WeightMode | null,
): SegmentDraft[] {
  if (weightMode !== "player") {
    return segments.map((segment) => ({ ...segment, weight: "" }));
  }
  const value = defaultWeightString(segments.length);
  return segments.map((segment) => ({ ...segment, weight: value }));
}

function draftsFromSubmitted(
  segments: SelectionSegment[] | null | undefined,
  weightMode: WeightMode | null,
): SegmentDraft[] | null {
  if (segments === null || segments === undefined) return null;
  return segments.map((segment) => ({
    start: segment.start,
    end: segment.end,
    weight: weightMode === "player" ? String(segment.weight ?? 0) : "",
  }));
}

function weightsMatch(left: string, right: string): boolean {
  const leftNumber = parseWeightInput(left);
  const rightNumber = parseWeightInput(right);
  if (leftNumber === null || rightNumber === null) return left === right;
  return leftNumber === rightNumber;
}

function sameDraftSegments(
  left: SegmentDraft[],
  right: SegmentDraft[],
  weightMode: WeightMode | null,
): boolean {
  if (left.length !== right.length) return false;
  return left.every((segment, index) => {
    const other = right[index];
    if (segment.start !== other.start || segment.end !== other.end) return false;
    if (weightMode === "player") {
      return weightsMatch(segment.weight, other.weight);
    }
    return true;
  });
}

function submittedMatchesDrafts(
  submitted: SelectionSegment[],
  drafts: SegmentDraft[],
  weightMode: WeightMode | null,
): boolean {
  if (submitted.length !== drafts.length) return false;
  return drafts.every((draft, index) => {
    const server = submitted[index];
    if (draft.start !== server.start || draft.end !== server.end) return false;
    if (weightMode === "player") {
      const draftWeight = parseWeightInput(draft.weight);
      if (draftWeight === null || server.weight === undefined) return false;
      return draftWeight === server.weight;
    }
    return true;
  });
}

function hudTrialLabel(game: GameState, round: number): string {
  const turnCount = game.turnCount > 0 ? game.turnCount : 0;
  if (game.isPractice === true) {
    return `练习 ${round}/${turnCount}`;
  }
  if (game.isPractice === false && game.formalTrials > 0) {
    const formalPosition = game.gameNumber - game.practiceTrials;
    return `正式 ${formalPosition}/${game.formalTrials} · 回合 ${round}/${turnCount}`;
  }
  return `回合 ${round}/${turnCount}`;
}

export function TurnView({
  role,
  game,
  turn,
  result,
  partner,
  socketStatus,
  serverOffsetMs,
  submitted,
  submittedCells,
  selectionEditing,
  selectionSyncKey,
  exitPending,
  canExit,
  onSubmit,
  onBeginSelectionEdit,
  onExit,
}: {
  role: 1 | 2;
  game: GameState;
  turn: TurnMessage | null;
  result: TurnResultMessage | null;
  partner: PartnerState;
  socketStatus: SocketStatus;
  serverOffsetMs: number;
  submitted: boolean;
  submittedCells: number[] | null;
  selectionEditing: boolean;
  selectionSyncKey: number;
  exitPending: boolean;
  canExit: boolean;
  onSubmit: (submission: SelectionSubmission) => boolean;
  onBeginSelectionEdit: () => boolean;
  onExit: () => void;
}) {
  const now = useNow(250);
  const rules = useMemo(() => normalizeGameRuleProfile(game), [game]);
  const continuous = rules.selectionMode === "continuous";
  const weightMode: WeightMode | null = continuous
    ? rules.weightMode === "player"
      ? "player"
      : "equal"
    : null;
  const selectionLimit = rules.selectionLimit;
  const presentation = useMemo(
    () =>
      normalizePresentation(
        game.presentation ?? game.map?.presentation ?? result?.presentation,
        rules.selectionMode,
      ),
    [game.presentation, game.map, result?.presentation, rules.selectionMode],
  );
  const surface = useMemo(() => normalizeSurface(game), [game]);
  const divider = useMemo(() => normalizeDivider(game), [game]);
  const serverSubmittedSegments =
    turn?.submittedSegments ?? game.submittedSegments ?? null;

  const [selected, setSelected] = useState<number[]>(() => submittedCells ?? []);
  const [optimistic, setOptimistic] = useState<number[] | null>(null);
  const [segments, setSegments] = useState<SegmentDraft[]>(
    () => draftsFromSubmitted(serverSubmittedSegments, weightMode) ?? [],
  );
  const [optimisticSegments, setOptimisticSegments] =
    useState<SegmentDraft[] | null>(null);
  const [pendingStart, setPendingStart] = useState<number | null>(null);
  const [editingLocal, setEditingLocal] = useState<boolean | null>(null);
  const editing = editingLocal ?? selectionEditing;
  const [highlighted, setHighlighted] = useState<number | null>(null);
  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  const [trialInfo, setTrialInfo] = useState<TrialInfoPlacement | null>(null);
  const inHudRef = useRef(false);
  const socketActive = socketStatus === "open";
  const clockActive = socketActive && partner.online;
  const roundKey = `${game.trialIndex}:${game.round}`;
  const roleKey = role === 1 ? "player1" : "player2";
  const lastRemainingRef = useRef(game.turnSeconds);
  const roundRef = useRef(roundKey);
  const syncRef = useRef(selectionSyncKey);
  const fallbackResultKeyRef = useRef("");
  const fallbackResultStartRef = useRef(0);
  const editingLocalRef = useRef<boolean | null>(null);
  const applyEditingLocal = useCallback((value: boolean | null) => {
    editingLocalRef.current = value;
    setEditingLocal(value);
  }, []);

  useEffect(() => {
    if (syncRef.current !== selectionSyncKey) {
      syncRef.current = selectionSyncKey;
      roundRef.current = roundKey;
      applyEditingLocal(null);
      if (continuous) {
        setSegments(draftsFromSubmitted(serverSubmittedSegments, weightMode) ?? []);
        setOptimisticSegments(null);
        setPendingStart(null);
        setHighlighted(null);
        setSelectionNotice(null);
      } else {
        setSelected(submittedCells ?? []);
        setOptimistic(null);
      }
      return;
    }
    if (roundRef.current !== roundKey) {
      roundRef.current = roundKey;
      applyEditingLocal(null);
      if (continuous) {
        setSegments([]);
        setOptimisticSegments(null);
        setPendingStart(null);
        setHighlighted(null);
        setSelectionNotice(null);
      } else {
        setSelected([]);
        setOptimistic(null);
      }
    }
  }, [
    roundKey,
    selectionSyncKey,
    submittedCells,
    serverSubmittedSegments,
    continuous,
    weightMode,
    applyEditingLocal,
  ]);

  useEffect(() => {
    if (result !== null) {
      setSelected([]);
      setOptimistic(null);
      setSegments([]);
      setOptimisticSegments(null);
      setPendingStart(null);
      applyEditingLocal(null);
      setHighlighted(null);
      setSelectionNotice(null);
    }
  }, [result, applyEditingLocal]);

  useEffect(() => {
    if (
      !continuous &&
      optimistic !== null &&
      submittedCells !== null &&
      sameCells(optimistic, submittedCells)
    ) {
      setOptimistic(null);
    }
  }, [continuous, optimistic, submittedCells]);

  useEffect(() => {
    if (
      continuous &&
      optimisticSegments !== null &&
      serverSubmittedSegments !== null &&
      submittedMatchesDrafts(serverSubmittedSegments, optimisticSegments, weightMode)
    ) {
      setOptimisticSegments(null);
    }
  }, [continuous, optimisticSegments, serverSubmittedSegments, weightMode]);

  const latestBoard: BoardState | null =
    result?.board ?? game.board ?? turn?.board ?? null;
  const rows = latestBoard?.rows ?? 0;
  const cols = latestBoard?.cols ?? 0;
  const warCells = result?.warLocation ?? [];
  const flashKey = result === null ? "" : `war-${result.trialIndex}-${result.round}`;
  const displayRound = result?.round ?? game.round;
  const deadline = result?.deadline ?? game.turnDeadline ?? turn?.deadline;
  const turnSeconds = game.turnSeconds > 0 ? game.turnSeconds : 25;
  const rawRemaining = secondsLeft(deadline, now, serverOffsetMs);
  if (rawRemaining !== null && clockActive) {
    lastRemainingRef.current =
      result !== null ? Math.min(rawRemaining, turnSeconds) : rawRemaining;
  }
  const remaining = clockActive
    ? rawRemaining ?? lastRemainingRef.current
    : lastRemainingRef.current;
  const snapshotResultEndMs = parseIsoMs(game.resultEndsAt ?? undefined);
  const snapshotDisplayLocked =
    result === null &&
    snapshotResultEndMs !== null &&
    snapshotResultEndMs > Date.now() + serverOffsetMs;
  const displayRemaining =
    result !== null || snapshotDisplayLocked
      ? turnSeconds
      : Math.min(turnSeconds, remaining);
  const progress = Math.max(0, Math.min(100, (displayRemaining / turnSeconds) * 100));
  const countdownTone =
    displayRemaining <= 5 ? "danger" : displayRemaining <= 10 ? "warning" : "normal";
  const partnerText = partner.online ? "另一名玩家在线" : "另一名玩家离线";
  const autoSelectedBySelf =
    result !== null && result.autoSelected?.[roleKey] === true;

  const parsedWeights = useMemo(
    () => segments.map((segment) => parseWeightInput(segment.weight)),
    [segments],
  );
  const weightErrors = parsedWeights.map((value) => value === null);
  const allWeightsValid = weightErrors.every((invalid) => !invalid);
  const weightSum = parsedWeights.reduce<number>(
    (sum, value) => sum + (value ?? 0),
    0,
  );
  const zeroSumError =
    continuous &&
    weightMode === "player" &&
    segments.length > 0 &&
    allWeightsValid &&
    weightSum === 0;
  const playerWeightsValid =
    weightMode !== "player" || (allWeightsValid && weightSum > 0);

  const serverDrafts = draftsFromSubmitted(serverSubmittedSegments, weightMode);
  const baselineDrafts = optimisticSegments ?? serverDrafts;
  const hasSubmitted = continuous
    ? submitted || optimisticSegments !== null || serverSubmittedSegments !== null
    : submitted || (optimistic ?? submittedCells) !== null;
  const contentDirty = continuous
    ? baselineDrafts === null
      ? submitted && segments.length > 0
      : !sameDraftSegments(segments, baselineDrafts, weightMode)
    : (() => {
        const baseline = optimistic ?? submittedCells;
        return baseline === null
          ? submitted && selected.length > 0
          : !sameCells(selected, baseline);
      })();
  const dirty = editing || contentDirty;
  const submitButtonLabel =
    result !== null
      ? autoSelectedBySelf
        ? "已自动选择"
        : "已提交"
      : snapshotDisplayLocked
        ? "已提交"
        : !hasSubmitted
          ? "确认选择"
          : dirty
            ? "确认修改"
            : "若要修改，请直接操作地图";
  const locked = result !== null || snapshotDisplayLocked || !socketActive || exitPending;

  const segmentMarks = useMemo<SegmentRenderMark[]>(() => {
    if (!continuous || result !== null) return [];
    return segments.map((segment, index) => ({
      cells: expandSegment(segment.start, segment.end, rows, cols),
      color: segmentColor(index),
      highlighted: highlighted === index,
    }));
  }, [continuous, result, segments, rows, cols, highlighted]);

  const resultAnimation = useMemo<BoardResultAnimation | null>(() => {
    if (result === null || presentation.combat === "red_border") return null;
    const startMs = parseIsoMs(result.resultStartedAt);
    const endMs = parseIsoMs(result.resultEndsAt);
    const rawLogisticsByCell = result.logisticsByCell ?? [];
    const hasAnyLoss =
      (result.logistics?.player1 ?? 0) + (result.logistics?.player2 ?? 0) > 0 ||
      rawLogisticsByCell.some((value) => value > 0);
    let explicitTotal: number | null = null;
    if (startMs !== null && endMs !== null) {
      explicitTotal = Math.max(0, endMs - startMs);
    } else if (typeof result.resultDisplayMs === "number") {
      explicitTotal = Math.max(0, result.resultDisplayMs);
    }
    const timings = resultTimings(
      presentation,
      result.warLocation.length > 0,
      hasAnyLoss,
      explicitTotal,
      result.resultTiming,
    );
    if (timings.totalMs <= 0) return null;
    let startClientMs: number;
    if (startMs !== null) {
      startClientMs = startMs - serverOffsetMs;
    } else {
      const key = `${result.trialIndex}:${result.round}:${result.round}`;
      if (fallbackResultKeyRef.current !== key) {
        fallbackResultKeyRef.current = key;
        fallbackResultStartRef.current = Date.now();
      }
      startClientMs = fallbackResultStartRef.current;
    }
    const postCombatBoard = result.postCombatBoard ?? result.board;
    const finalBoard = result.board;
    const logisticsByCell = filterPlayerLogisticsByCell(
      rawLogisticsByCell,
      postCombatBoard,
      finalBoard,
      role,
    );
    return {
      startClientMs,
      totalMs: timings.totalMs,
      combatMs: timings.combatMs,
      holdMs: timings.holdMs,
      lossMs: timings.lossMs,
      fire: timings.fire,
      grain: timings.grain,
      warCells: result.warLocation,
      postCombatBoard,
      finalBoard,
      logisticsByCell,
      ownedCells: ownedTerritoryCells(postCombatBoard, finalBoard, role),
      peak: logisticsByCell.reduce((peak, value) => Math.max(peak, value), 0),
    };
  }, [result, presentation, serverOffsetMs, role]);

  const board: BoardState | null =
    result !== null
      ? resultAnimation !== null
        ? resultAnimation.postCombatBoard
        : result.board
      : latestBoard;

  const handleBoardLayout = useCallback((layout: GameBoardLayout) => {
    const placement = trialInfoPlacement(layout, inHudRef.current);
    inHudRef.current = placement.inHud;
    setTrialInfo(placement);
  }, []);
  const beginSelectionEditIfNeeded = useCallback((): boolean => {
    if (!hasSubmitted) return true;
    const currentlyEditing = editingLocalRef.current ?? selectionEditing;
    if (currentlyEditing) {
      if (editingLocalRef.current !== true) {
        applyEditingLocal(true);
      }
      return true;
    }
    if (!onBeginSelectionEdit()) return false;
    applyEditingLocal(true);
    return true;
  }, [applyEditingLocal, hasSubmitted, onBeginSelectionEdit, selectionEditing]);
  const trialInfoBadge =
    trialInfo === null ? null : (
      <TrialInfoBadge
        initialSoldiersA={game.initialSoldiersA}
        initialSoldiersB={game.initialSoldiersB}
        reinforcementA={game.reinforcementA}
        reinforcementB={game.reinforcementB}
        scale={trialInfo.inHud ? TRIAL_INFO_MIN_SCALE : trialInfo.scale}
        className="exp-trial-info"
      />
    );

  const handleBoardCell = (index: number) => {
    if (result !== null || snapshotDisplayLocked || !socketActive || exitPending) return;
    if (!continuous) {
      const removing = selected.includes(index);
      if (!removing && selectionLimit !== null && selected.length >= selectionLimit) {
        return;
      }
      if (!beginSelectionEditIfNeeded()) return;
      setSelected((current) => {
        if (current.includes(index)) {
          return current.filter((candidate) => candidate !== index);
        }
        if (selectionLimit !== null && current.length >= selectionLimit) {
          return current;
        }
        return [...current, index].sort((left, right) => left - right);
      });
      return;
    }
    if (pendingStart === null) {
      if (selectionLimit !== null && segments.length >= selectionLimit) return;
      if (!beginSelectionEditIfNeeded()) return;
      setPendingStart(index);
      setSelectionNotice(null);
      setHighlighted(null);
      return;
    }
    const start = pendingStart;
    if (expandSegment(start, index, rows, cols).length === 0) {
      setSelectionNotice("斜线无效，请沿起点所在行或列选择。");
      return;
    }
    if (selectionLimit !== null && segments.length >= selectionLimit) return;
    if (!beginSelectionEditIfNeeded()) return;
    setSegments((current) =>
      rebalanceSegments(
        [...current, { start, end: index, weight: "" }],
        weightMode,
      ),
    );
    setPendingStart(null);
    setSelectionNotice(null);
    setHighlighted(null);
  };

  const undoSelection = useCallback(() => {
    if (result !== null || snapshotDisplayLocked || !socketActive || exitPending) return;
    if (!continuous) {
      if (selected.length === 0) return;
      if (!beginSelectionEditIfNeeded()) return;
      setSelected([]);
      return;
    }
    if (pendingStart !== null) {
      if (!beginSelectionEditIfNeeded()) return;
      setPendingStart(null);
      setSelectionNotice(null);
      return;
    }
    if (segments.length === 0) return;
    if (!beginSelectionEditIfNeeded()) return;
    setSegments((current) =>
      current.length === 0
        ? current
        : rebalanceSegments(current.slice(0, -1), weightMode),
    );
    setHighlighted(null);
    setSelectionNotice(null);
  }, [
    beginSelectionEditIfNeeded,
    continuous,
    result,
    snapshotDisplayLocked,
    socketActive,
    exitPending,
    pendingStart,
    weightMode,
    selected,
    segments,
  ]);

  const removeSegment = (index: number) => {
    if (result !== null || snapshotDisplayLocked || !socketActive || exitPending) return;
    if (segments[index] === undefined) return;
    if (!beginSelectionEditIfNeeded()) return;
    setSegments((current) =>
      rebalanceSegments(
        current.filter((_, position) => position !== index),
        weightMode,
      ),
    );
    setHighlighted(null);
    setSelectionNotice(null);
  };

  const updateWeight = (index: number, value: string) => {
    if (result !== null || snapshotDisplayLocked || !socketActive || exitPending) return;
    if (segments[index]?.weight === value) return;
    if (!beginSelectionEditIfNeeded()) return;
    setSegments((current) =>
      current.map((segment, position) =>
        position === index ? { ...segment, weight: value } : segment,
      ),
    );
  };

  const withinSelectionLimit =
    selectionLimit === null ||
    (continuous ? segments.length <= selectionLimit : selected.length <= selectionLimit);
  const canSubmit = continuous
    ? segments.length > 0 &&
      withinSelectionLimit &&
      playerWeightsValid &&
      pendingStart === null &&
      result === null &&
      !snapshotDisplayLocked &&
      socketActive &&
      !exitPending &&
      (!hasSubmitted || dirty)
    : selected.length > 0 &&
      withinSelectionLimit &&
      result === null &&
      !snapshotDisplayLocked &&
      socketActive &&
      !exitPending &&
      (!hasSubmitted || dirty);

  const submit = useCallback(() => {
    if (!canSubmit) return;
    if (!continuous) {
      if (onSubmit({ mode: "discrete", cells: selected })) {
        setOptimistic(selected);
        applyEditingLocal(false);
      }
      return;
    }
    const payload: SelectionSegment[] = [];
    for (const segment of segments) {
      if (weightMode === "player") {
        const weight = parseWeightInput(segment.weight);
        if (weight === null) return;
        payload.push({ start: segment.start, end: segment.end, weight });
      } else {
        payload.push({ start: segment.start, end: segment.end });
      }
    }
    if (onSubmit({ mode: "continuous", segments: payload })) {
      setOptimisticSegments(segments.map((segment) => ({ ...segment })));
      setPendingStart(null);
      applyEditingLocal(false);
      setHighlighted(null);
      setSelectionNotice(null);
    }
  }, [applyEditingLocal, canSubmit, continuous, onSubmit, segments, selected, weightMode]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.code !== "Space" && event.key !== " ") return;
      if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        if (
          target.closest(
            "button, a, input, textarea, select, [contenteditable='true'], [role='dialog']",
          )
        ) {
          return;
        }
      }
      if (!canSubmit) return;
      event.preventDefault();
      submit();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [canSubmit, submit]);

  useEffect(() => {
    if (!continuous) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector('[role="dialog"]') !== null) return;
      event.preventDefault();
      undoSelection();
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [continuous, undoSelection]);

  const emptySelectionText =
    selectionLimit === null
      ? "至少选择一个格子"
      : `至少选择一个格子，最多 ${selectionLimit} 个`;
  const selectedCountText =
    selectionLimit === null
      ? `已选择 ${selected.length} 个格子`
      : `已选择 ${selected.length} / ${selectionLimit} 个格子`;
  const continuousCountText = `已选择${segments.length}个集合区`;
  const continuousEmptyText =
    selectionLimit === null
      ? "依次点击起点和终点，划定横向或纵向集合区"
      : `依次点击起点和终点，最多选择 ${selectionLimit} 个集合区`;
  let hintText: string;
  if (exitPending) {
    hintText = "正在退出实验，请稍候…";
  } else if (result !== null) {
    hintText = autoSelectedBySelf
      ? "已自动选择，等待下一回合。"
      : "已提交，等待另一名参与者或回合结算。";
  } else if (!socketActive) {
    hintText = "连接中断，正在重新连接…";
  } else if (snapshotDisplayLocked) {
    hintText = "已提交，等待下一回合。";
  } else if (continuous) {
    if (selectionNotice !== null) {
      hintText = selectionNotice;
    } else if (pendingStart !== null) {
      hintText = "点击同一行或同一列的终点，右键取消选择";
    } else if (segments.length === 0) {
      hintText = continuousEmptyText;
    } else if (!hasSubmitted || dirty) {
      hintText = continuousCountText;
    } else {
      hintText = "已提交，可在另一名参与者提交前修改选择。";
    }
  } else if (!hasSubmitted) {
    hintText =
      selected.length === 0
        ? emptySelectionText
        : `${selectedCountText} · 空格键提交，右键取消选择`;
  } else if (dirty) {
    hintText =
      selected.length === 0
        ? emptySelectionText
        : `${selectedCountText} · 空格键确认修改，右键取消选择`;
  } else {
    hintText = "已提交，可在另一名参与者提交前修改选择。";
  }

  const boardAriaLabel = continuous
    ? `棋盘，共 ${rows} 行 ${cols} 列，连续集合区，已选择 ${segments.length} 条${selectionLimit === null ? "" : `，本回合最多选择 ${selectionLimit} 条`}。依次点击同一行或同一列的起点和终点，右键取消起点或撤销上一条。`
    : `棋盘，共 ${rows} 行 ${cols} 列，已选择 ${selected.length} 个格子${selectionLimit === null ? "" : `，本回合最多选择 ${selectionLimit} 个格子`}。左键切换选择，右键清除选择，空格键提交。`;

  const ratioText = (index: number): string => {
    if (weightMode === "equal") {
      if (segments.length === 0) return "";
      return `归一化后的权重：${Math.round(100 / segments.length)}%`;
    }
    const value = parsedWeights[index];
    if (value === null || value === undefined || weightSum <= 0) {
      return "归一化后的权重：—";
    }
    return `归一化后的权重：${Math.round((value / weightSum) * 100)}%`;
  };

  const reservedRows = selectionLimit ?? 4;
  const slotStyle: CSSProperties & { "--segment-slot-rows": string } = {
    "--segment-slot-rows": String(reservedRows),
  };

  const legacyWarCells =
    presentation.combat === "red_border" ? warCells : [];
  const boardSelected = result !== null || continuous ? [] : selected;

  return (
    <>
      <div className="exp-hud">
        <div className="exp-hud-left">
          <span>{hudTrialLabel(game, displayRound)}</span>
        </div>
        <div className="exp-countdown-slot">
          <span className="exp-countdown-label">剩余时间</span>
          <span
            className={
              countdownTone === "danger"
                ? "exp-countdown exp-countdown-danger"
                : countdownTone === "warning"
                  ? "exp-countdown exp-countdown-warning"
                  : "exp-countdown"
            }
            data-testid="game-countdown"
            role="timer"
            aria-label={`回合剩余时间 ${formatClock(displayRemaining)}`}
          >
            {formatClock(displayRemaining)}
            <span className="exp-progress" aria-hidden="true">
              <span
                className="exp-progress-fill"
                style={{ width: `${progress}%` }}
              />
            </span>
          </span>
        </div>
        <div
          className={
            trialInfo?.inHud === true
              ? "exp-hud-right exp-hud-has-trial-info"
              : "exp-hud-right"
          }
        >
          <span className="exp-hud-role">你是玩家 {role === 1 ? "○" : "◇"}</span>
          <span className="exp-hud-partner" data-testid="hud-partner">
            <span
              className={
                partner.online ? "exp-partner-dot" : "exp-partner-dot offline"
              }
              aria-hidden="true"
            />
            {partnerText}
          </span>
          {canExit ? (
            <ExitControl onConfirm={onExit} disabled={exitPending} />
          ) : null}
          {trialInfo?.inHud === true ? (
            <div className="exp-hud-trial-info">{trialInfoBadge}</div>
          ) : null}
        </div>
      </div>

      {!socketActive ? (
        <div className="exp-connection-banner" role="status">
          {TURN_SELF_DISCONNECTED}
        </div>
      ) : null}
      <p className="exp-small-screen exp-viewport-hint">
        建议使用桌面浏览器并保持窗口足够大
      </p>

      {board !== null ? (
        <div className={continuous ? "exp-game exp-game-continuous" : "exp-game"}>
          <div className="exp-game-main">
            <GameBoard
              board={board}
              visuals={game.visuals}
              pieceInk={game.pieceInk}
              surface={surface}
              divider={divider}
              selectionLimit={selectionLimit}
              selected={boardSelected}
              segments={segmentMarks}
              pendingStart={continuous && result === null ? pendingStart : null}
              warCells={legacyWarCells}
              flashKey={flashKey}
              disabled={result !== null || snapshotDisplayLocked || !socketActive || exitPending}
              topRightOverlay={
                trialInfo !== null && !trialInfo.inHud ? trialInfoBadge : null
              }
              resultAnimation={resultAnimation}
              animationPaused={result !== null && !clockActive}
              ariaLabel={boardAriaLabel}
              onToggle={handleBoardCell}
              onClear={undoSelection}
              onLayout={handleBoardLayout}
            />
            {continuous ? (
              <div className="exp-segments-slot" style={slotStyle}>
              <aside
                className="exp-segments-panel"
                aria-label="集合区列表"
                data-testid="segments-panel"
              >
                <span
                  className="exp-segments-title"
                  data-testid="segments-title"
                >
                  集合区权重
                </span>
                {segments.length === 0 ? (
                  <p className="exp-segments-empty">
                    {pendingStart !== null
                      ? "请选择同一行或同一列的终点"
                      : "依次点击起点和终点划定集合区"}
                  </p>
                ) : (
                  <ol className="exp-segments-list">
                    {segments.map((segment, index) => {
                      const invalid =
                        weightMode === "player" && weightErrors[index];
                      const startRow = Math.floor(segment.start / cols) + 1;
                      const startCol = (segment.start % cols) + 1;
                      const endRow = Math.floor(segment.end / cols) + 1;
                      const endCol = (segment.end % cols) + 1;
                      return (
                        <li
                          key={index}
                          className={
                            highlighted === index
                              ? "exp-segment-row exp-segment-row-highlighted"
                              : "exp-segment-row"
                          }
                          aria-label={`第 ${index + 1} 条，起点第 ${startRow} 行第 ${startCol} 列，终点第 ${endRow} 行第 ${endCol} 列`}
                          onMouseEnter={() => setHighlighted(index)}
                          onMouseLeave={() => setHighlighted(null)}
                          onClick={(event) => {
                            const target = event.target as HTMLElement;
                            if (target.closest("input, button") !== null) return;
                            setHighlighted(index);
                          }}
                          onFocus={() => setHighlighted(index)}
                          onBlur={(event) => {
                            if (
                              !event.currentTarget.contains(
                                event.relatedTarget as Node | null,
                              )
                            ) {
                              setHighlighted(null);
                            }
                          }}
                        >
                          <div className="exp-segment-controls">
                            <span
                              className="exp-segment-index"
                              style={{ backgroundColor: segmentColor(index) }}
                              aria-hidden="true"
                            >
                              {index + 1}
                            </span>
                            {weightMode === "player" ? (
                              <input
                                type="number"
                                min={0}
                                step={1}
                                inputMode="numeric"
                                className={
                                  invalid
                                    ? "exp-weight-input exp-weight-input-invalid"
                                    : "exp-weight-input"
                                }
                                aria-label={`第 ${index + 1} 条权重`}
                                aria-invalid={invalid}
                                aria-describedby={
                                  invalid
                                    ? `segment-weight-error-${index}`
                                    : undefined
                                }
                                data-testid={`segment-weight-${index + 1}`}
                                value={segment.weight}
                                disabled={locked}
                                onChange={(event) =>
                                  updateWeight(index, event.target.value)
                                }
                              />
                            ) : null}
                            <button
                              type="button"
                              className="exp-segment-remove"
                              aria-label={`删除第 ${index + 1} 条`}
                              disabled={locked}
                              onClick={() => removeSegment(index)}
                            >
                              删除
                            </button>
                          </div>
                          {invalid ? (
                            <p
                              id={`segment-weight-error-${index}`}
                              className="exp-weight-error"
                              role="alert"
                            >
                              权重必须是非负整数
                            </p>
                          ) : null}
                          <span
                            className="exp-segment-ratio"
                            data-testid={`segment-ratio-${index + 1}`}
                          >
                            {ratioText(index)}
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                )}
                {zeroSumError ? (
                  <p className="exp-weight-error" role="alert">
                    至少一条权重必须大于零
                  </p>
                ) : null}
              </aside>
              </div>
            ) : null}
          </div>
          <div className="exp-actions exp-actions-column">
            <button
              type="button"
              className="exp-confirm"
              data-testid="confirm-selection"
              disabled={!canSubmit}
              onClick={submit}
            >
              {submitButtonLabel}
            </button>
            <p className="exp-hint" role="status">
              {hintText}
            </p>
          </div>
        </div>
      ) : (
        <div className="exp-centered">
          <p className="p-muted" role="status">
            正在加载棋盘…
          </p>
        </div>
      )}
    </>
  );
}
