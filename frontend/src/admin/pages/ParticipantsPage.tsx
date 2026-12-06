import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent as ReactDragEvent, FormEvent } from "react";
import { Search, Upload, UserCheck, Users } from "lucide-react";
import type { AdminParticipant, ParticipantStatus } from "../../shared/types";
import { formatDateTime } from "../../shared/format";
import { adminApi, errorMessage, fileUploadForm } from "../api";
import type { CompletedImportReport, ParticipantListResponse } from "../types";
import {
  CardHeader,
  EmptyState,
  ErrorNotice,
  Field,
  InlineNotice,
  LoadingBlock,
  Modal,
  PageHeader,
  Pagination,
  ParticipantStatusChip,
  SectionHeader,
  useUi,
} from "../ui";
import { PARTICIPANT_STATUS_LABELS } from "../labels";
import "../admin-people.css";

// 弹窗使用 shared Modal；Modal 内部通过 HTMLDialogElement.showModal() 渲染原生对话框。

const PAGE_SIZE = 50;

export function ParticipantsPage() {
  const { notify, confirm } = useUi();
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [offset, setOffset] = useState(0);
  const [participants, setParticipants] = useState<AdminParticipant[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [completedFile, setCompletedFile] = useState<File | null>(null);
  const [completedReport, setCompletedReport] = useState<CompletedImportReport | null>(null);
  const [completedError, setCompletedError] = useState<string | null>(null);
  const [completedUploading, setCompletedUploading] = useState(false);
  const [completedDragging, setCompletedDragging] = useState(false);
  const completedInputRef = useRef<HTMLInputElement | null>(null);

  const [editing, setEditing] = useState<AdminParticipant | null>(null);
  const [editName, setEditName] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editStatus, setEditStatus] = useState<ParticipantStatus>("eligible");
  const [editNotes, setEditNotes] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeSourceQuery, setMergeSourceQuery] = useState("");
  const [mergeTargetQuery, setMergeTargetQuery] = useState("");
  const [mergeSourceOptions, setMergeSourceOptions] = useState<AdminParticipant[]>([]);
  const [mergeTargetOptions, setMergeTargetOptions] = useState<AdminParticipant[]>([]);
  const [mergeSource, setMergeSource] = useState<AdminParticipant | null>(null);
  const [mergeTarget, setMergeTarget] = useState<AdminParticipant | null>(null);
  const [mergeKeepPhone, setMergeKeepPhone] = useState<"target" | "source">("target");
  const [mergeFinalName, setMergeFinalName] = useState("");
  const [mergeReason, setMergeReason] = useState("");
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (appliedQuery) params.set("query", appliedQuery);
      if (statusFilter) params.set("status", statusFilter);
      params.set("limit", String(PAGE_SIZE));
      params.set("offset", String(offset));
      const response = await adminApi.get<ParticipantListResponse>(`/participants?${params.toString()}`);
      setParticipants(response.participants);
      setTotal(response.total);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [appliedQuery, statusFilter, offset]);

  useEffect(() => {
    void load();
  }, [load, reloadNonce]);

  const refresh = useCallback(() => {
    setReloadNonce((value) => value + 1);
  }, []);

  function handleSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setOffset(0);
    setAppliedQuery(query.trim());
  }

  function clearFilters() {
    setQuery("");
    setAppliedQuery("");
    setStatusFilter("");
    setOffset(0);
  }

  function openEdit(participant: AdminParticipant) {
    setEditing(participant);
    setEditName(participant.name);
    setEditPhone("");
    setEditStatus(participant.status);
    setEditNotes(participant.notes ?? "");
    setEditError(null);
  }

  async function handleCompletedImport() {
    if (!completedFile) {
      setCompletedError("请先选择 CSV 或 XLSX 文件");
      return;
    }
    setCompletedUploading(true);
    setCompletedError(null);
    setCompletedReport(null);
    try {
      const report = await adminApi.upload<CompletedImportReport>(
        "/participants/import-completed",
        fileUploadForm(completedFile),
      );
      setCompletedReport(report);
      notify(
        `导入完成：新建 ${report.created} 行，匹配 ${report.matched} 行，未匹配 ${report.unmatched} 行`,
      );
      setCompletedFile(null);
      if (completedInputRef.current) completedInputRef.current.value = "";
      refresh();
    } catch (err) {
      setCompletedError(errorMessage(err));
    } finally {
      setCompletedUploading(false);
    }
  }

  function acceptDroppedFile(
    event: ReactDragEvent<HTMLDivElement>,
    setFile: (file: File | null) => void,
    setDragging: (value: boolean) => void,
  ): void {
    event.preventDefault();
    event.stopPropagation();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) setFile(file);
  }

  async function toggleDisabled(participant: AdminParticipant) {
    if (participant.status === "disabled") {
      setBusyId(participant.id);
      try {
        await adminApi.patch(`/participants/${participant.id}`, { status: "eligible" });
        notify(`已启用 ${participant.name}`);
        refresh();
      } catch (err) {
        notify(errorMessage(err), "error");
      } finally {
        setBusyId(null);
      }
      return;
    }
    const ok = await confirm({
      title: "停用被试",
      message: `确认停用 ${participant.name}？停用后该被试仍可登录，但不能预约新的场次。已有的实验记录、预约和付款数据不会被删除。`,
      confirmLabel: "停用",
      danger: true,
    });
    if (!ok) return;
    setBusyId(participant.id);
    try {
      await adminApi.patch(`/participants/${participant.id}`, { status: "disabled" });
      notify(`已停用 ${participant.name}`);
      refresh();
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setBusyId(null);
    }
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    if (!editName.trim()) {
      setEditError("姓名不能为空");
      return;
    }
    if (editStatus === "disabled" && editing.status !== "disabled") {
      const ok = await confirm({
        title: "停用被试",
        message: `保存后 ${editName.trim()} 将被停用，仍可登录，但不能预约新的场次。已有记录会保留。`,
        confirmLabel: "停用并保存",
        danger: true,
      });
      if (!ok) return;
    }
    setSavingEdit(true);
    setEditError(null);
    try {
      await adminApi.patch(`/participants/${editing.id}`, {
        name: editName.trim(),
        phone: editPhone.trim() || undefined,
        status: editStatus,
        notes: editNotes.trim(),
      });
      notify("被试信息已更新");
      setEditing(null);
      refresh();
    } catch (err) {
      setEditError(errorMessage(err));
    } finally {
      setSavingEdit(false);
    }
  }

  async function searchMergeCandidates(
    query: string,
    setter: (items: AdminParticipant[]) => void,
  ) {
    if (!query.trim()) {
      setter([]);
      return;
    }
    try {
      const params = new URLSearchParams({
        query: query.trim(),
        limit: "10",
      });
      const response = await adminApi.get<ParticipantListResponse>(
        `/participants?${params.toString()}`,
      );
      setter(
        response.participants.filter(
          (item) => item.status !== "merged" && item.status !== "disabled",
        ),
      );
    } catch (err) {
      setMergeError(errorMessage(err));
    }
  }

  function openMerge() {
    setMergeSourceQuery("");
    setMergeTargetQuery("");
    setMergeSourceOptions([]);
    setMergeTargetOptions([]);
    setMergeSource(null);
    setMergeTarget(null);
    setMergeKeepPhone("target");
    setMergeFinalName("");
    setMergeReason("");
    setMergeError(null);
    setMergeOpen(true);
  }

  async function submitMerge(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMergeError(null);
    if (!mergeSource || !mergeTarget) {
      setMergeError("请选择来源账号和目标账号");
      return;
    }
    if (mergeSource.id === mergeTarget.id) {
      setMergeError("来源账号和目标账号不能相同");
      return;
    }
    if (!mergeReason.trim()) {
      setMergeError("必须填写合并原因");
      return;
    }
    const ok = await confirm({
      title: "合并账号",
      message: `确认把 ${mergeSource.name}（${mergeSource.phoneMasked}）合并到 ${mergeTarget.name}（${mergeTarget.phoneMasked}）？所有信息、实验数据、问卷记录和报酬记录会迁移到目标账号，来源账号会保留为已合并状态。`,
      confirmLabel: "确认合并",
      danger: true,
    });
    if (!ok) return;
    setMerging(true);
    try {
      await adminApi.post("/participants/merge", {
        sourceId: mergeSource.id,
        targetId: mergeTarget.id,
        keepPhoneFrom: mergeKeepPhone,
        finalName: mergeFinalName.trim() || undefined,
        reason: mergeReason.trim(),
      });
      notify("账号已合并");
      setMergeOpen(false);
      refresh();
    } catch (err) {
      setMergeError(errorMessage(err));
    } finally {
      setMerging(false);
    }
  }

  const statusOptions = useMemo(
    () =>
      (Object.keys(PARTICIPANT_STATUS_LABELS) as ParticipantStatus[]).map((value) => ({
        value,
        label: PARTICIPANT_STATUS_LABELS[value],
      })),
    [],
  );

  const hasFilters = Boolean(appliedQuery || statusFilter);

  return (
    <div>
      <PageHeader title="被试名单" />

      <form className="admin-filter-bar" onSubmit={handleSearch} role="search" aria-label="筛选被试">
        <div className="admin-filter-grow">
          <div className="admin-input-with-icon">
            <Search size={16} aria-hidden="true" />
            <input
              className="admin-input"
              placeholder="姓名、备注或完整手机号"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="搜索参与者"
              data-testid="participants-search"
            />
          </div>
        </div>
        <select
          className="admin-select admin-filter-sm"
          value={statusFilter}
          onChange={(event) => {
            setStatusFilter(event.target.value);
            setOffset(0);
          }}
          aria-label="按状态筛选"
          data-testid="participants-status-filter"
        >
          <option value="">全部状态</option>
          {statusOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <button type="submit" className="admin-btn admin-btn-primary">
          <Search size={15} aria-hidden="true" />
          搜索
        </button>
        <button
          type="button"
          className="admin-btn admin-btn-secondary"
          onClick={openMerge}
          data-testid="participants-merge-open"
        >
          <Users size={15} aria-hidden="true" />
          合并账号
        </button>
        {hasFilters ? (
          <button type="button" className="admin-btn admin-btn-ghost" onClick={clearFilters}>
            清除筛选
          </button>
        ) : null}
        <div className="people-filter-summary" aria-live="polite">
          <span>{hasFilters ? "筛选结果" : "全部被试"}</span>
          <strong>{total}</strong>
          <span>人</span>
        </div>
      </form>

      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
      {loading ? (
        <LoadingBlock rows={6} label="正在加载参与者" />
      ) : participants.length === 0 ? (
        <EmptyState
          icon={Users}
          compact
          title={hasFilters ? "没有匹配的参与者" : "暂无参与者"}
          description={
            hasFilters
              ? "调整搜索条件或状态筛选后再试。"
              : "参与者首次使用姓名和手机号登录后会自动出现在这里。"
          }
          action={
            hasFilters ? (
              <button type="button" className="admin-btn admin-btn-secondary" onClick={clearFilters}>
                清除筛选
              </button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="admin-table-wrap">
            <table className="admin-table" aria-label="参与者列表">
              <thead>
                <tr>
                  <th>姓名</th>
                  <th>状态</th>
                  <th className="people-align-right">同意时间</th>
                  <th>备注</th>
                  <th className="people-align-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {participants.map((participant) => (
                  <tr key={participant.id}>
                    <td>
                      <div className="admin-cell-stack">
                        <span className="people-name">{participant.name}</span>
                        <span className="admin-cell-sub admin-mono">{participant.phoneMasked}</span>
                      </div>
                    </td>
                    <td>
                      <ParticipantStatusChip status={participant.status} />
                    </td>
                    <td className="people-align-right people-time">
                      {formatDateTime(participant.consentedAt)}
                    </td>
                    <td>
                      {participant.notes ? (
                        <span className="admin-cell-truncate" title={participant.notes}>
                          {participant.notes}
                        </span>
                      ) : (
                        <span className="people-muted">—</span>
                      )}
                    </td>
                    <td className="people-align-right admin-actions-cell">
                      {participant.status === "merged" ? (
                        <span className="admin-cell-sub">
                          已合并到{" "}
                          {participant.mergedIntoName ?? participant.mergedIntoId ?? "目标账号"}
                        </span>
                      ) : (
                        <div className="people-row-actions">
                          <button
                            type="button"
                            className="admin-link-button"
                            onClick={() => openEdit(participant)}
                            data-testid={`participant-edit-${participant.id}`}
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            className={`admin-link-button${
                              participant.status === "disabled" ? "" : " people-action-danger"
                            }`}
                            onClick={() => void toggleDisabled(participant)}
                            disabled={busyId === participant.id}
                            data-testid={`participant-toggle-${participant.id}`}
                          >
                            {participant.status === "disabled" ? "启用" : "停用"}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination total={total} offset={offset} limit={PAGE_SIZE} onChange={setOffset} />
        </>
      )}

      <section className="admin-card people-import" aria-labelledby="completed-import-title">
        <CardHeader
          icon={Upload}
          title={<span id="completed-import-title">导入历史已完成名单</span>}
          meta={<span>CSV 或 XLSX，包含姓名和手机号</span>}
        />
        <div
          className={`admin-file-drop${completedDragging ? " is-dragover" : ""}`}
          onDragOver={(event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
            setCompletedDragging(true);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setCompletedDragging(false);
            }
          }}
          onDrop={(event) => acceptDroppedFile(event, setCompletedFile, setCompletedDragging)}
        >
          <div className="people-import-path">
            <input
              ref={completedInputRef}
              type="file"
              accept=".csv,.xlsx,.xlsm"
              data-testid="participants-import-completed"
              onChange={(event) => setCompletedFile(event.target.files?.[0] ?? null)}
              aria-label="选择历史已完成名单文件"
            />
            <button
              type="button"
              className="admin-btn admin-btn-primary"
              onClick={() => void handleCompletedImport()}
              disabled={completedUploading || !completedFile}
              data-testid="participants-import-completed-submit"
            >
              <UserCheck size={16} aria-hidden="true" />
              {completedUploading ? "导入中" : "上传并导入"}
            </button>
          </div>
          <p className="admin-drop-hint">也可以把文件拖到这里。手机号不存在时新建并标记已完成，姓名不一致时列为未匹配。</p>
        </div>
        {completedError ? (
          <div className="admin-error" role="alert">
            {completedError}
          </div>
        ) : null}
        {completedReport ? (
          <div className="admin-import-report" data-testid="participants-import-completed-report">
            <h3>导入报告</h3>
            <div className="admin-import-summary">
              <span>读取 {completedReport.total} 行</span>
              <span>新建 {completedReport.created} 行</span>
              <span>匹配 {completedReport.matched} 行</span>
              <span>未匹配 {completedReport.unmatched} 行</span>
            </div>
            {completedReport.rows.length > 0 ? (
              <div className="admin-import-errors people-import-report-rows">
                {completedReport.rows.map((item, index) => (
                  <div
                    key={`${item.row}-${index}`}
                    className={`admin-import-error-row${
                      item.status === "unmatched" ? "" : " is-success"
                    }`}
                  >
                    第 {item.row} 行 {item.name}（{item.phoneMasked}）：
                    {item.status === "created"
                      ? "新建成功"
                      : item.status === "matched"
                        ? "匹配成功"
                        : item.error ?? "未匹配"}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {editing ? (
        <Modal title="编辑被试" onClose={() => setEditing(null)}>
          <form onSubmit={saveEdit}>
            <div className="admin-form-section">
              <SectionHeader title="基本信息" />
              <Field label="姓名" htmlFor="participant-name">
                <input
                  id="participant-name"
                  className="admin-input"
                  value={editName}
                  onChange={(event) => setEditName(event.target.value)}
                  data-testid="participant-edit-name"
                />
              </Field>
              <Field
                label="手机号"
                htmlFor="participant-phone"
                hint={`当前 ${editing.phoneMasked}。留空保持不变。`}
              >
                <input
                  id="participant-phone"
                  className="admin-input"
                  value={editPhone}
                  onChange={(event) => setEditPhone(event.target.value)}
                  placeholder="输入完整新手机号"
                  data-testid="participant-edit-phone"
                />
              </Field>
            </div>
            <div className="admin-form-section">
              <SectionHeader title="状态与备注" />
              <Field
                label="状态"
                htmlFor="participant-status"
                hint="停用后仍可登录，但不能预约新场次；已完成表示不再参与新的实验。"
              >
                <select
                  id="participant-status"
                  className="admin-select"
                  value={editStatus}
                  onChange={(event) => setEditStatus(event.target.value as ParticipantStatus)}
                >
                  {statusOptions
                    .filter((option) => option.value !== "merged")
                    .map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                </select>
              </Field>
              <Field label="备注" htmlFor="participant-notes">
                <textarea
                  id="participant-notes"
                  className="admin-textarea people-notes-textarea"
                  value={editNotes}
                  onChange={(event) => setEditNotes(event.target.value)}
                />
              </Field>
            </div>
            {editError ? <InlineNotice tone="error">{editError}</InlineNotice> : null}
            <div className="admin-modal-actions">
              <button type="button" className="admin-btn admin-btn-secondary" onClick={() => setEditing(null)}>
                取消
              </button>
              <button
                type="submit"
                className="admin-btn admin-btn-primary"
                disabled={savingEdit}
                data-testid="participant-edit-save"
              >
                {savingEdit ? "保存中" : "保存"}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {mergeOpen ? (
        <Modal title="合并账号" onClose={() => setMergeOpen(false)} wide>
          <form onSubmit={submitMerge}>
            <InlineNotice tone="warning">
              合并后两个手机号都能登录，实验数据、问卷记录和报酬记录迁移到目标账号，来源账号保留为已合并状态。两个账号存在进行中的预约或同一场实验记录时不能合并。
            </InlineNotice>

            <div className="admin-form-section">
              <SectionHeader index="01" title="来源账号" meta="合并后保留为已合并状态" />
              <Field label="搜索来源账号" htmlFor="merge-source-query">
                <div className="people-query-row">
                  <input
                    id="merge-source-query"
                    className="admin-input"
                    value={mergeSourceQuery}
                    onChange={(event) => setMergeSourceQuery(event.target.value)}
                    placeholder="姓名或完整手机号"
                    data-testid="participants-merge-source-query"
                  />
                  <button
                    type="button"
                    className="admin-btn admin-btn-secondary"
                    onClick={() =>
                      void searchMergeCandidates(
                        mergeSourceQuery,
                        setMergeSourceOptions,
                      )
                    }
                  >
                    查找
                  </button>
                </div>
                {mergeSource ? (
                  <InlineNotice tone="info">
                    来源：{mergeSource.name}（{mergeSource.phoneMasked}）
                  </InlineNotice>
                ) : null}
                {mergeSourceOptions.length > 0 ? (
                  <div className="people-option-list">
                    {mergeSourceOptions.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className="people-option"
                        onClick={() => {
                          setMergeSource(item);
                          setMergeSourceOptions([]);
                        }}
                      >
                        <span>{item.name}</span>
                        <span className="admin-cell-sub admin-mono">{item.phoneMasked}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </Field>
            </div>

            <div className="admin-form-section">
              <SectionHeader index="02" title="目标账号" meta="保留为登录账号" />
              <Field label="搜索目标账号" htmlFor="merge-target-query">
                <div className="people-query-row">
                  <input
                    id="merge-target-query"
                    className="admin-input"
                    value={mergeTargetQuery}
                    onChange={(event) => setMergeTargetQuery(event.target.value)}
                    placeholder="姓名或完整手机号"
                    data-testid="participants-merge-target-query"
                  />
                  <button
                    type="button"
                    className="admin-btn admin-btn-secondary"
                    onClick={() =>
                      void searchMergeCandidates(
                        mergeTargetQuery,
                        setMergeTargetOptions,
                      )
                    }
                  >
                    查找
                  </button>
                </div>
                {mergeTarget ? (
                  <InlineNotice tone="info">
                    目标：{mergeTarget.name}（{mergeTarget.phoneMasked}）
                  </InlineNotice>
                ) : null}
                {mergeTargetOptions.length > 0 ? (
                  <div className="people-option-list">
                    {mergeTargetOptions.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className="people-option"
                        onClick={() => {
                          setMergeTarget(item);
                          setMergeTargetOptions([]);
                        }}
                      >
                        <span>{item.name}</span>
                        <span className="admin-cell-sub admin-mono">{item.phoneMasked}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </Field>
            </div>

            <div className="admin-form-section">
              <SectionHeader index="03" title="合并结果" />
              <Field label="保留手机号" htmlFor="merge-keep-phone">
                <select
                  id="merge-keep-phone"
                  className="admin-select"
                  value={mergeKeepPhone}
                  onChange={(event) =>
                    setMergeKeepPhone(event.target.value as "target" | "source")
                  }
                >
                  <option value="target">
                    保留目标账号手机号
                    {mergeTarget ? `（${mergeTarget.phoneMasked}）` : ""}
                  </option>
                  <option value="source">
                    保留来源账号手机号
                    {mergeSource ? `（${mergeSource.phoneMasked}）` : ""}
                  </option>
                </select>
              </Field>
              <Field
                label="最终姓名"
                htmlFor="merge-final-name"
                hint="留空保留目标账号姓名；合并后登录必须使用该姓名。"
              >
                <input
                  id="merge-final-name"
                  className="admin-input"
                  value={mergeFinalName}
                  onChange={(event) => setMergeFinalName(event.target.value)}
                />
              </Field>
              <Field label="合并原因" htmlFor="merge-reason" hint="必填，会写入审计日志。">
                <textarea
                  id="merge-reason"
                  className="admin-textarea people-reason-textarea"
                  value={mergeReason}
                  onChange={(event) => setMergeReason(event.target.value)}
                  data-testid="participants-merge-reason"
                />
              </Field>
            </div>

            {mergeError ? <InlineNotice tone="error">{mergeError}</InlineNotice> : null}
            <div className="admin-modal-actions">
              <button
                type="button"
                className="admin-btn admin-btn-secondary"
                onClick={() => setMergeOpen(false)}
              >
                取消
              </button>
              <button
                type="submit"
                className="admin-btn admin-btn-danger"
                disabled={merging}
                data-testid="participants-merge-submit"
              >
                {merging ? "合并中" : "确认合并"}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
