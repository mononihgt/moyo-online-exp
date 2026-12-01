import { expect, test } from "@playwright/test";

import {
  bookRoom,
  confirmExperimentExit,
  enterRoom,
  expectBothBooked,
  loginParticipant,
  prepareWorld,
  startMatchingPair,
  waitBothEntered,
} from "./support";

test("指导语阶段无操作先警告再归档，双方都需要填写问卷且不能重新预约", async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("baseURL missing");
  const entries = [
    { name: "无操作甲", phone: "13700000051" },
    { name: "无操作乙", phone: "13700000052" },
  ];
  const world = await prepareWorld(request, baseURL, {
    entries,
    startsInSeconds: 8,
    waitWindowSeconds: 120,
    troopRows: [
      { soldiersA: 7, soldiersB: 7 },
      { soldiersA: 8, soldiersB: 9 },
    ],
    map: {
      rows: 2,
      cols: 2,
      formalTrials: 1,
      practiceTurnCap: 2,
      practiceTurnSeconds: 45,
      formalTurnCap: 2,
      formalTurnSeconds: 60,
      restSeconds: 2,
      randomizeFormal: false,
    },
    roomLabel: "无操作归档房间",
  });

  const contextOne = await browser.newContext();
  const contextTwo = await browser.newContext();
  const pageOne = await contextOne.newPage();
  const pageTwo = await contextTwo.newPage();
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
    await startMatchingPair(pageOne, pageTwo);

    const ackOne = pageOne.getByTestId("inactivity-ack");
    const ackTwo = pageTwo.getByTestId("inactivity-ack");
    await expect(ackOne).toBeVisible({ timeout: 30000 });
    await expect(ackTwo).toBeVisible({ timeout: 30000 });
    await expect(
      pageOne.getByText("若继续无操作，实验将在", { exact: false }),
    ).toBeVisible();
    await ackOne.click();
    await expect(ackOne).toHaveCount(0);
    await expect(pageOne.getByTestId("instruction-content")).toBeVisible();

    for (const page of [pageOne, pageTwo]) {
      await expect(
        page.getByRole("heading", { name: "实验提前结束", exact: true }),
      ).toBeVisible({ timeout: 40000 });
      await expect(
        page.getByText("本次实验在完成前结束", { exact: false }),
      ).toBeVisible();
      await expect(page.getByTestId("continue-questionnaire")).toBeVisible({
        timeout: 20000,
      });
      await expect(page.getByTestId("rebook")).toHaveCount(0);
    }
  } finally {
    await contextOne.close();
    await contextTwo.close();
  }
});

test("指导语阶段主动退出后双方都需要填写问卷且不能重新预约", async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(180_000);
  if (!baseURL) throw new Error("baseURL missing");
  const entries = [
    { name: "退出甲", phone: "13700000053" },
    { name: "退出乙", phone: "13700000054" },
  ];
  const world = await prepareWorld(request, baseURL, {
    entries,
    startsInSeconds: 8,
    waitWindowSeconds: 120,
    troopRows: [
      { soldiersA: 7, soldiersB: 7 },
      { soldiersA: 8, soldiersB: 9 },
    ],
    map: {
      rows: 2,
      cols: 2,
      formalTrials: 1,
      practiceTurnCap: 2,
      practiceTurnSeconds: 45,
      formalTurnCap: 2,
      formalTurnSeconds: 60,
      restSeconds: 2,
      randomizeFormal: false,
    },
    roomLabel: "主动退出待问卷房间",
  });

  const contextOne = await browser.newContext();
  const contextTwo = await browser.newContext();
  const pageOne = await contextOne.newPage();
  const pageTwo = await contextTwo.newPage();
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
    await startMatchingPair(pageOne, pageTwo);

    await confirmExperimentExit(pageOne);
    await expect(pageOne).toHaveURL(/\/room\//);
    for (const page of [pageOne, pageTwo]) {
      await expect(
        page.getByRole("heading", { name: "实验提前结束", exact: true }),
      ).toBeVisible({ timeout: 30000 });
      await expect(page.getByTestId("continue-questionnaire")).toBeVisible();
      await expect(page.getByTestId("rebook")).toHaveCount(0);
    }
  } finally {
    await contextOne.close();
    await contextTwo.close();
  }
});
