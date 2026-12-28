import "../admin-rooms.css";
import { Thumbnail } from "../Library";

// 弹窗使用 shared Modal；Modal 内部通过 HTMLDialogElement.showModal() 渲染原生对话框。

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { CalendarDays, Download, Layers, Plus } from "lucide-react";
import type { RoomDetail, RoomSection, RoomSummary } from "../../shared/types";
import { formatDateTime, formatMoney } from "../../shared/format";
import type { BulkMarkPaidResponse } from "../types";
import { adminApi, adminDownload, errorMessage } from "../api";
import type { RoomListResponse, RoomResponse } from "../types";
import {
  EmptyState,
  ErrorNotice,
  Field,
  InlineNotice,
  LoadingBlock,
  Modal,
  PageHeader,
  Pagination,
  RoomStatusChip,
  SectionHeader,
  fromShanghaiInput,
  useNow,
  useUi,
} from "../ui";
import {
  RoomConfigFields,
  buildRoomPayload,
  defaultRoomForm,
  defaultStartInput,
  usePublishedOptions,
} from "../roomForm";
import type { RoomFormState } from "../roomForm";
import { ARCHIVE_REASON_LABELS } from "../labels";

type ModalState =
  | { type: "create" }
  | { type: "batch" }
  | { type: "copy"; room: RoomSummary }
  | null;

const SECTION_OPTIONS: { key: RoomSection; label: string }[] = [
  { key: "draft", label: "未开放预约" },
  { key: "open", label: "开放预约" },
  { key: "in_progress", label: "进行中" },
  { key: "unpaid", label: "未完全支付" },
  { key: "archived", label: "已归档" },
];

const EMPTY_STATE_TITLES: Record<RoomSection, string> = {
  draft: "暂无草稿房间",
  open: "暂无开放预约的房间",
  in_progress: "暂无进行中的房间",
  unpaid: "暂无未完全支付的房间",
  archived: "暂无已归档的房间",
};

const PAGE_SIZE = 100;

