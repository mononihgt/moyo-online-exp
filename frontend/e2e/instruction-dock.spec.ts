import { expect, test } from "@playwright/test";

import {
  bookRoom,
  enterRoom,
  expectBothBooked,
  loginParticipant,
  prepareWorld,
  startMatchingPair,
  waitBothEntered,
} from "./support";

const LONG_MARKDOWN = [
  "# 实验指导语",
  "下面是一段很长的说明文字，用来验证页面滚动时操作按钮保持在右下角不动。",
  ...Array.from(
    { length: 30 },
    (_, index) =>
      `## 第 ${index + 1} 段\n\n请仔细阅读这一段说明。棋盘上的圆形表示玩家一，菱形表示玩家二。士兵数量显示在棋子中央，每回合会对己方格子增加兵力。第 ${index + 1} 段结束。`,
  ),
].join("\n\n");

test("指导语操作按钮固定在右下角且不随页面滚动", async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120000);
  const entries = [
    { name: "固定按钮甲", phone: "13600003001" },
    { name: "固定按钮乙", phone: "13600003002" },
  ];
  const world = await prepareWorld(request, baseURL!, {
    entries,
    startsInSeconds: 20,
    instructionMarkdownP1: LONG_MARKDOWN,
    instructionMarkdownP2: LONG_MARKDOWN,
  });

  const contextOne = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  const contextTwo = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  const pageOne = await contextOne.newPage();
  const pageTwo = await contextTwo.newPage();
  try {
    await loginParticipant(pageOne, entries[0].name, entries[0].phone);
    await loginParticipant(pageTwo, entries[1].name, entries[1].phone);
    await bookRoom(pageOne, world.roomId);
    await bookRoom(pageTwo, world.roomId);
    await expectBothBooked(pageOne, pageTwo);
    await enterRoom(pageOne);
    await enterRoom(pageTwo);
    await waitBothEntered(pageOne, pageTwo);
    await startMatchingPair(pageOne, pageTwo);

    const dock = pageOne.getByTestId("instruction-action-dock");
    const complete = pageOne.getByTestId("instruction-complete");
    await expect(dock).toBeVisible();
    const before = await complete.boundingBox();
    expect(before).not.toBeNull();

    await pageOne.locator(".exp-root").evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await pageOne.waitForTimeout(300);
    const after = await complete.boundingBox();
    expect(after).not.toBeNull();
    expect(after!.x).toBeCloseTo(before!.x, 0);
    expect(after!.y).toBeCloseTo(before!.y, 0);
    expect(after!.y + after!.height).toBeLessThanOrEqual(900);
    expect(after!.x + after!.width).toBeLessThanOrEqual(1280);
    await expect(complete).toBeInViewport();
    await expect(dock).toBeInViewport();
  } finally {
    await contextOne.close();
    await contextTwo.close();
  }
});
