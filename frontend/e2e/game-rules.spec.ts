import { expect, test } from "@playwright/test";

import { adminApi, adminLogin, adminLoginPage } from "./support";

interface RuleVersion {
  id: string;
  version: number;
  name: string;
  selectionMode: string;
  selectionLimit: number | null;
  weightMode: string | null;
  logisticsMode: string;
  logisticsConstant: number;
  status: string;
  referencedMapGroups: { id: string; name: string; version: number; status: string }[];
}

test("游戏规则方案支持连续模式默认上限、复制、发布与新建下一版本", async ({
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("baseURL missing");
  const ruleName = `规则管理-${Date.now()}`;
  await adminLogin(request, baseURL);

  await adminLoginPage(page);
  await page.goto("/admin/game-rule-profiles");
  await expect(
    page.getByRole("heading", { name: "游戏规则", exact: true }),
  ).toBeVisible({ timeout: 20000 });
  await page.getByTestId("game-rule-create").click();
  await page.getByTestId("game-rule-name").fill(ruleName);

  const limitInput = page.getByTestId("game-rule-selection-limit");
  const unlimited = page.getByTestId("game-rule-selection-unlimited");
  await expect(unlimited).toBeChecked();
  await expect(limitInput).toBeDisabled();

  await unlimited.uncheck();
  await limitInput.fill("4");
  await page.getByTestId("game-rule-mode-continuous").check();
  await expect(limitInput).toHaveValue("3");
  await expect(page.getByTestId("game-rule-weight-mode")).toBeVisible();
  await limitInput.fill("5");
  await page.getByTestId("game-rule-weight-mode").selectOption("equal");
  await page.getByTestId("game-rule-logistics-mode").selectOption("dynamic6");
  const constant = page.getByLabel("后勤耗损常数");
  await expect(constant).toHaveValue("6");
  await constant.fill("8");

  await page.getByTestId("game-rule-mode-discrete").check();
  await expect(limitInput).toHaveValue("4");
  await expect(page.getByTestId("game-rule-weight-mode")).toHaveCount(0);
  await page.getByTestId("game-rule-mode-continuous").check();
  await expect(limitInput).toHaveValue("5");
  await expect(page.getByTestId("game-rule-weight-mode")).toHaveValue("equal");

  const createdResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/admin/api/game-rule-profiles") &&
      response.request().method() === "POST",
  );
  await page.getByTestId("game-rule-save").click();
  const created = (await (await createdResponse).json()) as {
    gameRuleProfile: RuleVersion;
  };
  await expect(page.getByText(/规则方案草稿已创建/)).toBeVisible();
  expect(created.gameRuleProfile.selectionMode).toBe("continuous");
  expect(created.gameRuleProfile.selectionLimit).toBe(5);
  expect(created.gameRuleProfile.weightMode).toBe("equal");
  expect(created.gameRuleProfile.logisticsMode).toBe("dynamic6");
  expect(created.gameRuleProfile.logisticsConstant).toBe(8);

  const publishedResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(
        `/admin/api/game-rule-profiles/${created.gameRuleProfile.id}/publish`,
      ) && response.request().method() === "POST",
  );
  await page.getByTestId("game-rule-publish").click();
  const publishDialog = page.getByRole("dialog");
  await publishDialog.getByRole("button", { name: "发布", exact: true }).click();
  await publishedResponse;
  await expect(page.getByTestId("game-rule-name")).toBeDisabled();
  await expect(page.getByTestId("game-rule-preview")).toContainText(
    "战后按耗损率逐格扣减兵力。耗损率为 1 / max(8 − 距中心的格数, 2)",
  );

  const firstVersion = await adminApi<{ gameRuleProfile: RuleVersion }>(
    request,
    baseURL,
    "GET",
    `/admin/api/game-rule-profiles/${created.gameRuleProfile.id}`,
  );
  expect(firstVersion.gameRuleProfile.status).toBe("published");
  expect(firstVersion.gameRuleProfile.referencedMapGroups).toEqual([]);

  await page.getByTestId("game-rule-copy").click();
  const copyName = `${ruleName}-copy`;
  await page.getByTestId("game-rule-copy-name").fill(copyName);
  const copyResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(
        `/admin/api/game-rule-profiles/${created.gameRuleProfile.id}/copy`,
      ) && response.request().method() === "POST",
  );
  await page.getByTestId("game-rule-copy-confirm").click();
  const copied = (await (await copyResponse).json()) as {
    gameRuleProfile: RuleVersion;
  };
  expect(copied.gameRuleProfile.name).toBe(copyName);
  expect(copied.gameRuleProfile.selectionMode).toBe("continuous");
  expect(copied.gameRuleProfile.selectionLimit).toBe(5);
  expect(copied.gameRuleProfile.weightMode).toBe("equal");
  expect(copied.gameRuleProfile.logisticsMode).toBe("dynamic6");
  expect(copied.gameRuleProfile.logisticsConstant).toBe(8);
  expect(copied.gameRuleProfile.status).toBe("draft");
  await expect(page.getByTestId("game-rule-delete")).toBeVisible();

  await page.getByTestId("game-rule-delete").click();
  const deleteDialog = page.getByRole("dialog", { name: "删除草稿" });
  const deleteResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(
        `/admin/api/game-rule-profiles/${copied.gameRuleProfile.id}`,
      ) && response.request().method() === "DELETE",
  );
  await deleteDialog.getByRole("button", { name: "删除草稿" }).click();
  await deleteResponse;
  await expect(page.getByText("草稿已删除")).toBeVisible();

  await page.getByTestId(`game-rule-version-${created.gameRuleProfile.id}`).click();
  await page.getByTestId("game-rule-new-version").click();
  await expect(limitInput).toHaveValue("5");
  await limitInput.fill("6");
  const secondCreatedResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/admin/api/game-rule-profiles") &&
      response.request().method() === "POST",
  );
  await page.getByTestId("game-rule-save").click();
  const secondCreated = (await (await secondCreatedResponse).json()) as {
    gameRuleProfile: RuleVersion;
  };
  expect(secondCreated.gameRuleProfile.version).toBe(2);
  expect(secondCreated.gameRuleProfile.selectionLimit).toBe(6);

  const secondPublishedResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(
        `/admin/api/game-rule-profiles/${secondCreated.gameRuleProfile.id}/publish`,
      ) && response.request().method() === "POST",
  );
  await page.getByTestId("game-rule-publish").click();
  const secondDialog = page.getByRole("dialog");
  await secondDialog.getByRole("button", { name: "发布", exact: true }).click();
  await secondPublishedResponse;

  const archived = await adminApi<{ gameRuleProfile: RuleVersion }>(
    request,
    baseURL,
    "GET",
    `/admin/api/game-rule-profiles/${created.gameRuleProfile.id}`,
  );
  expect(archived.gameRuleProfile.status).toBe("archived");
  const latest = await adminApi<{ gameRuleProfile: RuleVersion }>(
    request,
    baseURL,
    "GET",
    `/admin/api/game-rule-profiles/${secondCreated.gameRuleProfile.id}`,
  );
  expect(latest.gameRuleProfile.status).toBe("published");
  expect(latest.gameRuleProfile.selectionLimit).toBe(6);
});
