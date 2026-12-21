import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, MouseEvent } from "react";
import {
  CheckCircle2,
  ChevronDown,
  Lock,
  Map as MapIcon,
  Plus,
  Save,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type {
  BoardPresentation,
  GameRuleProfile,
  LogisticsMode,
  MapDividerDirection,
  MapDividerType,
  MapGroupMode,
  MapGroupVersion,
  MapInfo,
  MapSlot,
  MapSurfaceType,
  PieceInkMode,
  SelectionMode,
  TroopProfile,
  TroopProfileVersion,
  VersionStatus,
  WeightMode,
} from "../../shared/types";
import { formatDateTime } from "../../shared/format";
import { BoardCanvas } from "../../shared/board/BoardCanvas";
import { TrialInfoBadge } from "../../shared/board/TrialInfoBadge";
import {
  BASE_GRASS_SEED,
  GRASS_RENDER_VERSION,
  normalizePresentation,
  segmentColor,
  speedFactor,
} from "../../shared/board/presentation";
import { adminApi, errorMessage, imageUploadForm } from "../api";
import type {
  ApiPresentationPayload,
  GameRuleProfile as GameRuleProfileGroup,
  GameRuleProfileListResponse,
  GameRuleProfileVersion,
  MapDividerPayload,
  MapGroupDraftPayload,
  MapGroupListResponse,
  MapGroupResponse,
  MapSurfacePayload,
  MediaUploadResponse,
  TroopProfileListResponse,
} from "../types";
import {
  CardHeader,
  EmptyState,
  ErrorNotice,
  Field,
  InlineNotice,
  LoadingBlock,
  PageHeader,
  SectionHeader,
  StatusChip,
  VersionStatusChip,
  centsFromYuan,
  useUi,
  yuanFromCents,
} from "../ui";
import {
  LOGISTICS_MODE_LABELS,
  MAP_GROUP_MODE_LABELS,
  MAP_SLOT_LABELS,
  SELECTION_MODE_LABELS,
  WEIGHT_MODE_LABELS,
  selectionLimitLabel,
  selectionUnitLabel,
} from "../labels";
import "../admin-map-editor.css";

type Selection = string | "new" | null;
type PreviewRole = "A" | "B";
type SlotCells = Record<MapSlot, (string | null)[]>;
type SlotColors = Record<MapSlot, (string | null)[]>;
type SlotFlags = Record<MapSlot, boolean[]>;

interface SurfaceDraft {
  type: MapSurfaceType;
  version: number;
}

interface DividerDraft {
  type: MapDividerType;
  direction: MapDividerDirection;
  assetId: string | null;
  assetWidth: number | null;
  assetHeight: number | null;
}

type SlotSurfaces = Record<MapSlot, SurfaceDraft>;
type SlotDividers = Record<MapSlot, DividerDraft>;

interface FactorRow {
  key: string;
  value: string;
}

interface MapGroupFormState {
  mode: MapGroupMode;
  rowsText: string;
  colsText: string;
  gridRows: number;
  gridCols: number;
  description: string;
  factorLevel: string;
  factors: FactorRow[];
  cells: SlotCells;
  colors: SlotColors;
  landmarks: SlotFlags;
  surfaces: SlotSurfaces;
  dividers: SlotDividers;
  grassSeedText: string;
  activeSlot: MapSlot;
  spawnA: number;
  spawnB: number;
  troopProfileVersionId: string;
  formalTrials: number;
  practiceTurnCap: string;
  practiceTurnSeconds: string;
  formalTurnCap: string;
  formalTurnSeconds: string;
  restSeconds: string;
  randomizeFormal: boolean;
  pieceInk: PieceInkMode;
  ruleVersionId: string;
  legacyLimitText: string;
  presentation: BoardPresentation;
  basePayYuan: string;
  performanceRateYuan: string;
  performanceFloorYuan: string;
  performanceCapYuan: string;
  showupPayYuan: string;
  scalePayYuan: string;
}

interface ProfileEntry {
  profile: TroopProfile;
  version: TroopProfileVersion;
}

interface RuleEntry {
  profile: GameRuleProfileGroup;
  version: GameRuleProfileVersion;
}

interface RuleInfoWithMeta extends GameRuleProfile {
  profileId?: string | null;
  versionId?: string | null;
  name?: string | null;
  version?: number | null;
  status?: VersionStatus | null;
}

const DEFAULT_ROWS = 7;
const DEFAULT_COLS = 7;
const DEFAULT_PAYMENT = {
  basePayCents: 1000,
  performanceRateCents: 1,
  performanceFloorCents: 3500,
  performanceCapCents: 5500,
  showupPayCents: 1000,
  scalePayCents: 1000,
};
const EXPERIMENT_GRASS_SEED = BASE_GRASS_SEED;
const EXPERIMENT_ROWS = 7;
const EXPERIMENT_COLS = 7;
const EXPERIMENT_SPAWN_A = 8;
const EXPERIMENT_SPAWN_B = 40;
const EXPERIMENT_TURN_CAP = 22;
const EXPERIMENT_SOLDIERS = 10;

type ExperimentRiver = "none" | "horizontal" | "vertical";

interface ExperimentMapPreset {
  river: ExperimentRiver;
  label: string;
  factorLevel: string;
}

const EXPERIMENT_MAP_PRESETS: ExperimentMapPreset[] = [
  { river: "none", label: "7×7 草地 · 无河流", factorLevel: "无河流" },
  { river: "horizontal", label: "7×7 草地 · 横向河流", factorLevel: "横向河流" },
  { river: "vertical", label: "7×7 草地 · 纵向河流", factorLevel: "纵向河流" },
];

function emptyCells(total: number): (string | null)[] {
  return Array.from({ length: total }, () => null);
}

function emptySlotCells(total: number): SlotCells {
  return {
    Both: emptyCells(total),
    A: emptyCells(total),
    B: emptyCells(total),
  };
}

function emptyFlags(total: number): boolean[] {
  return Array.from({ length: total }, () => false);
}

function emptySlotFlags(total: number): SlotFlags {
  return {
    Both: emptyFlags(total),
    A: emptyFlags(total),
    B: emptyFlags(total),
  };
}

function normalizeFlags(source: number[] | undefined, total: number): boolean[] {
  const result = emptyFlags(total);
  if (!source) return result;
  for (const index of source) {
    if (Number.isInteger(index) && index >= 0 && index < total) {
      result[index] = true;
    }
  }
  return result;
}

function resizeFlags(
  source: boolean[],
  oldRows: number,
  oldCols: number,
  rows: number,
  cols: number,
): boolean[] {
  const result = emptyFlags(rows * cols);
  if (oldRows <= 0 || oldCols <= 0) return result;
  for (let row = 0; row < Math.min(rows, oldRows); row += 1) {
    for (let col = 0; col < Math.min(cols, oldCols); col += 1) {
      result[row * cols + col] = source[row * oldCols + col] ?? false;
    }
  }
  return result;
}

function normalizeCells(source: (string | null)[] | undefined, total: number): (string | null)[] {
  const result = emptyCells(total);
  if (!source) return result;
  for (let index = 0; index < Math.min(source.length, total); index += 1) {
    result[index] = source[index] ?? null;
  }
  return result;
}

function resizeCells(
  source: (string | null)[],
  oldRows: number,
  oldCols: number,
  rows: number,
  cols: number,
): (string | null)[] {
  const result = emptyCells(rows * cols);
  if (oldRows <= 0 || oldCols <= 0) return result;
  for (let row = 0; row < Math.min(rows, oldRows); row += 1) {
    for (let col = 0; col < Math.min(cols, oldCols); col += 1) {
      result[row * cols + col] = source[row * oldCols + col] ?? null;
    }
  }
  return result;
}

function remapCellIndex(
  index: number,
  oldRows: number,
  oldCols: number,
  rows: number,
  cols: number,
): number | null {
  if (
    !Number.isInteger(index) ||
    oldRows <= 0 ||
    oldCols <= 0 ||
    index < 0 ||
    index >= oldRows * oldCols
  ) {
    return null;
  }
  const row = Math.floor(index / oldCols);
  const col = index % oldCols;
  if (row >= rows || col >= cols) return null;
  return row * cols + col;
}

function parseDimension(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 2) return null;
  return parsed;
}

function parsePositiveInteger(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1) return null;
  return parsed;
}

function parseNonNegativeInteger(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  return parsed;
}

function parseGrassSeed(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 2147483647) return null;
  return parsed;
}

function formatPercent(value: number | null): string {
  if (value === null) return "—";
  const rounded = (value * 100).toFixed(1).replace(/\.0$/, "");
  return `${rounded}%`;
}

interface TimingCase {
  label: string;
  totalMs: number;
  detail: string;
}

function settlementTimingCases(
  presentation: BoardPresentation,
  logisticsMode: LogisticsMode,
  ruleBound: boolean,
): TimingCase[] {
  if (!ruleBound || presentation.combat === "red_border") {
    return [
      { label: "有交战", totalMs: 1000, detail: "旧版红框 1000 ms" },
      { label: "无交战", totalMs: 0, detail: "直接进入下一回合" },
    ];
  }
  const combatMs = 1500;
  const holdMs = 900;
  const lossMs =
    logisticsMode === "dynamic6"
      ? Math.round(1700 / speedFactor(presentation.speed))
      : 0;
  const detailParts = [`战火 ${combatMs} ms`, `战后停留 ${holdMs} ms`];
  if (lossMs > 0) detailParts.push(`耗损 ${lossMs} ms`);
  return [
    {
      label: "有交战 · 有耗损",
      totalMs: combatMs + holdMs + lossMs,
      detail: detailParts.join(" · "),
    },
    {
      label: "无交战 · 有耗损",
      totalMs: holdMs + lossMs,
      detail: detailParts.slice(1).join(" · "),
    },
    {
      label: "有交战 · 无耗损",
      totalMs: combatMs + holdMs,
      detail: detailParts.slice(0, 2).join(" · "),
    },
    {
      label: "无交战 · 无耗损",
      totalMs: holdMs,
      detail: `战后停留 ${holdMs} ms`,
    },
  ];
}

function parsePositiveCents(value: string): number | null {
  const cents = centsFromYuan(value);
  if (cents === null || cents <= 0) return null;
  return cents;
}

function parseNonNegativeCents(value: string): number | null {
  const cents = centsFromYuan(value);
  if (cents === null || cents < 0) return null;
  return cents;
}

function emptyDivider(): DividerDraft {
  return {
    type: "none",
    direction: "horizontal",
    assetId: null,
    assetWidth: null,
    assetHeight: null,
  };
}

function emptySurfaceSlots(): SlotSurfaces {
  return {
    Both: { type: "cells", version: GRASS_RENDER_VERSION },
    A: { type: "cells", version: GRASS_RENDER_VERSION },
    B: { type: "cells", version: GRASS_RENDER_VERSION },
  };
}

function emptyDividerSlots(): SlotDividers {
  return {
    Both: emptyDivider(),
    A: emptyDivider(),
    B: emptyDivider(),
  };
}

function legacyBoardPresentation(): BoardPresentation {
  return { selection: "cells", combat: "red_border", loss: "none", speed: "normal" };
}

function defaultPresentationForRule(rule: GameRuleProfile): BoardPresentation {
  return {
    selection: rule.selectionMode === "continuous" ? "continuous" : "cells",
    combat: "fire",
    loss: rule.logisticsMode === "dynamic6" ? "grain" : "none",
    speed: "slow",
  };
}

function enforcePresentationForRule(
  presentation: BoardPresentation,
  rule: GameRuleProfile,
): BoardPresentation {
  const selection =
    rule.selectionMode === "continuous" ? "continuous" : "cells";
  const loss = rule.logisticsMode === "dynamic6" ? "grain" : "none";
  const combat =
    rule.logisticsMode === "dynamic6"
      ? "fire"
      : presentation.combat === "red_border"
        ? "red_border"
        : "fire";
  return { selection, combat, loss, speed: presentation.speed };
}

function toApiPresentation(
  presentation: BoardPresentation,
  selectionMode: SelectionMode,
): ApiPresentationPayload {
  return {
    selection: {
      type: selectionMode === "continuous" ? "segments" : "cells",
      version: 1,
    },
    combat: {
      type: presentation.combat === "red_border" ? "red_border" : "fire",
      version: 1,
    },
    loss: {
      type: presentation.loss === "grain" ? "grain" : "none",
      version: 1,
    },
    playbackSpeed: speedFactor(presentation.speed),
  };
}

function rawRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function ruleInfoOf(version: MapGroupVersion | null): RuleInfoWithMeta | null {
  if (version === null) return null;
  const raw = rawRecord(version.gameRuleProfile);
  if (raw === null) {
    return {
      selectionMode: "discrete",
      selectionLimit: version.maxSelectionCells ?? null,
      weightMode: null,
      logisticsMode: "off",
    };
  }
  const selectionMode: SelectionMode =
    raw.selectionMode === "continuous" ? "continuous" : "discrete";
  const limitValue = raw.selectionLimit;
  const selectionLimit =
    typeof limitValue === "number" &&
    Number.isInteger(limitValue) &&
    limitValue > 0
      ? limitValue
      : null;
  let weightMode: WeightMode | null = null;
  if (selectionMode === "continuous") {
    weightMode = raw.weightMode === "equal" ? "equal" : "player";
  }
  return {
    selectionMode,
    selectionLimit,
    weightMode,
    logisticsMode: raw.logisticsMode === "dynamic6" ? "dynamic6" : "off",
    profileId: typeof raw.profileId === "string" ? raw.profileId : null,
    versionId: typeof raw.versionId === "string" ? raw.versionId : null,
    name: typeof raw.name === "string" ? raw.name : null,
    version: typeof raw.version === "number" ? raw.version : null,
    status:
      raw.status === "draft" ||
      raw.status === "published" ||
      raw.status === "archived"
        ? raw.status
        : null,
  };
}

function ruleVersionIdOf(version: MapGroupVersion | null): string {
  if (version === null) return "";
  const direct = (version as unknown as { gameRuleProfileVersionId?: string | null })
    .gameRuleProfileVersionId;
  return ruleInfoOf(version)?.versionId ?? direct ?? "";
}

function ruleFromEntry(version: GameRuleProfileVersion): GameRuleProfile {
  return {
    selectionMode: version.selectionMode,
    selectionLimit: version.selectionLimit,
    weightMode: version.weightMode,
    logisticsMode: version.logisticsMode,
  };
}

function surfaceFromMap(map: MapInfo | undefined): SurfaceDraft {
  const raw = rawRecord(map?.surface);
  if (raw?.type === "grass") {
    const versionValue =
      typeof raw.version === "number" && Number.isInteger(raw.version)
        ? raw.version
        : GRASS_RENDER_VERSION;
    return { type: "grass", version: versionValue };
  }
  return { type: "cells", version: GRASS_RENDER_VERSION };
}

function grassSeedFromVersion(version: MapGroupVersion): string {
  for (const map of version.maps) {
    const raw = rawRecord(map.surface);
    if (
      raw?.type === "grass" &&
      typeof raw.seed === "number" &&
      Number.isInteger(raw.seed) &&
      raw.seed >= 0
    ) {
      return String(raw.seed);
    }
  }
  return String(BASE_GRASS_SEED);
}

function dividerFromMap(map: MapInfo | undefined): DividerDraft {
  const raw = rawRecord(map?.divider);
  if (raw?.type === "river") {
    const direction =
      raw.orientation === "vertical" || raw.direction === "vertical"
        ? "vertical"
        : "horizontal";
    return {
      type: "river",
      direction,
      assetId: null,
      assetWidth: null,
      assetHeight: null,
    };
  }
  if (raw?.type === "image") {
    const assetIdRaw = raw.assetId ?? raw.asset_id;
    if (typeof assetIdRaw === "string" && assetIdRaw !== "") {
      return {
        type: "image",
        direction: "horizontal",
        assetId: assetIdRaw,
        assetWidth: null,
        assetHeight: null,
      };
    }
  }
  return emptyDivider();
}

