import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import {
  adminApi,
  adminLogin,
  adminLoginPage,
  createGameRuleProfile,
  createTroopProfile,
} from "./support";

async function transparentPng(
  page: Page,
  width: number,
  height: number,
): Promise<Buffer> {
  const base64 = await page.evaluate(
    ({ width, height }: { width: number; height: number }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      return canvas.toDataURL("image/png").split(",")[1];
    },
    { width, height },
  );
  return Buffer.from(base64, "base64");
}

test("地图组绑定游戏规则、配置草地与分割图层并预览", async ({
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(180_000);
  if (!baseURL) throw new Error("baseURL missing");
  await adminLogin(request, baseURL);
  const rule = await createGameRuleProfile(request, baseURL, {
    name: `连续规则-${Date.now()}`,
    selectionMode: "continuous",
    selectionLimit: 3,
    weightMode: "player",
    logisticsMode: "off",
  });
  const profileVersionId = await createTroopProfile(request, baseURL, [
    { soldiersA: 10, soldiersB: 10 },
    { soldiersA: 12, soldiersB: 8 },
    { soldiersA: 9, soldiersB: 11 },
  ]);

  await adminLoginPage(page);
  await page.goto("/admin/map-groups");
  await expect(
    page.getByRole("heading", { name: "地图组", exact: true }),
  ).toBeVisible({ timeout: 20000 });
  await page.getByTestId("map-group-create").click();
  await page.getByTestId("map-group-game-rule").selectOption(rule.id);
  await page.getByTestId("map-group-profile").selectOption(profileVersionId);

  await expect(page.getByTestId("map-group-rule-summary")).toContainText(
    "连续集合区",
  );
  await expect(page.getByTestId("map-group-rule-summary")).toContainText(
    "每回合最多 3 条",
  );
  await expect(page.getByTestId("map-group-rule-summary")).toContainText(
    "玩家调整权重",
  );
  await expect(page.getByTestId("map-group-rule-summary")).toContainText(
    "关闭战后耗损",
  );
  await expect(page.getByTestId("map-group-troop-summary")).toContainText(
    /练习 A\+10 · B\+10/,
  );
  await expect(page.getByTestId("map-group-troop-summary")).toContainText(
    /正式 2 A\+9 · B\+11/,
  );

  await page.getByTestId("map-group-description").fill("连续测试");
  await page.getByTestId("map-group-factor-level").fill("无边河");
  await page.getByTestId("map-group-rows").fill("5");
  await page.getByTestId("map-group-cols").fill("5");

  await page.getByTestId("map-group-surface-type").selectOption("grass");
  const seedInput = page.getByTestId("map-group-grass-seed");
  await expect(seedInput).toHaveValue("37");
  await seedInput.fill("12345");

  const previewBoard = page.getByTestId("map-group-preview-board");
  await expect(previewBoard).toHaveAttribute("aria-label", "A 玩家棋盘预览");
  await page.getByTestId("map-group-preview-role-b").click();
  await expect(previewBoard).toHaveAttribute("aria-label", "B 玩家棋盘预览");

  await page.getByTestId("map-group-divider-type").selectOption("horizontal");
  await expect(page.locator(".admin-map-preview-board")).toHaveAttribute(
    "data-divider-type",
    "river",
  );
  await expect(page.locator(".admin-map-preview-board")).toHaveAttribute(
    "data-divider-direction",
    "horizontal",
  );

  await expect(page.getByTestId("map-group-preview-segments")).toBeVisible();
  const firstWeight = page.getByTestId("map-group-preview-segment-weight-0");
  const secondWeight = page.getByTestId("map-group-preview-segment-weight-1");
  await firstWeight.fill("70");
  await expect(secondWeight).toHaveValue("30");
  await secondWeight.fill("100");
  await expect(firstWeight).toHaveValue("0");
  const percentages = page.locator(".admin-map-preview-segment-percent");
  await expect(percentages).toHaveText(["%", "%"]);

  await page.getByTestId("map-group-divider-type").selectOption("image");
  const badChooserPromise = page.waitForEvent("filechooser");
  await page.getByTestId("map-group-divider-upload").click();
  const badChooser = await badChooserPromise;
  await badChooser.setFiles({
    name: "bad-ratio.png",
    mimeType: "image/png",
    buffer: await transparentPng(page, 2, 1),
  });
  await expect(
    page.getByText("地图分割图宽高比必须为 5:5，当前为 2:1"),
  ).toBeVisible();

  const goodChooserPromise = page.waitForEvent("filechooser");
  const uploadResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/admin/api/media") &&
      response.request().method() === "POST",
  );
  await page.getByTestId("map-group-divider-upload").click();
  const goodChooser = await goodChooserPromise;
  await goodChooser.setFiles({
    name: "divider.png",
    mimeType: "image/png",
    buffer: await transparentPng(page, 1, 1),
  });
  const uploaded = (await (await uploadResponse).json()) as {
    asset: { id: string };
  };
  await expect(page.getByText("已上传分割图层")).toBeVisible();
  await expect(
    page.locator(".admin-map-preview-board img.admin-map-divider-overlay"),
  ).toHaveAttribute("src", `/media/${uploaded.asset.id}`);

  await expect(page.getByTestId("map-group-loss-effect")).toBeDisabled();
  await page.getByTestId("map-group-combat-effect").selectOption("fire");
  await page.getByTestId("map-group-playback-speed").selectOption("fast");

  const requestPromise = page.waitForRequest(
    (requestEvent) =>
      requestEvent.url().endsWith("/admin/api/map-groups") &&
      requestEvent.method() === "POST",
  );
  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/admin/api/map-groups") &&
      response.request().method() === "POST",
  );
  await page.getByTestId("map-group-save").click();
  const saveRequest = await requestPromise;
  const body = saveRequest.postDataJSON() as Record<string, any>;
  expect(body.gameRuleProfileVersionId).toBe(rule.id);
  expect(body.maxSelectionCells).toBeUndefined();
  expect(body.presentation).toEqual({
    selection: { type: "segments", version: 1 },
    combat: { type: "fire", version: 1 },
    loss: { type: "none", version: 1 },
    playbackSpeed: 2,
  });
  expect(body.maps[0].surface).toEqual({
    type: "grass",
    seed: 12345,
    version: 1,
  });
  expect(body.maps[0].divider).toEqual({
    type: "image",
    assetId: uploaded.asset.id,
  });
  const created = (await (await responsePromise).json()) as {
    mapGroup: { id: string };
  };
  await expect(page.getByText(/地图组草稿已创建/)).toBeVisible();

  const saved = await adminApi<{
    mapGroup: {
      gameRuleProfile: {
        versionId: string | null;
        selectionMode: string;
        selectionLimit: number | null;
        weightMode: string | null;
        logisticsMode: string;
      };
      presentation: unknown;
      maps: {
        surface: unknown;
        divider: { type: string; direction: string | null; assetId: string | null };
      }[];
    };
  }>(request, baseURL, "GET", `/admin/api/map-groups/${created.mapGroup.id}`);
  expect(saved.mapGroup.gameRuleProfile).toMatchObject({
    versionId: rule.id,
    selectionMode: "continuous",
    selectionLimit: 3,
    weightMode: "player",
    logisticsMode: "off",
  });
  expect(saved.mapGroup.presentation).toEqual({
    selection: { type: "segments", version: 1 },
    combat: { type: "fire", version: 1 },
    loss: { type: "none", version: 1 },
    playbackSpeed: 2,
  });
  expect(saved.mapGroup.maps[0].surface).toEqual({
    type: "grass",
    seed: 12345,
    version: 1,
  });
  expect(saved.mapGroup.maps[0].divider).toEqual({
    type: "image",
    direction: null,
    assetId: uploaded.asset.id,
  });

  const publishResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(
        `/admin/api/map-groups/${created.mapGroup.id}/publish`,
      ) && response.request().method() === "POST",
  );
  await page.getByTestId("map-group-publish").click();
  const publishDialog = page.getByRole("dialog");
  await publishDialog
    .getByRole("button", { name: "发布", exact: true })
    .click();
  await publishResponse;

  await page.getByTestId("map-group-new-version").click();
  await expect(page.getByTestId("map-group-game-rule")).toHaveValue(rule.id);
  await expect(page.getByTestId("map-group-surface-type")).toHaveValue("grass");
  await expect(page.getByTestId("map-group-grass-seed")).toHaveValue("12345");
  await expect(page.getByTestId("map-group-divider-type")).toHaveValue("image");
  await expect(
    page.locator(".admin-map-preview-board img.admin-map-divider-overlay"),
  ).toHaveAttribute("src", `/media/${uploaded.asset.id}`);
});

