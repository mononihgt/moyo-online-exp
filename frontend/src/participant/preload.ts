import {
  resetBoardImage,
  waitForBoardImage,
} from "../shared/board/renderBoard";
import type { InstructionPreload } from "../shared/types";

const CONCURRENCY = 6;
const ATTEMPTS = 3;
const TIMEOUT_MS = 20000;
const RETRY_DELAY_MS = 600;

export interface PreloadResult {
  failedCount: number;
}

export async function preloadInstructionMaterials(
  preload: InstructionPreload,
  onProgress: (completed: number, total: number) => void,
): Promise<PreloadResult> {
  const images = unique(preload.images);
  const boardAssetIds = unique(preload.boardAssetIds);
  const total = images.length + boardAssetIds.length;
  let completed = 0;
  let failed = 0;
  const report = (ok: boolean) => {
    if (!ok) failed += 1;
    completed += 1;
    onProgress(completed, total);
  };
  const tasks: (() => Promise<void>)[] = [
    ...images.map((url) => async () => {
      const ok = await withRetries(() => loadImage(url));
      report(ok);
    }),
    ...boardAssetIds.map((assetId) => async () => {
      const ok = await withRetries(
        () => waitForBoardImage(assetId, TIMEOUT_MS),
        () => resetBoardImage(assetId),
      );
      report(ok);
    }),
  ];
  onProgress(0, total);
  await runPool(tasks, CONCURRENCY);
  return { failedCount: failed };
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values.filter((value) => value !== "")));
}

async function withRetries(
  load: () => Promise<boolean>,
  onRetry: () => void = () => {},
): Promise<boolean> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      onRetry();
      await delay(RETRY_DELAY_MS * attempt);
    }
    if (await load()) return true;
  }
  return false;
}

function loadImage(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image();
    let settled = false;
    let timer = 0;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      image.onload = null;
      image.onerror = null;
      window.clearTimeout(timer);
      resolve(ok);
    };
    image.decoding = "async";
    image.onload = () => finish(true);
    image.onerror = () => finish(false);
    timer = window.setTimeout(() => finish(false), TIMEOUT_MS);
    image.src = url;
  });
}

async function runPool(
  tasks: (() => Promise<void>)[],
  limit: number,
): Promise<void> {
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, tasks.length) },
    async () => {
      while (next < tasks.length) {
        const task = tasks[next];
        next += 1;
        await task();
      }
    },
  );
  await Promise.all(workers);
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, milliseconds);
  });
}
