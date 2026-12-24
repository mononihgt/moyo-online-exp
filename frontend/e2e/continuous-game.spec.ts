import { expect, test } from "@playwright/test";
import type {
  APIRequestContext,
  Browser,
  BrowserContext,
  Page,
} from "@playwright/test";

import {
  adminApi,
  bookRoom,
  clickBoardCell,
  completeInstructionsPair,
  enterRoom,
  expectBothBooked,
  loginParticipant,
  prepareConsentBase,
  roleMarker,
  startMatchingPair,
  waitBothEntered,
} from "./support";
import type { RosterEntry } from "./support";

type PlayerKey = "player1" | "player2";
type RiverCondition = "none" | "horizontal" | "vertical";
type WeightMode = "player" | "equal";
type LogisticsMode = "off" | "dynamic6";

const ROWS = 7;
const COLS = 7;
const TOTAL_CELLS = ROWS * COLS;
const SPAWN_A = 8;
const SPAWN_B = 40;
const GRASS_SEED = 20261221;
const PRACTICE_TURN_CAP = 22;
const FORMAL_TURN_CAP = 22;
const PRACTICE_TURN_SECONDS = 25;
const FORMAL_TURN_SECONDS = 25;
const FORMAL_TRIALS = 1;
const MAX_ROUNDS = 8;
const TIMING_TOLERANCE_MS = 600;

const CROSS_SEGMENTS: ExportedSegment[] = [
  { start: 22, end: 26 },
  { start: 10, end: 38 },
];
const CROSS_CELLS = [10, 17, 22, 23, 24, 25, 26, 31, 38];
const THREE_SEGMENTS: ExportedSegment[] = [
  { start: 22, end: 26 },
  { start: 10, end: 38 },
  { start: 22, end: 26 },
];

const TROOP_ROWS = [
  { soldiersA: 10, soldiersB: 10 },
  { soldiersA: 10, soldiersB: 10 },
];

const PAYMENT = {
  basePayCents: 1000,
  performanceRateCents: 1,
  performanceFloorCents: 3500,
  performanceCapCents: 5500,
  showupPayCents: 1000,
  scalePayCents: 0,
};

const PRESENTATION_GRAIN: Presentation = {
  selection: { type: "segments", version: 1 },
  combat: { type: "fire", version: 1 },
  loss: { type: "grain", version: 1 },
  playbackSpeed: 0.5,
};

const PRESENTATION_NO_LOSS: Presentation = {
  selection: { type: "segments", version: 1 },
  combat: { type: "fire", version: 1 },
  loss: { type: "none", version: 1 },
  playbackSpeed: 0.5,
};

interface RuleValues {
  selectionMode: string;
  selectionLimit: number | null;
  weightMode: string | null;
  logisticsMode: string;
}

interface RuleProfileVersion extends RuleValues {
  id: string;
  versionId: string;
  profileId: string;
  name: string;
  version: number;
  status: string;
}

interface MapGroupRuleProfile extends RuleValues {
  profileId: string | null;
  versionId: string | null;
  name: string | null;
  version: number | null;
  status: string | null;
}

interface Presentation {
  selection: { type: string; version: number };
  combat: { type: string; version: number };
  loss: { type: string; version: number };
  playbackSpeed: number;
}

interface MapSurface {
  type: string;
  seed?: number;
  version?: number;
}

interface MapDivider {
  type: "none" | "river" | "image";
  direction: "horizontal" | "vertical" | null;
  assetId: string | null;
}

interface MapInfo {
  slot: string;
  name: string;
  description: string;
  factorLevel: string;
  cells: (string | null)[];
  colors: (string | null)[];
  surface: MapSurface;
  divider: MapDivider;
}

interface MapGroupVersion {
  id: string;
  versionId?: string;
  name: string;
  rows: number;
  cols: number;
  spawns: { A: number; B: number };
  practiceTrials: number;
  formalTrials: number;
  practiceTurnCap: number;
  practiceTurnSeconds: number;
  formalTurnCap: number;
  formalTurnSeconds: number;
  restSeconds: number;
  randomizeFormal: boolean;
  pieceInk: string;
  maxSelectionCells: number | null;
  gameRuleProfile: MapGroupRuleProfile;
  presentation: Presentation;
  factors: Record<string, string>;
  payment: Record<string, number>;
  maps: MapInfo[];
  status: string;
}

interface ExportedSegment {
  start: number;
  end: number;
  weight?: number;
}

interface ExportedBoard {
  rows: number;
  cols: number;
  owners: number[];
  soldiers: number[];
}

interface ExportedTurn {
  round: number;
  selections: Record<PlayerKey, number[]>;
  selectionSources: Record<PlayerKey, string | null>;
  autoSelected: Record<PlayerKey, boolean>;
  segments: Record<PlayerKey, ExportedSegment[] | null>;
  normalizedWeights: Record<PlayerKey, number[] | null>;
  solverStatus: Record<PlayerKey, { status: string; code: number | null } | null>;
  roundingDelta: Record<PlayerKey, unknown>;
  logisticsCenters: Record<PlayerKey, unknown>;
  logisticsByCell: Record<PlayerKey, number[]>;
  postCombatBoard: ExportedBoard | null;
  logistics: Record<PlayerKey, number>;
  warLocation: number[];
  warLost: Record<PlayerKey, number[]>;
  submittedAt: Record<PlayerKey, string | null>;
  resultDisplayMs: number | null;
  resultStartedAt?: string | null;
  resultEndsAt?: string | null;
  resultTiming?: { combatMs: number; holdMs: number; lossMs: number } | null;
  board: ExportedBoard;
  forced: boolean;
  recordedAt: string;
}

interface PendingSubmission {
  selections: number[];
  segments: ExportedSegment[] | null;
  normalizedWeights: number[] | null;
  submittedAt?: string | null;
}

interface PendingTurn {
  round: number;
  submissions: Record<PlayerKey, PendingSubmission | null>;
}

interface ExportedTrial {
  trialIndex: number;
  engineVersion: string | null;
  mechanics: {
    rules?: RuleValues;
    movement?: string;
    logistics?: string;
    [key: string]: unknown;
  };
  turns: ExportedTurn[];
  pendingTurn: PendingTurn | null;
}

interface RoomExport {
  schemaVersion: number;
  room: { id: string; status: string; archiveReason: string | null };
  mapGroup: MapGroupVersion;
  trials: ExportedTrial[];
}

interface RoomMonitor {
  phase: string | null;
  round: number | null;
  turnDeadline: string | null;
}

interface Materials {
  mapGroupVersionId: string;
  instructionP1Id: string;
  instructionP2Id: string;
  questionnaireVersionId: string;
}

interface RoundTimingRecord {
  resultLabel: string;
  resultShownAt: number;
  nextRoundAt: number | null;
  nextLabel: string | null;
  countdownAtResult: string | null;
}

interface RoundResolution {
  exportData: RoomExport;
  turn: ExportedTurn;
  expectedMs: number;
  hasCombat: boolean;
  hasLoss: boolean;
}

function playerRuleValues(): RuleValues {
  return {
    selectionMode: "continuous",
    selectionLimit: 3,
    weightMode: "player",
    logisticsMode: "dynamic6",
  };
}

function equalRuleValues(): RuleValues {
  return {
    selectionMode: "continuous",
    selectionLimit: 3,
    weightMode: "equal",
    logisticsMode: "off",
  };
}

function otherPlayerKey(key: PlayerKey): PlayerKey {
  return key === "player1" ? "player2" : "player1";
}

function parseClock(text: string | null): number {
  if (text === null) throw new Error("missing clock text");
  const [minutes, seconds] = text.trim().split(":").map(Number);
  if (!Number.isFinite(minutes) || !Number.isFinite(seconds)) {
    throw new Error(`invalid clock text: ${text}`);
  }
  return minutes * 60 + seconds;
}

function expectSubmissionTimeWithin(
  actual: string | null,
  expected: string | null | undefined,
): void {
  if (!actual || !expected) throw new Error("缺少提交时间");
  expect(Math.abs(Date.parse(actual) - Date.parse(expected))).toBeLessThanOrEqual(
    2000,
  );
}

function singleMap(group: MapGroupVersion): MapInfo {
  if (group.maps.length !== 1) {
    throw new Error(`地图组应包含一张共享地图，当前 ${group.maps.length} 张`);
  }
  return group.maps[0];
}

function firstTrial(exportData: RoomExport): ExportedTrial {
  const trial = exportData.trials[0];
  if (!trial) throw new Error("导出缺少对局记录");
  return trial;
}

function roundTurn(trial: ExportedTrial, round: number): ExportedTurn {
  const turn = trial.turns.find((item) => item.round === round);
  if (!turn) throw new Error(`导出缺少第 ${round} 回合记录`);
  return turn;
}

function latestResolvedTurn(trial: ExportedTrial): ExportedTurn {
  const resolved = trial.turns.filter((item) => item.round > 0);
  const turn = resolved[resolved.length - 1];
  if (!turn) throw new Error("导出缺少已结算回合");
  return turn;
}