function dividerSelectValue(divider: DividerDraft): string {
  if (divider.type === "river") return divider.direction;
  return divider.type;
}

function toApiSurface(surface: SurfaceDraft, seed: number | null): MapSurfacePayload {
  if (surface.type === "grass" && seed !== null) {
    return { type: "grass", seed, version: GRASS_RENDER_VERSION };
  }
  return { type: "cells" };
}

function toApiDivider(divider: DividerDraft): MapDividerPayload {
  if (divider.type === "river") {
    return { type: "river", orientation: divider.direction };
  }
  if (divider.type === "image" && divider.assetId) {
    return { type: "image", assetId: divider.assetId };
  }
  return { type: "none" };
}

function expandSegmentCells(start: number, end: number, cols: number): number[] {
  const low = Math.min(start, end);
  const high = Math.max(start, end);
  const step =
    Math.floor(low / cols) === Math.floor(high / cols) ? 1 : cols;
  const cells: number[] = [];
  for (let index = low; index <= high; index += step) cells.push(index);
  return cells;
}

function newFormState(
  profileVersionId: string,
  formalTrials: number,
  ruleVersionId = "",
  rule: GameRuleProfile | null = null,
): MapGroupFormState {
  const total = DEFAULT_ROWS * DEFAULT_COLS;
  return {
    mode: "both",
    rowsText: String(DEFAULT_ROWS),
    colsText: String(DEFAULT_COLS),
    gridRows: DEFAULT_ROWS,
    gridCols: DEFAULT_COLS,
    description: "",
    factorLevel: "",
    factors: [],
    cells: emptySlotCells(total),
    colors: emptySlotCells(total),
    landmarks: emptySlotFlags(total),
    surfaces: emptySurfaceSlots(),
    dividers: emptyDividerSlots(),
    grassSeedText: String(BASE_GRASS_SEED),
    activeSlot: "Both",
    spawnA: 0,
    spawnB: total - 1,
    troopProfileVersionId: profileVersionId,
    formalTrials,
    practiceTurnCap: "22",
    practiceTurnSeconds: "60",
    formalTurnCap: "22",
    formalTurnSeconds: "25",
    restSeconds: "60",
    randomizeFormal: true,
    pieceInk: "white",
    ruleVersionId,
    legacyLimitText: "",
    presentation: rule ? defaultPresentationForRule(rule) : legacyBoardPresentation(),
    basePayYuan: yuanFromCents(DEFAULT_PAYMENT.basePayCents),
    performanceRateYuan: yuanFromCents(DEFAULT_PAYMENT.performanceRateCents),
    performanceFloorYuan: yuanFromCents(DEFAULT_PAYMENT.performanceFloorCents),
    performanceCapYuan: yuanFromCents(DEFAULT_PAYMENT.performanceCapCents),
    showupPayYuan: yuanFromCents(DEFAULT_PAYMENT.showupPayCents),
    scalePayYuan: yuanFromCents(DEFAULT_PAYMENT.scalePayCents),
  };
}

function formFromVersion(version: MapGroupVersion): MapGroupFormState {
  const total = version.rows * version.cols;
  const cells = emptySlotCells(total);
  const colors = emptySlotCells(total);
  const landmarks = emptySlotFlags(total);
  const surfaces = emptySurfaceSlots();
  const dividers = emptyDividerSlots();
  for (const map of version.maps) {
    cells[map.slot] = normalizeCells(map.cells, total);
    colors[map.slot] = normalizeCells(map.colors, total);
    landmarks[map.slot] = normalizeFlags(map.landmarkCells, total);
    surfaces[map.slot] = surfaceFromMap(map);
    dividers[map.slot] = dividerFromMap(map);
  }
  const firstMap = version.maps[0];
  const ruleInfo = ruleInfoOf(version);
  const rule = ruleInfo
    ? {
        selectionMode: ruleInfo.selectionMode,
        selectionLimit: ruleInfo.selectionLimit,
        weightMode: ruleInfo.weightMode,
        logisticsMode: ruleInfo.logisticsMode,
      }
    : null;
  const presentation = normalizePresentation(
    version.presentation,
    rule?.selectionMode ?? "discrete",
  );
  return {
    mode: version.mode,
    rowsText: String(version.rows),
    colsText: String(version.cols),
    gridRows: version.rows,
    gridCols: version.cols,
    description: firstMap?.description ?? "",
    factorLevel: firstMap?.factorLevel ?? "",
    factors: Object.entries(version.factors ?? {}).map(([key, value]) => ({ key, value })),
    cells,
    colors,
    landmarks,
    surfaces,
    dividers,
    grassSeedText: grassSeedFromVersion(version),
    activeSlot: version.mode === "both" ? "Both" : "A",
    spawnA: version.spawns.A,
    spawnB: version.spawns.B,
    troopProfileVersionId: version.profile.versionId,
    formalTrials: version.formalTrials,
    practiceTurnCap: String(version.practiceTurnCap),
    practiceTurnSeconds: String(version.practiceTurnSeconds),
    formalTurnCap: String(version.formalTurnCap),
    formalTurnSeconds: String(version.formalTurnSeconds),
    restSeconds: String(version.restSeconds),
    randomizeFormal: version.randomizeFormal,
    pieceInk: version.pieceInk ?? "white",
    ruleVersionId: ruleVersionIdOf(version),
    legacyLimitText:
      ruleVersionIdOf(version) === ""
        ? version.maxSelectionCells == null
          ? ""
          : String(version.maxSelectionCells)
        : "",
    presentation,
    basePayYuan: yuanFromCents(version.payment.basePayCents),
    performanceRateYuan: yuanFromCents(version.payment.performanceRateCents),
    performanceFloorYuan: yuanFromCents(version.payment.performanceFloorCents),
    performanceCapYuan: yuanFromCents(version.payment.performanceCapCents),
    showupPayYuan: yuanFromCents(version.payment.showupPayCents),
    scalePayYuan: yuanFromCents(version.payment.scalePayCents ?? 0),
  };
}

function preferredProfileEntry(profiles: TroopProfile[]): ProfileEntry | null {
  const entries = profiles.flatMap((profile) =>
    profile.versions.map((version) => ({ profile, version })),
  );
  return (
    entries.find((entry) => entry.profile.builtIn && entry.version.status === "published") ??
    entries.find((entry) => entry.version.status === "published") ??
    null
  );
}

function preferredRuleEntry(profiles: GameRuleProfileGroup[]): RuleEntry | null {
  const entries = profiles.flatMap((profile) =>
    profile.versions.map((version) => ({ profile, version })),
  );
  const published = entries.filter((entry) => entry.version.status === "published");
  if (published.length === 0) return null;
  published.sort((left, right) => {
    if (left.profile.name !== right.profile.name) {
      return left.profile.name.localeCompare(right.profile.name, "zh-CN");
    }
    return right.version.version - left.version.version;
  });
  return published[0];
}

function publishedTime(version: {
  publishedAt: string | null;
  createdAt: string;
}): string {
  return version.publishedAt ?? version.createdAt;
}

function isExperimentTroopProfile(version: TroopProfileVersion): boolean {
  return (
    version.rows.length > 0 &&
    version.rows.every(
      (row) =>
        row.soldiersA === EXPERIMENT_SOLDIERS &&
        row.soldiersB === EXPERIMENT_SOLDIERS,
    )
  );
}

function latestBalancedPublishedProfileEntry(
  profiles: TroopProfile[],
): ProfileEntry | null {
  const entries = profiles.flatMap((profile) =>
    profile.versions
      .filter(
        (version) =>
          version.status === "published" && isExperimentTroopProfile(version),
      )
      .map((version) => ({ profile, version })),
  );
  entries.sort((left, right) => {
    const byTime = publishedTime(right.version).localeCompare(
      publishedTime(left.version),
    );
    if (byTime !== 0) return byTime;
    if (left.profile.name !== right.profile.name) {
      return left.profile.name.localeCompare(right.profile.name, "zh-CN");
    }
    return right.version.version - left.version.version;
  });
  return entries[0] ?? null;
}

function latestExperimentRuleEntry(
  profiles: GameRuleProfileGroup[],
): RuleEntry | null {
  const entries = profiles.flatMap((profile) =>
    profile.versions
      .filter(
        (version) =>
          version.status === "published" &&
          version.selectionMode === "continuous" &&
          version.selectionLimit === 3 &&
          version.weightMode === "player" &&
          version.logisticsMode === "dynamic6",
      )
      .map((version) => ({ profile, version })),
  );
  entries.sort((left, right) => {
    const byTime = publishedTime(right.version).localeCompare(
      publishedTime(left.version),
    );
    if (byTime !== 0) return byTime;
    if (left.profile.name !== right.profile.name) {
      return left.profile.name.localeCompare(right.profile.name, "zh-CN");
    }
    return right.version.version - left.version.version;
  });
  return entries[0] ?? null;
}

function experimentPresetMissingMessages(
  profileEntry: ProfileEntry | null,
  ruleEntry: RuleEntry | null,
): string[] {
  const messages: string[] = [];
  if (ruleEntry === null) {
    messages.push(
      "缺少已发布的连续集合区、每回合最多 3 条、玩家调整权重、动态耗损（距离常数 6）的游戏规则方案，请先在“游戏规则”页创建并发布。",
    );
  }
  if (profileEntry === null) {
    messages.push(
      "缺少已发布且所有行均为 A/B 10:10 的兵力配置方案，请先在“兵力方案”页创建并发布方案。",
    );
  }
  return messages;
}

function cellPosition(index: number, cols: number): string {
  return `第 ${Math.floor(index / cols) + 1} 行第 ${(index % cols) + 1} 列`;
}

