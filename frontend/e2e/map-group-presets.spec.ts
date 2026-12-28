import { expect, test } from "@playwright/test";

import {
  adminApi,
  adminLogin,
  adminLoginPage,
  createGameRuleProfile,
  createTroopProfile,
} from "./support";

const PRESETS = [
  {
    river: "none",
    label: "7×7 草地 · 无河流",
    factorLevel: "无河流",
  },
  {
    river: "horizontal",
    label: "7×7 草地 · 横向河流",
    factorLevel: "横向河流",
  },
  {
    river: "vertical",
    label: "7×7 草地 · 纵向河流",
    factorLevel: "纵向河流",
  },
] as const;

const TROOP_ROWS = [
  { soldiersA: 10, soldiersB: 10 },
  { soldiersA: 10, soldiersB: 10 },
  { soldiersA: 10, soldiersB: 10 },
];

const UNBALANCED_TROOP_ROWS = [
  { soldiersA: 10, soldiersB: 10 },
  { soldiersA: 12, soldiersB: 10 },
];

interface SavedMapGroup {
  id: string;
  name: string;
  mode: string;
  rows: number;
  cols: number;
  spawns: { A: number; B: number };
  formalTrials: number;
  practiceTurnCap: number;
  formalTurnCap: number;
  factors: Record<string, string>;
  gameRuleProfile: {
    versionId: string | null;
    selectionMode: string;
    selectionLimit: number | null;
    weightMode: string | null;
    logisticsMode: string;
  };
  presentation: {
    selection: { type: string; version: number };
    combat: { type: string; version: number };
    loss: { type: string; version: number };
    playbackSpeed: number;
  };
  profile: {
    versionId: string;
    name: string;
  };
  maps: {
    slot: string;
    name: string;
    description: string;
    factorLevel: string;
    surface: { type: string; seed?: number; version?: number };
    divider: {
      type: string;
      direction: string | null;
      assetId: string | null;
    };
  }[];
}