function expectMapGroupConfiguration(
  group: MapGroupVersion,
  options: {
    river: RiverCondition;
    ruleVersionId: string;
    weightMode: WeightMode;
    logisticsMode: LogisticsMode;
    loss: "grain" | "none";
  },
): void {
  expect(group.rows).toBe(ROWS);
  expect(group.cols).toBe(COLS);
  expect(group.spawns).toEqual({ A: SPAWN_A, B: SPAWN_B });
  expect(group.practiceTrials).toBe(1);
  expect(group.formalTrials).toBe(FORMAL_TRIALS);
  expect(group.practiceTurnCap).toBe(PRACTICE_TURN_CAP);
  expect(group.practiceTurnSeconds).toBe(PRACTICE_TURN_SECONDS);
  expect(group.formalTurnCap).toBe(FORMAL_TURN_CAP);
  expect(group.formalTurnSeconds).toBe(FORMAL_TURN_SECONDS);
  expect(group.restSeconds).toBe(1);
  expect(group.randomizeFormal).toBe(false);
  expect(group.pieceInk).toBe("auto");
  expect(group.maxSelectionCells).toBeNull();
  expect(group.factors).toEqual({ river: options.river });
  const profile = group.gameRuleProfile;
  expect("rules" in profile).toBe(false);
  expect(profile.versionId).toBe(options.ruleVersionId);
  expect(profile.selectionMode).toBe("continuous");
  expect(profile.selectionLimit).toBe(3);
  expect(profile.weightMode).toBe(options.weightMode);
  expect(profile.logisticsMode).toBe(options.logisticsMode);
  expect(group.presentation).toEqual(
    options.loss === "grain" ? PRESENTATION_GRAIN : PRESENTATION_NO_LOSS,
  );
  expect(group.payment).toMatchObject({
    basePayCents: PAYMENT.basePayCents,
    performanceRateCents: PAYMENT.performanceRateCents,
    performanceFloorCents: PAYMENT.performanceFloorCents,
    performanceCapCents: PAYMENT.performanceCapCents,
    showupPayCents: PAYMENT.showupPayCents,
    scalePayCents: PAYMENT.scalePayCents,
  });
  const map = singleMap(group);
  expect(map.cells).toHaveLength(TOTAL_CELLS);
  expect(map.cells.every((cell) => cell === null)).toBe(true);
  expect(map.surface).toEqual({ type: "grass", seed: GRASS_SEED, version: 1 });
  expect(map.divider).toEqual({
    type: options.river === "none" ? "none" : "river",
    direction: options.river === "none" ? null : options.river,
    assetId: null,
  });
}

async function createTroopProfile(
  request: APIRequestContext,
  baseURL: string,
  name: string,
): Promise<string> {
  const created = await adminApi<{ troopProfile: { id: string } }>(
    request,
    baseURL,
    "POST",
    "/admin/api/troop-profiles",
    { name, rows: TROOP_ROWS },
  );
  const published = await adminApi<{ troopProfile: { id: string } }>(
    request,
    baseURL,
    "POST",
    `/admin/api/troop-profiles/${created.troopProfile.id}/publish`,
  );
  return published.troopProfile.id;
}

async function createRuleProfile(
  request: APIRequestContext,
  baseURL: string,
  name: string,
  values: RuleValues,
): Promise<RuleProfileVersion> {
  const created = await adminApi<{ gameRuleProfile: RuleProfileVersion }>(
    request,
    baseURL,
    "POST",
    "/admin/api/game-rule-profiles",
    { name, ...values },
  );
  const versionId = created.gameRuleProfile.versionId ?? created.gameRuleProfile.id;
  const published = await adminApi<{ gameRuleProfile: RuleProfileVersion }>(
    request,
    baseURL,
    "POST",
    `/admin/api/game-rule-profiles/${versionId}/publish`,
  );
  return published.gameRuleProfile;
}

async function createMapGroup(
  request: APIRequestContext,
  baseURL: string,
  options: {
    troopProfileVersionId: string;
    gameRuleProfileVersionId: string;
    river: RiverCondition;
    description: string;
    factorLevel: string;
    loss: "grain" | "none";
  },
): Promise<MapGroupVersion> {
  const divider =
    options.river === "none"
      ? { type: "none", direction: null, assetId: null }
      : { type: "river", direction: options.river, assetId: null };
  const payload = {
    mode: "both",
    factors: { river: options.river },
    rows: ROWS,
    cols: COLS,
    spawns: { A: SPAWN_A, B: SPAWN_B },
    troopProfileVersionId: options.troopProfileVersionId,
    gameRuleProfileVersionId: options.gameRuleProfileVersionId,
    practiceTrials: 1,
    formalTrials: FORMAL_TRIALS,
    practiceTurnCap: PRACTICE_TURN_CAP,
    practiceTurnSeconds: PRACTICE_TURN_SECONDS,
    formalTurnCap: FORMAL_TURN_CAP,
    formalTurnSeconds: FORMAL_TURN_SECONDS,
    restSeconds: 1,
    randomizeFormal: false,
    pieceInk: "auto",
    presentation: options.loss === "grain" ? PRESENTATION_GRAIN : PRESENTATION_NO_LOSS,
    payment: PAYMENT,
    maps: [
      {
        slot: "Both",
        description: options.description,
        factorLevel: options.factorLevel,
        cells: Array.from({ length: TOTAL_CELLS }, () => null),
        surface: { type: "grass", seed: GRASS_SEED, version: 1 },
        divider,
      },
    ],
  };
  const created = await adminApi<{ mapGroup: MapGroupVersion }>(
    request,
    baseURL,
    "POST",
    "/admin/api/map-groups",
    payload,
  );
  const published = await adminApi<{ mapGroup: MapGroupVersion }>(
    request,
    baseURL,
    "POST",
    `/admin/api/map-groups/${created.mapGroup.id}/publish`,
  );
  return published.mapGroup;
}

async function createInstruction(
  request: APIRequestContext,
  baseURL: string,
  mapGroupVersionId: string,
  role: 1 | 2,
  markdown: string,
): Promise<string> {
  const created = await adminApi<{ instruction: { id: string } }>(
    request,
    baseURL,
    "POST",
    "/admin/api/instructions",
    {
      mapGroupVersionId,
      role,
      markdown,
      minReadingSeconds: 0,
    },
  );
  const published = await adminApi<{ instruction: { id: string } }>(
    request,
    baseURL,
    "POST",
    `/admin/api/instructions/${created.instruction.id}/publish`,
  );
  return published.instruction.id;
}

async function createQuestionnaire(
  request: APIRequestContext,
  baseURL: string,
  name: string,
): Promise<string> {
  const created = await adminApi<{ questionnaire: { id: string } }>(
    request,
    baseURL,
    "POST",
    "/admin/api/questionnaires",
    {
      name,
      schemaJson: {
        title: "连续集合区验收后测",
        pages: [
          {
            id: "page1",
            questions: [
              {
                id: "q1",
                type: "single_choice",
                label: "本次实验中的体验",
                required: true,
                options: [
                  { value: "a", label: "顺利" },
                  { value: "b", label: "一般" },
                ],
              },
              {
                id: "real_name",
                type: "real_name",
                label: "真实姓名",
                required: true,
              },
              {
                id: "alipay_phone",
                type: "alipay_phone",
                label: "支付宝手机号",
                required: true,
              },
              {
                id: "identity_document",
                type: "identity_document",
                label: "身份证件",
                required: true,
              },
            ],
          },
        ],
      },
    },
  );
  const published = await adminApi<{ questionnaire: { id: string } }>(
    request,
    baseURL,
    "POST",
    `/admin/api/questionnaires/${created.questionnaire.id}/publish`,
  );
  return published.questionnaire.id;
}

async function prepareMapMaterials(
  request: APIRequestContext,
  baseURL: string,
  mapGroupVersionId: string,
  questionnaireVersionId: string,
): Promise<Materials> {
  const instructionP1Id = await createInstruction(
    request,
    baseURL,
    mapGroupVersionId,
    1,
    "# 玩家一\n\n在 7×7 草地地图上用两条点击选择集合区。",
  );
  const instructionP2Id = await createInstruction(
    request,
    baseURL,
    mapGroupVersionId,
    2,
    "# 玩家二\n\n在 7×7 草地地图上用两条点击选择集合区。",
  );
  return {
    mapGroupVersionId,
    instructionP1Id,
    instructionP2Id,
    questionnaireVersionId,
  };
}

async function createPublishedRoom(
  request: APIRequestContext,
  baseURL: string,
  materials: Materials,
  options: {
    label: string;
    startsInSeconds: number;
    waitWindowSeconds?: number;
    reconnectWindowSeconds?: number;
  },
): Promise<{ id: string; startsAt: string }> {
  const startsAt = new Date(
    Date.now() + options.startsInSeconds * 1000,
  ).toISOString();
  const created = await adminApi<{ room: { id: string } }>(
    request,
    baseURL,
    "POST",
    "/admin/api/rooms",
    {
      internalLabel: options.label,
      startsAt,
      mapGroupVersionId: materials.mapGroupVersionId,
      instructionVersionP1Id: materials.instructionP1Id,
      instructionVersionP2Id: materials.instructionP2Id,
      questionnaireVersionId: materials.questionnaireVersionId,
      waitWindowSeconds: options.waitWindowSeconds ?? 90,
      reconnectWindowSeconds: options.reconnectWindowSeconds ?? 30,
    },
  );
  await adminApi(
    request,
    baseURL,
    "POST",
    `/admin/api/rooms/${created.room.id}/publish`,
  );
  return { id: created.room.id, startsAt };
}