export function MapGroupsPage() {
  const { notify, confirm } = useUi();
  const [versions, setVersions] = useState<MapGroupVersion[]>([]);
  const [profiles, setProfiles] = useState<TroopProfile[]>([]);
  const [gameRuleProfiles, setGameRuleProfiles] = useState<GameRuleProfileGroup[]>([]);
  const [selection, setSelection] = useState<Selection>(null);
  const [form, setForm] = useState<MapGroupFormState>(() => newFormState("", 0));
  const [legacyBase, setLegacyBase] = useState(false);
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(() => new Set());
  const [batchColor, setBatchColor] = useState("#FFFFFF");
  const [previewRow, setPreviewRow] = useState(1);
  const [previewRole, setPreviewRole] = useState<PreviewRole>("A");
  const [previewWeights, setPreviewWeights] = useState<[string, string]>(["50", "50"]);
  const [loading, setLoading] = useState(true);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [dividerError, setDividerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dividerUploading, setDividerUploading] = useState(false);
  const [uploadTarget, setUploadTarget] = useState<{
    slot: MapSlot;
    indices: number[];
    session: number;
  } | null>(null);
  const [dividerUploadTarget, setDividerUploadTarget] = useState<{
    slot: MapSlot;
    session: number;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dividerFileInputRef = useRef<HTMLInputElement | null>(null);
  const moreRef = useRef<HTMLDetailsElement | null>(null);
  const editSessionRef = useRef(0);
  const formRef = useRef(form);
  const selectionAnchorRef = useRef<number | null>(null);

  useEffect(() => {
    formRef.current = form;
  }, [form]);

  useEffect(() => {
    if (validationErrors.length > 0 && moreRef.current !== null) {
      moreRef.current.open = true;
    }
  }, [validationErrors]);

  const selectedVersion =
    selection !== "new" && selection !== null
      ? versions.find((version) => version.id === selection) ?? null
      : null;
  const isNew = selection === "new";
  const readOnly = selectedVersion !== null && selectedVersion.status !== "draft";

  const profileEntries = useMemo(
    () =>
      profiles.flatMap((profile) =>
        profile.versions.map((version) => ({ profile, version })),
      ),
    [profiles],
  );
  const selectedProfileEntry =
    profileEntries.find((entry) => entry.version.id === form.troopProfileVersionId) ?? null;
  const selectedProfileRows =
    selectedProfileEntry?.version.rows ??
    (selectedVersion?.profile.versionId === form.troopProfileVersionId
      ? selectedVersion.profile.rows
      : []);
  const profileOptions = useMemo(() => {
    const entries = profileEntries.filter(
      (entry) =>
        entry.version.status === "published" ||
        entry.version.id === form.troopProfileVersionId,
    );
    return [...entries].sort((left, right) => {
      if (left.profile.builtIn !== right.profile.builtIn) {
        return left.profile.builtIn ? -1 : 1;
      }
      if (left.profile.name !== right.profile.name) {
        return left.profile.name.localeCompare(right.profile.name, "zh-CN");
      }
      return right.version.version - left.version.version;
    });
  }, [profileEntries, form.troopProfileVersionId]);

  const ruleEntries = useMemo<RuleEntry[]>(
    () =>
      gameRuleProfiles.flatMap((profile) =>
        profile.versions.map((version) => ({ profile, version })),
      ),
    [gameRuleProfiles],
  );
  const selectedRuleEntry =
    ruleEntries.find((entry) => entry.version.id === form.ruleVersionId) ?? null;
  const ruleBound = form.ruleVersionId !== "";
  const activeRule: GameRuleProfile | null = ruleBound
    ? selectedRuleEntry
      ? ruleFromEntry(selectedRuleEntry.version)
      : null
    : {
        selectionMode: "discrete",
        selectionLimit: parsePositiveInteger(form.legacyLimitText),
        weightMode: null,
        logisticsMode: "off",
      };
  const originalRuleVersionId = ruleVersionIdOf(selectedVersion);
  const ruleOptions = useMemo(() => {
    const entries = ruleEntries.filter(
      (entry) =>
        entry.version.status === "published" ||
        entry.version.id === form.ruleVersionId ||
        entry.version.id === originalRuleVersionId,
    );
    return [...entries].sort((left, right) => {
      if (left.profile.name !== right.profile.name) {
        return left.profile.name.localeCompare(right.profile.name, "zh-CN");
      }
      return right.version.version - left.version.version;
    });
  }, [ruleEntries, form.ruleVersionId, originalRuleVersionId]);
  const presetProfileEntry = useMemo(
    () => latestBalancedPublishedProfileEntry(profiles),
    [profiles],
  );
  const presetRuleEntry = useMemo(
    () => latestExperimentRuleEntry(gameRuleProfiles),
    [gameRuleProfiles],
  );
  const presetMissingMessages = experimentPresetMissingMessages(
    presetProfileEntry,
    presetRuleEntry,
  );

  const applyVersion = useCallback((version: MapGroupVersion) => {
    editSessionRef.current += 1;
    setSelection(version.id);
    setForm(formFromVersion(version));
    setLegacyBase(ruleVersionIdOf(version) === "");
    setSelectedIndices(new Set());
    selectionAnchorRef.current = null;
    setPreviewRow(version.profile.rows.length > 1 ? 1 : 0);
    setPreviewRole("A");
    setValidationErrors([]);
    setSaveError(null);
    setImageError(null);
    setDividerError(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const [mapResponse, profileResponse, ruleResponse] = await Promise.all([
          adminApi.get<MapGroupListResponse>("/map-groups"),
          adminApi.get<TroopProfileListResponse>("/troop-profiles"),
          adminApi.get<GameRuleProfileListResponse>("/game-rule-profiles"),
        ]);
        if (cancelled) return;
        setVersions(mapResponse.mapGroups);
        setProfiles(profileResponse.profiles);
        setGameRuleProfiles(ruleResponse.profiles);
        const preferred =
          mapResponse.mapGroups.find((version) => version.status === "published") ??
          mapResponse.mapGroups[0] ??
          null;
        if (preferred) {
          applyVersion(preferred);
        } else {
          const entry = preferredProfileEntry(profileResponse.profiles);
          const ruleEntry = preferredRuleEntry(ruleResponse.profiles);
          setForm(
            newFormState(
              entry?.version.id ?? "",
              entry?.version.formalTrials ?? 0,
              ruleEntry?.version.id ?? "",
              ruleEntry ? ruleFromEntry(ruleEntry.version) : null,
            ),
          );
          setLegacyBase(false);
          setPreviewRow(entry && entry.version.rows.length > 1 ? 1 : 0);
        }
        setError(null);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyVersion, reloadNonce]);

  const reload = useCallback(
    async (preferredId?: string) => {
      const [mapResponse, profileResponse, ruleResponse] = await Promise.all([
        adminApi.get<MapGroupListResponse>("/map-groups"),
        adminApi.get<TroopProfileListResponse>("/troop-profiles"),
        adminApi.get<GameRuleProfileListResponse>("/game-rule-profiles"),
      ]);
      setVersions(mapResponse.mapGroups);
      setProfiles(profileResponse.profiles);
      setGameRuleProfiles(ruleResponse.profiles);
      if (preferredId) {
        const target = mapResponse.mapGroups.find((version) => version.id === preferredId);
        if (target) applyVersion(target);
      }
      return {
        mapGroups: mapResponse.mapGroups,
        profiles: profileResponse.profiles,
        ruleProfiles: ruleResponse.profiles,
      };
    },
    [applyVersion],
  );

  const totalCells = form.gridRows * form.gridCols;
  const activeCells = form.cells[form.activeSlot] ?? emptyCells(totalCells);
  const activeColors = form.colors[form.activeSlot] ?? emptyCells(totalCells);
  const activeLandmarks = form.landmarks[form.activeSlot] ?? emptyFlags(totalCells);
  const effectiveSelectedIndices = [...selectedIndices]
    .filter((index) => index >= 0 && index < totalCells)
    .sort((left, right) => left - right);
  const effectiveSelectedSet = new Set(effectiveSelectedIndices);
  const singleSelectedIndex =
    effectiveSelectedIndices.length === 1 ? effectiveSelectedIndices[0] : null;
  const boardVisuals = useMemo(
    () =>
      activeCells.map((assetId, index) => ({
        color: activeColors[index] ?? null,
        backgroundAssetId: assetId,
      })),
    [activeCells, activeColors],
  );

  const parsedRows = parseDimension(form.rowsText);
  const parsedCols = parseDimension(form.colsText);
  const dimensionsValid =
    parsedRows !== null &&
    parsedCols !== null &&
    parsedRows * parsedCols <= 100;
  const totalFromInput =
    parsedRows !== null && parsedCols !== null ? parsedRows * parsedCols : null;
  const dimensionsError =
    parsedRows === null || parsedCols === null
      ? "行数和列数必须是大于等于 2 的整数"
      : parsedRows * parsedCols > 100
        ? "网格总格数不能超过 100"
        : null;

  const description = form.description.trim();
  const factorLevel = form.factorLevel.trim();
  const descriptionError = !description
    ? "内容描述不能为空"
    : description.includes("-")
      ? "内容描述不能包含连字符"
      : null;
  const factorLevelError = !factorLevel
    ? "因素水平不能为空"
    : factorLevel.includes("-")
      ? "因素水平不能包含连字符"
      : null;
  const sizeToken = dimensionsValid ? `${parsedRows}*${parsedCols}` : "rows*cols";
  const namePrefix = `${description || "内容描述"}-${sizeToken}-${factorLevel || "因素水平"}`;
  const nameInvalid = descriptionError !== null || factorLevelError !== null || !dimensionsValid;
  const mapSlots: MapSlot[] = form.mode === "both" ? ["Both"] : ["A", "B"];

  const profileFormalTrials =
    selectedProfileEntry?.version.formalTrials ??
    (selectedVersion?.profile.versionId === form.troopProfileVersionId
      ? Math.max(0, selectedVersion.profile.rows.length - 1)
      : null);
  const formalTrialsMismatch =
    profileFormalTrials !== null && form.formalTrials !== profileFormalTrials;

  const previewRowIndex =
    selectedProfileRows.length === 0
      ? -1
      : Math.min(Math.max(previewRow, 0), selectedProfileRows.length - 1);
  const previewRowValues =
    previewRowIndex >= 0 ? selectedProfileRows[previewRowIndex] : null;

  const boardCellSize = Math.max(
    14,
    Math.min(60, Math.floor(700 / Math.max(form.gridRows, form.gridCols))),
  );
  const boardWidth = form.gridCols * boardCellSize;
  const boardHeight = form.gridRows * boardCellSize;

  const activeSurface =
    form.surfaces[form.activeSlot] ?? {
      type: "cells" as MapSurfaceType,
      version: GRASS_RENDER_VERSION,
    };
  const activeDivider = form.dividers[form.activeSlot] ?? emptyDivider();
  const activeSurfaceIsGrass = activeSurface.type === "grass";
  const grassSeedValue = parseGrassSeed(form.grassSeedText);

  const previewSlot: MapSlot = form.mode === "both" ? "Both" : previewRole;
  const previewCells = form.cells[previewSlot] ?? emptyCells(totalCells);
  const previewColors = form.colors[previewSlot] ?? emptyCells(totalCells);
  const previewSurface =
    form.surfaces[previewSlot] ?? {
      type: "cells" as MapSurfaceType,
      version: GRASS_RENDER_VERSION,
    };
  const previewDivider = form.dividers[previewSlot] ?? emptyDivider();
  const previewBoardVisuals = useMemo(
    () =>
      previewCells.map((assetId, index) => ({
        color: previewColors[index] ?? null,
        backgroundAssetId: assetId,
      })),
    [previewCells, previewColors],
  );
  const previewBoardState = useMemo(() => {
    if (!previewRowValues) return null;
    const owners = Array.from({ length: totalCells }, () => 0);
    const soldiers = Array.from({ length: totalCells }, () => 0);
    if (form.spawnA >= 0 && form.spawnA < totalCells) {
      owners[form.spawnA] = 1;
      soldiers[form.spawnA] = previewRowValues.soldiersA;
    }
    if (form.spawnB >= 0 && form.spawnB < totalCells) {
      owners[form.spawnB] = 2;
      soldiers[form.spawnB] = previewRowValues.soldiersB;
    }
    return {
      rows: form.gridRows,
      cols: form.gridCols,
      owners,
      soldiers,
    };
  }, [previewRowValues, totalCells, form.spawnA, form.spawnB, form.gridRows, form.gridCols]);
  const previewCellSize = Math.max(
    16,
    Math.min(40, Math.floor(220 / Math.max(form.gridRows, form.gridCols))),
  );
  const previewWidth = form.gridCols * previewCellSize;
  const previewHeight = form.gridRows * previewCellSize;

  const previewSegments = useMemo(() => {
    if (
      !ruleBound ||
      activeRule?.selectionMode !== "continuous" ||
      form.gridRows < 2 ||
      form.gridCols < 2
    ) {
      return [];
    }
    const centerRow = Math.floor(form.gridRows / 2);
    const centerCol = Math.floor(form.gridCols / 2);
    const horizontalStart = centerRow * form.gridCols;
    const horizontalEnd = horizontalStart + form.gridCols - 1;
    const verticalStart = centerCol;
    const verticalEnd = (form.gridRows - 1) * form.gridCols + centerCol;
    return [
      {
        label: "横线",
        start: horizontalStart,
        end: horizontalEnd,
        cells: expandSegmentCells(horizontalStart, horizontalEnd, form.gridCols),
      },
      {
        label: "竖线",
        start: verticalStart,
        end: verticalEnd,
        cells: expandSegmentCells(verticalStart, verticalEnd, form.gridCols),
      },
    ];
  }, [ruleBound, activeRule?.selectionMode, form.gridRows, form.gridCols]);

  const previewSegmentMembership = useMemo(() => {
    const map = new Map<number, { index: number; color: string }[]>();
    previewSegments.forEach((segment, segmentIndex) => {
      for (const cell of segment.cells) {
        const list = map.get(cell) ?? [];
        list.push({ index: segmentIndex, color: segmentColor(segmentIndex) });
        map.set(cell, list);
      }
    });
    return map;
  }, [previewSegments]);

  const previewWeightNumbers = previewWeights.map(parseNonNegativeInteger);
  const previewWeightMode =
    ruleBound && activeRule && activeRule.selectionMode === "continuous"
      ? activeRule.weightMode
      : null;
  const previewWeightSum = previewWeightNumbers.reduce<number>(
    (sum, value) => sum + (value ?? 0),
    0,
  );
  const previewWeightsValid =
    previewWeightMode === "equal"
      ? true
      : previewWeightNumbers.every((value) => value !== null) &&
        previewWeightSum > 0;
  const previewNormalizedWeights = previewSegments.map((_, index) => {
    if (previewWeightMode === "equal") {
      return 1 / Math.max(1, previewSegments.length);
    }
    if (!previewWeightsValid || previewWeightSum <= 0) return null;
    return (previewWeightNumbers[index] ?? 0) / previewWeightSum;
  });
  const timingCases = settlementTimingCases(
    form.presentation,
    activeRule?.logisticsMode ?? "off",
    ruleBound,
  );

  function patchForm(patch: Partial<MapGroupFormState>) {
    setForm((current) => ({ ...current, ...patch }));
  }

  function clearSelection() {
    setSelectedIndices(new Set());
    selectionAnchorRef.current = null;
  }

  function switchSlot(slot: MapSlot) {
    if (form.activeSlot === slot) return;
    patchForm({ activeSlot: slot });
    clearSelection();
  }

  function toggleCellSelection(index: number, event: MouseEvent<HTMLButtonElement>) {
    if (event.shiftKey) {
      setSelectedIndices((current) => {
        const anchor = selectionAnchorRef.current ?? index;
        const start = Math.min(anchor, index);
        const end = Math.max(anchor, index);
        const next = new Set(current);
        for (let cell = start; cell <= end; cell += 1) next.add(cell);
        return next;
      });
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      setSelectedIndices((current) => {
        const next = new Set(current);
        if (next.has(index)) next.delete(index);
        else next.add(index);
        return next;
      });
      selectionAnchorRef.current = index;
      return;
    }
    selectionAnchorRef.current = index;
    setSelectedIndices(new Set([index]));
  }

  function selectAllCells() {
    const next = new Set<number>();
    for (let index = 0; index < totalCells; index += 1) next.add(index);
    setSelectedIndices(next);
    selectionAnchorRef.current = totalCells > 0 ? totalCells - 1 : null;
  }

  function addFactorRow() {
    if (readOnly) return;
    setForm((current) => ({
      ...current,
      factors: [...current.factors, { key: "", value: "" }],
    }));
  }

  function updateFactorRow(index: number, field: "key" | "value", value: string) {
    if (readOnly) return;
    setForm((current) => ({
      ...current,
      factors: current.factors.map((row, rowIndex) =>
        rowIndex === index ? { ...row, [field]: value } : row,
      ),
    }));
  }

  function removeFactorRow(index: number) {
    if (readOnly) return;
    setForm((current) => ({
      ...current,
      factors: current.factors.filter((_, rowIndex) => rowIndex !== index),
    }));
  }

  function setSelectedLandmark(landmark: boolean) {
    if (readOnly || effectiveSelectedIndices.length === 0) return;
    const slot = form.activeSlot;
    const selected = new Set(effectiveSelectedIndices);
    setForm((current) => ({
      ...current,
      landmarks: {
        ...current.landmarks,
        [slot]: current.landmarks[slot].map((value, index) =>
          selected.has(index) ? landmark : value,
        ),
      },
    }));
    notify(
      landmark
        ? `已将 ${selected.size} 个格子标记为地标`
        : `已取消 ${selected.size} 个格子的地标标记`,
    );
  }

  function changeMode(mode: MapGroupMode) {
    if (readOnly) return;
    editSessionRef.current += 1;
    setForm((current) => ({
      ...current,
      mode,
      activeSlot:
        mode === "both"
          ? "Both"
          : current.activeSlot === "Both"
            ? "A"
            : current.activeSlot,
    }));
    clearSelection();
  }

  function changeDimension(field: "rows" | "cols", value: string) {
    if (readOnly) return;
    setForm((current) => {
      const rowsText = field === "rows" ? value : current.rowsText;
      const colsText = field === "cols" ? value : current.colsText;
      const rows = parseDimension(rowsText);
      const cols = parseDimension(colsText);
      const textPatch =
        field === "rows" ? { rowsText: value } : { colsText: value };
      if (rows === null || cols === null || rows * cols > 100) {
        return { ...current, ...textPatch };
      }
      if (rows === current.gridRows && cols === current.gridCols) {
        return { ...current, ...textPatch };
      }
      const total = rows * cols;
      const cells: SlotCells = {
        Both: resizeCells(
          current.cells.Both,
          current.gridRows,
          current.gridCols,
          rows,
          cols,
        ),
        A: resizeCells(current.cells.A, current.gridRows, current.gridCols, rows, cols),
        B: resizeCells(current.cells.B, current.gridRows, current.gridCols, rows, cols),
      };
      const colors: SlotColors = {
        Both: resizeCells(
          current.colors.Both,
          current.gridRows,
          current.gridCols,
          rows,
          cols,
        ),
        A: resizeCells(current.colors.A, current.gridRows, current.gridCols, rows, cols),
        B: resizeCells(current.colors.B, current.gridRows, current.gridCols, rows, cols),
      };
      const landmarks: SlotFlags = {
        Both: resizeFlags(
          current.landmarks.Both,
          current.gridRows,
          current.gridCols,
          rows,
          cols,
        ),
        A: resizeFlags(current.landmarks.A, current.gridRows, current.gridCols, rows, cols),
        B: resizeFlags(current.landmarks.B, current.gridRows, current.gridCols, rows, cols),
      };
      let spawnA = remapCellIndex(
        current.spawnA,
        current.gridRows,
        current.gridCols,
        rows,
        cols,
      );
      let spawnB = remapCellIndex(
        current.spawnB,
        current.gridRows,
        current.gridCols,
        rows,
        cols,
      );
      if (spawnA === null) spawnA = 0;
      if (spawnB === null) spawnB = total - 1;
      if (spawnA === spawnB) spawnB = spawnA === total - 1 ? 0 : total - 1;
      return {
        ...current,
        ...textPatch,
        gridRows: rows,
        gridCols: cols,
        cells,
        colors,
        landmarks,
        spawnA,
        spawnB,
      };
    });
    const rows = parseDimension(field === "rows" ? value : form.rowsText);
    const cols = parseDimension(field === "cols" ? value : form.colsText);
    if (
      rows !== null &&
      cols !== null &&
      rows * cols <= 100 &&
      (rows !== form.gridRows || cols !== form.gridCols)
    ) {
      editSessionRef.current += 1;
      setSelectedIndices((current) => {
        const next = new Set<number>();
        for (const index of current) {
          const remapped = remapCellIndex(
            index,
            form.gridRows,
            form.gridCols,
            rows,
            cols,
          );
          if (remapped !== null) next.add(remapped);
        }
        return next;
      });
      const anchor = selectionAnchorRef.current;
      selectionAnchorRef.current =
        anchor === null
          ? null
          : remapCellIndex(anchor, form.gridRows, form.gridCols, rows, cols);
    }
  }

  function changeProfile(profileVersionId: string) {
    if (readOnly) return;
    const entry = profileEntries.find(
      (candidate) => candidate.version.id === profileVersionId,
    );
    setForm((current) => ({
      ...current,
      troopProfileVersionId: profileVersionId,
      formalTrials: entry?.version.formalTrials ?? 0,
    }));
    setPreviewRow(entry && entry.version.rows.length > 1 ? 1 : 0);
  }

  function changeRule(ruleVersionId: string) {
    if (readOnly) return;
    const entry = ruleEntries.find(
      (candidate) => candidate.version.id === ruleVersionId,
    );
    setForm((current) => {
      const nextRule = entry ? ruleFromEntry(entry.version) : null;
      let presentation = current.presentation;
      if (nextRule) {
        presentation =
          current.ruleVersionId === ""
            ? defaultPresentationForRule(nextRule)
            : enforcePresentationForRule(current.presentation, nextRule);
      } else {
        presentation = legacyBoardPresentation();
      }
      return { ...current, ruleVersionId, presentation };
    });
    setValidationErrors([]);
  }

  function applyExperimentPreset(preset: ExperimentMapPreset) {
    if (readOnly || !isNew) return;
    const profileEntry = presetProfileEntry;
    const ruleEntry = presetRuleEntry;
    if (profileEntry === null || ruleEntry === null) {
      const messages = experimentPresetMissingMessages(profileEntry, ruleEntry);
      setValidationErrors(messages);
      notify(messages[0] ?? "缺少已发布的规则方案或兵力方案", "error");
      return;
    }
    const total = EXPERIMENT_ROWS * EXPERIMENT_COLS;
    const divider: DividerDraft =
      preset.river === "none"
        ? emptyDivider()
        : {
            type: "river",
            direction: preset.river,
            assetId: null,
            assetWidth: null,
            assetHeight: null,
          };
    const grassSurface: SurfaceDraft = {
      type: "grass",
      version: GRASS_RENDER_VERSION,
    };
    editSessionRef.current += 1;
    setForm({
      ...newFormState(
        profileEntry.version.id,
        profileEntry.version.formalTrials,
        ruleEntry.version.id,
        ruleFromEntry(ruleEntry.version),
      ),
      mode: "both",
      rowsText: String(EXPERIMENT_ROWS),
      colsText: String(EXPERIMENT_COLS),
      gridRows: EXPERIMENT_ROWS,
      gridCols: EXPERIMENT_COLS,
      description: "草地",
      factorLevel: preset.factorLevel,
      factors: [{ key: "river", value: preset.river }],
      cells: emptySlotCells(total),
      colors: emptySlotCells(total),
      landmarks: emptySlotFlags(total),
      surfaces: {
        Both: { ...grassSurface },
        A: { ...grassSurface },
        B: { ...grassSurface },
      },
      dividers: {
        Both: { ...divider },
        A: { ...divider },
        B: { ...divider },
      },
      grassSeedText: String(EXPERIMENT_GRASS_SEED),
      activeSlot: "Both",
      spawnA: EXPERIMENT_SPAWN_A,
      spawnB: EXPERIMENT_SPAWN_B,
      practiceTurnCap: String(EXPERIMENT_TURN_CAP),
      formalTurnCap: String(EXPERIMENT_TURN_CAP),
      presentation: {
        selection: "continuous",
        combat: "fire",
        loss: "grain",
        speed: "slow",
      },
    });
    setLegacyBase(false);
    clearSelection();
    setPreviewRow(profileEntry.version.rows.length > 1 ? 1 : 0);
    setPreviewRole("A");
    setPreviewWeights(["50", "50"]);
    setValidationErrors([]);
    setSaveError(null);
    setImageError(null);
    setDividerError(null);
  }

  function changeSurfaceType(surfaceType: MapSurfaceType) {
    if (readOnly) return;
    const slot = form.activeSlot;
    setForm((current) => ({
      ...current,
      surfaces: {
        ...current.surfaces,
        [slot]: {
          type: surfaceType,
          version: current.surfaces[slot]?.version ?? GRASS_RENDER_VERSION,
        },
      },
    }));
  }

  function changeGrassSeed(value: string) {
    if (readOnly) return;
    patchForm({ grassSeedText: value });
  }

  function changeDividerSelect(value: string) {
    if (readOnly) return;
    const slot = form.activeSlot;
    setForm((current) => {
      const currentDivider = current.dividers[slot] ?? emptyDivider();
      let nextDivider: DividerDraft;
      if (value === "horizontal" || value === "vertical") {
        nextDivider = {
          ...currentDivider,
          type: "river",
          direction: value,
        };
      } else if (value === "image") {
        nextDivider = { ...currentDivider, type: "image" };
      } else {
        nextDivider = { ...currentDivider, type: "none" };
      }
      return {
        ...current,
        dividers: { ...current.dividers, [slot]: nextDivider },
      };
    });
    setDividerError(null);
  }

  function clearDividerLayer() {
    if (readOnly) return;
    const slot = form.activeSlot;
    setForm((current) => ({
      ...current,
      dividers: {
        ...current.dividers,
        [slot]: {
          ...current.dividers[slot],
          type: "none",
          assetId: null,
          assetWidth: null,
          assetHeight: null,
        },
      },
    }));
    setDividerError(null);
  }

  function beginDividerUpload() {
    if (readOnly || dividerUploading) return;
    setDividerUploadTarget({
      slot: form.activeSlot,
      session: editSessionRef.current,
    });
    dividerFileInputRef.current?.click();
  }

  async function handleDividerFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const target = dividerUploadTarget;
    event.target.value = "";
    setDividerUploadTarget(null);
    if (!file || !target || readOnly) return;
    if (file.type !== "image/png") {
      setDividerError("地图分割图仅支持 PNG 图片");
      return;
    }
    const dimensions = await new Promise<{ width: number; height: number } | null>(
      (resolve) => {
        const url = URL.createObjectURL(file);
        const image = new Image();
        image.onload = () => {
          resolve({ width: image.naturalWidth, height: image.naturalHeight });
          URL.revokeObjectURL(url);
        };
        image.onerror = () => {
          URL.revokeObjectURL(url);
          resolve(null);
        };
        image.src = url;
      },
    );
    if (dimensions === null) {
      setDividerError("文件不是有效图片");
      return;
    }
    const rows = formRef.current.gridRows;
    const cols = formRef.current.gridCols;
    if (dimensions.width * rows !== dimensions.height * cols) {
      setDividerError(
        `地图分割图宽高比必须为 ${cols}:${rows}，当前为 ${dimensions.width}:${dimensions.height}`,
      );
      return;
    }
    setDividerUploading(true);
    setDividerError(null);
    try {
      const response = await adminApi.upload<MediaUploadResponse>(
        "/media",
        imageUploadForm(file, "map-divider"),
      );
      if (target.session !== editSessionRef.current) {
        notify("已切换版本，过期上传已丢弃", "error");
        return;
      }
      setForm((current) => ({
        ...current,
        dividers: {
          ...current.dividers,
          [target.slot]: {
            ...current.dividers[target.slot],
            type: "image",
            assetId: response.asset.id,
            assetWidth: dimensions.width,
            assetHeight: dimensions.height,
          },
        },
      }));
      notify("已上传分割图层");
    } catch (err) {
      setDividerError(errorMessage(err));
    } finally {
      setDividerUploading(false);
    }
  }

  function updatePresentation(patch: Partial<BoardPresentation>) {
    if (readOnly || !ruleBound) return;
    setForm((current) => {
      const rule = selectedRuleEntry
        ? ruleFromEntry(selectedRuleEntry.version)
        : null;
      if (rule === null) return current;
      const merged = enforcePresentationForRule(
        { ...current.presentation, ...patch },
        rule,
      );
      return { ...current, presentation: merged };
    });
  }

  function setSpawnAtSelected(kind: "A" | "B") {
    if (readOnly || singleSelectedIndex === null) {
      notify("请先选择一个格子", "error");
      return;
    }
    const index = singleSelectedIndex;
    const other = kind === "A" ? form.spawnB : form.spawnA;
    if (index === other) {
      notify("两个出生格不能重合", "error");
      return;
    }
    patchForm(kind === "A" ? { spawnA: index } : { spawnB: index });
    notify(`第 ${index} 格已设为出生格 ${kind}`);
  }

  function beginUpload() {
    if (readOnly || effectiveSelectedIndices.length === 0) {
      notify("请先选择至少一个格子", "error");
      return;
    }
    setUploadTarget({
      slot: form.activeSlot,
      indices: effectiveSelectedIndices,
      session: editSessionRef.current,
    });
    fileInputRef.current?.click();
  }

  function clearSelectedImages() {
    if (readOnly || effectiveSelectedIndices.length === 0) return;
    const slot = form.activeSlot;
    const selected = new Set(effectiveSelectedIndices);
    setForm((current) => ({
      ...current,
      cells: {
        ...current.cells,
        [slot]: current.cells[slot].map((cell, cellIndex) =>
          selected.has(cellIndex) ? null : cell,
        ),
      },
    }));
    notify(`已清除 ${selected.size} 个格子的图片`);
  }

  function restoreSelectedWhite() {
    if (readOnly || effectiveSelectedIndices.length === 0) return;
    const slot = form.activeSlot;
    const selected = new Set(effectiveSelectedIndices);
    setForm((current) => ({
      ...current,
      cells: {
        ...current.cells,
        [slot]: current.cells[slot].map((cell, cellIndex) =>
          selected.has(cellIndex) ? null : cell,
        ),
      },
      colors: {
        ...current.colors,
        [slot]: current.colors[slot].map((color, cellIndex) =>
          selected.has(cellIndex) ? null : color,
        ),
      },
    }));
    notify(`已将 ${selected.size} 个格子恢复为白色`);
  }

  function applyBackgroundColor() {
    if (readOnly || effectiveSelectedIndices.length === 0) return;
    const slot = form.activeSlot;
    const selected = new Set(effectiveSelectedIndices);
    const color = batchColor.toUpperCase();
    setForm((current) => ({
      ...current,
      colors: {
        ...current.colors,
        [slot]: current.colors[slot].map((value, cellIndex) =>
          selected.has(cellIndex) ? color : value,
        ),
      },
    }));
    notify(`已设置 ${selected.size} 个格子的背景颜色`);
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const target = uploadTarget;
    event.target.value = "";
    setUploadTarget(null);
    if (!file || !target || readOnly) return;
    if (file.type !== "image/png" && file.type !== "image/jpeg") {
      setImageError("地图单元格仅支持 PNG/JPG 图片");
      notify("地图单元格仅支持 PNG/JPG 图片", "error");
      return;
    }
    setUploading(true);
    setImageError(null);
    try {
      const response = await adminApi.upload<MediaUploadResponse>(
        "/media",
        imageUploadForm(file, "map-cell"),
      );
      const slotCells = formRef.current.cells[target.slot];
      const targets = target.indices.filter(
        (index) => index >= 0 && index < slotCells.length,
      );
      if (target.session !== editSessionRef.current || targets.length === 0) {
        notify("已切换版本，过期上传已丢弃", "error");
        return;
      }
      setForm((current) => {
        const currentCells = current.cells[target.slot];
        const selected = new Set(targets);
        return {
          ...current,
          cells: {
            ...current.cells,
            [target.slot]: currentCells.map((cell, cellIndex) =>
              selected.has(cellIndex) ? response.asset.id : cell,
            ),
          },
        };
      });
      notify(`已上传图片到 ${targets.length} 个格子`);
    } catch (err) {
      setImageError(errorMessage(err));
      notify(errorMessage(err), "error");
    } finally {
      setUploading(false);
    }
  }

  function buildPayload(requireRule = false): {
    payload: MapGroupDraftPayload | null;
    errors: string[];
  } {
    const errors: string[] = [];
    if (dimensionsError) errors.push(dimensionsError);
    if (descriptionError) errors.push(descriptionError);
    if (factorLevelError) errors.push(factorLevelError);
    const factors: Record<string, string> = {};
    if (form.factors.length > 50) {
      errors.push("分析因素不能超过 50 项");
    }
    form.factors.forEach((row, index) => {
      const key = row.key.trim();
      const value = row.value.trim();
      if (!key || !value) {
        errors.push(`分析因素第 ${index + 1} 行的名称和取值都不能为空`);
        return;
      }
      if (Object.prototype.hasOwnProperty.call(factors, key)) {
        errors.push(`分析因素名称重复：${key}`);
        return;
      }
      factors[key] = value;
    });
    const total =
      parsedRows !== null && parsedCols !== null ? parsedRows * parsedCols : null;
    if (
      total !== null &&
      total > 0 &&
      total !== form.gridRows * form.gridCols
    ) {
      errors.push("地图尺寸与当前格子数量不一致");
    }

    let boundRule: GameRuleProfile | null = null;
    if (ruleBound) {
      if (!selectedRuleEntry) {
        errors.push("所选游戏规则方案版本不存在");
      } else {
        if (
          selectedRuleEntry.version.status !== "published" &&
          selectedRuleEntry.version.id !== originalRuleVersionId
        ) {
          errors.push("所选的游戏规则方案版本不是已发布状态，请选择新的已发布版本");
        }
        boundRule = ruleFromEntry(selectedRuleEntry.version);
      }
    } else if (requireRule || (!legacyBase && selectedVersion === null)) {
      errors.push("请选择已发布的游戏规则方案版本");
    }

    let maxSelectionCells: number | null = null;
    if (!ruleBound) {
      const legacyLimitText = form.legacyLimitText.trim();
      if (legacyLimitText !== "") {
        const parsedLimit = parsePositiveInteger(legacyLimitText);
        if (parsedLimit === null) {
          errors.push("每回合可选集合区上限必须是正整数，留空表示不限");
        } else if (total !== null && parsedLimit > total) {
          errors.push(`每回合可选集合区上限不能超过地图总格数 ${total}`);
        } else {
          maxSelectionCells = parsedLimit;
        }
      }
    }

    for (const slot of mapSlots) {
      if ((form.cells[slot] ?? []).length !== form.gridRows * form.gridCols) {
        errors.push(`${MAP_SLOT_LABELS[slot]} 地图的格子数量必须为 ${form.gridRows * form.gridCols}`);
      }
      if ((form.colors[slot] ?? []).length !== form.gridRows * form.gridCols) {
        errors.push(`${MAP_SLOT_LABELS[slot]} 地图的格子颜色数量必须为 ${form.gridRows * form.gridCols}`);
      }
    }
    if (
      !Number.isInteger(form.spawnA) ||
      !Number.isInteger(form.spawnB) ||
      form.spawnA < 0 ||
      form.spawnB < 0 ||
      form.spawnA >= form.gridRows * form.gridCols ||
      form.spawnB >= form.gridRows * form.gridCols
    ) {
      errors.push("出生格必须在网格范围内");
    } else if (form.spawnA === form.spawnB) {
      errors.push("两个出生格不能重合");
    }
    if (!selectedProfileEntry) {
      errors.push("请选择已发布的兵力配置方案版本");
    } else if (selectedProfileEntry.version.status !== "published") {
      errors.push("所选的兵力配置方案版本不是已发布状态，请选择新的已发布版本");
    }
    if (selectedProfileEntry && form.formalTrials !== selectedProfileEntry.version.formalTrials) {
      errors.push(
        `地图组正式对局数与兵力配置不一致（方案为 ${selectedProfileEntry.version.formalTrials} 局）`,
      );
    }

    const grassSeed = parseGrassSeed(form.grassSeedText);
    for (const slot of mapSlots) {
      const surface = form.surfaces[slot];
      if (surface?.type === "grass" && grassSeed === null) {
        errors.push("草地种子必须是 0 到 2147483647 之间的整数");
      }
      const divider = form.dividers[slot] ?? emptyDivider();
      if (divider.type === "river") {
        if (divider.direction === "horizontal" && form.gridRows % 2 === 0) {
          errors.push("横向河流需要奇数行");
        }
        if (divider.direction === "vertical" && form.gridCols % 2 === 0) {
          errors.push("纵向河流需要奇数列");
        }
      }
      if (divider.type === "image") {
        if (!divider.assetId) {
          errors.push(`${MAP_SLOT_LABELS[slot]} 地图请上传分割图层`);
        } else if (
          divider.assetWidth !== null &&
          divider.assetHeight !== null &&
          divider.assetWidth * form.gridRows !==
            divider.assetHeight * form.gridCols
        ) {
          errors.push(
            `地图分割图宽高比必须为 ${form.gridCols}:${form.gridRows}，当前为 ${divider.assetWidth}:${divider.assetHeight}`,
          );
        }
      }
    }

    if (boundRule) {
      if (
        form.presentation.selection !==
        (boundRule.selectionMode === "continuous" ? "continuous" : "cells")
      ) {
        errors.push("选择效果类型与游戏规则不一致");
      }
      if (boundRule.logisticsMode === "dynamic6") {
        if (form.presentation.combat === "red_border") {
          errors.push("旧版红框动画只适用于关闭耗损的地图");
        }
        if (form.presentation.loss !== "grain") {
          errors.push("动态耗损必须使用内置耗损效果");
        }
      } else if (form.presentation.loss !== "none") {
        errors.push("关闭耗损时不能启用耗损效果");
      }
      if (
        form.presentation.combat !== "fire" &&
        form.presentation.combat !== "red_border"
      ) {
        errors.push("交战效果类型无效");
      }
    }

    const practiceTurnCap = parsePositiveInteger(form.practiceTurnCap);
    const practiceTurnSeconds = parsePositiveInteger(form.practiceTurnSeconds);
    const formalTurnCap = parsePositiveInteger(form.formalTurnCap);
    const formalTurnSeconds = parsePositiveInteger(form.formalTurnSeconds);
    const restSeconds = parsePositiveInteger(form.restSeconds);
    if (practiceTurnCap === null) errors.push("练习回合上限必须是正整数");
    if (practiceTurnSeconds === null) errors.push("练习回合倒计时必须是正整数");
    if (formalTurnCap === null) errors.push("正式回合上限必须是正整数");
    if (formalTurnSeconds === null) errors.push("正式回合倒计时必须是正整数");
    if (restSeconds === null) errors.push("局间休息必须是正整数");
    const basePayCents = parsePositiveCents(form.basePayYuan);
    const performanceRateCents = parsePositiveCents(form.performanceRateYuan);
    const performanceFloorCents = parseNonNegativeCents(form.performanceFloorYuan);
    const performanceCapCents = parsePositiveCents(form.performanceCapYuan);
    const showupPayCents = parsePositiveCents(form.showupPayYuan);
    const scalePayCents = parseNonNegativeCents(form.scalePayYuan);
    if (basePayCents === null) errors.push("基础被试费必须是大于 0 的金额");
    if (performanceRateCents === null) errors.push("绩效单价必须是大于 0 的金额");
    if (performanceFloorCents === null) errors.push("绩效保底必须是非负金额");
    if (performanceCapCents === null) errors.push("绩效上限必须是大于 0 的金额");
    if (showupPayCents === null) errors.push("到场费必须是大于 0 的金额");
    if (scalePayCents === null) errors.push("量表费必须是非负金额");
    if (
      performanceFloorCents !== null &&
      performanceCapCents !== null &&
      performanceFloorCents > performanceCapCents
    ) {
      errors.push("绩效保底不能高于绩效上限");
    }
    if (errors.length > 0) return { payload: null, errors };
    const payload: MapGroupDraftPayload = {
      mode: form.mode,
      rows: parsedRows as number,
      cols: parsedCols as number,
      spawns: { A: form.spawnA, B: form.spawnB },
      troopProfileVersionId: form.troopProfileVersionId,
      ...(ruleBound && boundRule
        ? {
            gameRuleProfileVersionId: form.ruleVersionId,
            presentation: toApiPresentation(
              form.presentation,
              boundRule.selectionMode,
            ),
          }
        : { maxSelectionCells }),
      practiceTrials: 1,
      formalTrials: form.formalTrials,
      practiceTurnCap: practiceTurnCap as number,
      practiceTurnSeconds: practiceTurnSeconds as number,
      formalTurnCap: formalTurnCap as number,
      formalTurnSeconds: formalTurnSeconds as number,
      restSeconds: restSeconds as number,
      randomizeFormal: form.randomizeFormal,
      pieceInk: form.pieceInk,
      factors,
      payment: {
        basePayCents: basePayCents as number,
        performanceRateCents: performanceRateCents as number,
        performanceFloorCents: performanceFloorCents as number,
        performanceCapCents: performanceCapCents as number,
        showupPayCents: showupPayCents as number,
        scalePayCents: scalePayCents as number,
      },
      maps: mapSlots.map((slot) => ({
        slot,
        description: description,
        factorLevel: factorLevel,
        cells: (form.cells[slot] ?? []).slice(0, totalFromInput ?? 0),
        colors: (form.colors[slot] ?? []).slice(0, totalFromInput ?? 0),
        landmarkCells: (form.landmarks[slot] ?? [])
          .slice(0, totalFromInput ?? 0)
          .flatMap((isLandmark, index) => (isLandmark ? [index] : [])),
        surface: toApiSurface(
          form.surfaces[slot] ?? {
            type: "cells",
            version: GRASS_RENDER_VERSION,
          },
          grassSeed,
        ),
        divider: toApiDivider(form.dividers[slot] ?? emptyDivider()),
      })),
    };
    return { payload, errors: [] };
  }

  async function persistDraft(
    showNotice: boolean,
    requireRule = false,
  ): Promise<string | null> {
    const result = buildPayload(requireRule);
    setValidationErrors(result.errors);
    if (!result.payload) {
      setSaveError(null);
      if (showNotice) notify("请先修正地图组配置错误", "error");
      return null;
    }
    setSaving(true);
    setSaveError(null);
    try {
      if (isNew || selection === null) {
        const response = await adminApi.post<MapGroupResponse>(
          "/map-groups",
          result.payload,
        );
        await reload(response.mapGroup.id);
        if (showNotice) {
          notify(`地图组草稿已创建，第 ${response.mapGroup.version} 版`);
        }
        return response.mapGroup.id;
      }
      const response = await adminApi.patch<MapGroupResponse>(
        `/map-groups/${selection}`,
        result.payload,
      );
      await reload(response.mapGroup.id);
      if (showNotice) notify("地图组草稿已保存");
      return response.mapGroup.id;
    } catch (err) {
      setSaveError(errorMessage(err));
      if (showNotice) notify(errorMessage(err), "error");
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function handleSave() {
    await persistDraft(true);
  }

  async function handlePublish() {
    const check = buildPayload(true);
    setValidationErrors(check.errors);
    if (!check.payload) {
      notify("请先修正地图组配置错误", "error");
      return;
    }
    const ok = await confirm({
      title: "发布地图组版本",
      message:
        "发布后同名已发布的旧版本会归档，已使用旧版本创建的房间不受影响。发布后本版本不可修改。",
      confirmLabel: "发布",
    });
    if (!ok) return;
    setPublishing(true);
    setSaveError(null);
    try {
      const id = await persistDraft(false, true);
      if (!id) return;
      await adminApi.post(`/map-groups/${id}/publish`);
      await reload(id);
      notify("地图组版本已发布");
    } catch (err) {
      setSaveError(errorMessage(err));
      notify(errorMessage(err), "error");
    } finally {
      setPublishing(false);
    }
  }

  function startNewGroup() {
    editSessionRef.current += 1;
    const entry = preferredProfileEntry(profiles);
    const ruleEntry = preferredRuleEntry(gameRuleProfiles);
    setSelection("new");
    setForm(
      newFormState(
        entry?.version.id ?? "",
        entry?.version.formalTrials ?? 0,
        ruleEntry?.version.id ?? "",
        ruleEntry ? ruleFromEntry(ruleEntry.version) : null,
      ),
    );
    setLegacyBase(false);
    clearSelection();
    setPreviewRow(entry && entry.version.rows.length > 1 ? 1 : 0);
    setPreviewRole("A");
    setPreviewWeights(["50", "50"]);
    setValidationErrors([]);
    setSaveError(null);
    setImageError(null);
    setDividerError(null);
  }

  function startNextVersion() {
    editSessionRef.current += 1;
    setLegacyBase(form.ruleVersionId === "");
    setSelection("new");
    clearSelection();
    setValidationErrors([]);
    setSaveError(null);
    setDividerError(null);
    notify("已基于当前版本载入新草稿，保存后生成下一版本");
  }

  async function handleDelete() {
    if (selectedVersion === null || deleting) return;
    const ok = await confirm({
      title: "删除草稿",
      message: `确认删除「${selectedVersion.name} · 第 ${selectedVersion.version} 版」？删除后无法恢复。`,
      confirmLabel: "删除草稿",
      danger: true,
    });
    if (!ok) return;
    setDeleting(true);
    setSaveError(null);
    try {
      await adminApi.delete(`/map-groups/${selectedVersion.id}`);
      const result = await reload();
      const preferred =
        result.mapGroups.find(
          (version) =>
            version.status === "published" &&
            version.name === selectedVersion.name,
        ) ??
        result.mapGroups.find((version) => version.status === "published") ??
        result.mapGroups[0] ??
        null;
      if (preferred) {
        applyVersion(preferred);
      } else {
        editSessionRef.current += 1;
        setSelection(null);
        clearSelection();
        const entry = preferredProfileEntry(result.profiles);
        const ruleEntry = preferredRuleEntry(result.ruleProfiles);
        setForm(
          newFormState(
            entry?.version.id ?? "",
            entry?.version.formalTrials ?? 0,
            ruleEntry?.version.id ?? "",
            ruleEntry ? ruleFromEntry(ruleEntry.version) : null,
          ),
        );
        setLegacyBase(false);
        setPreviewRow(entry && entry.version.rows.length > 1 ? 1 : 0);
        setValidationErrors([]);
        setSaveError(null);
        setImageError(null);
        setDividerError(null);
      }
      notify("草稿已删除");
    } catch (err) {
      setSaveError(errorMessage(err));
      notify(errorMessage(err), "error");
    } finally {
      setDeleting(false);
    }
  }

  const versionGroups = useMemo(() => {
    const groups = new Map<string, MapGroupVersion[]>();
    const ordered = [...versions].sort(
      (left, right) =>
        new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime(),
    );
    for (const version of ordered) {
      const list = groups.get(version.name) ?? [];
      list.push(version);
      groups.set(version.name, list);
    }
    for (const list of groups.values()) {
      list.sort((left, right) => right.version - left.version);
    }
    return Array.from(groups.entries()).map(([name, items]) => ({ name, versions: items }));
  }, [versions]);

  const editorTitle = isNew
    ? "新建地图组"
    : selectedVersion
      ? `${selectedVersion.name} · 第 ${selectedVersion.version} 版`
      : "地图组";

  const basePayCents = parsePositiveCents(form.basePayYuan);
  const performanceFloorCents = parseNonNegativeCents(form.performanceFloorYuan);
  const performanceCapCents = parseNonNegativeCents(form.performanceCapYuan);
  const scalePayCents = parseNonNegativeCents(form.scalePayYuan);
  const payRangeText =
    basePayCents !== null &&
    performanceFloorCents !== null &&
    performanceCapCents !== null &&
    scalePayCents !== null
      ? `报酬 ${yuanFromCents(basePayCents + performanceFloorCents + scalePayCents)}–${yuanFromCents(
          basePayCents + performanceCapCents + scalePayCents,
        )} 元`
      : "报酬待定";

  return (
    <div>
      <PageHeader
        title="地图组"
        meta={
          !loading && versions.length > 0 ? (
            <span>
              {versionGroups.length} 个地图组 · {versions.length} 个版本
            </span>
          ) : undefined
        }
        actions={
          <button
            type="button"
            className="admin-btn admin-btn-primary"
            onClick={startNewGroup}
            disabled={loading}
            data-testid="map-group-create"
          >
            <Plus size={16} />
            新建地图组
          </button>
        }
      />

      {error ? (
        <ErrorNotice
          message={error}
          onRetry={() => setReloadNonce((value) => value + 1)}
        />
      ) : null}

      {loading ? (
        <LoadingBlock rows={7} label="正在加载地图组" />
      ) : versions.length === 0 && selection !== "new" ? (
        <EmptyState
          icon={MapIcon}
          title="暂无地图组版本"
          description="新建并发布地图组后，才能为它创建指导语和 Room。"
          action={
            <button type="button" className="admin-btn admin-btn-primary" onClick={startNewGroup}>
              新建地图组
            </button>
          }
        />
      ) : (
        <div className="admin-layout-columns admin-map-layout">
          <aside className="admin-card admin-sticky-side admin-version-side admin-map-side">
            <h2 className="admin-sr-only">版本列表</h2>
            <div className="admin-version-list">
              {versionGroups.map((group) => (
                <div key={group.name} className="admin-profile-group">
                  <div className="admin-profile-group-head" title={group.name}>
                    <span className="admin-map-group-name">{group.name}</span>
                    <span className="admin-map-version-count">
                      {group.versions.length} 个版本
                    </span>
                  </div>
                  {group.versions.map((version) => (
                    <button
                      type="button"
                      key={version.id}
                      className={`admin-version-item${
                        selection === version.id ? " active" : ""
                      }`}
                      onClick={() => applyVersion(version)}
                      aria-current={selection === version.id ? "true" : undefined}
                      data-testid={`map-group-version-${version.id}`}
                    >
                      <div className="admin-version-item-head">
                        <span>第 {version.version} 版</span>
                        <VersionStatusChip status={version.status} />
                      </div>
                      <div className="admin-version-item-meta">
                        {MAP_GROUP_MODE_LABELS[version.mode]} · {version.rows}×{version.cols} · 正式{" "}
                        {version.formalTrials} 局
                      </div>
                      <div
                        className="admin-version-item-meta"
                        title={`${version.profile.name} v${version.profile.version} · 发布：${formatDateTime(version.publishedAt)}`}
                      >
                        {version.profile.name} v{version.profile.version} ·{" "}
                        {formatDateTime(version.publishedAt)}
                      </div>
                    </button>
                  ))}
                </div>
              ))}
              {isNew ? (
                <div className="admin-version-item active admin-version-item--static">
                  <div className="admin-version-item-head">
                    <span>新草稿</span>
                    <StatusChip>未保存</StatusChip>
                  </div>
                  <div className="admin-version-item-meta">保存后生成版本号</div>
                </div>
              ) : null}
            </div>
          </aside>

          <section className="admin-card admin-map-editor">
            <CardHeader
              icon={MapIcon}
              title={editorTitle}
              meta={
                <>
                  {selectedVersion ? (
                    <VersionStatusChip status={selectedVersion.status} />
                  ) : (
                    <StatusChip>未保存</StatusChip>
                  )}
                  <StatusChip tone="info">{MAP_GROUP_MODE_LABELS[form.mode]}</StatusChip>
                </>
              }
              actions={
                readOnly ? (
                  <button
                    type="button"
                    className="admin-btn admin-btn-secondary"
                    onClick={startNextVersion}
                    data-testid="map-group-new-version"
                  >
                    <Plus size={15} />
                    基于此版本新建草稿
                  </button>
                ) : (
                  <>
                    {selectedVersion !== null ? (
                      // ui-craft-detect-ignore-next-line handleDelete 内调用 confirm() 二次确认
                      <button
                        type="button"
                        className="admin-btn admin-btn-danger"
                        onClick={() => void handleDelete()}
                        disabled={deleting || saving || publishing}
                        data-testid="map-group-delete"
                      >
                        <Trash2 size={15} />
                        {deleting ? "删除中" : "删除草稿"}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary"
                      onClick={() => void handleSave()}
                      disabled={saving || publishing}
                      data-testid="map-group-save"
                    >
                      <Save size={15} />
                      {saving ? "保存中" : "保存草稿"}
                    </button>
                    <button
                      type="button"
                      className="admin-btn admin-btn-primary"
                      onClick={() => void handlePublish()}
                      disabled={saving || publishing}
                      data-testid="map-group-publish"
                    >
                      <CheckCircle2 size={15} />
                      {publishing ? "发布中" : "发布"}
                    </button>
                  </>
                )
              }
            />

            {validationErrors.length > 0 ? (
              <InlineNotice tone="error">
                <ul className="admin-validation-list">
                  {validationErrors.map((message, index) => (
                    <li key={`${message}-${index}`}>{message}</li>
                  ))}
                </ul>
              </InlineNotice>
            ) : null}
            {saveError ? <InlineNotice tone="error">{saveError}</InlineNotice> : null}
            {readOnly ? (
              <div className="admin-readonly-banner">
                <Lock size={14} />
                已发布版本只读。基于此版本新建草稿后可继续修改。
              </div>
            ) : null}
            {profileOptions.length === 0 ? (
              <InlineNotice tone="warning">
                还没有已发布的兵力配置方案。请先在“兵力方案”页创建并发布方案，再保存地图组。
              </InlineNotice>
            ) : null}

            {!ruleEntries.some((entry) => entry.version.status === "published") && !ruleBound ? (
              <InlineNotice tone="warning">
                还没有已发布的游戏规则方案。请先在“游戏规则”页创建并发布方案，再保存地图组。
              </InlineNotice>
            ) : null}

            {isNew ? (
              <div
                className="admin-form-section"
                data-testid="map-group-experiment-presets"
              >
                <SectionHeader
                  title="本次实验预设"
                  meta={<span>点击只填入表单，保存草稿后生效</span>}
                  actions={
                    <div
                      className="admin-btn-row"
                      role="group"
                      aria-label="本次实验地图预设"
                    >
                      {EXPERIMENT_MAP_PRESETS.map((preset) => (
                        <button
                          key={preset.river}
                          type="button"
                          className="admin-btn admin-btn-secondary admin-btn-sm"
                          onClick={() => applyExperimentPreset(preset)}
                          disabled={readOnly}
                          data-testid={`map-group-preset-${preset.river}`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  }
                />
                {presetMissingMessages.length > 0 ? (
                  <InlineNotice tone="warning">
                    <ul className="admin-validation-list">
                      {presetMissingMessages.map((message) => (
                        <li key={message}>{message}</li>
                      ))}
                    </ul>
                  </InlineNotice>
                ) : null}
              </div>
            ) : null}

            <div className="admin-form-section">
              <SectionHeader index="01" title="规则与兵力" />
              <div className="admin-form-grid">
                <Field
                  className="admin-col-6"
                  label="游戏规则方案"
                  htmlFor="map-group-game-rule"
                  error={
                    !ruleBound && !legacyBase
                      ? "请选择已发布的游戏规则方案版本"
                      : null
                  }
                >
                  <select
                    id="map-group-game-rule"
                    className="admin-select"
                    value={form.ruleVersionId}
                    onChange={(event) => changeRule(event.target.value)}
                    disabled={readOnly}
                    data-testid="map-group-game-rule"
                  >
                    {!ruleBound ? (
                      <option value="">请选择已发布的游戏规则方案</option>
                    ) : null}
                    {ruleOptions.map((entry) => (
                      <option key={entry.version.id} value={entry.version.id}>
                        {entry.profile.name} · 第 {entry.version.version} 版 ·{" "}
                        {SELECTION_MODE_LABELS[entry.version.selectionMode]} ·{" "}
                        {selectionLimitLabel(
                          entry.version.selectionMode,
                          entry.version.selectionLimit,
                        )}
                        {entry.version.status === "published" ? "" : "（已归档）"}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field
                  className="admin-col-6"
                  label="兵力配置方案"
                  htmlFor="map-group-profile"
                >
                  <select
                    id="map-group-profile"
                    className="admin-select"
                    value={form.troopProfileVersionId}
                    onChange={(event) => changeProfile(event.target.value)}
                    disabled={readOnly}
                    data-testid="map-group-profile"
                  >
                    {form.troopProfileVersionId === "" ? (
                      <option value="">请选择已发布的兵力配置方案</option>
                    ) : null}
                    {profileOptions.map((entry) => (
                      <option key={entry.version.id} value={entry.version.id}>
                        {entry.profile.builtIn ? "内置 · " : ""}
                        {entry.profile.name} · 第 {entry.version.version} 版
                        {entry.version.status === "published" ? "" : "（已归档）"}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field className="admin-col-6" label="规则摘要">
                  <div className="admin-readonly-value" data-testid="map-group-rule-summary">
                    {ruleBound && activeRule
                      ? `${SELECTION_MODE_LABELS[activeRule.selectionMode]} · ${selectionLimitLabel(
                          activeRule.selectionMode,
                          activeRule.selectionLimit,
                        )}${
                          activeRule.selectionMode === "continuous"
                            ? ` · ${WEIGHT_MODE_LABELS[activeRule.weightMode ?? "player"]}`
                            : ""
                        } · ${LOGISTICS_MODE_LABELS[activeRule.logisticsMode]}`
                      : `旧版逐格选择 · ${selectionLimitLabel(
                          "discrete",
                          parsePositiveInteger(form.legacyLimitText),
                        )} · 无权重 · ${LOGISTICS_MODE_LABELS.off}`}
                  </div>
                </Field>
                <Field
                  className="admin-col-6"
                  label="对局结构"
                  error={
                    formalTrialsMismatch
                      ? `地图组正式对局数与兵力配置不一致（方案为 ${profileFormalTrials} 局）`
                      : null
                  }
                >
                  <div className="admin-profile-summary">
                    <span className="admin-chip">练习 1 局</span>
                    <span className="admin-chip">正式 {form.formalTrials} 局</span>
                    <span className="admin-chip">方案 {selectedProfileRows.length} 行</span>
                  </div>
                </Field>
              </div>
              <div className="admin-profile-summary" data-testid="map-group-rule-details">
                {ruleBound && activeRule ? (
                  <>
                    <span className="admin-chip">
                      选择单位{" "}
                      {activeRule.selectionMode === "continuous"
                        ? "集合区线段"
                        : "格子"}
                    </span>
                    <span className="admin-chip">
                      {selectionLimitLabel(
                        activeRule.selectionMode,
                        activeRule.selectionLimit,
                      )}
                    </span>
                    <span className="admin-chip">
                      权重方式{" "}
                      {activeRule.selectionMode === "continuous"
                        ? WEIGHT_MODE_LABELS[activeRule.weightMode ?? "player"]
                        : "无"}
                    </span>
                    <span className="admin-chip">
                      {LOGISTICS_MODE_LABELS[activeRule.logisticsMode]}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="admin-chip">旧版逐格选择</span>
                    <span className="admin-chip">
                      {selectionLimitLabel(
                        "discrete",
                        parsePositiveInteger(form.legacyLimitText),
                      )}
                    </span>
                    <span className="admin-chip">无权重</span>
                    <span className="admin-chip">关闭战后耗损</span>
                  </>
                )}
              </div>
              {selectedProfileRows.length > 0 ? (
                <div
                  className="admin-profile-summary admin-map-troop-summary"
                  data-testid="map-group-troop-summary"
                >
                  {selectedProfileRows.map((row, index) => (
                    <span className="admin-chip" key={index}>
                      {index === 0 ? "练习" : `正式 ${index}`} A+{row.soldiersA} · B+
                      {row.soldiersB}
                    </span>
                  ))}
                </div>
              ) : null}
              {!ruleBound ? (
                <>
                  <InlineNotice tone="warning">
                    {legacyBase
                      ? "当前版本使用旧版逐格参数，上限只表示格子数。发布前必须选择游戏规则方案版本。"
                      : "请选择已发布的游戏规则方案版本。"}
                  </InlineNotice>
                  <div className="admin-form-grid">
                    <Field
                      className="admin-col-6"
                      label="旧版逐格上限（格）"
                      htmlFor="map-group-max-selection-cells"
                      hint="留空不限。旧字段仅表示离散格数，发布前须选择游戏规则方案。"
                    >
                      <input
                        id="map-group-max-selection-cells"
                        className="admin-input"
                        type="number"
                        min="1"
                        step="1"
                        placeholder="不限"
                        value={form.legacyLimitText}
                        onChange={(event) =>
                          patchForm({ legacyLimitText: event.target.value })
                        }
                        disabled={readOnly}
                        data-testid="map-group-max-selection-cells"
                      />
                    </Field>
                  </div>
                </>
              ) : null}
            </div>

            <div className="admin-form-section">
              <SectionHeader index="02" title="棋盘与地图" />
              <div className="admin-form-grid">
                <Field
                  className="admin-col-4"
                  label="内容描述"
                  htmlFor="map-group-description"
                  error={descriptionError}
                >
                  <input
                    id="map-group-description"
                    className="admin-input"
                    value={form.description}
                    onChange={(event) => patchForm({ description: event.target.value })}
                    disabled={readOnly}
                    placeholder="例如：中心争夺"
                    data-testid="map-group-description"
                  />
                </Field>
                <Field
                  className="admin-col-4"
                  label="因素水平"
                  htmlFor="map-group-factor-level"
                  error={factorLevelError}
                >
                  <input
                    id="map-group-factor-level"
                    className="admin-input"
                    value={form.factorLevel}
                    onChange={(event) => patchForm({ factorLevel: event.target.value })}
                    disabled={readOnly}
                    placeholder="例如：高收益"
                    data-testid="map-group-factor-level"
                  />
                </Field>
                <Field className="admin-col-4" label="地图模式" htmlFor="map-group-mode">
                  <select
                    id="map-group-mode"
                    className="admin-select"
                    value={form.mode}
                    onChange={(event) =>
                      changeMode(event.target.value === "ab" ? "ab" : "both")
                    }
                    disabled={readOnly}
                    data-testid="map-group-mode"
                  >
                    <option value="both">Both · 双方同图</option>
                    <option value="ab">A/B · 双方各看一张</option>
                  </select>
                </Field>
                <Field
                  className="admin-col-3"
                  label="行数"
                  htmlFor="map-group-rows"
                  error={parsedRows === null ? "请输入大于等于 2 的整数" : null}
                >
                  <input
                    id="map-group-rows"
                    className="admin-input"
                    type="number"
                    min="2"
                    step="1"
                    value={form.rowsText}
                    onChange={(event) => changeDimension("rows", event.target.value)}
                    disabled={readOnly}
                    data-testid="map-group-rows"
                  />
                </Field>
                <Field
                  className="admin-col-3"
                  label="列数"
                  htmlFor="map-group-cols"
                  error={
                    parsedCols === null
                      ? "请输入大于等于 2 的整数"
                      : totalFromInput !== null && totalFromInput > 100
                        ? "总格数不能超过 100"
                        : null
                  }
                >
                  <input
                    id="map-group-cols"
                    className="admin-input"
                    type="number"
                    min="2"
                    step="1"
                    value={form.colsText}
                    onChange={(event) => changeDimension("cols", event.target.value)}
                    disabled={readOnly}
                    data-testid="map-group-cols"
                  />
                </Field>
                <Field className="admin-col-3" label="棋子颜色" htmlFor="map-group-piece-ink">
                  <select
                    id="map-group-piece-ink"
                    className="admin-select"
                    value={form.pieceInk}
                    onChange={(event) =>
                      patchForm({ pieceInk: event.target.value as PieceInkMode })
                    }
                    disabled={readOnly}
                    data-testid="map-group-piece-ink"
                  >
                    <option value="white">白色</option>
                    <option value="dark">深色</option>
                    <option value="auto">自适应背景</option>
                  </select>
                </Field>
              </div>
              <div
                className={`admin-name-preview admin-map-name-preview${
                  nameInvalid ? " is-invalid" : ""
                }`}
                aria-live="polite"
              >
                <div className="admin-map-name-head">
                  <span className="admin-map-name-label">地图名称</span>
                  <div className="admin-name-preview-list">
                    {mapSlots.map((slot) => (
                      <code key={slot}>{`${namePrefix}-${slot}`}</code>
                    ))}
                  </div>
                  <div className="admin-map-name-meta">
                    <span className="admin-map-name-meta-item">
                      <span>指导语前缀</span>
                      <strong className="admin-mono">{namePrefix}</strong>
                    </span>
                    <span className="admin-map-name-meta-item">
                      <span>网格</span>
                      <strong>
                        {parsedRows !== null && parsedCols !== null
                          ? `${parsedRows} × ${parsedCols}`
                          : "待填写"}
                      </strong>
                    </span>
                    <span className="admin-map-name-meta-item">
                      <span>总格数</span>
                      <strong>{totalFromInput !== null ? totalFromInput : "—"}</strong>
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="admin-form-section">
              <SectionHeader
                title="分析因素"
                meta={
                  <span>
                    {form.factors.length === 0 ? "可选 · 暂无因素" : "可选 · 仅写入导出数据"}
                  </span>
                }
                actions={
                  <button
                    type="button"
                    className="admin-btn admin-btn-secondary admin-btn-sm"
                    onClick={addFactorRow}
                    disabled={readOnly || form.factors.length >= 50}
                    data-testid="map-group-add-factor"
                  >
                    <Plus size={14} />
                    添加因素
                  </button>
                }
              />
              {form.factors.length > 0 ? (
                <>
                  <div className="admin-factor-list">
                    {form.factors.map((row, index) => (
                      <div className="admin-form-row" key={index}>
                        <Field label="因素名称" htmlFor={`map-group-factor-key-${index}`}>
                          <input
                            id={`map-group-factor-key-${index}`}
                            className="admin-input"
                            value={row.key}
                            onChange={(event) =>
                              updateFactorRow(index, "key", event.target.value)
                            }
                            disabled={readOnly}
                            placeholder="例如：landmark"
                            data-testid={`map-group-factor-key-${index}`}
                          />
                        </Field>
                        <Field label="因素取值" htmlFor={`map-group-factor-value-${index}`}>
                          <input
                            id={`map-group-factor-value-${index}`}
                            className="admin-input"
                            value={row.value}
                            onChange={(event) =>
                              updateFactorRow(index, "value", event.target.value)
                            }
                            disabled={readOnly}
                            placeholder="例如：horizontal"
                            data-testid={`map-group-factor-value-${index}`}
                          />
                        </Field>
                        {/* ui-craft-detect-ignore-next-line 仅修改未保存的草稿行 */}
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary admin-btn-sm admin-factor-remove"
                          onClick={() => removeFactorRow(index)}
                          disabled={readOnly}
                          aria-label={`删除分析因素 ${index + 1}`}
                          data-testid={`map-group-factor-remove-${index}`}
                        >
                          <X size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                  <p className="admin-hint">名称和取值不能为空，名称不能重复。</p>
                </>
              ) : null}
            </div>

            <div className="admin-form-section admin-map-map-section">
              <SectionHeader
                title="地图与图层"
                actions={
                  <div className="admin-kind-changer">
                    {mapSlots.map((slot) => (
                      <button
                        type="button"
                        key={slot}
                        className={`admin-btn admin-btn-secondary admin-btn-sm admin-kind-button${
                          form.activeSlot === slot ? " active" : ""
                        }`}
                        onClick={() => switchSlot(slot)}
                        data-testid={`map-group-slot-${slot}`}
                      >
                        {MAP_SLOT_LABELS[slot]} 地图
                      </button>
                    ))}
                  </div>
                }
              />
              <div className="admin-map-layer-config">
                <div className="admin-form-grid">
                  <Field
                    className="admin-col-4"
                    label="地表类型"
                    htmlFor="map-group-surface-type"
                  >
                    <select
                      id="map-group-surface-type"
                      className="admin-select"
                      value={activeSurface.type}
                      onChange={(event) =>
                        changeSurfaceType(
                          event.target.value === "grass" ? "grass" : "cells",
                        )
                      }
                      disabled={readOnly}
                      data-testid="map-group-surface-type"
                    >
                      <option value="cells">逐格素材</option>
                      <option value="grass">草地</option>
                    </select>
                  </Field>
                  {activeSurfaceIsGrass ? (
                    <Field
                      className="admin-col-4"
                      label="地表种子"
                      htmlFor="map-group-grass-seed"
                      error={
                        grassSeedValue === null
                          ? "草地种子必须是 0 到 2147483647 之间的整数"
                          : null
                      }
                      hint="同组草地共用同一地表种子。"
                    >
                      <input
                        id="map-group-grass-seed"
                        className="admin-input"
                        type="number"
                        min="0"
                        max="2147483647"
                        step="1"
                        value={form.grassSeedText}
                        onChange={(event) => changeGrassSeed(event.target.value)}
                        disabled={readOnly}
                        data-testid="map-group-grass-seed"
                      />
                    </Field>
                  ) : null}
                  <Field
                    className="admin-col-4"
                    label="分割图层"
                    htmlFor="map-group-divider-type"
                    error={
                      activeDivider.type === "river" &&
                      activeDivider.direction === "horizontal" &&
                      form.gridRows % 2 === 0
                        ? "横向河流需要奇数行"
                        : activeDivider.type === "river" &&
                            activeDivider.direction === "vertical" &&
                            form.gridCols % 2 === 0
                          ? "纵向河流需要奇数列"
                          : null
                    }
                  >
                    <select
                      id="map-group-divider-type"
                      className="admin-select"
                      value={dividerSelectValue(activeDivider)}
                      onChange={(event) => changeDividerSelect(event.target.value)}
                      disabled={readOnly}
                      data-testid="map-group-divider-type"
                    >
                      <option value="none">无分割</option>
                      <option
                        value="horizontal"
                        disabled={form.gridRows % 2 === 0}
                      >
                        横向河流（居中行）
                      </option>
                      <option
                        value="vertical"
                        disabled={form.gridCols % 2 === 0}
                      >
                        纵向河流（居中列）
                      </option>
                      <option value="image">上传图层</option>
                    </select>
                  </Field>
                  {activeDivider.type === "image" ? (
                    <Field
                      className="admin-col-4"
                      label="分割图层 PNG"
                      hint={`目标比例 ${form.gridCols}:${form.gridRows}${
                        activeDivider.assetWidth !== null &&
                        activeDivider.assetHeight !== null
                          ? ` · 当前 ${activeDivider.assetWidth}×${activeDivider.assetHeight}`
                          : ""
                      }`}
                    >
                      <input
                        ref={dividerFileInputRef}
                        type="file"
                        accept="image/png"
                        hidden
                        onChange={(event) => void handleDividerFileChange(event)}
                        data-testid="map-group-divider-upload-input"
                      />
                      <div className="admin-map-divider-actions">
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary admin-btn-sm"
                          onClick={beginDividerUpload}
                          disabled={readOnly || dividerUploading}
                          data-testid="map-group-divider-upload"
                        >
                          <Upload size={14} />
                          {dividerUploading ? "上传中" : "上传透明 PNG"}
                        </button>
                        {activeDivider.assetId ? (
                          <button
                            type="button"
                            className="admin-btn admin-btn-secondary admin-btn-sm"
                            onClick={clearDividerLayer}
                            disabled={readOnly}
                            data-testid="map-group-divider-clear"
                          >
                            移除图层
                          </button>
                        ) : null}
                      </div>
                    </Field>
                  ) : null}
                </div>
                {activeDivider.type === "river" ? (
                  <p className="admin-hint">
                    河流位于中间一行或一列，只改变视觉分割，不参与移动、选择、交战或耗损。
                  </p>
                ) : null}
                {activeSurfaceIsGrass ? (
                  <p className="admin-hint">
                    草地模式隐藏逐格素材；切回逐格素材可继续编辑单元格图片与背景颜色。
                  </p>
                ) : null}
                {dividerError ? (
                  <InlineNotice tone="error">{dividerError}</InlineNotice>
                ) : null}
              </div>
              <div className="admin-map-selection-strip">
                <div className="admin-map-selection-main">
                  {effectiveSelectedIndices.length === 0 ? (
                    <span className="admin-map-selection-state">
                      未选择格子 · Ctrl/Command 或 Shift 多选
                    </span>
                  ) : effectiveSelectedIndices.length === 1 && singleSelectedIndex !== null ? (
                    <>
                      <span className="admin-chip">选中格 {singleSelectedIndex}</span>
                      <span className="admin-map-position">
                        {cellPosition(singleSelectedIndex, form.gridCols)}
                      </span>
                      <span className="admin-map-selection-state">
                        {activeCells[singleSelectedIndex] && activeColors[singleSelectedIndex]
                          ? "已上传图片并设置背景颜色"
                          : activeCells[singleSelectedIndex]
                            ? "已上传图片"
                            : activeColors[singleSelectedIndex]
                              ? `背景颜色 ${activeColors[singleSelectedIndex]}`
                              : "未上传图片（白色）"}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="admin-chip">
                        已选 {effectiveSelectedIndices.length} 格
                      </span>
                      <span className="admin-map-selection-state">
                        批量操作作用于当前地图的选中格
                      </span>
                    </>
                  )}
                </div>
                <div className="admin-map-selection-actions">
                  <button
                    type="button"
                    className="admin-btn admin-btn-secondary admin-btn-sm"
                    onClick={selectAllCells}
                    data-testid="map-group-select-all"
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    className="admin-btn admin-btn-secondary admin-btn-sm"
                    onClick={clearSelection}
                    disabled={effectiveSelectedIndices.length === 0}
                    data-testid="map-group-clear-selection"
                  >
                    清空选择
                  </button>
                </div>
              </div>
              {!readOnly ? (
                <div className="admin-map-toolbar">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg"
                    hidden
                    onChange={(event) => void handleFileChange(event)}
                    data-testid="map-group-upload-input"
                  />
                  <div className="admin-map-tool-group">
                    <span className="admin-map-tool-label">图片</span>
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary admin-btn-sm"
                      onClick={beginUpload}
                      disabled={
                        effectiveSelectedIndices.length === 0 ||
                        uploading ||
                        activeSurfaceIsGrass
                      }
                      data-testid="map-group-upload-cell"
                    >
                      <Upload size={14} />
                      {uploading ? "上传中" : "上传图片"}
                    </button>
                  </div>
                  <div className="admin-map-tool-group">
                    <span className="admin-map-tool-label">背景</span>
                    <label className="admin-map-color-control">
                      <input
                        type="color"
                        className="admin-color-input"
                        value={batchColor}
                        onChange={(event) => setBatchColor(event.target.value)}
                        disabled={readOnly || activeSurfaceIsGrass}
                        aria-label="选择背景颜色"
                        data-testid="map-group-color-input"
                      />
                      <span className="admin-map-color-value">
                        {batchColor.toUpperCase()}
                      </span>
                    </label>
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary admin-btn-sm"
                      onClick={applyBackgroundColor}
                      disabled={
                        effectiveSelectedIndices.length === 0 || activeSurfaceIsGrass
                      }
                      data-testid="map-group-apply-color"
                    >
                      设置背景颜色
                    </button>
                  </div>
                  <div className="admin-map-tool-group">
                    <span className="admin-map-tool-label">清除</span>
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary admin-btn-sm"
                      onClick={clearSelectedImages}
                      disabled={
                        effectiveSelectedIndices.length === 0 || activeSurfaceIsGrass
                      }
                      data-testid="map-group-clear-cell"
                    >
                      <X size={14} />
                      清除图片
                    </button>
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary admin-btn-sm"
                      onClick={restoreSelectedWhite}
                      disabled={
                        effectiveSelectedIndices.length === 0 || activeSurfaceIsGrass
                      }
                      data-testid="map-group-restore-white"
                    >
                      恢复白色
                    </button>
                  </div>
                  <div className="admin-map-tool-group">
                    <span className="admin-map-tool-label">出生格</span>
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary admin-btn-sm"
                      onClick={() => setSpawnAtSelected("A")}
                      disabled={singleSelectedIndex === null}
                      data-testid="map-group-spawn-a"
                    >
                      设为出生格 A
                    </button>
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary admin-btn-sm"
                      onClick={() => setSpawnAtSelected("B")}
                      disabled={singleSelectedIndex === null}
                      data-testid="map-group-spawn-b"
                    >
                      设为出生格 B
                    </button>
                  </div>
                  <div className="admin-map-tool-group">
                    <span className="admin-map-tool-label">地标</span>
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary admin-btn-sm"
                      onClick={() => setSelectedLandmark(true)}
                      disabled={effectiveSelectedIndices.length === 0}
                      data-testid="map-group-mark-landmark"
                    >
                      标记地标
                    </button>
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary admin-btn-sm"
                      onClick={() => setSelectedLandmark(false)}
                      disabled={effectiveSelectedIndices.length === 0}
                      data-testid="map-group-unmark-landmark"
                    >
                      取消地标
                    </button>
                  </div>
                </div>
              ) : null}
              {imageError ? <InlineNotice tone="error">{imageError}</InlineNotice> : null}

              <div className="admin-map-stage">
                <div
                  className={`admin-map-board${activeSurfaceIsGrass ? " is-grass" : ""}`}
                  style={{ width: `${boardWidth}px`, height: `${boardHeight}px` }}
                >
                  <BoardCanvas
                    width={boardWidth}
                    height={boardHeight}
                    rows={form.gridRows}
                    cols={form.gridCols}
                    visuals={boardVisuals}
                    drawPieces={false}
                    drawInteraction={false}
                    ariaLabel={`${MAP_SLOT_LABELS[form.activeSlot]} 地图预览与编辑`}
                    testId="map-group-board"
                  />
                  {activeDivider.type === "river" ? (
                    <div
                      className={`admin-map-river-overlay admin-map-river-overlay--${activeDivider.direction}`}
                      style={
                        activeDivider.direction === "horizontal"
                          ? {
                              top: `${(Math.floor(form.gridRows / 2) / Math.max(1, form.gridRows)) * 100}%`,
                              height: `${100 / Math.max(1, form.gridRows)}%`,
                              left: 0,
                              right: 0,
                            }
                          : {
                              left: `${(Math.floor(form.gridCols / 2) / Math.max(1, form.gridCols)) * 100}%`,
                              width: `${100 / Math.max(1, form.gridCols)}%`,
                              top: 0,
                              bottom: 0,
                            }
                      }
                      aria-hidden="true"
                    />
                  ) : null}
                  {activeDivider.type === "image" && activeDivider.assetId ? (
                    <img
                      className="admin-map-divider-overlay"
                      src={`/media/${activeDivider.assetId}`}
                      alt=""
                      aria-hidden="true"
                    />
                  ) : null}
                  <div
                    className="admin-map-cell-grid"
                    style={{
                      gridTemplateColumns: `repeat(${form.gridCols}, minmax(0, 1fr))`,
                      gridTemplateRows: `repeat(${form.gridRows}, minmax(0, 1fr))`,
                    }}
                  >
                    {activeCells.map((_, index) => (
                      <button
                        type="button"
                        key={index}
                        className={`admin-map-cell${
                          effectiveSelectedSet.has(index) ? " selected" : ""
                        }`}
                        onClick={(event) => toggleCellSelection(index, event)}
                        aria-pressed={effectiveSelectedSet.has(index)}
                        aria-label={`第 ${Math.floor(index / form.gridCols) + 1} 行第 ${
                          (index % form.gridCols) + 1
                        } 列，编号 ${index}`}
                        data-testid={`map-group-cell-${index}`}
                      >
                        <span className="admin-map-cell-index">{index}</span>
                        {form.spawnA === index ? (
                          <span className="admin-map-cell-spawn spawn-a">A</span>
                        ) : null}
                        {form.spawnB === index ? (
                          <span className="admin-map-cell-spawn spawn-b">B</span>
                        ) : null}
                        {activeLandmarks[index] ? (
                          <span className="admin-map-cell-landmark">L</span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                </div>
                <aside className="admin-map-badge-rail">
                  <h3 className="admin-map-rail-title">预览</h3>
                  <div
                    className="admin-btn-row"
                    role="group"
                    aria-label="预览玩家视图"
                  >
                    <button
                      type="button"
                      className={`admin-btn admin-btn-sm ${
                        previewRole === "A"
                          ? "admin-btn-primary"
                          : "admin-btn-secondary"
                      }`}
                      aria-pressed={previewRole === "A"}
                      onClick={() => setPreviewRole("A")}
                      data-testid="map-group-preview-role-a"
                    >
                      玩家 A
                    </button>
                    <button
                      type="button"
                      className={`admin-btn admin-btn-sm ${
                        previewRole === "B"
                          ? "admin-btn-primary"
                          : "admin-btn-secondary"
                      }`}
                      aria-pressed={previewRole === "B"}
                      onClick={() => setPreviewRole("B")}
                      data-testid="map-group-preview-role-b"
                    >
                      玩家 B
                    </button>
                  </div>
                  <div className="admin-map-preview-board-wrap">
                    <div
                      className="admin-map-preview-board"
                      style={{
                        width: `${previewWidth}px`,
                        height: `${previewHeight}px`,
                      }}
                    >
                      <BoardCanvas
                        width={previewWidth}
                        height={previewHeight}
                        rows={form.gridRows}
                        cols={form.gridCols}
                        visuals={previewBoardVisuals}
                        board={previewBoardState}
                        drawPieces
                        drawInteraction={false}
                        pieceInk={form.pieceInk}
                        ariaLabel={`${previewRole} 玩家棋盘预览`}
                        testId="map-group-preview-board"
                        style={
                          previewSurface.type === "grass"
                            ? { opacity: 0 }
                            : undefined
                        }
                      />
                      {previewSurface.type === "grass" ? (
                        <div
                          className="admin-map-preview-grass"
                          aria-hidden="true"
                          style={{
                            backgroundImage: `linear-gradient(to right, rgba(20, 40, 20, 0.18) 1px, transparent 1px), linear-gradient(to bottom, rgba(20, 40, 20, 0.18) 1px, transparent 1px), repeating-linear-gradient(115deg, #4f7f3f 0 6px, #5c8f48 6px 12px)`,
                            backgroundSize: `${previewCellSize}px ${previewCellSize}px, ${previewCellSize}px ${previewCellSize}px, auto`,
                            filter: `hue-rotate(${((grassSeedValue ?? BASE_GRASS_SEED) % 24) - 12}deg)`,
                          }}
                        />
                      ) : null}
                      {previewSurface.type === "grass" &&
                      previewRowValues &&
                      form.gridRows > 0 &&
                      form.gridCols > 0 ? (
                        <>
                          {form.spawnA >= 0 && form.spawnA < totalCells ? (
                            <span
                              className="admin-map-preview-piece admin-map-preview-piece--circle"
                              style={{
                                left: `${((form.spawnA % form.gridCols + 0.5) / form.gridCols) * 100}%`,
                                top: `${((Math.floor(form.spawnA / form.gridCols) + 0.5) / form.gridRows) * 100}%`,
                                color:
                                  form.pieceInk === "dark" ? "#1C1C1E" : "#ffffff",
                              }}
                              aria-hidden="true"
                            >
                              {previewRowValues.soldiersA}
                            </span>
                          ) : null}
                          {form.spawnB >= 0 && form.spawnB < totalCells ? (
                            <span
                              className="admin-map-preview-piece admin-map-preview-piece--diamond"
                              style={{
                                left: `${((form.spawnB % form.gridCols + 0.5) / form.gridCols) * 100}%`,
                                top: `${((Math.floor(form.spawnB / form.gridCols) + 0.5) / form.gridRows) * 100}%`,
                                color:
                                  form.pieceInk === "dark" ? "#1C1C1E" : "#ffffff",
                              }}
                              aria-hidden="true"
                            >
                              {previewRowValues.soldiersB}
                            </span>
                          ) : null}
                        </>
                      ) : null}
                      {previewDivider.type === "river" ? (
                        <div
                          className={`admin-map-river-overlay admin-map-river-overlay--${previewDivider.direction}`}
                          style={
                            previewDivider.direction === "horizontal"
                              ? {
                                  top: `${(Math.floor(form.gridRows / 2) / Math.max(1, form.gridRows)) * 100}%`,
                                  height: `${100 / Math.max(1, form.gridRows)}%`,
                                  left: 0,
                                  right: 0,
                                }
                              : {
                                  left: `${(Math.floor(form.gridCols / 2) / Math.max(1, form.gridCols)) * 100}%`,
                                  width: `${100 / Math.max(1, form.gridCols)}%`,
                                  top: 0,
                                  bottom: 0,
                                }
                          }
                          aria-hidden="true"
                        />
                      ) : null}
                      {previewDivider.type === "image" && previewDivider.assetId ? (
                        <img
                          className="admin-map-divider-overlay"
                          src={`/media/${previewDivider.assetId}`}
                          alt=""
                          aria-hidden="true"
                        />
                      ) : null}
                      {previewSegments.length > 0 ? (
                        <div
                          className="admin-map-preview-segment-grid"
                          style={{
                            gridTemplateColumns: `repeat(${form.gridCols}, minmax(0, 1fr))`,
                            gridTemplateRows: `repeat(${form.gridRows}, minmax(0, 1fr))`,
                          }}
                          aria-hidden="true"
                        >
                          {Array.from({ length: totalCells }).map((_, index) => {
                            const members = previewSegmentMembership.get(index);
                            if (!members || members.length === 0) {
                              return <span key={index} />;
                            }
                            const startSegment = previewSegments.findIndex(
                              (segment) => segment.start === index,
                            );
                            return (
                              <span
                                key={index}
                                className="admin-map-preview-segment-cell"
                                style={{
                                  boxShadow: `inset 0 0 0 2px ${members[0].color}`,
                                }}
                              >
                                {startSegment >= 0 ? startSegment + 1 : ""}
                              </span>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  </div>
                  {previewSegments.length > 0 ? (
                    <div
                      className="admin-map-preview-segments"
                      data-testid="map-group-preview-segments"
                    >
                      {previewSegments.map((segment, index) => (
                        <div className="admin-map-preview-segment-row" key={index}>
                          <span
                            className="admin-map-segment-swatch"
                            style={{ background: segmentColor(index) }}
                            aria-hidden="true"
                          />
                          <span className="admin-map-preview-segment-label">
                            线段 {index + 1} · {segment.label} {segment.start}–{segment.end}
                          </span>
                          {previewWeightMode === "player" ? (
                            <input
                              className="admin-input admin-num-input admin-map-segment-weight"
                              type="number"
                              min="0"
                              step="1"
                              value={previewWeights[index]}
                              onChange={(event) =>
                                setPreviewWeights((current) =>
                                  index === 0
                                    ? [event.target.value, current[1]]
                                    : [current[0], event.target.value],
                                )
                              }
                              aria-label={`线段 ${index + 1} 权重`}
                              data-testid={`map-group-preview-segment-weight-${index}`}
                            />
                          ) : null}
                          <span className="admin-map-preview-segment-percent">
                            {previewWeightMode === "equal"
                              ? "固定等权"
                              : "玩家权重"}{" "}
                            {formatPercent(previewNormalizedWeights[index] ?? null)}
                          </span>
                        </div>
                      ))}
                      {previewWeightMode === "player" && !previewWeightsValid ? (
                        <p className="admin-hint">至少一条线段权重大于零。</p>
                      ) : null}
                    </div>
                  ) : null}
                  <div
                    className="admin-map-timing-preview"
                    data-testid="map-group-timing-preview"
                  >
                    {timingCases.map((item) => (
                      <span className="admin-map-timing-item" key={item.label}>
                        <span>{item.label}</span>
                        <strong>{item.totalMs} ms</strong>
                      </span>
                    ))}
                  </div>
                  <div className="admin-map-rail-facts">
                    <span className="admin-map-rail-fact">
                      <span className="admin-chip">出生格 A · {form.spawnA}</span>
                      <span className="admin-map-position">
                        {cellPosition(form.spawnA, form.gridCols)}
                      </span>
                    </span>
                    <span className="admin-map-rail-fact">
                      <span className="admin-chip">出生格 B · {form.spawnB}</span>
                      <span className="admin-map-position">
                        {cellPosition(form.spawnB, form.gridCols)}
                      </span>
                    </span>
                    <span className="admin-map-rail-fact">
                      <span className="admin-chip">
                        地标 {activeLandmarks.filter(Boolean).length} 格
                      </span>
                    </span>
                  </div>
                  <Field label="预览配置行" htmlFor="map-group-preview-row">
                    <select
                      id="map-group-preview-row"
                      className="admin-select"
                      value={previewRowIndex}
                      onChange={(event) => setPreviewRow(Number(event.target.value))}
                      disabled={previewRowIndex < 0}
                      data-testid="map-group-preview-row"
                    >
                      {selectedProfileRows.map((_, index) => (
                        <option key={index} value={index}>
                          {index === 0 ? "练习" : `正式 ${index}`}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {previewRowValues ? (
                    <div className="admin-map-badge-row">
                      <TrialInfoBadge
                        initialSoldiersA={previewRowValues.soldiersA}
                        initialSoldiersB={previewRowValues.soldiersB}
                        reinforcementA={previewRowValues.soldiersA}
                        reinforcementB={previewRowValues.soldiersB}
                      />
                      <p className="admin-hint admin-map-badge-caption">
                        A +{previewRowValues.soldiersA} · B +{previewRowValues.soldiersB}
                      </p>
                    </div>
                  ) : (
                    <p className="admin-hint">选择已发布的配置方案后显示对局信息。</p>
                  )}
                </aside>
              </div>
            </div>

            <div className="admin-form-section">
              <SectionHeader index="03" title="动画与局次" />
              <div className="admin-form-grid">
                <Field label="选择效果" htmlFor="map-group-selection-effect">
                  <input
                    id="map-group-selection-effect"
                    className="admin-input"
                    value={
                      ruleBound && activeRule
                        ? activeRule.selectionMode === "continuous"
                          ? "连续集合区线段"
                          : "逐格选择边框"
                        : "旧版逐格边框"
                    }
                    readOnly
                    data-testid="map-group-selection-effect"
                  />
                </Field>
                <Field label="交战效果" htmlFor="map-group-combat-effect">
                  <select
                    id="map-group-combat-effect"
                    className="admin-select"
                    value={
                      form.presentation.combat === "red_border"
                        ? "red_border"
                        : "fire"
                    }
                    onChange={(event) =>
                      updatePresentation({
                        combat:
                          event.target.value === "red_border"
                            ? "red_border"
                            : "fire",
                      })
                    }
                    disabled={
                      readOnly ||
                      !ruleBound ||
                      activeRule?.logisticsMode === "dynamic6"
                    }
                    data-testid="map-group-combat-effect"
                  >
                    <option value="fire">战火 + 4px 红框</option>
                    <option
                      value="red_border"
                      disabled={activeRule?.logisticsMode === "dynamic6"}
                    >
                      旧版 4px 红框
                    </option>
                  </select>
                </Field>
                <Field label="耗损效果" htmlFor="map-group-loss-effect">
                  <select
                    id="map-group-loss-effect"
                    className="admin-select"
                    value={form.presentation.loss === "grain" ? "grain" : "none"}
                    onChange={(event) =>
                      updatePresentation({
                        loss: event.target.value === "grain" ? "grain" : "none",
                      })
                    }
                    disabled={
                      readOnly ||
                      !ruleBound ||
                      activeRule?.logisticsMode !== "dynamic6"
                    }
                    data-testid="map-group-loss-effect"
                  >
                    <option value="none">无耗损动画</option>
                    <option value="grain">慢速麦粒消散</option>
                  </select>
                </Field>
                <Field label="播放速度" htmlFor="map-group-playback-speed">
                  <select
                    id="map-group-playback-speed"
                    className="admin-select"
                    value={form.presentation.speed}
                    onChange={(event) =>
                      updatePresentation({
                        speed: event.target.value as BoardPresentation["speed"],
                      })
                    }
                    disabled={readOnly || !ruleBound}
                    data-testid="map-group-playback-speed"
                  >
                    <option value="slow">慢速（0.5×，耗损 3400 ms）</option>
                    <option value="normal">正常（1×，耗损 1700 ms）</option>
                    <option value="fast">快速（2×，耗损 850 ms）</option>
                  </select>
                </Field>
              </div>
              {!ruleBound ? (
                <p className="admin-hint">
                  旧版地图固定使用 4px 红框动画；选择游戏规则方案后可配置动画效果与播放速度。
                </p>
              ) : null}
              <div className="admin-form-grid">
                <Field className="admin-col-4" label="练习回合上限" htmlFor="map-group-practice-cap">
                  <input
                    id="map-group-practice-cap"
                    className="admin-input"
                    type="number"
                    min="1"
                    step="1"
                    value={form.practiceTurnCap}
                    onChange={(event) => patchForm({ practiceTurnCap: event.target.value })}
                    disabled={readOnly}
                    data-testid="map-group-practice-turn-cap"
                  />
                </Field>
                <Field className="admin-col-4" label="练习回合倒计时（秒）" htmlFor="map-group-practice-seconds">
                  <input
                    id="map-group-practice-seconds"
                    className="admin-input"
                    type="number"
                    min="1"
                    step="1"
                    value={form.practiceTurnSeconds}
                    onChange={(event) =>
                      patchForm({ practiceTurnSeconds: event.target.value })
                    }
                    disabled={readOnly}
                    data-testid="map-group-practice-turn-seconds"
                  />
                </Field>
                <Field className="admin-col-4" label="正式回合上限" htmlFor="map-group-formal-cap">
                  <input
                    id="map-group-formal-cap"
                    className="admin-input"
                    type="number"
                    min="1"
                    step="1"
                    value={form.formalTurnCap}
                    onChange={(event) => patchForm({ formalTurnCap: event.target.value })}
                    disabled={readOnly}
                    data-testid="map-group-formal-turn-cap"
                  />
                </Field>
                <Field className="admin-col-4" label="正式回合倒计时（秒）" htmlFor="map-group-formal-seconds">
                  <input
                    id="map-group-formal-seconds"
                    className="admin-input"
                    type="number"
                    min="1"
                    step="1"
                    value={form.formalTurnSeconds}
                    onChange={(event) =>
                      patchForm({ formalTurnSeconds: event.target.value })
                    }
                    disabled={readOnly}
                    data-testid="map-group-formal-turn-seconds"
                  />
                </Field>
                <Field className="admin-col-4" label="局间休息（秒）" htmlFor="map-group-rest">
                  <input
                    id="map-group-rest"
                    className="admin-input"
                    type="number"
                    min="1"
                    step="1"
                    value={form.restSeconds}
                    onChange={(event) => patchForm({ restSeconds: event.target.value })}
                    disabled={readOnly}
                    data-testid="map-group-rest-seconds"
                  />
                </Field>
                <Field className="admin-col-4" label="正式对局顺序">
                  <label className="admin-check-item">
                    <input
                      type="checkbox"
                      checked={form.randomizeFormal}
                      onChange={(event) =>
                        patchForm({ randomizeFormal: event.target.checked })
                      }
                      disabled={readOnly}
                      data-testid="map-group-randomize"
                    />
                    <span>随机化正式对局顺序</span>
                  </label>
                </Field>
              </div>
            </div>

            <details className="admin-map-more" ref={moreRef}>
              <summary className="admin-map-more-summary">
                <span className="admin-map-more-title">
                  <ChevronDown
                    size={16}
                    className="admin-map-more-chevron"
                    aria-hidden="true"
                  />
                  费用参数
                </span>
                <span className="admin-map-more-facts">
                  <span className="admin-chip">
                    练习 {form.practiceTurnCap} 回合 · {form.practiceTurnSeconds} 秒
                  </span>
                  <span className="admin-chip">
                    正式 {form.formalTurnCap} 回合 · {form.formalTurnSeconds} 秒
                  </span>
                  <span className="admin-chip">{payRangeText}</span>
                </span>
              </summary>
              <div className="admin-form-section">
                <SectionHeader
                  index="04"
                  title="费用参数"
                  meta={<span>报酬 = 基础费 + 绩效费 + 量表费</span>}
                />
                <div className="admin-form-grid">
                  <Field className="admin-col-4" label="基础被试费（元）" htmlFor="map-group-base-pay">
                    <input
                      id="map-group-base-pay"
                      className="admin-input"
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={form.basePayYuan}
                      onChange={(event) => patchForm({ basePayYuan: event.target.value })}
                      disabled={readOnly}
                      data-testid="map-group-base-pay"
                    />
                  </Field>
                  <Field
                    className="admin-col-4"
                    label="绩效单价（元 / 士兵）"
                    htmlFor="map-group-performance-rate"
                  >
                    <input
                      id="map-group-performance-rate"
                      className="admin-input"
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={form.performanceRateYuan}
                      onChange={(event) =>
                        patchForm({ performanceRateYuan: event.target.value })
                      }
                      disabled={readOnly}
                      data-testid="map-group-performance-rate"
                    />
                  </Field>
                  <Field
                    className="admin-col-4"
                    label="绩效保底（元）"
                    htmlFor="map-group-performance-floor"
                  >
                    <input
                      id="map-group-performance-floor"
                      className="admin-input"
                      type="number"
                      min="0"
                      step="0.01"
                      value={form.performanceFloorYuan}
                      onChange={(event) =>
                        patchForm({ performanceFloorYuan: event.target.value })
                      }
                      disabled={readOnly}
                      data-testid="map-group-performance-floor"
                    />
                  </Field>
                  <Field
                    className="admin-col-4"
                    label="绩效上限（元）"
                    htmlFor="map-group-performance-cap"
                  >
                    <input
                      id="map-group-performance-cap"
                      className="admin-input"
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={form.performanceCapYuan}
                      onChange={(event) =>
                        patchForm({ performanceCapYuan: event.target.value })
                      }
                      disabled={readOnly}
                      data-testid="map-group-performance-cap"
                    />
                  </Field>
                  <Field
                    className="admin-col-4"
                    label="到场费（元）"
                    htmlFor="map-group-showup-pay"
                  >
                    <input
                      id="map-group-showup-pay"
                      className="admin-input"
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={form.showupPayYuan}
                      onChange={(event) => patchForm({ showupPayYuan: event.target.value })}
                      disabled={readOnly}
                      data-testid="map-group-showup-pay"
                    />
                  </Field>
                  <Field
                    className="admin-col-4"
                    label="量表费（元）"
                    htmlFor="map-group-scale-pay"
                  >
                    <input
                      id="map-group-scale-pay"
                      className="admin-input"
                      type="number"
                      min="0"
                      step="0.01"
                      value={form.scalePayYuan}
                      onChange={(event) => patchForm({ scalePayYuan: event.target.value })}
                      disabled={readOnly}
                      data-testid="map-group-scale-pay"
                    />
                  </Field>
                </div>
              </div>
            </details>
          </section>
        </div>
      )}
    </div>
  );
}
