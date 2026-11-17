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

const QUESTIONS = [
  {
    id: "q1",
    prompt: "在对局中，对局的目的是",
    options: [
      { value: "a", label: "获得最大的士兵收益" },
      { value: "b", label: "占领最多的领地" },
    ],
    correctValue: "a",
    explanation: "士兵总量决定收益。",
  },
  {
    id: "q2",
    prompt: "如何选择和取消一个集合区",
    options: [
      { value: "a", label: "鼠标左键选择，鼠标左键取消" },
      { value: "b", label: "鼠标右键选择，鼠标右键取消" },
    ],
    correctValue: "a",
    hint: "请查看指导语中的操作方法。",
  },
];

test("理解测验答错显示提示，答对后锁定并进入对局", async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(180000);
  const entries = [
    { name: "测验浏览器甲", phone: "13600001001" },
    { name: "测验浏览器乙", phone: "13600001002" },
  ];
  const world = await prepareWorld(request, baseURL!, {
    entries,
    startsInSeconds: 20,
    troopRows: [
      { soldiersA: 7, soldiersB: 7 },
      { soldiersA: 8, soldiersB: 9 },
    ],
    map: {
      rows: 3,
      cols: 3,
      formalTrials: 1,
      practiceTurnCap: 2,
      practiceTurnSeconds: 60,
      formalTurnCap: 2,
      formalTurnSeconds: 60,
      restSeconds: 1,
      randomizeFormal: false,
    },
    comprehensionQuestionsP1: QUESTIONS,
    comprehensionQuestionsP2: QUESTIONS,
  });

  const contextOne = await browser.newContext();
  const contextTwo = await browser.newContext();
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

    await pageOne.getByTestId("instruction-complete").click();
    await pageTwo.getByTestId("instruction-complete").click();

    const quizOne = pageOne.getByTestId("comprehension-quiz");
    await expect(quizOne).toBeVisible({ timeout: 30000 });
    await expect(
      pageTwo.getByTestId("comprehension-quiz"),
    ).toBeVisible({ timeout: 30000 });

    await pageOne.getByTestId("comprehension-show-reading").click();
    await expect(pageOne.getByTestId("instruction-content")).toBeVisible();
    await pageOne.getByTestId("comprehension-return").click();
    await expect(quizOne).toBeVisible();

    await pageOne
      .locator('[data-question-id="q1"] input[value="a"]')
      .check();
    await pageOne
      .locator('[data-question-id="q2"] input[value="b"]')
      .check();
    await pageOne.getByTestId("comprehension-submit").click();

    await expect(quizOne).toContainText("有 1 道题回答错误，请修改后重新提交。");
    await expect(
      pageOne.locator('[data-question-id="q1"]'),
    ).toContainText("回答正确");
    await expect(
      pageOne.locator('[data-question-id="q1"]'),
    ).toContainText("士兵总量决定收益。");
    await expect(
      pageOne.locator('[data-question-id="q2"]'),
    ).toContainText("回答错误，请重新阅读指导语后修改。");
    await expect(
      pageOne.locator('[data-question-id="q2"]'),
    ).toContainText("请查看指导语中的操作方法。");

    await pageOne
      .locator('[data-question-id="q2"] input[value="a"]')
      .check();
    await pageOne.getByTestId("comprehension-submit").click();
    await expect(quizOne).toContainText("全部回答正确。");

    await pageTwo
      .locator('[data-question-id="q1"] input[value="a"]')
      .check();
    await pageTwo
      .locator('[data-question-id="q2"] input[value="a"]')
      .check();
    await pageTwo.getByTestId("comprehension-submit").click();

    const enterOne = pageOne.getByTestId("enter-game");
    const enterTwo = pageTwo.getByTestId("enter-game");
    await expect(pageOne.getByText("双方已完成阅读和理解测验")).toBeVisible({
      timeout: 30000,
    });
    await expect(enterOne).toBeEnabled();
    await expect(enterTwo).toBeEnabled();
    await Promise.all([enterOne.click(), enterTwo.click()]);
    await Promise.all([
      expect(pageOne.getByTestId("game-canvas")).toBeVisible({ timeout: 30000 }),
      expect(pageTwo.getByTestId("game-canvas")).toBeVisible({ timeout: 30000 }),
    ]);
  } finally {
    await contextOne.close();
    await contextTwo.close();
  }
});