async function archiveRoom(
  request: APIRequestContext,
  baseURL: string,
  roomId: string,
  reason: "admin_aborted" | "admin_cancelled",
): Promise<void> {
  await adminApi(
    request,
    baseURL,
    "POST",
    `/admin/api/rooms/${roomId}/archive`,
    { reason },
  );
}

async function fetchRoomExport(
  request: APIRequestContext,
  baseURL: string,
  roomId: string,
): Promise<RoomExport> {
  return adminApi<RoomExport>(
    request,
    baseURL,
    "GET",
    `/admin/api/rooms/${roomId}/export.json`,
  );
}

async function fetchRoomMonitor(
  request: APIRequestContext,
  baseURL: string,
  roomId: string,
): Promise<RoomMonitor> {
  return adminApi<RoomMonitor>(
    request,
    baseURL,
    "GET",
    `/admin/api/rooms/${roomId}/monitor`,
  );
}

async function expectAnalysisZip(
  request: APIRequestContext,
  baseURL: string,
  roomId: string,
): Promise<void> {
  const response = await request.fetch(
    `${baseURL}/admin/api/rooms/${roomId}/analysis.zip`,
  );
  expect(response.ok()).toBe(true);
  expect(response.headers()["content-type"] ?? "").toContain("application/zip");
  const body = await response.body();
  expect(body.subarray(0, 2).toString("ascii")).toBe("PK");
}

async function waitForPendingSubmission(
  request: APIRequestContext,
  baseURL: string,
  roomId: string,
  playerKey: PlayerKey,
  expectedSegments: ExportedSegment[],
): Promise<PendingSubmission> {
  let found: PendingSubmission | null = null;
  const expectedKey = JSON.stringify(
    expectedSegments.map((segment) => [
      segment.start,
      segment.end,
      segment.weight ?? null,
    ]),
  );
  await expect
    .poll(
      async () => {
        const data = await fetchRoomExport(request, baseURL, roomId);
        const pending = firstTrial(data).pendingTurn;
        const submission = pending?.submissions?.[playerKey] ?? null;
        found = submission;
        if (!submission?.segments) return null;
        return JSON.stringify(
          submission.segments.map((segment) => [
            segment.start,
            segment.end,
            segment.weight ?? null,
          ]),
        );
      },
      { timeout: 15000 },
    )
    .toBe(expectedKey);
  if (found === null) throw new Error("未找到当前回合提交");
  return found;
}

function marker(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function runTag(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

function roomRoster(tag: string, offset: number): RosterEntry[] {
  const base = String(Date.now()).slice(-7).padStart(7, "0");
  return [0, 1].map((index) => ({
    name: `${tag}${index + 1}${base}`,
    phone: `139${base}${offset + index}`,
  }));
}

async function waitForBoard(
  page: Page,
  label: string = `练习 1/${PRACTICE_TURN_CAP}`,
): Promise<void> {
  const canvas = page.getByTestId("game-canvas");
  await expect(canvas).toBeVisible({ timeout: 30000 });
  await expect(canvas).toHaveAttribute("data-images-ready", "true", {
    timeout: 30000,
  });
  await expect(page.getByTestId("confirm-selection")).toBeVisible({
    timeout: 30000,
  });
  await expect(page.locator(".exp-hud-left")).toContainText(label, {
    timeout: 30000,
  });
  await expect
    .poll(
      async () => {
        const box = await canvas.boundingBox();
        return box === null ? 0 : Math.min(box.width, box.height);
      },
      { timeout: 10000 },
    )
    .toBeGreaterThan(100);
}

async function startGameSession(
  browser: Browser,
  roomId: string,
  entries: RosterEntry[],
): Promise<{
  contextOne: BrowserContext;
  contextTwo: BrowserContext;
  pageOne: Page;
  pageTwo: Page;
}> {
  const contextOne = await browser.newContext();
  const contextTwo = await browser.newContext();
  const pageOne = await contextOne.newPage();
  const pageTwo = await contextTwo.newPage();
  await Promise.all([
    loginParticipant(pageOne, entries[0].name, entries[0].phone),
    loginParticipant(pageTwo, entries[1].name, entries[1].phone),
  ]);
  await Promise.all([
    bookRoom(pageOne, roomId),
    bookRoom(pageTwo, roomId),
  ]);
  await expectBothBooked(pageOne, pageTwo);
  await Promise.all([enterRoom(pageOne), enterRoom(pageTwo)]);
  await waitBothEntered(pageOne, pageTwo);
  await startMatchingPair(pageOne, pageTwo);
  await completeInstructionsPair(pageOne, pageTwo);
  await Promise.all([waitForBoard(pageOne), waitForBoard(pageTwo)]);
  return { contextOne, contextTwo, pageOne, pageTwo };
}

async function resolvePlayerKeys(
  pageOne: Page,
  pageTwo: Page,
): Promise<{ keyOne: PlayerKey; keyTwo: PlayerKey }> {
  const markerOne = await roleMarker(pageOne);
  const markerTwo = await roleMarker(pageTwo);
  expect(new Set([markerOne, markerTwo]).size).toBe(2);
  const keyOne: PlayerKey = markerOne === "circle" ? "player1" : "player2";
  return { keyOne, keyTwo: otherPlayerKey(keyOne) };
}

async function addSegments(
  page: Page,
  segments: ExportedSegment[],
): Promise<void> {
  for (const segment of segments) {
    await clickBoardCell(page, segment.start, ROWS, COLS);
    await clickBoardCell(page, segment.end, ROWS, COLS);
  }
}

async function expectSelectionCount(
  page: Page,
  count: number,
  limit: number,
): Promise<void> {
  const panel = page.getByTestId("segments-panel");
  await expect(panel).not.toContainText("已选择");
  await expect(panel).not.toContainText("归一化");
  await expect(panel.getByText("集合区权重", { exact: true })).toHaveCount(1);
  await expect(panel.getByRole("listitem")).toHaveCount(count);
  await expect(page.getByTestId("game-canvas")).toHaveAttribute(
    "aria-label",
    new RegExp(`已选择 ${count} 条，本回合最多选择 ${limit} 条`),
  );
}

function weightInputs(page: Page) {
  return page.getByRole("spinbutton");
}

async function expectWeightValues(
  page: Page,
  values: string[],
): Promise<void> {
  const inputs = weightInputs(page);
  await expect(inputs).toHaveCount(values.length, { timeout: 10000 });
  for (let index = 0; index < values.length; index += 1) {
    await expect(inputs.nth(index)).toHaveValue(values[index]);
  }
}

async function expectEqualPercentages(
  page: Page,
  percentages: (string | RegExp)[],
): Promise<void> {
  const ratios = page.locator('[data-testid^="segment-ratio-"]');
  await expect(ratios).toHaveCount(percentages.length, { timeout: 10000 });
  for (let index = 0; index < percentages.length; index += 1) {
    await expect(ratios.nth(index)).toHaveText(percentages[index]);
  }
}

async function measureGameLayout(page: Page): Promise<{
  panelTop: number;
  panelHeight: number;
  boardCenter: number;
  mainCenter: number;
}> {
  const panelBox = await page.getByTestId("segments-panel").boundingBox();
  const boardBox = await page.getByTestId("game-canvas").boundingBox();
  const mainBox = await page.locator(".exp-game-main").boundingBox();
  if (panelBox === null || boardBox === null || mainBox === null) {
    throw new Error("缺少连续集合区布局尺寸");
  }
  expect(panelBox.x + panelBox.width).toBeLessThan(boardBox.x);
  expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(mainBox.y + mainBox.height);
  return {
    panelTop: panelBox.y,
    panelHeight: panelBox.height,
    boardCenter: boardBox.x + boardBox.width / 2,
    mainCenter: await page.evaluate(() => window.innerWidth / 2),
  };
}

async function clickConfirm(page: Page): Promise<void> {
  const button = page.getByTestId("confirm-selection");
  await expect(button).toBeEnabled({ timeout: 10000 });
  await button.click();
}

async function expectFreshTurn(page: Page): Promise<void> {
  const button = page.getByTestId("confirm-selection");
  await expect(button).toHaveText("确认选择", { timeout: 10000 });
  await expect(button).toBeDisabled();
  await expect(weightInputs(page)).toHaveCount(0);
  await expect(page.locator('[data-testid^="segment-ratio-"]')).toHaveCount(0);
}

async function installRoundTiming(page: Page): Promise<void> {
  await page.evaluate(() => {
    interface TimingRecord {
      resultLabel: string;
      resultShownAt: number;
      nextRoundAt: number | null;
      nextLabel: string | null;
      countdownAtResult: string | null;
    }
    const records: TimingRecord[] = [];
    let current: TimingRecord | null = null;
    let awaitingRoundReady = false;
    const scope = window as Window & {
      __continuousRoundTimings?: TimingRecord[];
    };
    scope.__continuousRoundTimings = records;

    const normalize = (value: string | null | undefined): string =>
      (value ?? "").replace(/\s+/g, " ").trim();

    const check = () => {
      const label = normalize(
        document.querySelector(".exp-hud-left")?.textContent,
      );
      const buttonText = normalize(
        document.querySelector('[data-testid="confirm-selection"]')?.textContent,
      );
      if (current === null) {
        const resultShown =
          buttonText === "已提交" || buttonText === "已自动选择";
        if (!resultShown) {
          awaitingRoundReady = false;
          return;
        }
        if (awaitingRoundReady || label === "") return;
        current = {
          resultLabel: label,
          resultShownAt: performance.now(),
          nextRoundAt: null,
          nextLabel: null,
          countdownAtResult: normalize(
            document.querySelector('[data-testid="game-countdown"]')
              ?.textContent,
          ),
        };
        records.push(current);
        return;
      }
      if (label !== current.resultLabel && /^练习 \d+\/\d+/.test(label)) {
        current.nextRoundAt = performance.now();
        current.nextLabel = label;
        current = null;
        awaitingRoundReady = true;
      }
    };

    check();
    new MutationObserver(check).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["disabled"],
    });
  });
}

