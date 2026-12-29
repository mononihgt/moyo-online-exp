import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ScrollText, Search } from "lucide-react";
import type { AuditEntry } from "../../shared/types";
import { formatDateTime } from "../../shared/format";
import { adminApi, errorMessage } from "../api";
import type { AuditResponse } from "../types";
import {
  EmptyState,
  ErrorNotice,
  LoadingBlock,
  PageHeader,
  Pagination,
} from "../ui";
import "../admin-people.css";

const PAGE_SIZE = 100;

const ACTION_LABELS: Record<string, string> = {
  booking_added: "添加预约",
  booking_removed: "移除预约",
  comprehension_preset_materialized: "生成理解测验预设",
  consent_version_created: "创建知情同意草稿",
  consent_version_deleted: "删除知情同意草稿",
  consent_version_published: "发布知情同意",
  consent_version_updated: "更新知情同意草稿",
  hardware_cleanup: "清理存储",
  instruction_copied: "复制指导语",
  instruction_created: "创建指导语草稿",
  instruction_deleted: "删除指导语草稿",
  instruction_published: "发布指导语",
  instruction_updated: "更新指导语草稿",
  jatos_result_imported: "导入 JATOS 结果",
  map_group_created: "创建地图组草稿",
  map_group_deleted: "删除地图组草稿",
  map_group_published: "发布地图组",
  map_group_updated: "更新地图组草稿",
  media_uploaded: "上传媒体文件",
  participant_disabled: "停用被试",
  participant_marked_absent: "标记缺席",
  participant_marked_completed: "标记完成",
  participant_phone_updated: "修改登录手机号",
  participant_updated: "更新被试信息",
  participants_import_completed: "导入历史完成名单",
  participants_merged: "合并账号",
  questionnaire_created: "创建问卷草稿",
  questionnaire_deleted: "删除问卷草稿",
  questionnaire_preset_materialized: "生成问卷预设",
  questionnaire_published: "发布问卷",
  questionnaire_resent: "重发问卷链接",
  questionnaire_updated: "更新问卷草稿",
  room_archived: "归档房间",
  room_booking_closed: "关闭报名",
  room_cancelled: "取消房间",
  room_copied: "复制房间",
  room_created: "创建房间",
  room_export_json: "导出房间 JSON",
  room_export_zip: "导出分析 ZIP",
  room_force_archived: "强制归档房间",
  room_published: "开放报名",
  rooms_export_all: "导出全部房间",
  settings_updated: "更新平台设置",
  troop_profile_created: "创建兵力方案草稿",
  troop_profile_deleted: "删除兵力方案草稿",
  troop_profile_published: "发布兵力方案",
  troop_profile_updated: "更新兵力方案草稿",
  wait_window_extended: "延长等待窗口",
};

const TARGET_TYPE_LABELS: Record<string, string> = {
  consent_version: "知情同意版本",
  comprehension_preset: "理解测验预设",
  instruction_version: "指导语版本",
  map_group_version: "地图组版本",
  media_asset: "媒体文件",
  participant: "参与者",
  payment: "付款",
  questionnaire_version: "问卷版本",
  room: "房间",
  system: "系统",
  troop_profile_version: "兵力方案版本",
};

function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

function targetTypeLabel(targetType: string | null): string {
  if (targetType === null) return "—";
  return TARGET_TYPE_LABELS[targetType] ?? targetType;
}

function shortId(id: string): string {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id)) {
    return `${id.slice(0, 8)}…`;
  }
  return id.length > 28 ? `${id.slice(0, 28)}…` : id;
}

