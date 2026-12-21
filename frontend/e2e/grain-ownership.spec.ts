import { expect, test } from "@playwright/test";
import { iconRadius } from "../src/shared/board/boardEffects";
import {
  filterPlayerLogisticsByCell,
  ownedTerritoryCells,
} from "../src/shared/board/renderBoard";

test("撤退后同一格有双方耗损时只向领地所有者显示麦粒", () => {
  // 本地 7×7 练习第 11 回合第 26、27、33、34 格的记录。
  const owners = [1, 2, 2, 1];
  const post = { rows: 2, cols: 2, owners, soldiers: [12, 12, 10, 3] };
  const final = { rows: 2, cols: 2, owners, soldiers: [16, 11, 18, 11] };
  const losses = [6, 6, 0, 2];
  expect(filterPlayerLogisticsByCell(losses, post, final, 1)).toEqual([6, 0, 0, 2]);
  expect(filterPlayerLogisticsByCell([0, 1, 2, 0], post, final, 2)).toEqual([0, 1, 2, 0]);
  expect(losses).toEqual([6, 6, 0, 2]);
});

test("零耗损的己方占领格也显示最小尺寸的麦粒", () => {
  const owners = [1, 2, 1, 0, 1];
  const post = {
    rows: 1,
    cols: 5,
    owners,
    soldiers: [0, 1, 1, 0, 12],
  };
  const final = {
    rows: 1,
    cols: 5,
    owners,
    soldiers: [10, 1, 11, 0, 22],
  };
  expect(ownedTerritoryCells(post, final, 1)).toEqual([
    true,
    false,
    true,
    false,
    true,
  ]);
  expect(ownedTerritoryCells(post, final, 2)).toEqual([
    false,
    true,
    false,
    false,
    false,
  ]);

  const zero = iconRadius(0, 100);
  expect(zero).toBeGreaterThan(0);
  expect(zero).toBeLessThan(iconRadius(1, 100));
  expect(iconRadius(0, 16)).toBeLessThan(iconRadius(1, 16));
  expect(iconRadius(6, 100)).toBeGreaterThan(iconRadius(1, 100));
});