async function readRoundTimings(page: Page): Promise<RoundTimingRecord[]> {
  return page.evaluate(() => {
    const scope = window as Window & {
      __continuousRoundTimings?: RoundTimingRecord[];
    };
    return scope.__continuousRoundTimings ?? [];
  });
}

async function waitForRoundTiming(
  page: Page,
  label: string,
  expectedMs: number,
): Promise<RoundTimingRecord> {
  await expect
    .poll(
      async () => {
        const records = await readRoundTimings(page);
        const record = records.find((item) =>
          item.resultLabel.includes(label),
        );
        return record && record.nextRoundAt !== null ? true : false;
      },
      { timeout: expectedMs + 6000 },
    )
    .toBe(true);
  const records = await readRoundTimings(page);
  const record = records.find((item) => item.resultLabel.includes(label));
  if (!record || record.nextRoundAt === null) {
    throw new Error(`未捕获到 ${label} 的展示时间`);
  }
  return record;
}

function expectedDisplayMs(
  exportData: RoomExport,
  turn: ExportedTurn,
): number {
  const presentation = exportData.mapGroup.presentation;
  const hasCombat = turn.warLocation.length > 0;
  const hasLoss =
    presentation.loss.type === "grain" &&
    (turn.logistics.player1 > 0 || turn.logistics.player2 > 0);
  const combatMs = presentation.combat.type === "fire" && hasCombat ? 1500 : 0;
  const lossMs =
    hasLoss && presentation.loss.type === "grain"
      ? Math.round(1700 / presentation.playbackSpeed)
      : 0;
  return combatMs + 900 + lossMs;
}

function expectTurnLedger(
  turn: ExportedTurn,
  grain: boolean,
): { hasCombat: boolean; hasLoss: boolean; expectedMs: number } {
  const hasCombat = turn.warLocation.length > 0;
  const hasLoss =
    grain && (turn.logistics.player1 > 0 || turn.logistics.player2 > 0);
  const expectedMs =
    (hasCombat ? 1500 : 0) + 900 + (hasLoss ? 3400 : 0);
  expect(turn.resultDisplayMs).toBe(expectedMs);
  expect(turn.resultStartedAt).toBeTruthy();
  expect(turn.resultEndsAt).toBeTruthy();
  expect(
    Date.parse(turn.resultEndsAt ?? "") - Date.parse(turn.resultStartedAt ?? ""),
  ).toBe(expectedMs);
  expect(turn.resultTiming).toEqual({
    combatMs: hasCombat ? 1500 : 0,
    holdMs: 900,
    lossMs: hasLoss ? 3400 : 0,
  });
  expect(turn.selectionSources).toEqual({ player1: "manual", player2: "manual" });
  expect(turn.autoSelected).toEqual({ player1: false, player2: false });
  const post = turn.postCombatBoard;
  if (!post) throw new Error("导出缺少战后棋盘");
  expect(post.rows).toBe(ROWS);
  expect(post.cols).toBe(COLS);
  expect(post.owners).toHaveLength(TOTAL_CELLS);
  expect(post.soldiers).toHaveLength(TOTAL_CELLS);
  if (!grain) {
    expect(turn.logistics).toEqual({ player1: 0, player2: 0 });
  }
  for (const key of ["player1", "player2"] as PlayerKey[]) {
    const role = key === "player1" ? 1 : 2;
    const cells = turn.logisticsByCell[key];
    expect(cells).toHaveLength(TOTAL_CELLS);
    expect(cells.reduce((sum, value) => sum + value, 0)).toBe(
      turn.logistics[key],
    );
    for (let index = 0; index < cells.length; index += 1) {
      if (post.owners[index] !== role) {
        expect(cells[index]).toBe(0);
      }
      if (!grain) {
        expect(cells[index]).toBe(0);
      }
    }
    expect(turn.segments[key]).not.toBeNull();
    expect(turn.normalizedWeights[key]).not.toBeNull();
    expect(turn.solverStatus[key]).toEqual({ status: "optimal", code: 0 });
    expect(turn.submittedAt[key]).toBeTruthy();
    expect(turn.selections[key]).toEqual(expect.any(Array));
  }
  return { hasCombat, hasLoss, expectedMs };
}

async function resolveRoundAndCheck(options: {
  request: APIRequestContext;
  baseURL: string;
  roomId: string;
  pageOne: Page;
  pageTwo: Page;
  round: number;
  grain: boolean;
  resolvedSoFar: number;
}): Promise<RoundResolution> {
  const { request, baseURL, roomId, pageOne, pageTwo, round, grain, resolvedSoFar } =
    options;
  const currentLabel = `练习 ${round}/${PRACTICE_TURN_CAP}`;
  const nextLabel = `练习 ${round + 1}/${PRACTICE_TURN_CAP}`;
  await Promise.all([
    expect(pageOne.locator(".exp-hud-left")).toContainText(nextLabel, {
      timeout: 15000,
    }),
    expect(pageTwo.locator(".exp-hud-left")).toContainText(nextLabel, {
      timeout: 15000,
    }),
  ]);
  for (const page of [pageOne, pageTwo]) {
    const clock = parseClock(
      await page.getByTestId("game-countdown").innerText(),
    );
    expect(clock).toBeGreaterThanOrEqual(PRACTICE_TURN_SECONDS - 1);
    expect(clock).toBeLessThanOrEqual(PRACTICE_TURN_SECONDS);
  }
  const monitor = await fetchRoomMonitor(request, baseURL, roomId);
  expect(monitor.round).toBe(round + 1);
  const exportData = await fetchRoomExport(request, baseURL, roomId);
  const trial = firstTrial(exportData);
  const turn = latestResolvedTurn(trial);
  expect(turn.round).toBe(round);
  expect(turn.resultDisplayMs).toBe(expectedDisplayMs(exportData, turn));
  const ledger = expectTurnLedger(turn, grain);
  if (!turn.resultEndsAt || !turn.resultStartedAt) {
    throw new Error("导出缺少展示时间");
  }
  if (!monitor.turnDeadline) throw new Error("监控缺少下一回合截止时间");
  expect(
    Date.parse(monitor.turnDeadline) - Date.parse(turn.resultEndsAt),
  ).toBe(PRACTICE_TURN_SECONDS * 1000);
  for (const page of [pageOne, pageTwo]) {
    const record = await waitForRoundTiming(page, currentLabel, ledger.expectedMs);
    expect(record.countdownAtResult).not.toBeNull();
    expect(parseClock(record.countdownAtResult)).toBe(PRACTICE_TURN_SECONDS);
    const elapsed = (record.nextRoundAt ?? 0) - record.resultShownAt;
    expect(elapsed).toBeGreaterThanOrEqual(
      ledger.expectedMs - TIMING_TOLERANCE_MS,
    );
    expect(elapsed).toBeLessThanOrEqual(
      ledger.expectedMs + TIMING_TOLERANCE_MS,
    );
    const records = await readRoundTimings(page);
    expect(records).toHaveLength(resolvedSoFar);
  }
  return {
    exportData,
    turn,
    expectedMs: ledger.expectedMs,
    hasCombat: ledger.hasCombat,
    hasLoss: ledger.hasLoss,
  };
}