test("动态耗损规则锁定交战与耗损效果并校验河流尺寸", async ({
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("baseURL missing");
  await adminLogin(request, baseURL);
  const rule = await createGameRuleProfile(request, baseURL, {
    name: `耗损规则-${Date.now()}`,
    selectionMode: "discrete",
    selectionLimit: null,
    logisticsMode: "dynamic6",
  });
  const profileVersionId = await createTroopProfile(request, baseURL, [
    { soldiersA: 10, soldiersB: 10 },
    { soldiersA: 10, soldiersB: 10 },
  ]);

  await adminLoginPage(page);
  await page.goto("/admin/map-groups");
  await page.getByTestId("map-group-create").click();
  await page.getByTestId("map-group-game-rule").selectOption(rule.id);
  await page.getByTestId("map-group-profile").selectOption(profileVersionId);

  await expect(page.getByTestId("map-group-combat-effect")).toBeDisabled();
  await expect(page.getByTestId("map-group-combat-effect")).toHaveValue("fire");
  await expect(page.getByTestId("map-group-loss-effect")).toHaveValue("grain");
  await expect(page.getByTestId("map-group-playback-speed")).toHaveValue("slow");

  await page.getByTestId("map-group-description").fill("动态耗损");
  await page.getByTestId("map-group-factor-level").fill("标准");
  await page.getByTestId("map-group-rows").fill("4");
  await page.getByTestId("map-group-cols").fill("5");
  const horizontalOption = page
    .getByTestId("map-group-divider-type")
    .locator('option[value="horizontal"]');
  await expect(horizontalOption).toBeDisabled();
  await page.getByTestId("map-group-divider-type").selectOption("vertical");
  await expect(page.locator(".admin-map-preview-board")).toHaveAttribute(
    "data-divider-type",
    "river",
  );
  await expect(page.locator(".admin-map-preview-board")).toHaveAttribute(
    "data-divider-direction",
    "vertical",
  );

  const requestPromise = page.waitForRequest(
    (requestEvent) =>
      requestEvent.url().endsWith("/admin/api/map-groups") &&
      requestEvent.method() === "POST",
  );
  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/admin/api/map-groups") &&
      response.request().method() === "POST",
  );
  await page.getByTestId("map-group-save").click();
  const body = (await requestPromise).postDataJSON() as Record<string, any>;
  expect(body.presentation).toEqual({
    selection: { type: "cells", version: 1 },
    combat: { type: "fire", version: 1 },
    loss: { type: "grain", version: 1 },
    playbackSpeed: 0.5,
  });
  expect(body.maps[0].divider).toEqual({
    type: "river",
    orientation: "vertical",
  });
  const response = await responsePromise;
  expect(response.ok()).toBeTruthy();
  const created = (await response.json()) as { mapGroup: { id: string } };
  const saved = await adminApi<{
    mapGroup: {
      gameRuleProfile: {
        selectionMode: string;
        selectionLimit: number | null;
        weightMode: string | null;
        logisticsMode: string;
      };
      presentation: unknown;
    };
  }>(request, baseURL, "GET", `/admin/api/map-groups/${created.mapGroup.id}`);
  expect(saved.mapGroup.gameRuleProfile).toMatchObject({
    selectionMode: "discrete",
    selectionLimit: null,
    weightMode: null,
    logisticsMode: "dynamic6",
  });
  expect(saved.mapGroup.presentation).toEqual({
    selection: { type: "cells", version: 1 },
    combat: { type: "fire", version: 1 },
    loss: { type: "grain", version: 1 },
    playbackSpeed: 0.5,
  });
});
