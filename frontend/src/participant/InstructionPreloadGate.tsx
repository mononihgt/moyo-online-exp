import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { InstructionPreload } from "../shared/types";
import { ExitControl } from "./ExitControl";
import { preloadInstructionMaterials } from "./preload";

type PreloadStatus =
  | { kind: "loading"; completed: number; total: number }
  | { kind: "error"; failedCount: number }
  | { kind: "ready" };

export function InstructionPreloadGate({
  preload,
  materialsReady,
  connectionActive,
  canExit,
  exitPending,
  onReady,
  onExit,
  children,
}: {
  preload: InstructionPreload;
  materialsReady: boolean;
  connectionActive: boolean;
  canExit: boolean;
  exitPending: boolean;
  onReady: () => boolean;
  onExit: () => void;
  children: ReactNode;
}) {
  const total = preload.images.length + preload.boardAssetIds.length;
  const signature = useMemo(
    () => JSON.stringify([preload.images, preload.boardAssetIds]),
    [preload],
  );
  const [status, setStatus] = useState<PreloadStatus>({
    kind: "loading",
    completed: 0,
    total,
  });
  const [attempt, setAttempt] = useState(0);
  const acknowledgedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    setStatus({ kind: "loading", completed: 0, total });
    preloadInstructionMaterials(preload, (completed, nextTotal) => {
      if (!cancelled) {
        setStatus({ kind: "loading", completed, total: nextTotal });
      }
    }).then((result) => {
      if (cancelled) return;
      setStatus(
        result.failedCount === 0
          ? { kind: "ready" }
          : { kind: "error", failedCount: result.failedCount },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [signature, attempt]);

  useEffect(() => {
    if (!connectionActive) {
      acknowledgedRef.current = false;
      return;
    }
    if (status.kind !== "ready" || materialsReady) return;
    if (acknowledgedRef.current) return;
    if (onReady()) acknowledgedRef.current = true;
  }, [connectionActive, materialsReady, onReady, status.kind]);

  useEffect(() => {
    if (status.kind !== "error") return;
    const retry = () => setAttempt((value) => value + 1);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") retry();
    };
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [status.kind]);

  if (status.kind === "ready" && materialsReady) {
    return <>{children}</>;
  }

  const failed = status.kind === "error";
  const waiting = status.kind === "ready";
  return (
    <div className="exp-centered" data-testid="instruction-preload">
      <div className="exp-end-card">
        <h1 className="exp-rest-title">
          {failed
            ? "实验材料加载失败"
            : waiting
              ? "正在开始指导语…"
              : "正在加载实验材料…"}
        </h1>
        <p className="exp-sr-only" role="status">
          {failed
            ? `实验材料加载失败，有 ${status.failedCount} 项材料没有加载成功。`
            : waiting
              ? "实验材料已加载，正在开始指导语。"
              : `正在加载实验材料，共 ${status.total} 项。`}
        </p>
        <p className="exp-rest-info">
          {failed
            ? `有 ${status.failedCount} 项材料没有加载成功。请检查网络后重新加载；材料全部加载完成前实验不会开始。`
            : waiting
              ? connectionActive
                ? "实验材料已加载，正在同步实验状态。"
                : "连接中断，正在重新连接。连接恢复后继续。"
              : status.kind === "loading" && status.total > 0
                ? `已完成 ${status.completed} / ${status.total} 项。指导语和地图全部加载后才会开始实验。`
                : "正在准备指导语和地图。"}
        </p>
        {!failed && !connectionActive ? (
          <p className="p-muted" role="status">
            连接中断，正在重新连接。请保持页面打开。
          </p>
        ) : null}
        {failed ? (
          <div className="p-btn-row exp-end-actions">
            <button
              type="button"
              className="p-btn p-btn-primary"
              data-testid="instruction-preload-retry"
              disabled={exitPending}
              onClick={() => setAttempt((value) => value + 1)}
            >
              重新加载
            </button>
            {canExit ? (
              <ExitControl onConfirm={onExit} disabled={exitPending} />
            ) : null}
          </div>
        ) : canExit ? (
          <div className="exp-end-actions-secondary">
            <ExitControl onConfirm={onExit} disabled={exitPending} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
