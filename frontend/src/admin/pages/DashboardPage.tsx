import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { CalendarClock, Plus } from "lucide-react";
import { adminApi, errorMessage } from "../api";
import type { DashboardData } from "../types";
import type { RoomStatus, RoomSummary } from "../../shared/types";
import {
  CardHeader,
  EmptyState,
  ErrorNotice,
  LoadingBlock,
  PageHeader,
  RoomStatusChip,
} from "../ui";
import { formatDateTime } from "../../shared/format";
import { ARCHIVE_REASON_LABELS, ROOM_STATUS_LABELS } from "../labels";
import "../admin-dashboard.css";

const ACTIVE_ATTENTION: Record<string, string> = {
  waiting: "等待双方进入",
  instructions: "等待开始对局",
  playing: "回合进行中",
  questionnaire: "等待提交，无超时",
};

const STATUS_ROWS: RoomStatus[] = [
  "draft",
  "open",
  "full",
  "waiting",
  "instructions",
  "playing",
  "questionnaire",
];

interface QueueItem {
  room: RoomSummary;
  kind: "early_exit" | "active";
  attention: string;
}

function countOf(counts: Record<string, number>, ...keys: string[]): number {
  return keys.reduce((total, key) => total + (counts[key] ?? 0), 0);
}

export function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await adminApi.get<DashboardData>("/dashboard");
      setData(response);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = data?.roomCounts ?? {};
  const liveCount = countOf(counts, "waiting", "instructions", "playing", "questionnaire");
  const earlyExitCount = data?.pendingShowupQuestionnaireCount ?? 0;
  const queueTotal = earlyExitCount + liveCount;
  const archivedCount = counts.archived ?? 0;

  const queueItems = useMemo<QueueItem[]>(() => {
    if (!data) return [];
    const earlyExit = data.pendingShowupQuestionnaireRooms.map((room) => ({
      room,
      kind: "early_exit" as const,
      attention: "待提交问卷",
    }));
    const active = data.attentionRooms.map((room) => ({
      room,
      kind: "active" as const,
      attention: ACTIVE_ATTENTION[room.status] ?? "进行中",
    }));
    return [...earlyExit, ...active];
  }, [data]);

  const maxStatusCount = Math.max(1, ...STATUS_ROWS.map((status) => counts[status] ?? 0));

  return (
    <div>
      <PageHeader
        title="仪表盘"
        actions={
          <Link className="admin-btn admin-btn-primary" to="/admin/rooms?create=1">
            <Plus size={16} />
            创建 Room
          </Link>
        }
      />

      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}

      {loading ? (
        <LoadingBlock rows={6} />
      ) : data ? (
        <div className="admin-stack">
          <div className="admin-grid admin-grid-3">
            <div className="admin-stat admin-stat--primary">
              <div className="admin-stat-label">待处理房间</div>
              <div className="admin-stat-value">{queueTotal}</div>
            </div>
            <div className="admin-stat">
              <div className="admin-stat-label">待付款</div>
              <div className="admin-stat-value">{data.pendingPayments}</div>
            </div>
            <div className="admin-stat">
              <div className="admin-stat-label">即将开始</div>
              <div className="admin-stat-value">{data.upcomingCount}</div>
            </div>
          </div>

          <section className="admin-card">
            <CardHeader
              title="需要处理"
              meta={
                <>
                  <span className="dash-meta-item">
                    提前结束待问卷 <strong className="dash-meta-value">{earlyExitCount}</strong>
                  </span>
                  <span className="dash-meta-item">
                    进行中 <strong className="dash-meta-value">{liveCount}</strong>
                  </span>
                </>
              }
            />
            {queueItems.length === 0 ? (
              <EmptyState compact title="暂无需要处理的房间" />
            ) : (
              <div className="admin-table-wrap">
                <table className="admin-table dash-queue-table">
                  <thead>
                    <tr>
                      <th>内部名称</th>
                      <th>开始时间</th>
                      <th>状态</th>
                      <th className="admin-num">报名</th>
                      <th>原因 / 关注</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {queueItems.map(({ room, kind, attention }) => (
                      <tr key={room.id}>
                        <td>{room.internalLabel}</td>
                        <td className="admin-nowrap">{formatDateTime(room.startsAt)}</td>
                        <td>
                          <RoomStatusChip status={room.status} />
                        </td>
                        <td className="admin-num">
                          {room.bookedCount}/{room.capacity}
                        </td>
                        <td>
                          {kind === "early_exit" ? (
                            <div className="admin-cell-stack">
                              <span className="dash-attention">{attention}</span>
                              <span className="admin-cell-sub">
                                {room.archiveReason
                                  ? ARCHIVE_REASON_LABELS[room.archiveReason]
                                  : "提前结束"}
                              </span>
                            </div>
                          ) : (
                            <span className="dash-attention">{attention}</span>
                          )}
                        </td>
                        <td className="admin-actions-cell">
                          <Link className="admin-row-link" to={`/admin/rooms/${room.id}`}>
                            {kind === "early_exit" ? "处理" : "查看"}
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="admin-card admin-card-flat">
            <CardHeader
              title="房间状态"
              actions={
                <Link
                  className="admin-row-link dash-archived-link"
                  to="/admin/rooms?section=archived"
                >
                  已归档 <span className="dash-tabular">{archivedCount}</span>
                </Link>
              }
            />
            <div className="dash-status-grid">
              {STATUS_ROWS.map((status) => {
                const value = counts[status] ?? 0;
                const width = Math.round((value / maxStatusCount) * 100);
                return (
                  <div className="dash-status-row" key={status}>
                    <span className="dash-status-label">{ROOM_STATUS_LABELS[status]}</span>
                    <span className="dash-status-track" aria-hidden="true">
                      <span className="dash-status-fill" style={{ width: `${width}%` }} />
                    </span>
                    <span className="dash-status-count">{value}</span>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="admin-card admin-card-flat">
            <CardHeader
              title="即将开始"
              actions={
                <Link className="admin-btn admin-btn-secondary admin-btn-sm" to="/admin/rooms">
                  全部房间
                </Link>
              }
            />
            {data.upcomingRooms.length === 0 ? (
              <EmptyState
                icon={CalendarClock}
                compact
                title="暂无即将开始的房间"
                action={
                  <Link
                    className="admin-btn admin-btn-secondary admin-btn-sm"
                    to="/admin/rooms?create=1"
                  >
                    创建 Room
                  </Link>
                }
              />
            ) : (
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>内部名称</th>
                      <th>开始时间</th>
                      <th>地图组</th>
                      <th>状态</th>
                      <th className="admin-num">报名</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.upcomingRooms.map((room) => (
                      <tr key={room.id}>
                        <td>{room.internalLabel}</td>
                        <td className="admin-nowrap">{formatDateTime(room.startsAt)}</td>
                        <td>
                          <div
                            className="admin-cell-truncate"
                            title={`${room.mapGroup.name} v${room.mapGroup.version}`}
                          >
                            {room.mapGroup.name} v{room.mapGroup.version}
                          </div>
                        </td>
                        <td>
                          <RoomStatusChip status={room.status} />
                        </td>
                        <td className="admin-num">
                          {room.bookedCount}/{room.capacity}
                        </td>
                        <td>
                          <Link className="admin-row-link" to={`/admin/rooms/${room.id}`}>
                            查看
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}
