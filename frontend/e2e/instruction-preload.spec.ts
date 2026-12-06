import { expect, test } from "@playwright/test";
import type { Browser } from "@playwright/test";

import {
  adminLogin,
  bookRoom,
  enterRoom,
  expectBothBooked,
  loginParticipant,
  prepareWorld,
  uploadMedia,
  waitBothEntered,
} from "./support";

async function generateSolidPng(browser: Browser): Promise<Buffer> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("about:blank");
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 16;
    canvas.height = 16;
    const canvasContext = canvas.getContext("2d");
    if (canvasContext === null) throw new Error("missing 2d context");
    canvasContext.fillStyle = "#ff0000";
    canvasContext.fillRect(0, 0, 16, 16);
    return canvas.toDataURL("image/png");
  });
  await context.close();
  const marker = "base64,";
  const index = dataUrl.indexOf(marker);
  if (index < 0) throw new Error("unexpected data URL");
  return Buffer.from(dataUrl.slice(index + marker.length), "base64");
}

test("指导语和地图全部加载成功后才显示指导语", async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(180_000);
  if (!baseURL) throw new Error("baseURL missing");

  await adminLogin(request, baseURL);
  const image = await generateSolidPng(browser);
  const instructionAssetId = await uploadMedia(
    request,
    baseURL,
    { data: image, filename: "preload-instruction.png", mimeType: "image/png" },
    "instruction-image",
  );
  const mapAssetId = await uploadMedia(request, baseURL, {
    data: image,
    filename: "preload-map.png",
    mimeType: "image/png",
  });
  const entries = [
    { name: "预加载甲", phone: "13700000901" },
    { name: "预加载乙", phone: "13700000902" },
  ];
  const world = await prepareWorld(request, baseURL, {
    entries,
    startsInSeconds: 20,
    troopRows: [
      { soldiersA: 7, soldiersB: 7 },
      { soldiersA: 8, soldiersB: 9 },
    ],
    instructionMarkdownP1: `# 玩家 A 指导语\n\n这是玩家 A 的指导语。\n\n![示意图](asset://${instructionAssetId})`,
    instructionMarkdownP2: `# 玩家 B 指导语\n\n这是玩家 B 的指导语。\n\n![示意图](asset://${instructionAssetId})`,
    map: {
      rows: 2,
      cols: 2,
      images: [mapAssetId, null, null, null],
      formalTrials: 1,
      practiceTurnCap: 2,
      practiceTurnSeconds: 60,
      formalTurnCap: 2,
      formalTurnSeconds: 60,
      restSeconds: 2,
      randomizeFormal: false,
    },
  });

  const contextOne = await browser.newContext();
  const contextTwo = await browser.newContext();
  const pageOne = await contextOne.newPage();
  const pageTwo = await contextTwo.newPage();
  let mapRequests = 0;
  try {
    await Promise.all([
      loginParticipant(pageOne, entries[0].name, entries[0].phone),
      loginParticipant(pageTwo, entries[1].name, entries[1].phone),
    ]);
    await Promise.all([
      bookRoom(pageOne, world.roomId),
      bookRoom(pageTwo, world.roomId),
    ]);
    await expectBothBooked(pageOne, pageTwo);
    await Promise.all([enterRoom(pageOne), enterRoom(pageTwo)]);
    await waitBothEntered(pageOne, pageTwo);

    await pageOne.route(`**/media/${mapAssetId}`, async (route) => {
      mapRequests += 1;
      if (mapRequests <= 3) {
        await route.abort("failed");
        return;
      }
      await route.continue();
    });

    await pageOne.getByTestId("start-matching").click();
    await pageTwo.getByTestId("start-matching").click();

    const preload = pageOne.getByTestId("instruction-preload");
    await expect(preload).toBeVisible({ timeout: 30000 });
    await expect(pageOne.getByTestId("instruction-content")).toHaveCount(0);
    await expect(preload).toContainText("正在加载实验材料");
    await expect(pageOne.getByTestId("instruction-preload-retry")).toBeVisible({
      timeout: 30000,
    });
    await expect(preload).toContainText("实验材料加载失败");
    await expect(pageOne.getByTestId("instruction-content")).toHaveCount(0);

    await pageOne.getByTestId("instruction-preload-retry").click();
    await expect(pageOne.getByTestId("instruction-content")).toBeVisible({
      timeout: 30000,
    });
    const requestsAfterPreload = mapRequests;
    expect(requestsAfterPreload).toBeGreaterThanOrEqual(4);

    const completeOne = pageOne.getByTestId("instruction-complete");
    const completeTwo = pageTwo.getByTestId("instruction-complete");
    await expect(completeOne).toBeEnabled({ timeout: 20000 });
    await expect(completeTwo).toBeEnabled({ timeout: 20000 });
    await Promise.all([completeOne.click(), completeTwo.click()]);
    const enterOne = pageOne.getByTestId("enter-game");
    const enterTwo = pageTwo.getByTestId("enter-game");
    await expect(enterOne).toBeVisible({ timeout: 20000 });
    await expect(enterTwo).toBeVisible({ timeout: 20000 });
    await Promise.all([enterOne.click(), enterTwo.click()]);

    const canvas = pageOne.getByTestId("game-canvas");
    await expect(canvas).toBeVisible({ timeout: 30000 });
    await expect(canvas).toHaveAttribute("data-images-ready", "true");
    await expect(pageOne.getByTestId("board-loading")).toHaveCount(0);
    expect(mapRequests).toBe(requestsAfterPreload);

    const pixel = await canvas.evaluate((element) => {
      const board = element as HTMLCanvasElement;
      const context = board.getContext("2d");
      if (context === null) throw new Error("missing canvas context");
      const data = context.getImageData(
        Math.floor(board.width * 0.12),
        Math.floor(board.height * 0.06),
        1,
        1,
      ).data;
      return [data[0], data[1], data[2], data[3]];
    });
    expect(pixel).toEqual([255, 0, 0, 255]);
  } finally {
    await contextOne.close();
    await contextTwo.close();
  }
});