test("三个 7×7 草地预设只填入背景配置并沿用当前规则与均势兵力方案", async ({
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(180_000);
  if (!baseURL) throw new Error("baseURL missing");
  await adminLogin(request, baseURL);
  const rule = await createGameRuleProfile(request, baseURL, {
    name: `预设绑定规则-${Date.now()}`,
    selectionMode: "continuous",
    selectionLimit: 2,
    weightMode: "player",
    logisticsMode: "dynamic6",
  });
  const profileVersionId = await createTroopProfile(
    request,
    baseURL,
    TROOP_ROWS,
  );
  const unbalancedProfileVersionId = await createTroopProfile(
    request,
    baseURL,
    UNBALANCED_TROOP_ROWS,
  );

  await adminLoginPage(page);
  let mapGroupPostCount = 0;
  page.on("request", (requestEvent) => {
    if (
      requestEvent.method() === "POST" &&
      new URL(requestEvent.url()).pathname === "/admin/api/map-groups"
    ) {
      mapGroupPostCount += 1;
    }
  });

  let sharedSeed: number | null = null;
  let sharedRuleVersionId: string | null = null;
  let sharedProfileVersionId: string | null = null;
  let manualProfileOverrideChecked = false;

  for (const preset of PRESETS) {
    await page.goto("/admin/map-groups");
    await expect(
      page.getByRole("heading", { name: "地图组", exact: true }),
    ).toBeVisible({ timeout: 20000 });
    await page.getByTestId("map-group-create").click();
    await expect(
      page.getByTestId("map-group-experiment-presets"),
    ).toBeVisible();
    await page.getByTestId("map-group-game-rule").selectOption(rule.id);
    await expect(page.getByTestId("map-group-game-rule")).toHaveValue(rule.id);

    const postsBeforePreset = mapGroupPostCount;
    const presets = page.getByRole("button", { name: "地图预设（可选）" });
    await expect(presets).toHaveAttribute("aria-expanded", "false");
    await presets.click();
    await expect(page.locator(".admin-map-preset-actions img")).toHaveCount(3);
    await page
      .getByRole("button", { name: preset.label, exact: true })
      .click();
    await expect(presets).toHaveAttribute("aria-expanded", "false");
    expect(mapGroupPostCount).toBe(postsBeforePreset);

    await expect(page.getByTestId("map-group-description")).toHaveValue("草地");
    await expect(page.getByTestId("map-group-factor-level")).toHaveValue(
      preset.factorLevel,
    );
    await expect(page.getByTestId("map-group-mode")).toHaveValue("both");
    await expect(page.getByTestId("map-group-rows")).toHaveValue("7");
    await expect(page.getByTestId("map-group-cols")).toHaveValue("7");
    await expect(page.getByTestId("map-group-surface-type")).toHaveValue(
      "grass",
    );
    const seedValue = Number(
      await page.getByTestId("map-group-grass-seed").inputValue(),
    );
    if (sharedSeed === null) {
      sharedSeed = seedValue;
    } else {
      expect(seedValue).toBe(sharedSeed);
    }
    await expect(page.getByTestId("map-group-divider-type")).toHaveValue(
      preset.river,
    );
    await expect(page.getByTestId("map-group-factor-key-0")).toHaveValue(
      "river",
    );
    await expect(page.getByTestId("map-group-factor-value-0")).toHaveValue(
      preset.river,
    );
    await expect(page.getByText("出生格 A · 8", { exact: true })).toBeVisible();
    await expect(page.getByText("出生格 B · 40", { exact: true })).toBeVisible();
    await expect(page.getByTestId("map-group-practice-turn-cap")).toHaveValue(
      "22",
    );
    await expect(page.getByTestId("map-group-formal-turn-cap")).toHaveValue(
      "22",
    );
    await expect(page.getByTestId("map-group-playback-speed")).toHaveValue(
      "slow",
    );
    await expect(page.getByTestId("map-group-combat-effect")).toHaveValue(
      "fire",
    );
    await expect(page.getByTestId("map-group-loss-effect")).toHaveValue(
      "grain",
    );
    const ruleSummary = page.getByTestId("map-group-rule-summary");
    await expect(ruleSummary).toContainText("连续集合区");
    await expect(ruleSummary).toContainText("每回合最多 2 条");
    await expect(ruleSummary).toContainText("玩家调整权重");
    await expect(ruleSummary).toContainText("动态耗损 · 耗损常数 6");
    await expect(page.getByTestId("map-group-game-rule")).toHaveValue(rule.id);
    await expect(page.getByTestId("map-group-profile")).toHaveValue(
      profileVersionId,
    );
    if (!manualProfileOverrideChecked) {
      await page
        .getByTestId("map-group-profile")
        .selectOption(unbalancedProfileVersionId);
      await expect(page.getByTestId("map-group-profile")).toHaveValue(
        unbalancedProfileVersionId,
      );
      await page.getByTestId("map-group-profile").selectOption(profileVersionId);
      await expect(page.getByTestId("map-group-profile")).toHaveValue(
        profileVersionId,
      );
      manualProfileOverrideChecked = true;
    }
    await expect(
      page.locator(".admin-name-preview-list code"),
    ).toHaveText(`草地-7*7-${preset.factorLevel}-Both`);
    await expect(page.getByTestId("map-group-description")).toBeEditable();
    await expect(page.getByTestId("map-group-factor-level")).toBeEditable();
    await expect(page.getByTestId("map-group-grass-seed")).toBeEditable();
    await expect(page.getByTestId("map-group-divider-type")).toBeEnabled();

    const responsePromise = page.waitForResponse(
      (response) =>
        response.url().endsWith("/admin/api/map-groups") &&
        response.request().method() === "POST",
    );
    await page.getByTestId("map-group-save").click();
    const response = await responsePromise;
    expect(response.ok()).toBeTruthy();
    expect(mapGroupPostCount).toBe(postsBeforePreset + 1);
    const body = response.request().postDataJSON() as Record<string, any>;
    expect(body.mode).toBe("both");
    expect(body.rows).toBe(7);
    expect(body.cols).toBe(7);
    expect(body.spawns).toEqual({ A: 8, B: 40 });
    expect(body.factors).toEqual({ river: preset.river });
    expect(body.gameRuleProfileVersionId).toBe(rule.id);
    expect(body.maxSelectionCells).toBeUndefined();
    expect(body.troopProfileVersionId).toBe(profileVersionId);
    expect(body.formalTrials).toBe(2);
    expect(body.practiceTurnCap).toBe(22);
    expect(body.formalTurnCap).toBe(22);
    expect(body.presentation).toEqual({
      selection: { type: "segments", version: 1 },
      combat: { type: "fire", version: 1 },
      loss: { type: "grain", version: 1 },
      playbackSpeed: 0.5,
    });
    expect(body.maps).toHaveLength(1);
    expect(body.maps[0].slot).toBe("Both");
    expect(body.maps[0].description).toBe("草地");
    expect(body.maps[0].factorLevel).toBe(preset.factorLevel);
    expect(body.maps[0].surface).toEqual({
      type: "grass",
      seed: sharedSeed,
      version: 1,
    });
    expect(body.maps[0].divider).toEqual(
      preset.river === "none"
        ? { type: "none" }
        : { type: "river", orientation: preset.river },
    );

    const created = (await response.json()) as { mapGroup: { id: string } };
    const saved = await adminApi<{ mapGroup: SavedMapGroup }>(
      request,
      baseURL,
      "GET",
      `/admin/api/map-groups/${created.mapGroup.id}`,
    );
    const group = saved.mapGroup;
    expect(group.name).toBe(`草地-7*7-${preset.factorLevel}`);
    expect(group.mode).toBe("both");
    expect(group.rows).toBe(7);
    expect(group.cols).toBe(7);
    expect(group.spawns).toEqual({ A: 8, B: 40 });
    expect(group.formalTrials).toBe(2);
    expect(group.practiceTurnCap).toBe(22);
    expect(group.formalTurnCap).toBe(22);
    expect(group.factors).toEqual({ river: preset.river });
    expect(group.gameRuleProfile).toMatchObject({
      versionId: rule.id,
      selectionMode: "continuous",
      selectionLimit: 2,
      weightMode: "player",
      logisticsMode: "dynamic6",
    });
    expect("rules" in group.gameRuleProfile).toBe(false);
    expect(group.profile.versionId).toBe(profileVersionId);
    expect(group.presentation).toEqual({
      selection: { type: "segments", version: 1 },
      combat: { type: "fire", version: 1 },
      loss: { type: "grain", version: 1 },
      playbackSpeed: 0.5,
    });
    expect(group.maps[0].name).toBe(
      `草地-7*7-${preset.factorLevel}-Both`,
    );
    expect(group.maps[0].surface).toEqual({
      type: "grass",
      seed: sharedSeed,
      version: 1,
    });
    expect(group.maps[0].divider).toEqual({
      type: preset.river === "none" ? "none" : "river",
      direction: preset.river === "none" ? null : preset.river,
      assetId: null,
    });

    if (sharedRuleVersionId === null) {
      sharedRuleVersionId = group.gameRuleProfile.versionId;
    } else {
      expect(group.gameRuleProfile.versionId).toBe(sharedRuleVersionId);
    }
    if (sharedProfileVersionId === null) {
      sharedProfileVersionId = group.profile.versionId;
    } else {
      expect(group.profile.versionId).toBe(sharedProfileVersionId);
    }
  }

  expect(sharedSeed).not.toBeNull();
  expect(sharedRuleVersionId).toBe(rule.id);
  expect(sharedProfileVersionId).toBe(profileVersionId);
});
