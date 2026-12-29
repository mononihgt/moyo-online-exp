import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

import { adminLoginPage, prepareWorld } from "./support";

const Q7_PNG = readFileSync(
  new URL(
    "../../app/comprehension_presets/images/horizontal_a/q7.png",
    import.meta.url,
  ),
);
const Q8_PNG = readFileSync(
  new URL(
    "../../app/comprehension_presets/images/horizontal_a/q8.png",
    import.meta.url,
  ),
);
const ANIMATED_GIF = Buffer.from(
  "R0lGODlhEAAQAIEAANweHgAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAEAAQAAAIHQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFgQEBACH5BAEKAAEALAAAAAAQABAAgR6gPAAAAAAAAAAAAAgdAAEIHEiwoMGDCBMqXMiwocOHECNKnEixosWBAQEAIfkEAQoAAQAsAAAAABAAEACBHjzcAAAAAAAAAAAACB0AAQgcSLCgwYMIEypcyLChw4cQI0qcSLGixYEBAQA7",
  "base64",
);

test("指导语按地图组分组，批量上传按文件名自然排序，草稿可删除", async ({
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("baseURL missing");
  const world = await prepareWorld(request, baseURL, {
    entries: [
      { name: "材料管理甲", phone: "13900005501" },
      { name: "材料管理乙", phone: "13900005502" },
    ],
    startsInSeconds: 3600,
    roomLabel: "材料管理房间",
  });

  await adminLoginPage(page);
  await page.goto("/admin/instructions");
  await expect(
    page.getByRole("heading", { name: "指导语", exact: true }),
  ).toBeVisible({ timeout: 20000 });

  const group = page
    .locator(".admin-profile-group")
    .filter({ hasText: world.mapGroupName });
  await expect(group).toHaveCount(1);
  await expect(group.locator(".admin-profile-group-head")).toHaveText(
    world.mapGroupName,
  );
  await expect(group.locator(".admin-version-item")).toHaveCount(2);
  await expect(page.getByText("玩家 1", { exact: true })).toHaveCount(0);
  await expect(page.getByText("玩家 2", { exact: true })).toHaveCount(0);

  await page.getByTestId("instruction-create").click();
  const mapGroupSelect = page.getByTestId("instruction-map-group");
  const optionValue = await mapGroupSelect.locator("option").evaluateAll(
    (options, name) =>
      options.find((option) => option.textContent?.includes(name))?.value,
    world.mapGroupName,
  );
  if (!optionValue) throw new Error("map group option missing");
  await mapGroupSelect.selectOption(optionValue);
  await page
    .getByTestId("instruction-markdown")
    .fill("# 批量上传测试\n\n");

  await page.getByTestId("instruction-upload-input").setInputFiles([
    { name: "图10.png", mimeType: "image/png", buffer: Q7_PNG },
    { name: "图2.png", mimeType: "image/png", buffer: Q8_PNG },
    { name: "图1.gif", mimeType: "image/gif", buffer: ANIMATED_GIF },
  ]);

  const markdown = page.getByTestId("instruction-markdown");
  await expect(markdown).toHaveValue(/图10\.png/, { timeout: 30000 });
  await expect(markdown).toHaveValue(/图2\.png/);
  await expect(markdown).toHaveValue(/图1\.gif/);
  const value = await markdown.inputValue();
  const positions = ["图1.gif", "图2.png", "图10.png"].map((name) =>
    value.indexOf(name),
  );
  expect(positions[0]).toBeGreaterThanOrEqual(0);
  expect(positions[0]).toBeLessThan(positions[1]);
  expect(positions[1]).toBeLessThan(positions[2]);

  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/admin/api/instructions"),
  );
  await page.getByTestId("instruction-save").click();
  await saved;
  await expect(page.getByTestId("instruction-delete")).toBeVisible();
  await expect(group.locator(".admin-version-item")).toHaveCount(3);

  await page.getByTestId("instruction-delete").click();
  const dialog = page.getByRole("dialog", { name: "删除草稿" });
  await dialog.getByRole("button", { name: "删除草稿" }).click();
  await expect(group.locator(".admin-version-item")).toHaveCount(2, {
    timeout: 20000,
  });
  await expect(page.getByTestId("instruction-delete")).toHaveCount(0);
});

test("批量归档通过点击材料卡片选择版本", async ({ page, request, baseURL }) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("baseURL missing");
  const world = await prepareWorld(request, baseURL, {
    entries: [
      { name: "批量归档甲", phone: "13900005601" },
      { name: "批量归档乙", phone: "13900005602" },
    ],
    startsInSeconds: 3600,
    roomLabel: "批量归档房间",
  });

  await adminLoginPage(page);
  await page.goto("/admin/instructions");
  await expect(
    page.getByRole("heading", { name: "指导语", exact: true }),
  ).toBeVisible({ timeout: 20000 });

  const p1Card = page.getByTestId(`instruction-version-${world.instructionP1Id}`);
  const p2Card = page.getByTestId(`instruction-version-${world.instructionP2Id}`);
  await expect(p1Card).toHaveAttribute("data-phase", "published");
  await expect(p2Card).toHaveAttribute("data-phase", "published");
  await expect(p1Card).toContainText("玩家 1");
  await expect(p2Card).toContainText("玩家 2");

  await page.getByRole("button", { name: "批量归档", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "退出批量归档" }),
  ).toBeVisible();
  await p1Card.click();
  await expect(page.getByText("已选 1 个版本")).toBeVisible();
  await expect(page.locator(".material-panel")).toHaveCount(0);
  await p2Card.click();
  await expect(page.getByText("已选 2 个版本")).toBeVisible();
  await expect(p1Card).toHaveAttribute("data-selected", "true");
  await expect(p2Card).toHaveAttribute("data-selected", "true");

  await page.getByRole("button", { name: "归档所选（2）" }).click();
  const dialog = page.getByRole("dialog", { name: "归档 2 个版本" });
  await expect(dialog).toContainText(world.mapGroupName + " · ○ 玩家 1 v");
  await expect(dialog).toContainText(world.mapGroupName + " · ◇ 玩家 2 v");
  await dialog.getByRole("button", { name: "确认归档" }).click();
  await expect(
    page.getByRole("button", { name: "批量归档", exact: true }),
  ).toBeVisible();
  await expect(p1Card).toHaveAttribute("data-phase", "archived");
  await expect(p1Card).toBeHidden();

  await page.getByRole("button", { name: "已归档", exact: true }).click();
  await expect(p1Card).toBeVisible();
  await expect(p2Card).toBeVisible();
});