async function downloadSelection(rooms: RoomSummary[]) {
  const { unzipSync, zipSync, strFromU8, strToU8 } = await import("fflate");
  const files: Record<string, Uint8Array> = {};
  const entries = [];
  let schemaVersion: number | undefined;
  for (const { id, internalLabel, startsAt, status, archiveReason } of rooms) {
    const response = await fetch("/admin/api/rooms/" + id + "/analysis.zip");
    if (!response.ok) throw new Error(internalLabel + " 导出失败，HTTP " + response.status);
    const data = unzipSync(new Uint8Array(await response.arrayBuffer()));
    const manifest = JSON.parse(strFromU8(data["manifest.json"]));
    if (manifest.roomId !== id || manifest.containsPII !== false || !manifest.mediaIncluded ||
        (schemaVersion !== undefined && schemaVersion !== manifest.schemaVersion)) {
      throw new Error(internalLabel + " 分析文件清单不匹配");
    }
    schemaVersion = manifest.schemaVersion;
    const label = internalLabel.replace(/[\\/:*?"<>|\s\x00-\x1f]/g, "_").replace(/^\.+|\.+$/g, "").slice(0, 80);
    const folder = "rooms/" + (label || "room") + "-" + id;
    for (const [path, bytes] of Object.entries(data)) {
      if (path.split(/[\\/]/).includes("..")) throw new Error("分析文件路径无效");
      files[folder + "/" + path] = bytes;
    }
    entries.push({ roomId: id, internalLabel, startsAt, status, archiveReason, folder, rowCounts: manifest.rowCounts });
  }
  files["manifest.json"] = strToU8(JSON.stringify({
    schemaVersion, exportedAt: new Date().toISOString(), containsPII: false, mediaIncluded: true,
    roomCount: entries.length, rooms: entries,
  }, null, 2));
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([zipSync(files, { level: 1 })], { type: "application/zip" }));
  link.download = "moyo-selected-" + rooms.length + ".zip";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

const EMPTY_COUNTS: Record<RoomSection, number> = {
  draft: 0,
  open: 0,
  in_progress: 0,
  unpaid: 0,
  archived: 0,
};

const IN_PROGRESS_STATUSES = ["waiting", "instructions", "playing", "questionnaire"];
const PRE_START_STATUSES = ["draft", "open", "full"];

function resolveSection(params: URLSearchParams): RoomSection {
  const section = params.get("section");
  if (section !== null) {
    const match = SECTION_OPTIONS.find((entry) => entry.key === section);
    if (match) return match.key;
  }
  const status = params.get("status");
  switch (status) {
    case "draft":
      return "draft";
    case "open":
    case "full":
      return "open";
    case "waiting":
    case "instructions":
    case "playing":
    case "questionnaire":
      return "in_progress";
    case "archived":
      return "archived";
    default:
      return "draft";
  }
}

export function RoomsPage() {
  const { notify, confirm } = useUi();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [section, setSection] = useState<RoomSection>(() => resolveSection(searchParams));
  const [offset, setOffset] = useState(0);
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [counts, setCounts] = useState<Record<RoomSection, number>>(EMPTY_COUNTS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [modal, setModal] = useState<ModalState>(null);
  const [form, setForm] = useState<RoomFormState>(() =>
    defaultRoomForm({ mapGroups: [], instructions: [], questionnaires: [] }),
  );
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [modalError, setModalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [batchCount, setBatchCount] = useState("2");
  const [copyLabel, setCopyLabel] = useState("");
  const [copyStartsAt, setCopyStartsAt] = useState(defaultStartInput());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [exportingAll, setExportingAll] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const selected = rooms.filter(room => checked.includes(room.id));
  const [processing, setProcessing] = useState(false);
  const now = useNow(30000);
  const { options, loading: optionsLoading, error: optionsError } = usePublishedOptions();
  const sectionTabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const totalRooms = SECTION_OPTIONS.reduce((sum, entry) => sum + (counts[entry.key] ?? 0), 0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("section", section);
      params.set("limit", String(PAGE_SIZE));
      params.set("offset", String(offset));
      const response = await adminApi.get<RoomListResponse>(`/rooms?${params.toString()}`);
      setRooms(response.rooms);
      setChecked([]);
      setCounts({ ...EMPTY_COUNTS, ...response.counts });
      const total = response.counts[section] ?? 0;
      if (total > 0 && offset >= total) {
        setOffset(Math.floor((total - 1) / PAGE_SIZE) * PAGE_SIZE);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [section, offset]);

  useEffect(() => {
    void load();
  }, [load, reloadNonce]);

  const createRequested = searchParams.get("create") === "1";

  useEffect(() => {
    if (!createRequested || optionsLoading) return;
    setForm(defaultRoomForm(options));
    setSection("draft");
    setFormErrors({});
    setModalError(null);
    setModal({ type: "create" });
    const next = new URLSearchParams(searchParams);
    next.delete("create");
    next.delete("status");
    next.set("section", "draft");
    setSearchParams(next, { replace: true });
    // 仅响应一次 URL 中的创建请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createRequested, optionsLoading]);

  const refresh = useCallback(() => {
    setReloadNonce((value) => value + 1);
  }, []);

  function changeSection(next: RoomSection) {
    setSection(next);
    setOffset(0);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("status");
    nextParams.set("section", next);
    setSearchParams(nextParams, { replace: true });
  }

  function handleSectionKeyDown(
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") {
      return;
    }
    event.preventDefault();
    let nextIndex = index;
    if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + SECTION_OPTIONS.length) % SECTION_OPTIONS.length;
    } else if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % SECTION_OPTIONS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else {
      nextIndex = SECTION_OPTIONS.length - 1;
    }
    changeSection(SECTION_OPTIONS[nextIndex].key);
    sectionTabRefs.current[nextIndex]?.focus();
  }

  function openCreate() {
    setForm(defaultRoomForm(options));
    setFormErrors({});
    setModalError(null);
    setModal({ type: "create" });
  }

  function openBatch() {
    setForm(defaultRoomForm(options));
    setBatchCount("2");
    setFormErrors({});
    setModalError(null);
    setModal({ type: "batch" });
  }

  function openCopy(room: RoomSummary) {
    setCopyLabel(`${room.internalLabel} 副本`);
    setCopyStartsAt(defaultStartInput());
    setFormErrors({});
    setModalError(null);
    setModal({ type: "copy", room });
  }

  function closeModal() {
    if (submitting) return;
    setModal(null);
    setModalError(null);
    setFormErrors({});
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const shouldOpen = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "publish";
    const result = buildRoomPayload(form);
    setFormErrors(result.errors);
    if (!result.payload) return;
    setSubmitting(true);
    setModalError(null);
    try {
      const response = await adminApi.post<RoomResponse>("/rooms", result.payload);
      notify("Room 已创建");
      setModal(null);
      refresh();
      if (shouldOpen) await publishRoom(response.room);
      navigate(`/admin/rooms/${response.room.id}`);
    } catch (err) {
      setModalError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleBatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = buildRoomPayload(form);
    const count = Number(batchCount);
    const nextErrors = { ...result.errors };
    if (!Number.isInteger(count) || count < 1 || count > 20) {
      nextErrors.batchCount = "数量必须是 1 到 20 之间的整数";
    }
    setFormErrors(nextErrors);
    if (!result.payload || Object.keys(nextErrors).length > 0) return;
    setSubmitting(true);
    setModalError(null);
    try {
      const response = await adminApi.post<{ rooms: RoomSummary[] }>("/rooms/batch", {
        template: result.payload,
        count,
      });
      notify(`已创建 ${response.rooms.length} 个 Room`);
      setModal(null);
      refresh();
    } catch (err) {
      setModalError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCopy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (modal?.type !== "copy") return;
    const nextErrors: Record<string, string> = {};
    if (!copyLabel.trim()) nextErrors.copyLabel = "请填写内部名称";
    if (!copyStartsAt) nextErrors.copyStartsAt = "请选择新的开始时间";
    let startsAt: string | null = null;
    if (copyStartsAt) {
      try {
        startsAt = fromShanghaiInput(copyStartsAt);
        if (Number.isNaN(new Date(startsAt).getTime())) throw new Error("invalid");
      } catch {
        nextErrors.copyStartsAt = "开始时间格式不正确";
      }
    }
    setFormErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    setSubmitting(true);
    setModalError(null);
    try {
      const response = await adminApi.post<RoomResponse>(`/rooms/${modal.room.id}/copy`, {
        internalLabel: copyLabel.trim(),
        startsAt,
      });
      notify("Room 已复制");
      setModal(null);
      refresh();
      navigate(`/admin/rooms/${response.room.id}`);
    } catch (err) {
      setModalError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function publishRoom(room: RoomSummary) {
    const ok = await confirm({
      title: "开放预约",
      message: [
        `确认开放「${room.internalLabel}」的预约？`,
        `开始时间：${formatDateTime(room.startsAt)}`,
        `地图组：${room.mapGroup.name} v${room.mapGroup.version}`,
        `指导语：${room.instructions.player1.name} v${room.instructions.player1.version} / ${room.instructions.player2.name} v${room.instructions.player2.version}`,
        `问卷：${room.questionnaire.name} v${room.questionnaire.version}`,
        "开放后房间进入可报名状态。",
      ].join("\n"),
      confirmLabel: "开放预约",
    });
    if (!ok) return;
    setBusyId(room.id);
    try {
      await adminApi.post(`/rooms/${room.id}/publish`);
      notify("Room 已开放预约");
      refresh();
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setBusyId(null);
    }
  }

  async function closeBooking(room: RoomSummary) {
    const ok = await confirm({
      title: "关闭预约",
      message: [
        `确认关闭「${room.internalLabel}」的预约？`,
        "关闭后房间回到草稿状态，可继续修改配置。",
        "仅在没有有效预约时可以关闭预约。",
      ].join("\n"),
      confirmLabel: "关闭预约",
    });
    if (!ok) return;
    setBusyId(room.id);
    try {
      await adminApi.post(`/rooms/${room.id}/close-booking`);
      notify("Room 已关闭预约并回到草稿状态");
      refresh();
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setBusyId(null);
    }
  }

  async function cancelRoom(room: RoomSummary) {
    const ok = await confirm({
      title: "取消 Room",
      message: `确认取消「${room.internalLabel}」？已报名参与者会看到房间取消，已有记录会保留，相关预约会进入付款补算流程。`,
      confirmLabel: "取消 Room",
      danger: true,
    });
    if (!ok) return;
    setBusyId(room.id);
    try {
      await adminApi.post(`/rooms/${room.id}/cancel`);
      notify("Room 已取消并归档");
      refresh();
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setBusyId(null);
    }
  }

  async function archiveRoom(room: RoomSummary) {
    const ok = await confirm({
      title: "归档 Room",
      message: `确认归档「${room.internalLabel}」？房间将结束当前流程，未完成问卷的参与者不会被自动标记完成。已有数据会保留。`,
      confirmLabel: "归档",
      danger: true,
    });
    if (!ok) return;
    setBusyId(room.id);
    try {
      await adminApi.post(`/rooms/${room.id}/archive`, {});
      notify("Room 已归档");
      refresh();
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setBusyId(null);
    }
  }

  async function exportRoom(room: RoomSummary, kind: "json" | "analysis") {
    try {
      if (kind === "json") {
        await adminDownload(`/rooms/${room.id}/export.json`, `room-${room.id}.json`);
      } else {
        await adminDownload(`/rooms/${room.id}/analysis.zip`, `analysis-${room.id}.zip`);
      }
    } catch (err) {
      notify(errorMessage(err), "error");
    }
  }

  async function exportAllRooms() {
    setExportingAll(true);
    try {
      await adminDownload("/rooms/export-all.zip", "moyo-all-rooms.zip");
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setExportingAll(false);
    }
  }

  function roomStarted(room: RoomSummary): boolean {
    return Date.parse(room.startsAt) <= now;
  }

  async function runBatch(action: "publish" | "export" | "paid") {
    setProcessing(true);
    let changed = false;
    let published = 0;
    try {
      if (action === "export") {
        await downloadSelection(selected);
      } else if (action === "publish") {
        const drafts = selected.filter(room => room.status === "draft" && !roomStarted(room));
        if (!drafts.length) throw new Error("请选择开始时间在未来的草稿房间");
        const ok = await confirm({
          title: "开放 " + drafts.length + " 个房间的预约",
          message: [
            ...drafts.map(room => room.internalLabel + " · " + formatDateTime(room.startsAt) + " · " + room.mapGroup.name),
            ...(drafts.length === selected.length ? [] : ["已排除 " + (selected.length - drafts.length) + " 个已过开始时间的房间。"]),
            "确认后，参与者可以预约这些房间。",
          ].join("\n"),
          confirmLabel: "确认开放预约",
        });
        if (!ok) return;
        changed = true;
        for (const room of drafts) {
          await adminApi.post("/rooms/" + room.id + "/publish");
          published++;
        }
        notify("已开放 " + published + " 个房间的预约");
      } else {
        const pending = [];
        for (const room of selected) {
          const { payments } = await adminApi.get<RoomDetail>("/rooms/" + room.id);
          for (const payment of payments) {
            if (payment.status !== "pending") continue;
            if (!payment.id || !payment.name) throw new Error(room.internalLabel + " 付款记录不完整");
            pending.push({ id: payment.id, cents: payment.totalCents,
              line: [room.internalLabel, payment.name, payment.analysisCode, formatMoney(payment.totalCents)].filter(Boolean).join(" · ") });
          }
        }
        if (!pending.length) throw new Error("所选房间没有待支付记录");
        const sum = pending.reduce((total, item) => total + item.cents, 0);
        const ok = await confirm({
          title: "核对 " + pending.length + " 笔付款，共 " + formatMoney(sum),
          message: [...pending.map(item => item.line),
            "请确认以上款项均已实际支付。确认后将记录支付时间并写入审计日志，系统不会转账。"].join("\n"),
          confirmLabel: "确认标记为已支付", danger: true,
        });
        if (!ok) return;
        changed = true;
        const result = await adminApi.post<BulkMarkPaidResponse>("/payments/bulk-mark-paid", {
          paymentIds: pending.map(item => item.id),
        });
        notify("已更新 " + result.updated + " 笔，跳过 " + result.skipped + " 笔");
      }
    } catch (err) {
      notify((published ? "已开放 " + published + " 个房间，后续操作停止。" : "") + errorMessage(err), "error");
    } finally {
      if (changed) refresh();
      setProcessing(false);
    }
  }

  const canCloseBooking = (room: RoomSummary): boolean =>
    ["open", "full"].includes(room.status) && !roomStarted(room) && room.bookedCount === 0;

  const emptyAction =
    section === "draft" ? (
      <button
        type="button"
        className="admin-btn admin-btn-secondary"
        onClick={openCreate}
        disabled={optionsLoading}
        data-testid="room-create-empty"
      >
        创建 Room
      </button>
    ) : section === "open" && counts.draft > 0 ? (
      <button
        type="button"
        className="admin-btn admin-btn-secondary"
        onClick={() => changeSection("draft")}
      >
        查看草稿房间
      </button>
    ) : undefined;

  return (
    <div>
      <PageHeader
        title="房间"
        meta={
          <span>
            共 <strong>{totalRooms}</strong> 个房间
          </span>
        }
        actions={
          section === "draft" ? (
            <button
              type="button"
              className="admin-btn admin-btn-primary"
              onClick={openCreate}
              disabled={optionsLoading}
              data-testid="room-create"
            >
              <Plus size={16} />
              创建 Room
            </button>
          ) : undefined
        }
      />

      {optionsError ? <InlineNotice tone="warning">版本选项加载失败：{optionsError}</InlineNotice> : null}
      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}

      <div className="rooms-toolbar">
        <div
          className="rooms-tabs"
          role="tablist"
          aria-label="房间分区"
          data-testid="room-section-filter"
        >
          {SECTION_OPTIONS.map((entry, index) => {
            const active = section === entry.key;
            return (
              <button
                key={entry.key}
                ref={(node) => {
                  sectionTabRefs.current[index] = node;
                }}
                id={`room-section-tab-${entry.key}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls="room-section-panel"
                tabIndex={active ? 0 : -1}
                className={active ? "active" : undefined}
                onClick={() => changeSection(entry.key)}
                onKeyDown={(event) => handleSectionKeyDown(event, index)}
                data-testid={`room-section-${entry.key}`}
              >
                {entry.label}
                <span className="rooms-tab-count">{counts[entry.key] ?? 0}</span>
              </button>
            );
          })}
        </div>
        <div className="rooms-toolbar-actions">
          {section === "draft" ? (
            <button
              type="button"
              className="admin-btn admin-btn-secondary admin-btn-sm"
              onClick={openBatch}
              disabled={optionsLoading}
              data-testid="room-batch-create"
            >
              <Layers size={15} />
              批量创建
            </button>
          ) : null}
          <button
            type="button"
            className="admin-btn admin-btn-secondary admin-btn-sm"
            onClick={() => void exportAllRooms()}
            disabled={exportingAll}
            data-testid="room-export-all"
          >
            <Download size={15} />
            {exportingAll ? "导出中" : "导出全部"}
          </button>
        </div>
      </div>

      <div
        id="room-section-panel"
        role="tabpanel"
        aria-labelledby={`room-section-tab-${section}`}
        aria-busy={loading}
      >
        {loading ? (
          <LoadingBlock rows={7} label="正在加载房间" />
        ) : rooms.length === 0 ? (
          <EmptyState
            icon={CalendarDays}
            title={EMPTY_STATE_TITLES[section]}
            action={emptyAction}
          />
        ) : (
          <div>
            {selected.length > 0 && (
              <div className="room-bulk">
                <label className="room-select">
                  <input type="checkbox" checked={selected.length === rooms.length} disabled={processing}
                    ref={node => { if (node) node.indeterminate = selected.length < rooms.length; }}
                    onChange={e => setChecked(e.target.checked ? rooms.map(room => room.id) : [])} />
                  全选本页
                </label>
                <strong aria-live="polite">{processing ? "处理中" : "已选 " + selected.length + " 个房间"}</strong>
                <button className="admin-link-button" disabled={processing} onClick={() => setChecked([])}>取消选择</button>
                <button className="admin-btn admin-btn-sm admin-btn-secondary" disabled={processing}
                  onClick={() => void runBatch("export")}><Download size={15} />导出所选分析 ZIP</button>
                {section === "draft" && <button className="admin-btn admin-btn-sm admin-btn-primary"
                  disabled={processing} onClick={() => void runBatch("publish")}>批量开放预约</button>}
                {section === "unpaid" && <button className="admin-btn admin-btn-sm admin-btn-primary"
                  disabled={processing} onClick={() => void runBatch("paid")}>标记为已支付</button>}
              </div>
            )}
          <div className="admin-table-wrap">
            <table className="admin-table admin-table--wide rooms-table">
              <thead>
                <tr>
                  <th><label className="room-select">
                    <input type="checkbox" aria-label="选择本页全部房间" disabled={processing}
                      checked={selected.length === rooms.length}
                      ref={node => { if (node) node.indeterminate = selected.length > 0 && selected.length < rooms.length; }}
                      onChange={e => setChecked(e.target.checked ? rooms.map(room => room.id) : [])} />
                    房间
                  </label></th>
                  <th>状态</th>
                  <th className="admin-num">预约</th>
                  <th>地图组</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {rooms.map((room) => {
                  const started = roomStarted(room);
                  const map = options.mapGroups.find(g => g.versionId === room.mapGroup.versionId);
                  return (
                    <tr key={room.id}>
                      <td>
                        <div className="room-select">
                        <input type="checkbox" aria-label={"选择房间 " + room.internalLabel} disabled={processing}
                          checked={checked.includes(room.id)}
                          onChange={e => setChecked(e.target.checked ? [...checked, room.id] : checked.filter(id => id !== room.id))} />
                        <div className="admin-cell-stack">
                          <Link
                            className="admin-row-link admin-cell-truncate"
                            to={`/admin/rooms/${room.id}`}
                            title={room.internalLabel}
                          >
                            {room.internalLabel}
                          </Link>
                          <span className="admin-cell-sub rooms-time">
                            {formatDateTime(room.startsAt)}
                          </span>
                        </div>
                        </div>
                      </td>
                      <td>
                        <div className="admin-cell-stack">
                          <RoomStatusChip status={room.status} />
                          {room.archiveReason ? (
                            <span className="admin-cell-sub">
                              {ARCHIVE_REASON_LABELS[room.archiveReason] ?? room.archiveReason}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td>
                        <div className="rooms-capacity">
                          <span className="rooms-capacity-text">
                            {room.bookedCount}/{room.capacity}
                          </span>
                          <span className="rooms-capacity-meter" aria-hidden="true">
                            {Array.from({ length: Math.max(0, room.capacity) }).map((_, index) => (
                              <span
                                key={index}
                                className={index < room.bookedCount ? "is-filled" : undefined}
                              />
                            ))}
                          </span>
                        </div>
                      </td>
                      <td>
                        <div className="room-condition" title={room.mapGroup.name + " v" + room.mapGroup.version}>
                          {map && <Thumbnail group={map} size={49}/>}
                          <span>{room.mapGroup.maps.map(m => m.factorLevel || m.description).join(" / ") || room.mapGroup.name}</span>
                        </div>
                      </td>
                      <td className="admin-actions-cell">
                        <div className="rooms-actions">
                          <Link className="admin-link-button" to={`/admin/rooms/${room.id}`}>
                            查看
                          </Link>
                          {room.status === "draft" ? (
                            <button
                              type="button"
                              className="admin-link-button"
                              onClick={() => void publishRoom(room)}
                              disabled={busyId === room.id || started}
                              title={started ? "开始时间必须晚于当前时间" : undefined}
                              data-testid="room-publish"
                              data-room-id={room.id}
                            >
                              开放预约
                            </button>
                          ) : null}
                          {["open", "full"].includes(room.status) ? (
                            <button
                              type="button"
                              className="admin-link-button"
                              onClick={() => void closeBooking(room)}
                              disabled={busyId === room.id || !canCloseBooking(room)}
                              title={
                                started
                                  ? "开始时间已过，不能关闭预约"
                                  : room.bookedCount > 0
                                    ? "存在有效预约，无法关闭预约"
                                    : undefined
                              }
                              data-testid="room-close-booking"
                              data-room-id={room.id}
                            >
                              关闭预约
                            </button>
                          ) : null}
                          <details className="room-more">
                          <summary>更多</summary>
                          <div className="room-extra">
                          <button
                            type="button"
                            className="admin-link-button"
                            onClick={() => openCopy(room)}
                            disabled={busyId === room.id}
                            data-testid="room-copy"
                          >
                            复制
                          </button>
                          {PRE_START_STATUSES.includes(room.status) ? (
                            <button
                              type="button"
                              className="admin-link-button rooms-action-danger"
                              onClick={() => void cancelRoom(room)}
                              disabled={busyId === room.id}
                            >
                              取消
                            </button>
                          ) : null}
                          {IN_PROGRESS_STATUSES.includes(room.status) ? (
                            <button
                              type="button"
                              className="admin-link-button rooms-action-danger"
                              onClick={() => void archiveRoom(room)}
                              disabled={busyId === room.id}
                            >
                              归档
                            </button>
                          ) : null}
                          <span className="rooms-actions-divider" aria-hidden="true" />
                          <button
                            type="button"
                            className="admin-link-button"
                            onClick={() => void exportRoom(room, "json")}
                            data-testid="room-export-json"
                          >
                            导出 JSON
                          </button>
                          <button
                            type="button"
                            className="admin-link-button"
                            onClick={() => void exportRoom(room, "analysis")}
                            data-testid="room-export-analysis"
                          >
                            分析 ZIP
                          </button>
                          </div>
                          </details>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </div>
        )}

        {!loading && rooms.length > 0 ? (
          <Pagination
            total={counts[section]}
            offset={offset}
            limit={PAGE_SIZE}
            onChange={setOffset}
          />
        ) : null}
      </div>

      {modal?.type === "create" ? (
        <Modal title="创建 Room" onClose={closeModal} wide>
          <form onSubmit={handleCreate}>
            {optionsLoading ? <LoadingBlock rows={3} label="正在加载版本选项" /> : null}
            <RoomConfigFields
              form={form}
              errors={formErrors}
              options={options}
              onChange={setForm}
              disabled={submitting}
            />
            {modalError ? <InlineNotice tone="error">{modalError}</InlineNotice> : null}
            <div className="admin-modal-actions">
              <button type="button" className="admin-btn admin-btn-secondary" onClick={closeModal}>
                取消
              </button>
              <button
                type="submit"
                className="admin-btn admin-btn-secondary"
                disabled={submitting || optionsLoading}
                data-testid="room-submit"
              >
                {submitting ? "创建中" : "保存为草稿"}
              </button>
              <button type="submit" value="publish" className="admin-btn admin-btn-primary"
                disabled={submitting || optionsLoading}>创建并开放预约</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {modal?.type === "batch" ? (
        <Modal title="批量创建并行 Room" onClose={closeModal} wide>
          <form onSubmit={handleBatch}>
            {optionsLoading ? <LoadingBlock rows={3} label="正在加载版本选项" /> : null}
            <RoomConfigFields
              form={form}
              errors={formErrors}
              options={options}
              onChange={setForm}
              disabled={submitting}
              basicExtra={
                <Field
                  className="admin-col-4"
                  label="创建数量"
                  htmlFor="batch-count"
                  error={formErrors.batchCount}
                  hint="内部名称会按数量追加序号。"
                >
                  <input
                    id="batch-count"
                    className="admin-input"
                    type="number"
                    min="1"
                    max="20"
                    step="1"
                    value={batchCount}
                    onChange={(event) => setBatchCount(event.target.value)}
                    data-testid="room-batch-count"
                  />
                </Field>
              }
            />
            {modalError ? <InlineNotice tone="error">{modalError}</InlineNotice> : null}
            <div className="admin-modal-actions">
              <button type="button" className="admin-btn admin-btn-secondary" onClick={closeModal}>
                取消
              </button>
              <button
                type="submit"
                className="admin-btn admin-btn-primary"
                disabled={submitting || optionsLoading}
                data-testid="room-batch-submit"
              >
                {submitting ? "创建中" : "批量创建"}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {modal?.type === "copy" ? (
        <Modal title="复制 Room" onClose={closeModal}>
          <form onSubmit={handleCopy}>
            <InlineNotice tone="info">
              复制会保留地图组、指导语、问卷与窗口配置，不复制预约与运行数据。
            </InlineNotice>
            <dl className="admin-detail-list rooms-copy-source">
              <div>
                <dt>来源</dt>
                <dd>{modal.room.internalLabel}</dd>
              </div>
              <div>
                <dt>开始时间</dt>
                <dd>{formatDateTime(modal.room.startsAt)}</dd>
              </div>
              <div>
                <dt>地图组</dt>
                <dd>
                  {modal.room.mapGroup.name} v{modal.room.mapGroup.version}
                </dd>
              </div>
            </dl>
            <section className="admin-form-section">
              <SectionHeader index="01" title="基本信息" />
              <div className="admin-form-grid">
                <Field
                  className="admin-col-6"
                  label="内部名称"
                  htmlFor="copy-label"
                  error={formErrors.copyLabel}
                >
                  <input
                    id="copy-label"
                    className="admin-input"
                    value={copyLabel}
                    onChange={(event) => setCopyLabel(event.target.value)}
                    data-testid="room-copy-label"
                  />
                </Field>
                <Field
                  className="admin-col-6"
                  label="开始时间（Asia/Shanghai）"
                  htmlFor="copy-start"
                  error={formErrors.copyStartsAt}
                >
                  <input
                    id="copy-start"
                    className="admin-input"
                    type="datetime-local"
                    value={copyStartsAt}
                    onChange={(event) => setCopyStartsAt(event.target.value)}
                    data-testid="room-copy-start"
                  />
                </Field>
              </div>
            </section>
            {modalError ? <InlineNotice tone="error">{modalError}</InlineNotice> : null}
            <div className="admin-modal-actions">
              <button type="button" className="admin-btn admin-btn-secondary" onClick={closeModal}>
                取消
              </button>
              <button
                type="submit"
                className="admin-btn admin-btn-primary"
                disabled={submitting}
                data-testid="room-copy-submit"
              >
                {submitting ? "复制中" : "复制 Room"}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