test("三个 7×7 河流条件下完成真实双人连续集合区验收", async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(600_000);
  if (!baseURL) throw new Error("baseURL missing");

  const tag = runTag();
  await prepareConsentBase(request, baseURL);

  const troopProfileVersionId = await createTroopProfile(
    request,
    baseURL,
    `连续验收兵力-${marker()}`,
  );
  const playerRule = await createRuleProfile(
    request,
    baseURL,
    `连续玩家权重-${marker()}`,
    playerRuleValues(),
  );
  const equalRule = await createRuleProfile(
    request,
    baseURL,
    `连续固定等权-${marker()}`,
    equalRuleValues(),
  );

  const noRiverGroup = await createMapGroup(request, baseURL, {
    troopProfileVersionId,
    gameRuleProfileVersionId: playerRule.versionId,
    river: "none",
    description: `连续草地${tag}`,
    factorLevel: `无河流${tag}`,
    loss: "grain",
  });
  const horizontalGroup = await createMapGroup(request, baseURL, {
    troopProfileVersionId,
    gameRuleProfileVersionId: playerRule.versionId,
    river: "horizontal",
    description: `连续草地${tag}`,
    factorLevel: `横向${tag}`,
    loss: "grain",
  });
  const verticalGroup = await createMapGroup(request, baseURL, {
    troopProfileVersionId,
    gameRuleProfileVersionId: playerRule.versionId,
    river: "vertical",
    description: `连续草地${tag}`,
    factorLevel: `纵向${tag}`,
    loss: "grain",
  });
  const equalVerticalGroup = await createMapGroup(request, baseURL, {
    troopProfileVersionId,
    gameRuleProfileVersionId: equalRule.versionId,
    river: "vertical",
    description: `连续等权草地${tag}`,
    factorLevel: `等权纵向${tag}`,
    loss: "none",
  });

  const threeConditionOptions = {
    ruleVersionId: playerRule.versionId,
    weightMode: "player" as const,
    logisticsMode: "dynamic6" as const,
    loss: "grain" as const,
  };
  expectMapGroupConfiguration(noRiverGroup, {
    ...threeConditionOptions,
    river: "none",
  });
  expectMapGroupConfiguration(horizontalGroup, {
    ...threeConditionOptions,
    river: "horizontal",
  });
  expectMapGroupConfiguration(verticalGroup, {
    ...threeConditionOptions,
    river: "vertical",
  });
  expectMapGroupConfiguration(equalVerticalGroup, {
    river: "vertical",
    ruleVersionId: equalRule.versionId,
    weightMode: "equal",
    logisticsMode: "off",
    loss: "none",
  });

  const noRiverFetched = await adminApi<{ mapGroup: MapGroupVersion }>(
    request,
    baseURL,
    "GET",
    `/admin/api/map-groups/${noRiverGroup.id}`,
  );
  expectMapGroupConfiguration(noRiverFetched.mapGroup, {
    ...threeConditionOptions,
    river: "none",
  });
  expect(noRiverFetched.mapGroup.gameRuleProfile.versionId).toBe(
    playerRule.versionId,
  );
  expect(noRiverFetched.mapGroup.gameRuleProfile.profileId).toBe(
    horizontalGroup.gameRuleProfile.profileId,
  );
  expect(horizontalGroup.gameRuleProfile.versionId).toBe(
    verticalGroup.gameRuleProfile.versionId,
  );

  const questionnaireName = `连续验收问卷-${marker()}`;
  const questionnaireVersionId = await createQuestionnaire(
    request,
    baseURL,
    questionnaireName,
  );
  const noRiverMaterials = await prepareMapMaterials(
    request,
    baseURL,
    noRiverGroup.id,
    questionnaireVersionId,
  );
  const horizontalMaterials = await prepareMapMaterials(
    request,
    baseURL,
    horizontalGroup.id,
    questionnaireVersionId,
  );
  const verticalMaterials = await prepareMapMaterials(
    request,
    baseURL,
    verticalGroup.id,
    questionnaireVersionId,
  );
  const equalMaterials = await prepareMapMaterials(
    request,
    baseURL,
    equalVerticalGroup.id,
    questionnaireVersionId,
  );

  const noRiverRoom = await createPublishedRoom(
    request,
    baseURL,
    noRiverMaterials,
    {
      label: `无河流条件-${tag}`,
      startsInSeconds: 3600,
    },
  );
  await archiveRoom(request, baseURL, noRiverRoom.id, "admin_cancelled");
  const noRiverExport = await fetchRoomExport(request, baseURL, noRiverRoom.id);
  expect(noRiverExport.schemaVersion).toBe(7);
  expectMapGroupConfiguration(noRiverExport.mapGroup, {
    ...threeConditionOptions,
    river: "none",
  });

  const verticalRoom = await createPublishedRoom(
    request,
    baseURL,
    verticalMaterials,
    {
      label: `纵向条件-${tag}`,
      startsInSeconds: 3600,
    },
  );
  await archiveRoom(request, baseURL, verticalRoom.id, "admin_cancelled");
  const verticalExport = await fetchRoomExport(
    request,
    baseURL,
    verticalRoom.id,
  );
  expect(verticalExport.schemaVersion).toBe(7);
  expectMapGroupConfiguration(verticalExport.mapGroup, {
    ...threeConditionOptions,
    river: "vertical",
  });

  const playerRoom = await createPublishedRoom(
    request,
    baseURL,
    horizontalMaterials,
    {
      label: `横向玩家权重-${tag}`,
      startsInSeconds: 25,
    },
  );
  const playerEntries = roomRoster("连续玩家", 1);
  const playerSession = await startGameSession(
    browser,
    playerRoom.id,
    playerEntries,
  );
  const {
    contextOne: playerContextOne,
    contextTwo: playerContextTwo,
    pageOne: playerPageOne,
    pageTwo: playerPageTwo,
  } = playerSession;
  const playerKeys = await resolvePlayerKeys(playerPageOne, playerPageTwo);

  await expectFreshTurn(playerPageOne);
  await expectFreshTurn(playerPageTwo);

  const segmentPanel = playerPageOne.getByTestId("segments-panel");
  await expect(segmentPanel.getByTestId("segments-title")).toHaveText(
    "集合区权重",
  );
  await expect(playerPageOne.getByTestId("undo-selection")).toHaveCount(0);
  await expect(playerPageOne.getByRole("button", { name: "撤销" })).toHaveCount(
    0,
  );
  await expectSelectionCount(playerPageOne, 0, 3);
  const layoutZero = await measureGameLayout(playerPageOne);
  expect(
    Math.abs(layoutZero.boardCenter - layoutZero.mainCenter),
  ).toBeLessThanOrEqual(1);

  await addSegments(playerPageOne, [CROSS_SEGMENTS[0]]);
  await expectSelectionCount(playerPageOne, 1, 3);
  await expect(segmentPanel.getByTestId("segments-title")).toHaveText(
    "集合区权重",
  );
  await expect(playerPageOne.getByTestId("undo-selection")).toHaveCount(0);
  await expect(segmentPanel).toContainText("集合区权重");
  await expect(segmentPanel).not.toContainText("→");
  await expect(segmentPanel).not.toContainText("归一化");
  await expectWeightValues(playerPageOne, ["100"]);
  await expect(weightInputs(playerPageOne).nth(0)).not.toBeEditable();
  await expect(
    segmentPanel.locator('[data-testid^="segment-ratio-"]'),
  ).toHaveCount(0);
  await expect(segmentPanel.locator(".exp-weight-unit")).toHaveCount(1);
  await expect(segmentPanel.locator(".exp-weight-unit")).toHaveText("%");
  const layoutOne = await measureGameLayout(playerPageOne);
  await expect(playerPageOne.locator(".exp-hint")).toHaveText("已选择1个集合区");
  expect(Math.abs(layoutOne.panelTop - layoutZero.panelTop)).toBeLessThanOrEqual(1);
  expect(layoutOne.panelHeight).toBeGreaterThan(layoutZero.panelHeight);
  expect(
    Math.abs(layoutOne.boardCenter - layoutOne.mainCenter),
  ).toBeLessThanOrEqual(1);

  await addSegments(playerPageOne, [CROSS_SEGMENTS[1]]);
  await expectSelectionCount(playerPageOne, 2, 3);
  const indices = segmentPanel.locator(".exp-segment-index");
  await expect(indices).toHaveText(["1", "2"]);
  await expect(playerPageOne.locator(".exp-hint")).toHaveText("已选择2个集合区");
  await expectWeightValues(playerPageOne, ["50", "50"]);
  await expect(
    segmentPanel.locator('[data-testid^="segment-ratio-"]'),
  ).toHaveCount(0);
  await expect(segmentPanel.locator(".exp-weight-unit")).toHaveCount(2);
  await expect(segmentPanel.locator(".exp-weight-unit")).toHaveText(["%", "%"]);
  const playerInputs = weightInputs(playerPageOne);
  await expect(playerInputs.nth(0)).toHaveAccessibleName(/1/);
  await expect(playerInputs.nth(1)).toHaveAccessibleName(/2/);
  for (const n of [1, 2]) {
    const controls = [
      indices.nth(n - 1),
      segmentPanel.getByTestId(`segment-weight-${n}`),
      segmentPanel.locator(".exp-weight-unit").nth(n - 1),
      segmentPanel.getByRole("button", { name: `删除第 ${n} 条` }),
    ];
    const boxes = await Promise.all(controls.map(async (item) => {
      const box = await item.boundingBox();
      if (!box) throw new Error("集合区权重控件不可见");
      return box;
    }));
    const [index, input, unit, remove] = boxes;
    expect(index.x + index.width).toBeLessThanOrEqual(input.x);
    expect(input.x + input.width).toBeLessThanOrEqual(unit.x);
    expect(unit.x + unit.width).toBeLessThanOrEqual(remove.x);
    const centerY = input.y + input.height / 2;
    for (const box of boxes) {
      expect(Math.abs(box.y + box.height / 2 - centerY)).toBeLessThanOrEqual(1);
    }
  }
  // 交叉选区的起始格仅边框使用卡片的纯色，格内左上角应透出地表。
  const colors = await indices.evaluateAll((items) =>
    items.map((item) => getComputedStyle(item).backgroundColor),
  );
  await expect.poll(() =>
    playerPageOne.getByTestId("game-canvas").evaluate(
      (element, { segments, rows, cols }) => {
        const canvas = element as HTMLCanvasElement;
        const ctx = canvas.getContext("2d")!;
        const w = canvas.width / cols;
        const h = canvas.height / rows;
        return segments.map(({ start }) => {
          const x = (start % cols) * w;
          const y = Math.floor(start / cols) * h;
          const pixel = (dx: number, dy: number) => {
            const [r, g, b] = ctx.getImageData(x + dx, y + dy, 1, 1).data;
            return `rgb(${r}, ${g}, ${b})`;
          };
          const border = pixel(w / 2, 2 * window.devicePixelRatio);
          const corner = pixel(w * 0.1, h * 0.17);
          return { border, cornerMatchesBorder: corner === border };
        });
      },
      { segments: CROSS_SEGMENTS, rows: ROWS, cols: COLS },
    ),
  ).toEqual(colors.map((border) => ({ border, cornerMatchesBorder: false })));
  // 两条：修改任意一条，另一条立即补足 100；空值和非法输入禁止提交。
  await playerInputs.nth(0).fill("70");
  await expectWeightValues(playerPageOne, ["70", "30"]);
  await playerInputs.nth(1).fill("20");
  await expectWeightValues(playerPageOne, ["80", "20"]);
  await playerInputs.nth(0).fill("70");
  await expectWeightValues(playerPageOne, ["70", "30"]);
  const playerButtonOne = playerPageOne.getByTestId("confirm-selection");
  await expect(playerButtonOne).toBeEnabled();
  for (const invalid of ["", "101", "-1", "1.5"]) {
    await playerInputs.nth(0).fill(invalid);
    await expect(playerButtonOne).toBeDisabled();
  }
  await playerInputs.nth(0).fill("70");
  await expectWeightValues(playerPageOne, ["70", "30"]);
  await expect(playerButtonOne).toBeEnabled();
  const layoutTwo = await measureGameLayout(playerPageOne);
  expect(Math.abs(layoutTwo.panelTop - layoutZero.panelTop)).toBeLessThanOrEqual(1);
  expect(layoutTwo.panelHeight).toBeGreaterThan(layoutOne.panelHeight);
  expect(
    Math.abs(layoutTwo.boardCenter - layoutTwo.mainCenter),
  ).toBeLessThanOrEqual(1);

  // 三条：均分余数按顺序给前几条；编辑时其余按原占比最大余数分配；其余全零时均分。
  await addSegments(playerPageOne, [{ start: 0, end: 6 }]);
  await expectSelectionCount(playerPageOne, 3, 3);
  await expectWeightValues(playerPageOne, ["34", "33", "33"]);
  const layoutThree = await measureGameLayout(playerPageOne);
  expect(
    Math.abs(layoutThree.panelTop - layoutZero.panelTop),
  ).toBeLessThanOrEqual(1);
  expect(layoutThree.panelHeight).toBeGreaterThan(layoutTwo.panelHeight);
  expect(
    Math.abs(layoutThree.boardCenter - layoutThree.mainCenter),
  ).toBeLessThanOrEqual(1);
  const playerInputsThree = weightInputs(playerPageOne);
  await playerInputsThree.nth(0).fill("60");
  await expectWeightValues(playerPageOne, ["60", "20", "20"]);
  await playerInputsThree.nth(0).fill("100");
  await expectWeightValues(playerPageOne, ["100", "0", "0"]);
  await playerInputsThree.nth(1).focus();
  await playerInputsThree.nth(0).focus();
  await playerInputsThree.nth(0).fill("0");
  await expectWeightValues(playerPageOne, ["0", "50", "50"]);
  await expect(playerButtonOne).toBeEnabled();

  // 删除后重新均分，三条为 34/33/33。
  await playerPageOne
    .getByRole("button", { name: "删除第 3 条" })
    .click();
  await expectSelectionCount(playerPageOne, 2, 3);
  await expectWeightValues(playerPageOne, ["50", "50"]);
  await addSegments(playerPageOne, [{ start: 0, end: 6 }]);
  await expectSelectionCount(playerPageOne, 3, 3);
  await expectWeightValues(playerPageOne, ["34", "33", "33"]);

  // 逐个键入多位数时，其余比例按聚焦时的 34/33 计算，不随中间结果漂移。
  const thirdInput = weightInputs(playerPageOne).nth(2);
  await thirdInput.focus();
  await thirdInput.fill("");
  await expect(playerButtonOne).toBeDisabled();
  await thirdInput.press("1");
  await expectWeightValues(playerPageOne, ["50", "49", "1"]);
  await expect(playerButtonOne).toBeEnabled();
  await thirdInput.press("0");
  await expectWeightValues(playerPageOne, ["46", "44", "10"]);

  await playerPageOne
    .getByRole("button", { name: "删除第 3 条" })
    .click();
  await expectSelectionCount(playerPageOne, 2, 3);
  await expectWeightValues(playerPageOne, ["50", "50"]);
  const playerInputsTwo = weightInputs(playerPageOne);
  await expect(playerInputsTwo.nth(0)).toHaveAccessibleName(/1/);
  await expect(playerInputsTwo.nth(1)).toHaveAccessibleName(/2/);
  await playerInputsTwo.nth(0).fill("70");
  await expectWeightValues(playerPageOne, ["70", "30"]);
  await expect(playerButtonOne).toBeEnabled();
  await playerButtonOne.click();
  await expect(playerButtonOne).toHaveText("若要修改，请直接操作地图");
  await expect(playerButtonOne).toBeDisabled();

  const initialPending = await waitForPendingSubmission(
    request,
    baseURL,
    playerRoom.id,
    playerKeys.keyOne,
    [
      { start: 22, end: 26, weight: 70 },
      { start: 10, end: 38, weight: 30 },
    ],
  );
  expect(initialPending.selections).toEqual(CROSS_CELLS);
  expect(initialPending.normalizedWeights?.[0]).toBeCloseTo(0.7, 10);
  expect(initialPending.normalizedWeights?.[1]).toBeCloseTo(0.3, 10);

  await playerPageOne.reload();
  await waitForBoard(playerPageOne);
  await expect(playerButtonOne).toHaveText("若要修改，请直接操作地图", {
    timeout: 30000,
  });
  await expect(playerButtonOne).toBeDisabled();
  await expectWeightValues(playerPageOne, ["70", "30"]);

  await weightInputs(playerPageOne).nth(0).fill("60");
  await expectWeightValues(playerPageOne, ["60", "40"]);
  await expect(playerPageOne.locator(".exp-hint")).toHaveText("已选择2个集合区");
  await expect(playerButtonOne).toHaveText("确认修改");
  await expect(playerButtonOne).toBeEnabled();
  await playerButtonOne.click();
  await expect(playerButtonOne).toHaveText("若要修改，请直接操作地图");
  await expect(playerButtonOne).toBeDisabled();

  const modifiedPending = await waitForPendingSubmission(
    request,
    baseURL,
    playerRoom.id,
    playerKeys.keyOne,
    [
      { start: 22, end: 26, weight: 60 },
      { start: 10, end: 38, weight: 40 },
    ],
  );
  expect(modifiedPending.normalizedWeights?.[0]).toBeCloseTo(0.6, 10);
  expect(modifiedPending.normalizedWeights?.[1]).toBeCloseTo(0.4, 10);
  expect(modifiedPending.submittedAt).toBeTruthy();
  expect(Date.parse(modifiedPending.submittedAt ?? "")).toBeGreaterThanOrEqual(
    Date.parse(initialPending.submittedAt ?? ""),
  );

  await playerPageOne.reload();
  await waitForBoard(playerPageOne);
  await expect(playerButtonOne).toHaveText("若要修改，请直接操作地图", {
    timeout: 30000,
  });
  await expect(playerButtonOne).toBeDisabled();
  await expectWeightValues(playerPageOne, ["60", "40"]);
  await expect(segmentPanel.locator(".exp-weight-unit")).toHaveCount(2);
  await expect(segmentPanel).not.toContainText("归一化");

  await expect(weightInputs(playerPageTwo)).toHaveCount(0);
  await expect(playerPageTwo.getByTestId("confirm-selection")).toHaveText(
    "确认选择",
  );

  await installRoundTiming(playerPageOne);
  await installRoundTiming(playerPageTwo);

  await addSegments(playerPageTwo, CROSS_SEGMENTS);
  await expectSelectionCount(playerPageTwo, 2, 3);
  await expectWeightValues(playerPageTwo, ["50", "50"]);
  await expect(playerPageTwo.locator(".exp-weight-unit")).toHaveCount(2);
  await clickConfirm(playerPageTwo);
  const playerButtonTwo = playerPageTwo.getByTestId("confirm-selection");
  await expect(playerButtonTwo).toHaveText("若要修改，请直接操作地图");
  await expect(playerButtonTwo).toBeDisabled();

  const playerRoundOne = await resolveRoundAndCheck({
    request,
    baseURL,
    roomId: playerRoom.id,
    pageOne: playerPageOne,
    pageTwo: playerPageTwo,
    round: 1,
    grain: true,
    resolvedSoFar: 1,
  });
  expect(playerRoundOne.hasCombat).toBe(false);
  expect(playerRoundOne.hasLoss).toBe(true);
  expect(playerRoundOne.expectedMs).toBe(4300);
  expect(playerRoundOne.turn.segments[playerKeys.keyOne]).toEqual([
    { start: 22, end: 26, weight: 60 },
    { start: 10, end: 38, weight: 40 },
  ]);
  expect(playerRoundOne.turn.segments[playerKeys.keyTwo]).toEqual([
    { start: 22, end: 26, weight: 50 },
    { start: 10, end: 38, weight: 50 },
  ]);
  expect(playerRoundOne.turn.normalizedWeights[playerKeys.keyOne]?.[0]).toBeCloseTo(
    0.6,
    10,
  );
  expect(playerRoundOne.turn.normalizedWeights[playerKeys.keyOne]?.[1]).toBeCloseTo(
    0.4,
    10,
  );
  expect(playerRoundOne.turn.normalizedWeights[playerKeys.keyTwo]).toEqual([
    0.5, 0.5,
  ]);
  expect(playerRoundOne.turn.selections[playerKeys.keyOne]).toEqual(CROSS_CELLS);
  expect(playerRoundOne.turn.selections[playerKeys.keyTwo]).toEqual(CROSS_CELLS);
  expectSubmissionTimeWithin(
    playerRoundOne.turn.submittedAt[playerKeys.keyOne],
    modifiedPending.submittedAt,
  );

  let playerRound = 1;
  let playerCombatTurn: ExportedTurn | null = null;
  for (
    let round = 2;
    round <= MAX_ROUNDS && playerCombatTurn === null;
    round += 1
  ) {
    await Promise.all([
      expectFreshTurn(playerPageOne),
      expectFreshTurn(playerPageTwo),
    ]);
    await Promise.all([
      addSegments(playerPageOne, CROSS_SEGMENTS),
      addSegments(playerPageTwo, CROSS_SEGMENTS),
    ]);
    await Promise.all([
      expectSelectionCount(playerPageOne, 2, 3),
      expectSelectionCount(playerPageTwo, 2, 3),
    ]);
    await Promise.all([
      expectWeightValues(playerPageOne, ["50", "50"]),
      expectWeightValues(playerPageTwo, ["50", "50"]),
    ]);
    if (round === 2 || round === 3) {
      // 在对方确认前，分别修改权重和仅选中新集合区起点。
      await clickConfirm(playerPageOne);
      const confirmed = CROSS_SEGMENTS.map((segment) => ({ ...segment, weight: 50 }));
      await waitForPendingSubmission(request, baseURL, playerRoom.id, playerKeys.keyOne, confirmed);
      if (round === 2) {
        // 先修改再恢复 50/50，保留“确认修改”状态并保持兵力一致。
        const inputs = weightInputs(playerPageOne);
        await inputs.nth(0).fill("40");
        await expectWeightValues(playerPageOne, ["40", "60"]);
        await expect(playerButtonOne).toBeEnabled();
        await inputs.nth(0).fill("50");
        await expectWeightValues(playerPageOne, ["50", "50"]);
        await expect(playerButtonOne).toBeEnabled();
      } else {
        await clickBoardCell(playerPageOne, 0, ROWS, COLS);
        await expect(playerPageOne.locator(".exp-hint")).toContainText("终点");
        await expect(playerButtonOne).toBeDisabled();
      }
      await clickConfirm(playerPageTwo);
      await waitForPendingSubmission(request, baseURL, playerRoom.id, playerKeys.keyTwo, confirmed);
      const pendingTrial = firstTrial(await fetchRoomExport(request, baseURL, playerRoom.id));
      expect(latestResolvedTurn(pendingTrial).round).toBe(round - 1);
      expect(pendingTrial.pendingTurn?.submissions?.[playerKeys.keyOne]?.segments).toEqual(confirmed);
      if (round === 2) {
        await expectWeightValues(playerPageOne, ["50", "50"]);
      } else {
        await playerPageOne.keyboard.press("Escape");
        await expectSelectionCount(playerPageOne, 2, 3);
      }
      await expect(playerButtonOne).toHaveText("确认修改");
      await clickConfirm(playerPageOne);
    } else {
      await Promise.all([clickConfirm(playerPageOne), clickConfirm(playerPageTwo)]);
    }
    const result = await resolveRoundAndCheck({
      request,
      baseURL,
      roomId: playerRoom.id,
      pageOne: playerPageOne,
      pageTwo: playerPageTwo,
      round,
      grain: true,
      resolvedSoFar: round,
    });
    expect(result.turn.selections[playerKeys.keyOne]).toEqual(CROSS_CELLS);
    expect(result.turn.selections[playerKeys.keyTwo]).toEqual(CROSS_CELLS);
    if (round === 2 || round === 3) {
      expect(result.turn.segments[playerKeys.keyOne]).toEqual(
        CROSS_SEGMENTS.map((segment) => ({ ...segment, weight: 50 })),
      );
    }
    if (result.hasCombat) {
      expect(result.hasLoss).toBe(true);
      expect(result.expectedMs).toBe(5800);
      playerCombatTurn = result.turn;
    } else {
      expect(result.expectedMs).toBe(4300);
    }
    playerRound = round;
  }
  expect(playerCombatTurn).not.toBeNull();
  expect(playerCombatTurn?.warLocation.length).toBeGreaterThan(0);
  expect(playerCombatTurn?.resultDisplayMs).toBe(5800);
  expect(playerRound).toBeGreaterThanOrEqual(4);

  await Promise.all([playerContextOne.close(), playerContextTwo.close()]);
  await archiveRoom(request, baseURL, playerRoom.id, "admin_aborted");
  const playerExport = await fetchRoomExport(request, baseURL, playerRoom.id);
  expect(playerExport.schemaVersion).toBe(7);
  expect(playerExport.room.archiveReason).toBe("admin_aborted");
  expectMapGroupConfiguration(playerExport.mapGroup, {
    ...threeConditionOptions,
    river: "horizontal",
  });
  const playerTrial = firstTrial(playerExport);
  expect(playerTrial.mechanics.rules).toEqual(playerRuleValues());
  expect(playerTrial.mechanics.movement).toBe("continuous");
  expect(playerTrial.mechanics.logistics).toBe("dynamic6");
  expect(playerTrial.turns.filter((item) => item.round > 0)).toHaveLength(
    playerRound,
  );
  const exportedPlayerRoundOne = roundTurn(playerTrial, 1);
  expect(exportedPlayerRoundOne.segments[playerKeys.keyOne]).toEqual([
    { start: 22, end: 26, weight: 60 },
    { start: 10, end: 38, weight: 40 },
  ]);
  expectSubmissionTimeWithin(
    exportedPlayerRoundOne.submittedAt[playerKeys.keyOne],
    modifiedPending.submittedAt,
  );
  expect(exportedPlayerRoundOne.resultDisplayMs).toBe(4300);
  expect(exportedPlayerRoundOne.warLocation).toEqual([]);
  const exportedPlayerCombat = roundTurn(playerTrial, playerRound);
  expect(exportedPlayerCombat.resultDisplayMs).toBe(5800);
  expect(exportedPlayerCombat.warLocation.length).toBeGreaterThan(0);
  expectTurnLedger(exportedPlayerCombat, true);
  await expectAnalysisZip(request, baseURL, playerRoom.id);

  expectMapGroupConfiguration(verticalExport.mapGroup, {
    ...threeConditionOptions,
    river: "vertical",
  });
  expect(noRiverExport.mapGroup.gameRuleProfile.versionId).toBe(
    playerExport.mapGroup.gameRuleProfile.versionId,
  );
  expect(verticalExport.mapGroup.gameRuleProfile.versionId).toBe(
    playerExport.mapGroup.gameRuleProfile.versionId,
  );
  expect(noRiverExport.mapGroup.presentation).toEqual(
    playerExport.mapGroup.presentation,
  );
  expect(verticalExport.mapGroup.presentation).toEqual(
    playerExport.mapGroup.presentation,
  );
  expect(singleMap(noRiverExport.mapGroup).surface).toEqual(
    singleMap(playerExport.mapGroup).surface,
  );
  expect(singleMap(verticalExport.mapGroup).surface).toEqual(
    singleMap(playerExport.mapGroup).surface,
  );
  expect(noRiverExport.mapGroup.gameRuleProfile.profileId).toBe(
    playerExport.mapGroup.gameRuleProfile.profileId,
  );
  expect([noRiverExport.mapGroup.factors.river, playerExport.mapGroup.factors.river, verticalExport.mapGroup.factors.river]).toEqual([
    "none",
    "horizontal",
    "vertical",
  ]);
  expect([
    singleMap(noRiverExport.mapGroup).divider,
    singleMap(playerExport.mapGroup).divider,
    singleMap(verticalExport.mapGroup).divider,
  ]).toEqual([
    { type: "none", direction: null, assetId: null },
    { type: "river", direction: "horizontal", assetId: null },
    { type: "river", direction: "vertical", assetId: null },
  ]);

  const equalRoom = await createPublishedRoom(
    request,
    baseURL,
    equalMaterials,
    {
      label: `纵向固定等权-${tag}`,
      startsInSeconds: 25,
    },
  );
  const equalEntries = roomRoster("连续等权", 3);
  const equalSession = await startGameSession(
    browser,
    equalRoom.id,
    equalEntries,
  );
  const {
    contextOne: equalContextOne,
    contextTwo: equalContextTwo,
    pageOne: equalPageOne,
    pageTwo: equalPageTwo,
  } = equalSession;
  const equalKeys = await resolvePlayerKeys(equalPageOne, equalPageTwo);
  await installRoundTiming(equalPageOne);
  await installRoundTiming(equalPageTwo);

  await expectFreshTurn(equalPageOne);
  await expectFreshTurn(equalPageTwo);
  await expect(weightInputs(equalPageOne)).toHaveCount(0);
  await expect(weightInputs(equalPageTwo)).toHaveCount(0);

  await addSegments(equalPageOne, THREE_SEGMENTS);
  await expectSelectionCount(equalPageOne, 3, 3);
  await expect(equalPageOne.locator(".exp-hint")).toHaveText("已选择3个集合区");
  await expect(weightInputs(equalPageOne)).toHaveCount(0);
  await expect(equalPageOne.getByTestId("segments-panel")).toContainText(
    "集合区权重",
  );
  await expect(
    equalPageOne.getByTestId("segments-panel").getByTestId("segments-title"),
  ).toHaveText("集合区权重");
  await expect(equalPageOne.getByTestId("undo-selection")).toHaveCount(0);
  await expectEqualPercentages(equalPageOne, [
    "33.33%",
    "33.33%",
    "33.33%",
  ]);
  await expect(
    equalPageOne.getByTestId("segments-panel"),
  ).not.toContainText("归一化");

  await addSegments(equalPageOne, [{ start: 0, end: 6 }]);
  await expectSelectionCount(equalPageOne, 3, 3);
  await expect(weightInputs(equalPageOne)).toHaveCount(0);
  const equalButtonOne = equalPageOne.getByTestId("confirm-selection");
  await expect(equalButtonOne).toBeEnabled();
  await equalButtonOne.click();
  await expect(equalButtonOne).toHaveText("若要修改，请直接操作地图");
  await expect(equalButtonOne).toBeDisabled();

  await addSegments(equalPageTwo, CROSS_SEGMENTS);
  await expectSelectionCount(equalPageTwo, 2, 3);
  await expect(weightInputs(equalPageTwo)).toHaveCount(0);
  await expectEqualPercentages(equalPageTwo, [/^50(?:\.00)?%$/, /^50(?:\.00)?%$/]);
  await clickConfirm(equalPageTwo);
  const equalButtonTwo = equalPageTwo.getByTestId("confirm-selection");
  await expect(equalButtonTwo).toHaveText("若要修改，请直接操作地图");
  await expect(equalButtonTwo).toBeDisabled();

  const equalRoundOne = await resolveRoundAndCheck({
    request,
    baseURL,
    roomId: equalRoom.id,
    pageOne: equalPageOne,
    pageTwo: equalPageTwo,
    round: 1,
    grain: false,
    resolvedSoFar: 1,
  });
  expect(equalRoundOne.hasCombat).toBe(false);
  expect(equalRoundOne.hasLoss).toBe(false);
  expect(equalRoundOne.expectedMs).toBe(900);
  expect(equalRoundOne.turn.segments[equalKeys.keyOne]).toEqual([
    { start: 22, end: 26 },
    { start: 10, end: 38 },
    { start: 22, end: 26 },
  ]);
  expect(equalRoundOne.turn.segments[equalKeys.keyTwo]).toEqual([
    { start: 22, end: 26 },
    { start: 10, end: 38 },
  ]);
  expect(equalRoundOne.turn.normalizedWeights[equalKeys.keyOne]).toHaveLength(3);
  for (const weight of equalRoundOne.turn.normalizedWeights[equalKeys.keyOne] ?? []) {
    expect(weight).toBeCloseTo(1 / 3, 10);
  }
  expect(equalRoundOne.turn.normalizedWeights[equalKeys.keyTwo]).toEqual([
    0.5, 0.5,
  ]);
  expect(equalRoundOne.turn.selections[equalKeys.keyOne]).toEqual(CROSS_CELLS);
  expect(equalRoundOne.turn.selections[equalKeys.keyTwo]).toEqual(CROSS_CELLS);
  expect(equalRoundOne.turn.logistics).toEqual({ player1: 0, player2: 0 });
  expect(equalRoundOne.turn.logisticsByCell.player1).toEqual(
    Array.from({ length: TOTAL_CELLS }, () => 0),
  );
  expect(equalRoundOne.turn.logisticsByCell.player2).toEqual(
    Array.from({ length: TOTAL_CELLS }, () => 0),
  );

  let equalRound = 1;
  let equalCombatTurn: ExportedTurn | null = null;
  for (
    let round = 2;
    round <= MAX_ROUNDS && equalCombatTurn === null;
    round += 1
  ) {
    await Promise.all([
      expectFreshTurn(equalPageOne),
      expectFreshTurn(equalPageTwo),
    ]);
    await Promise.all([
      addSegments(equalPageOne, THREE_SEGMENTS),
      addSegments(equalPageTwo, CROSS_SEGMENTS),
    ]);
    await Promise.all([
      expectSelectionCount(equalPageOne, 3, 3),
      expectSelectionCount(equalPageTwo, 2, 3),
    ]);
    await Promise.all([
      expect(weightInputs(equalPageOne)).toHaveCount(0),
      expect(weightInputs(equalPageTwo)).toHaveCount(0),
    ]);
    await Promise.all([clickConfirm(equalPageOne), clickConfirm(equalPageTwo)]);
    const result = await resolveRoundAndCheck({
      request,
      baseURL,
      roomId: equalRoom.id,
      pageOne: equalPageOne,
      pageTwo: equalPageTwo,
      round,
      grain: false,
      resolvedSoFar: round,
    });
    expect(result.turn.segments[equalKeys.keyOne]).toEqual([
      { start: 22, end: 26 },
      { start: 10, end: 38 },
      { start: 22, end: 26 },
    ]);
    expect(result.turn.selections[equalKeys.keyOne]).toEqual(CROSS_CELLS);
    expect(result.turn.selections[equalKeys.keyTwo]).toEqual(CROSS_CELLS);
    if (result.hasCombat) {
      expect(result.expectedMs).toBe(2400);
      equalCombatTurn = result.turn;
    } else {
      expect(result.expectedMs).toBe(900);
    }
    equalRound = round;
  }
  expect(equalCombatTurn).not.toBeNull();
  expect(equalCombatTurn?.warLocation.length).toBeGreaterThan(0);
  expect(equalCombatTurn?.resultDisplayMs).toBe(2400);
  expect(equalRound).toBeGreaterThanOrEqual(4);

  await Promise.all([equalContextOne.close(), equalContextTwo.close()]);
  await archiveRoom(request, baseURL, equalRoom.id, "admin_aborted");
  const equalExport = await fetchRoomExport(request, baseURL, equalRoom.id);
  expect(equalExport.schemaVersion).toBe(7);
  expect(equalExport.room.archiveReason).toBe("admin_aborted");
  expectMapGroupConfiguration(equalExport.mapGroup, {
    river: "vertical",
    ruleVersionId: equalRule.versionId,
    weightMode: "equal",
    logisticsMode: "off",
    loss: "none",
  });
  const equalTrial = firstTrial(equalExport);
  expect(equalTrial.mechanics.rules).toEqual(equalRuleValues());
  expect(equalTrial.mechanics.movement).toBe("continuous");
  expect(equalTrial.turns.filter((item) => item.round > 0)).toHaveLength(
    equalRound,
  );
  const exportedEqualRoundOne = roundTurn(equalTrial, 1);
  expect(exportedEqualRoundOne.resultDisplayMs).toBe(900);
  expect(exportedEqualRoundOne.segments[equalKeys.keyOne]).toEqual([
    { start: 22, end: 26 },
    { start: 10, end: 38 },
    { start: 22, end: 26 },
  ]);
  expect(exportedEqualRoundOne.logistics).toEqual({ player1: 0, player2: 0 });
  const exportedEqualCombat = roundTurn(equalTrial, equalRound);
  expect(exportedEqualCombat.resultDisplayMs).toBe(2400);
  expect(exportedEqualCombat.warLocation.length).toBeGreaterThan(0);
  expect(exportedEqualCombat.logistics).toEqual({ player1: 0, player2: 0 });
  expectTurnLedger(exportedEqualCombat, false);
  await expectAnalysisZip(request, baseURL, equalRoom.id);
});
