import { expect, test } from "@playwright/test";

import { adminLoginPage, prepareWorld } from "./support";

test("管理端一键填入内置理解测验题目", async ({ page, request, baseURL }) => {
  test.setTimeout(120000);
  const world = await prepareWorld(request, baseURL!, {
    entries: [
      { name: "内置题目甲", phone: "13600002001" },
      { name: "内置题目乙", phone: "13600002002" },
    ],
    startsInSeconds: 600,
    troopRows: [
      { soldiersA: 7, soldiersB: 7 },
      { soldiersA: 8, soldiersB: 9 },
    ],
    map: { rows: 3, cols: 3, formalTrials: 1, randomizeFormal: false },
  });

  await adminLoginPage(page);
  await page.goto("/admin/instructions");
  await page.getByTestId(`instruction-version-${world.instructionP1Id}`).click();
  await page.getByTestId("instruction-copy").click();
  await page.getByTestId("instruction-copy-confirm").click();

  const presetButton = page.getByTestId("instruction-quiz-preset-top");
  await expect(presetButton).toBeVisible({ timeout: 20000 });
  await presetButton.click();
  await expect(page.getByTestId("instruction-quiz-preset")).toBeVisible();

  const cards = page.locator(".admin-quiz-editor-card");
  await expect(cards).toHaveCount(9, { timeout: 20000 });
  await expect(cards.nth(0)).toContainText("在对局中，对局的目的是");
  await expect(cards.nth(6)).toContainText("占领战争领地的概率更大");
  await expect(cards.nth(7)).toContainText("占领左中");
  await expect(cards.nth(8)).toContainText("你操作的是什么形状");
  await expect(page.locator("#quiz-image-6")).not.toHaveValue("");
  await expect(page.locator("#quiz-image-7")).not.toHaveValue("");
  const shapeRadios = page.locator('input[name="quiz-correct-8"]');
  await expect(shapeRadios).toHaveCount(2);
  await expect(shapeRadios.nth(0)).toBeChecked();
  await expect(page.locator("#quiz-prompt-6")).toHaveValue(
    "若双方本回合的策略如图，下回合哪位玩家占领战争领地的概率更大？",
  );

  await page.getByTestId("instruction-save").click();
  await expect(page.getByText("草稿已保存")).toBeVisible({ timeout: 20000 });
});
