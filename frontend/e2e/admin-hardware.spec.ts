import { expect, test } from "@playwright/test";

import { adminLoginPage } from "./support";

test("硬件管理展示实时监控与存储清理", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const statsRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/admin/api/hardware/stats") statsRequests.push(request.url());
  });
  await adminLoginPage(page);

  await page.getByTestId("nav-hardware").click();
  await expect(page).toHaveURL(/\/admin\/hardware$/);
  await expect(page.getByRole("heading", { name: "硬件管理", exact: true })).toBeVisible();

  await expect(page.getByTestId("hardware-stat-cpu")).toContainText("%");
  await expect(page.getByTestId("hardware-stat-memory")).toContainText("%");
  await expect(page.getByTestId("hardware-load")).toContainText("/");
  await expect(page.getByTestId("hardware-chart-cpu")).toBeVisible();
  await expect(page.getByTestId("hardware-chart-memory")).toBeVisible();
  await expect(page.getByTestId("hardware-chart-network")).toBeVisible();
  await expect(page.getByTestId("hardware-chart-disk-io")).toBeVisible();
  await expect(page.getByTestId("hardware-chart-cpu").locator("polyline")).toBeVisible({
    timeout: 15000,
  });
  await expect
    .poll(() => statsRequests.length, { timeout: 15000 })
    .toBeGreaterThanOrEqual(2);

  await expect(page.getByTestId("hardware-storage")).toBeVisible();
  await expect(page.getByTestId("hardware-storage")).toContainText("磁盘用量");
  await expect(page.getByTestId("hardware-storage")).toContainText("平台媒体");
  await expect(page.getByTestId("hardware-storage")).toContainText("数据库");
  await expect(page.getByTestId("hardware-storage")).toContainText("备份");

  await expect(page.getByTestId("hardware-cleanup")).toBeVisible();
  const cleanup = page.getByTestId("hardware-cleanup");
  const mediaCheckbox = page.getByTestId("hardware-cleanup-media");
  const dockerCheckbox = page.getByTestId("hardware-cleanup-docker");
  const backupsCheckbox = page.getByTestId("hardware-cleanup-backups");
  const submit = page.getByTestId("hardware-cleanup-submit");
  await expect(cleanup).toContainText("未被引用的媒体文件");
  await expect(mediaCheckbox).toBeVisible();
  await expect(dockerCheckbox).toBeDisabled();
  await expect(backupsCheckbox).toBeDisabled();
  await expect(cleanup).toContainText("维护服务不可用");
  await expect(submit).toBeDisabled();

  if (await mediaCheckbox.isEnabled()) {
    await mediaCheckbox.check();
    await expect(submit).toBeEnabled();
    await submit.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("确认清理");
    await expect(dialog).toContainText("平台未引用媒体文件");
    await expect(dialog).toContainText("删除后无法恢复");
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(mediaCheckbox).toBeChecked();
    await mediaCheckbox.uncheck();
    await expect(submit).toBeDisabled();
  }

  await page.getByTestId("hardware-refresh").click();
  await expect(page.getByTestId("hardware-refresh")).toBeEnabled({ timeout: 15000 });
  expect(pageErrors).toEqual([]);
});
