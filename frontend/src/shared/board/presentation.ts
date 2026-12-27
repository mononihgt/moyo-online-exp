import type {
  BoardPresentation,
  GameRuleProfile,
  GameState,
  MapDivider,
  MapDividerDirection,
  MapSurface,
  PresentationCombat,
  PresentationLoss,
  PresentationSelection,
  PresentationSpeed,
  SelectionMode,
  WeightMode,
} from "../types";

export const LEGACY_SELECTION_COLOR = "#000000";
export const LEGACY_COMBAT_DURATION_MS = 1000;
export const FIRE_FADE_IN_MS = 100;
export const FIRE_HOLD_MS = 1000;
export const FIRE_FADE_OUT_MS = 400;
export const FIRE_DURATION_MS = FIRE_FADE_IN_MS + FIRE_HOLD_MS + FIRE_FADE_OUT_MS;
export const RESULT_HOLD_MS = 900;
export const LOSS_BASE_MS = 1700;
export const BASE_GRASS_SEED = 37;
export const GRASS_RENDER_VERSION = 1;

export const SEGMENT_COLORS = [
  "#1659dc",
  "#ad3590",
  "#7d4bc4",
  "#0b8a5f",
  "#c25b12",
  "#0e7490",
];

export function segmentColor(index: number): string {
  return SEGMENT_COLORS[index % SEGMENT_COLORS.length];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readEffectType(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (isRecord(value) && typeof value.type === "string") return value.type;
  return null;
}

export function speedFactor(speed: PresentationSpeed): number {
  if (speed === "slow") return 0.5;
  if (speed === "fast") return 2;
  return 1;
}

export function normalizeSpeed(value: unknown): PresentationSpeed {
  if (value === "slow") return "slow";
  if (value === "normal") return "normal";
  if (value === "fast") return "fast";
  if (typeof value === "number") {
    if (value === 0.5) return "slow";
    if (value === 2) return "fast";
    if (value === 1) return "normal";
  }
  return "normal";
}

export function normalizePresentation(
  raw: unknown,
  selectionMode: SelectionMode = "discrete",
): BoardPresentation {
  const defaultSelection: PresentationSelection =
    selectionMode === "continuous" ? "continuous" : "cells";
  if (!isRecord(raw)) {
    return {
      selection: defaultSelection,
      combat: "red_border",
      loss: "none",
      speed: "normal",
    };
  }
  const selectionType = readEffectType(raw.selection);
  let selection: PresentationSelection = defaultSelection;
  if (selectionType === "continuous" || selectionType === "segments") {
    selection = "continuous";
  } else if (selectionType === "cells" || selectionType === "discrete") {
    selection = "cells";
  }

  const combatType = readEffectType(raw.combat);
  let combat: PresentationCombat = "red_border";
  if (combatType === "fire") combat = "fire";
  else if (combatType === "red_border") combat = "red_border";
  else if (combatType === "none") combat = "none";

  const lossType = readEffectType(raw.loss);
  const loss: PresentationLoss = lossType === "grain" ? "grain" : "none";

  const legacySpeed =
    typeof raw.playbackSpeed === "number" ? raw.playbackSpeed : undefined;
  const speed = normalizeSpeed(raw.speed ?? legacySpeed);

  return { selection, combat, loss, speed };
}

export function normalizeGameRuleProfile(game: GameState | null): GameRuleProfile {
  const raw = game?.gameRuleProfile;
  if (isRecord(raw)) {
    const mode: SelectionMode =
      raw.selectionMode === "continuous" ? "continuous" : "discrete";
    const limitValue = raw.selectionLimit;
    const selectionLimit =
      typeof limitValue === "number" &&
      Number.isInteger(limitValue) &&
      limitValue > 0
        ? limitValue
        : null;
    let weightMode: WeightMode | null = null;
    if (mode === "continuous") {
      weightMode = raw.weightMode === "player" ? "player" : "equal";
    }
    return {
      selectionMode: mode,
      selectionLimit,
      weightMode,
      logisticsMode: raw.logisticsMode === "dynamic6" ? "dynamic6" : "off",
      logisticsConstant: typeof raw.logisticsConstant === "number" ? raw.logisticsConstant : 6,
    };
  }
  const fallbackPresentation = normalizePresentation(
    game?.presentation ?? game?.map?.presentation,
    "discrete",
  );
  const inferredMode: SelectionMode =
    fallbackPresentation.selection === "continuous" ? "continuous" : "discrete";
  return {
    selectionMode: inferredMode,
    selectionLimit: game?.maxSelectionCells ?? null,
    weightMode: inferredMode === "continuous" ? "equal" : null,
    logisticsMode: fallbackPresentation.loss === "grain" ? "dynamic6" : "off",
    logisticsConstant: 6,
  };
}

export function normalizeSurface(game: GameState | null): MapSurface {
  const raw = game?.map?.surface ?? game?.surface;
  if (!isRecord(raw)) {
    return { type: "cells", seed: null, version: null };
  }
  if (raw.type === "grass") {
    return {
      type: "grass",
      seed:
        typeof raw.seed === "number" && Number.isFinite(raw.seed)
          ? raw.seed
          : BASE_GRASS_SEED,
      version:
        typeof raw.version === "number" && Number.isFinite(raw.version)
          ? raw.version
          : GRASS_RENDER_VERSION,
    };
  }
  return { type: "cells", seed: null, version: null };
}

export function normalizeDivider(game: GameState | null): MapDivider {
  const raw = game?.map?.divider ?? game?.divider;
  if (!isRecord(raw)) {
    return { type: "none", direction: null, assetId: null };
  }
  if (raw.type === "river") {
    const direction: MapDividerDirection =
      raw.direction === "vertical" || raw.orientation === "vertical"
        ? "vertical"
        : "horizontal";
    return { type: "river", direction, assetId: null };
  }
  if (raw.type === "image" && typeof raw.assetId === "string" && raw.assetId !== "") {
    return {
      type: "image",
      direction: null,
      assetId: raw.assetId,
    };
  }
  return { type: "none", direction: null, assetId: null };
}

export function presentationForGame(
  game: GameState | null,
  fallback?: unknown,
): BoardPresentation {
  const rules = normalizeGameRuleProfile(game);
  return normalizePresentation(
    game?.presentation ?? game?.map?.presentation ?? fallback,
    rules.selectionMode,
  );
}

export interface ResultTimings {
  combatMs: number;
  holdMs: number;
  lossMs: number;
  totalMs: number;
  fire: boolean;
  grain: boolean;
}

export function resultTimings(
  presentation: BoardPresentation,
  hasCombat: boolean,
  hasAnyLoss: boolean,
  explicitTotalMs: number | null,
  explicitTiming?: { combatMs?: unknown; holdMs?: unknown; lossMs?: unknown } | null,
): ResultTimings {
  if (presentation.combat === "red_border") {
    const combatMs = hasCombat ? LEGACY_COMBAT_DURATION_MS : 0;
    return {
      combatMs,
      holdMs: 0,
      lossMs: 0,
      totalMs: explicitTotalMs ?? combatMs,
      fire: false,
      grain: false,
    };
  }
  if (presentation.combat === "none" && presentation.loss === "none") {
    return { combatMs: 0, holdMs: 0, lossMs: 0, totalMs: 0, fire: false, grain: false };
  }
  const timing = explicitTiming ?? null;
  const hasExplicitTiming =
    timing !== null &&
    typeof timing.combatMs === "number" &&
    Number.isFinite(timing.combatMs) &&
    typeof timing.holdMs === "number" &&
    Number.isFinite(timing.holdMs) &&
    typeof timing.lossMs === "number" &&
    Number.isFinite(timing.lossMs);
  if (hasExplicitTiming && timing !== null) {
    const combatMs = Math.max(0, timing.combatMs as number);
    const holdMs = Math.max(0, timing.holdMs as number);
    const lossMs = Math.max(0, timing.lossMs as number);
    const nominal = combatMs + holdMs + lossMs;
    const totalMs = explicitTotalMs === null ? nominal : Math.max(0, explicitTotalMs);
    if (totalMs === 0) {
      return { combatMs: 0, holdMs: 0, lossMs: 0, totalMs: 0, fire: false, grain: false };
    }
    if (nominal === totalMs) {
      return {
        combatMs,
        holdMs,
        lossMs,
        totalMs,
        fire: presentation.combat === "fire",
        grain: lossMs > 0,
      };
    }
    const clippedCombat = Math.min(combatMs, totalMs);
    const clippedHold = Math.min(holdMs, Math.max(0, totalMs - clippedCombat));
    const clippedLoss = Math.max(0, totalMs - clippedCombat - clippedHold);
    return {
      combatMs: clippedCombat,
      holdMs: clippedHold,
      lossMs: clippedLoss,
      totalMs,
      fire: presentation.combat === "fire",
      grain: clippedLoss > 0,
    };
  }
  const nominalCombat =
    presentation.combat === "fire" && hasCombat ? FIRE_DURATION_MS : 0;
  const nominalLoss =
    hasAnyLoss && presentation.loss === "grain"
      ? Math.round(LOSS_BASE_MS / speedFactor(presentation.speed))
      : 0;
  const nominalTotal = nominalCombat + RESULT_HOLD_MS + nominalLoss;
  const totalMs = explicitTotalMs === null ? nominalTotal : Math.max(0, explicitTotalMs);
  if (totalMs === 0) {
    return { combatMs: 0, holdMs: 0, lossMs: 0, totalMs: 0, fire: false, grain: false };
  }
  const combatMs = Math.min(nominalCombat, totalMs);
  const holdMs = Math.min(RESULT_HOLD_MS, Math.max(0, totalMs - combatMs));
  const lossMs = Math.max(0, totalMs - combatMs - holdMs);
  return {
    combatMs,
    holdMs,
    lossMs,
    totalMs,
    fire: presentation.combat === "fire",
    grain: lossMs > 0,
  };
}

export function parseIsoMs(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}