export function AuditPage() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (nextOffset: number) => {
    setLoading(true);
    setError(null);
    try {
      const response = await adminApi.get<AuditResponse>(
        `/audit?limit=${PAGE_SIZE}&offset=${nextOffset}`,
      );
      setEntries(response.entries);
      setTotal(response.total);
      setExpandedId(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(offset);
  }, [load, offset]);

  const visibleEntries = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return entries;
    return entries.filter((entry) => {
      const haystack = [
        entry.action,
        actionLabel(entry.action),
        entry.targetType ?? "",
        targetTypeLabel(entry.targetType),
        entry.targetId ?? "",
        entry.adminUserId ?? "",
        entry.payload ? JSON.stringify(entry.payload) : "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [entries, search]);

  const searching = search.trim().length > 0;

  return (
    <div>
      <PageHeader
        title="审计日志"
        meta={
          <span>
            共 <strong>{total}</strong> 条记录
          </span>
        }
      />

      {error ? <ErrorNotice message={error} onRetry={() => void load(offset)} /> : null}

      <div className="admin-filter-bar">
        <div className="admin-filter-grow">
          <div className="admin-input-with-icon">
            <Search size={16} aria-hidden="true" />
            <input
              className="admin-input"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索当前页的动作、对象或 JSON"
              aria-label="搜索当前页审计记录"
              data-testid="audit-search"
            />
          </div>
        </div>
        {searching ? (
          <span className="admin-toolbar-meta">
            本页匹配 {visibleEntries.length} 条
          </span>
        ) : null}
      </div>

      {loading ? (
        <LoadingBlock rows={8} label="正在加载审计日志" />
      ) : total === 0 ? (
        <EmptyState
          icon={ScrollText}
          compact
          title="暂无审计日志"
          description="管理端的操作会自动记录在这里。"
        />
      ) : visibleEntries.length === 0 ? (
        <EmptyState
          icon={Search}
          compact
          title="当前页没有匹配记录"
          description="搜索只作用于当前页。可以清除搜索后翻页查看。"
          action={
            <button
              type="button"
              className="admin-btn admin-btn-secondary"
              onClick={() => setSearch("")}
            >
              清除搜索
            </button>
          }
        />
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table" aria-label="审计日志">
            <thead>
              <tr>
                <th>事件</th>
                <th>对象</th>
                <th>管理员</th>
                <th className="people-align-right">时间</th>
                <th className="people-align-right">详情</th>
              </tr>
            </thead>
            <tbody>
              {visibleEntries.map((entry) => {
                const expanded = expandedId === entry.id && entry.payload !== null;
                return (
                  <Fragment key={entry.id}>
                    <tr>
                      <td>
                        <div className="admin-cell-stack">
                          <span className="audit-action-label">{actionLabel(entry.action)}</span>
                          {ACTION_LABELS[entry.action] ? (
                            <span className="audit-action-code">{entry.action}</span>
                          ) : null}
                        </div>
                      </td>
                      <td>
                        <div className="admin-cell-stack">
                          <span>{targetTypeLabel(entry.targetType)}</span>
                          {entry.targetId ? (
                            <span className="audit-id" title={entry.targetId}>
                              {shortId(entry.targetId)}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td>
                        {entry.adminUserId ? (
                          <span className="audit-id" title={entry.adminUserId}>
                            {shortId(entry.adminUserId)}
                          </span>
                        ) : (
                          <span className="people-muted">系统</span>
                        )}
                      </td>
                      <td className="people-align-right people-time">
                        {formatDateTime(entry.createdAt)}
                      </td>
                      <td className="people-align-right admin-actions-cell">
                        {entry.payload === null ? (
                          <span className="people-muted">—</span>
                        ) : (
                          <button
                            type="button"
                            className="admin-link-button audit-toggle"
                            aria-expanded={expanded}
                            aria-controls={`audit-payload-${entry.id}`}
                            onClick={() => setExpandedId(expanded ? null : entry.id)}
                          >
                            {expanded ? "收起" : "详情"}
                            <ChevronDown
                              size={14}
                              className="audit-expand-icon"
                              aria-hidden="true"
                            />
                          </button>
                        )}
                      </td>
                    </tr>
                    {expanded ? (
                      <tr className="audit-expanded-row">
                        <td colSpan={5}>
                          <pre className="payload-json" id={`audit-payload-${entry.id}`}>
                            {JSON.stringify(entry.payload, null, 2)}
                          </pre>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {!loading && total > 0 ? (
        <Pagination
          total={total}
          offset={offset}
          limit={PAGE_SIZE}
          onChange={(nextOffset) => setOffset(Math.max(0, nextOffset))}
        />
      ) : null}
    </div>
  );
}
