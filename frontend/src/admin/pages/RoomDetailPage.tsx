import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent } from "react";
import { Link, useParams } from "react-router-dom";
import {
  Activity,
  Archive,
  CalendarDays,
  CheckCircle2,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileJson,
  History,
  LayoutGrid,
  Link2,
  ListChecks,
  Search,
  Send,
  Settings2,
  TimerReset,
  UserPlus,
  UserX,
  Users,
  Wallet,
} from "lucide-react";
import type {
  AdminBooking,
  AdminRoomParticipant,
  ArchiveReason,
  MapGroupVersion,
  Payment,
  RoomDetail,
  RoomMonitor,
} from "../../shared/types";
import {
  formatCountdown,
  formatDateTime,
  formatDuration,
  formatMoney,
  secondsUntil,
} from "../../shared/format";
import { adminApi, adminDownload, errorMessage } from "../api";
import { downloadAnalysis } from "../roomExport";
import type {
  IdentityRecord,
  IdentityResponse,
  ManualPaymentPayload,
  MapGroupResponse,
  ParticipantListResponse,
  QuestionnaireLink,
  ResendQuestionnaireResponse,
} from "../types";
import {
  BookingStatusChip,
  CardHeader,
  EmptyState,
  ErrorNotice,
  Field,
  InlineNotice,
  JsonDetails,
  LoadingBlock,
  Modal,
  PageHeader,
  ParticipantStatusChip,
  PaymentStatusChip,
  QuestionnaireStatusChip,
  RoomStatusChip,
  SectionHeader,
  centsFromYuan,
  useNow,
  useUi,
  yuanFromCents,
} from "../ui";
import {
  ARCHIVE_REASON_LABELS,
  BOOKING_STATUS_LABELS,
  PARTICIPANT_STATUS_LABELS,
  PAYMENT_STATUS_LABELS,
  ROOM_STATUS_LABELS,
  archiveReasonOptionsForStatus,
  defaultArchiveReasonForStatus,
  paymentSourceLabel,
  phaseLabel,
} from "../labels";
import {
  RoomConfigFields,
  buildRoomPayload,
  roomFormFromSummary,
  usePublishedOptions,
} from "../roomForm";
import type { RoomFormState } from "../roomForm";
import { RoomMapPreview } from "./room-preview";
import "../admin-room-detail.css";

type TabKey = "overview" | "bookings" | "monitor" | "data" | "payments";

const TABS: { key: TabKey; label: string }[] = [
  { key: "overview", label: "概览" },
  { key: "bookings", label: "预约" },
  { key: "monitor", label: "监控" },
  { key: "data", label: "数据" },
  { key: "payments", label: "付款" },
];

function findParticipantForBooking(
  detail: RoomDetail,
  booking: AdminBooking,
): AdminRoomParticipant | undefined {
  return detail.participants.find(
    (item) =>
      item.name === booking.name && item.phoneMasked === booking.phoneMasked,
  );
}

function canMarkAbsent(detail: RoomDetail, booking: AdminBooking): boolean {
  if (!["booked", "attended"].includes(booking.status)) return false;
  const participant = findParticipantForBooking(detail, booking);
  if (participant?.instructionStartedAt) return false;
  if (participant === undefined) return true;
  if (participant.questionnaireStatus === "completed") return false;
  return !detail.payments.some(
    (payment) => payment.analysisCode === participant.analysisCode,
  );
}

const EARLY_EXIT_ARCHIVE_REASONS: ArchiveReason[] = [
  "abandoned",
  "technical_abort",
  "admin_aborted",
];

function isEarlyExitArchive(room: RoomDetail["room"]): boolean {
  return (
    room.status === "archived" &&
    room.archiveReason !== null &&
    EARLY_EXIT_ARCHIVE_REASONS.includes(room.archiveReason)
  );
}

function findBookingForParticipant(
  detail: RoomDetail,
  participant: AdminRoomParticipant | { role: number; name: string },
): AdminBooking | undefined {
  const detailParticipant = detail.participants.find(
    (item) => item.role === participant.role && item.name === participant.name,
  );
  const candidates = detail.bookings.filter((booking) => booking.status !== "canceled");
  if (detailParticipant) {
    const exact = candidates.find(
      (booking) =>
        booking.participantId === detailParticipant.participantId,
    );
    if (exact) return exact;
  }
  return candidates.find((booking) => booking.name === participant.name);
}

function ResolutionRow({booking, roomId, reload}: {
  booking: AdminBooking;
  roomId: string;
  reload: () => Promise<void>;
}) {
  const {confirm, notify} = useUi();
  const blocked = Boolean(booking.otherRoomResult) || booking.participantStatus !== "eligible";
  const [paid, setPaid] = useState("");
  const [rebook, setRebook] = useState("");
  const [busy, setBusy] = useState(false);
  const allow = !blocked && rebook === "yes";
  const externalPaid = paid === "yes";
  async function resolve() {
    const ok = await confirm({
      title: "确认处理 " + booking.name + " 的预约",
      message: (externalPaid ? "本场已线下支付。" : "本场未付款，后续无需支付。") +
        (allow ? "解除本场预约限制。" : "禁止后续预约。") +
        "确认后关闭本场问卷补交和付款入口，不生成付款单。此操作无法撤销。",
      confirmLabel: "确认处理",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await adminApi.post("/rooms/" + roomId + "/bookings/" + booking.id + "/resolve",
        {externalPaid, allowRebook:allow});
      notify("已处理 " + booking.name + " 的预约");
      await reload();
    } catch (error) {
      notify(errorMessage(error),"error");
    } finally {
      setBusy(false);
    }
  }
  return <div className="admin-action-row">
    <div className="admin-action-main">
      <div className="admin-action-title">{booking.name} · {booking.phoneMasked}</div>
      <div className="admin-action-detail">
        {BOOKING_STATUS_LABELS[booking.status]}
        {booking.otherRoomResult === "questionnaire" ? " · 已在其他房间提交问卷" :
          booking.otherRoomResult === "payment" ? " · 其他房间已有付款单" :
          blocked ? " · 账号限制预约" : ""}
      </div>
    </div>
    {booking.canResolve ? <div className="admin-action-controls room-resolution-controls">
      <select className="admin-select" aria-label={booking.name + "本场付款"} value={paid}
        onChange={e => setPaid(e.target.value)}>
        <option value="">本场付款</option>
        <option value="yes">已线下支付</option>
        <option value="no">未付，无需支付</option>
      </select>
      <select className="admin-select" aria-label={booking.name + "后续预约"} disabled={blocked}
        value={blocked ? "no" : rebook} onChange={e => setRebook(e.target.value)}>
        <option value="">后续预约</option>
        <option value="yes">允许再次预约</option>
        <option value="no">禁止再次预约</option>
      </select>
      <button className="admin-btn admin-btn-secondary" disabled={busy || !paid || (!blocked && !rebook)}
        onClick={() => void resolve()}>确认处理</button>
    </div> : <span>已处理 · {booking.externalPaid ? "已线下支付" : "无需支付"} ·
      {booking.allowRebook ? "已解除本场限制" : "禁止再次预约"}</span>}
  </div>;
}

export function RoomDetailPage() {
  const { roomId = "" } = useParams();
  const { notify, confirm } = useUi();
  const { options, loading: optionsLoading } = usePublishedOptions();
  const now = useNow(1000);

  const [detail, setDetail] = useState<RoomDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [tab, setTab] = useState<TabKey>("overview");
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function onTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const nextIndex = (index + step + TABS.length) % TABS.length;
    setTab(TABS[nextIndex].key);
    tabRefs.current[nextIndex]?.focus();
  }

  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState<RoomFormState | null>(null);
  const [editErrors, setEditErrors] = useState<Record<string, string>>({});
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const [candidateQuery, setCandidateQuery] = useState("");
  const [candidates, setCandidates] = useState<
    { id: string; name: string; phoneMasked: string }[] | null
  >(null);
  const [selectedParticipantId, setSelectedParticipantId] = useState("");
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [searchingParticipants, setSearchingParticipants] = useState(false);
  const [addingBooking, setAddingBooking] = useState(false);
  const [bookingBusy, setBookingBusy] = useState<string | null>(null);

  const [monitor, setMonitor] = useState<RoomMonitor | null>(null);
  const [monitorLoading, setMonitorLoading] = useState(false);
  const [monitorError, setMonitorError] = useState<string | null>(null);
  const [previewMapGroup, setPreviewMapGroup] = useState<MapGroupVersion | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [archiveReasonChoice, setArchiveReasonChoice] = useState<string | null>(null);
  const [extendOpen, setExtendOpen] = useState(false);
  const [extendMinutes, setExtendMinutes] = useState("5");
  const [extendError, setExtendError] = useState<string | null>(null);
  const [questionnaireLinks, setQuestionnaireLinks] = useState<QuestionnaireLink[]>([]);

  const [jatosParticipantId, setJatosParticipantId] = useState("");
  const [jatosWorkerId, setJatosWorkerId] = useState("");
  const [jatosStudyResultId, setJatosStudyResultId] = useState("");
  const [jatosComponentResultId, setJatosComponentResultId] = useState("");
  const [jatosAnswers, setJatosAnswers] = useState("");
  const [jatosError, setJatosError] = useState<string | null>(null);
  const [jatosSubmitting, setJatosSubmitting] = useState(false);

  const [paymentModal, setPaymentModal] = useState<{
    payment: Payment;
    amount: string;
    note: string;
  } | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [paymentSaving, setPaymentSaving] = useState(false);
  const [paymentBusy, setPaymentBusy] = useState<string | null>(null);

  const [identityModal, setIdentityModal] = useState<{
    participantId: string;
    name: string;
    existing: IdentityRecord | null;
    realName: string;
    alipayPhone: string;
    documentType: "id_card" | "passport";
    documentNumber: string;
    reason: string;
  } | null>(null);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [identitySaving, setIdentitySaving] = useState(false);
  const [identityBusy, setIdentityBusy] = useState<string | null>(null);

  const [manualPaymentOpen, setManualPaymentOpen] = useState(false);
  const [manualBookingId, setManualBookingId] = useState("");
  const [manualKind, setManualKind] = useState<
    "manual_showup" | "manual_completion" | "manual_compensation"
  >("manual_compensation");
  const [manualAmount, setManualAmount] = useState("");
  const [manualNote, setManualNote] = useState("");
  const [manualIdentity, setManualIdentity] = useState<IdentityRecord | null>(null);
  const [manualIdentityLoading, setManualIdentityLoading] = useState(false);
  const [manualRealName, setManualRealName] = useState("");
  const [manualAlipayPhone, setManualAlipayPhone] = useState("");
  const [manualDocumentType, setManualDocumentType] = useState<"id_card" | "passport">("id_card");
  const [manualDocumentNumber, setManualDocumentNumber] = useState("");
  const [manualPaymentError, setManualPaymentError] = useState<string | null>(null);
  const [manualPaymentSaving, setManualPaymentSaving] = useState(false);

  const [archiveCorrectionOpen, setArchiveCorrectionOpen] = useState(false);
  const [archiveCorrectionReason, setArchiveCorrectionReason] = useState<ArchiveReason | "">("");
  const [archiveCorrectionNote, setArchiveCorrectionNote] = useState("");
  const [archiveCorrectionError, setArchiveCorrectionError] = useState<string | null>(null);
  const [archiveCorrectionSaving, setArchiveCorrectionSaving] = useState(false);

  const [restoreBooking, setRestoreBooking] = useState<AdminBooking | null>(null);
  const [restoreNote, setRestoreNote] = useState("");
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreSaving, setRestoreSaving] = useState(false);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await adminApi.get<RoomDetail>(`/rooms/${roomId}`);
      setDetail(response);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [roomId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail, reloadNonce]);

  const refresh = useCallback(() => {
    setReloadNonce((value) => value + 1);
  }, []);

  const loadMonitor = useCallback(async () => {
    try {
      const response = await adminApi.get<RoomMonitor>(`/rooms/${roomId}/monitor`);
      setMonitor(response);
      setMonitorError(null);
    } catch (err) {
      setMonitorError(errorMessage(err));
    }
  }, [roomId]);

  useEffect(() => {
    if (tab !== "monitor") return;
    setMonitorLoading(true);
    void loadMonitor().finally(() => setMonitorLoading(false));
    const timer = window.setInterval(() => {
      void loadMonitor();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [tab, loadMonitor]);

  useEffect(() => {
    if (tab !== "bookings") return;
    let cancelled = false;
    setSearchingParticipants(true);
    adminApi
      .get<ParticipantListResponse>("/participants?status=eligible&limit=100")
      .then((response) => {
        if (!cancelled) {
          setCandidates(
            response.participants.map((participant) => ({
              id: participant.id,
              name: participant.name,
              phoneMasked: participant.phoneMasked,
            })),
          );
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setBookingError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setSearchingParticipants(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab]);

  const room = detail?.room ?? null;
  const canResendQuestionnaire =
    room !== null &&
    (room.status === "questionnaire" ||
      (isEarlyExitArchive(room) &&
        (detail?.participants.some(
          (participant) => participant.needsShowupQuestionnaire,
        ) ?? false)));
  const roomStarted = room !== null && Date.parse(room.startsAt) <= Date.now();
  const canEdit =
    room !== null &&
    (room.status === "draft" ||
      (["open", "full"].includes(room.status) && !roomStarted));
  const lockStartsAt = room !== null && room.status !== "draft";
  const previewVersionId = room?.mapGroup.versionId ?? "";
  const optionMapGroup = useMemo(
    () =>
      options.mapGroups.find(
        (item) => item.versionId === previewVersionId || item.id === previewVersionId,
      ) ?? null,
    [options.mapGroups, previewVersionId],
  );

  useEffect(() => {
    if (!previewVersionId || optionsLoading) return;
    if (optionMapGroup) {
      setPreviewMapGroup(optionMapGroup);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewMapGroup(null);
    adminApi
      .get<MapGroupResponse>(`/map-groups/${previewVersionId}`)
      .then((response) => {
        if (!cancelled) setPreviewMapGroup(response.mapGroup);
      })
      .catch((err: unknown) => {
        if (!cancelled) setPreviewError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [optionsLoading, optionMapGroup, previewVersionId]);
  const archiveOptions =
    room === null ? [] : archiveReasonOptionsForStatus(room.status, roomStarted);
  const defaultArchiveReason =
    room === null
      ? "admin_aborted"
      : defaultArchiveReasonForStatus(room.status, roomStarted);
  const archiveReason: ArchiveReason =
    archiveReasonChoice !== null &&
    archiveOptions.includes(archiveReasonChoice as ArchiveReason)
      ? (archiveReasonChoice as ArchiveReason)
      : defaultArchiveReason;
  const canForceArchive = archiveOptions.length > 0;

  const participantNameById = useMemo(() => {
    const map = new Map<string, string>();
    if (!detail) return map;
    for (const booking of detail.bookings) {
      map.set(booking.participantId, booking.name);
    }
    return map;
  }, [detail]);

  function beginEdit() {
    if (!room || !canEdit) return;
    setEditForm(roomFormFromSummary(room));
    setEditErrors({});
    setEditError(null);
    setEditing(true);
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editForm || !room) return;
    if (!canEdit) {
      setEditError("房间已开始或当前状态不可编辑，无法保存配置");
      return;
    }
    const result = buildRoomPayload(editForm);
    setEditErrors(result.errors);
    if (!result.payload) return;
    setSavingEdit(true);
    setEditError(null);
    try {
      const payload: Record<string, unknown> = { ...result.payload };
      if (room.status !== "draft") {
        delete payload.startsAt;
      }
      await adminApi.patch(`/rooms/${room.id}`, payload);
      notify("房间配置已保存");
      setEditing(false);
      refresh();
    } catch (err) {
      setEditError(errorMessage(err));
    } finally {
      setSavingEdit(false);
    }
  }

  async function searchParticipants(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSearchingParticipants(true);
    setBookingError(null);
    try {
      const params = new URLSearchParams();
      params.set("limit", "50");
      if (candidateQuery.trim()) params.set("query", candidateQuery.trim());
      else params.set("status", "eligible");
      const response = await adminApi.get<ParticipantListResponse>(`/participants?${params.toString()}`);
      setCandidates(
        response.participants.map((participant) => ({
          id: participant.id,
          name: participant.name,
          phoneMasked: participant.phoneMasked,
        })),
      );
      setSelectedParticipantId("");
    } catch (err) {
      setBookingError(errorMessage(err));
    } finally {
      setSearchingParticipants(false);
    }
  }

  async function addBooking(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!room) return;
    if (!selectedParticipantId) {
      setBookingError("请选择参与者");
      return;
    }
    setAddingBooking(true);
    setBookingError(null);
    try {
      await adminApi.post(`/rooms/${room.id}/bookings`, { participantId: selectedParticipantId });
      notify("预约已添加");
      setSelectedParticipantId("");
      refresh();
    } catch (err) {
      setBookingError(errorMessage(err));
    } finally {
      setAddingBooking(false);
    }
  }

  async function removeBooking(booking: AdminBooking) {
    if (!room) return;
    const ok = await confirm({
      title: "移除预约",
      message: `确认移除 ${booking.name} 的预约？移除后房间会重新开放对应名额。已产生的实验记录不会删除。`,
      confirmLabel: "移除预约",
      danger: true,
    });
    if (!ok) return;
    setBookingBusy(booking.id);
    try {
      await adminApi.delete(`/rooms/${room.id}/bookings/${booking.id}`);
      notify("预约已移除");
      refresh();
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setBookingBusy(null);
    }
  }

  async function markAbsent(booking: AdminBooking) {
    if (!room) return;
    const ok = await confirm({
      title: "把预约改成缺席",
      message: `确认把 ${booking.name} 的预约改成缺席？该参与者不会获得本场报酬；如果之后提交问卷，报酬记录会保留为 0 元。`,
      confirmLabel: "确认改为缺席",
      danger: true,
    });
    if (!ok) return;
    setBookingBusy(booking.id);
    try {
      await adminApi.post(`/rooms/${room.id}/actions`, {
        action: "mark_absent",
        bookingId: booking.id,
        participantId: booking.participantId,
      });
      notify("预约已改为缺席");
      refresh();
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setBookingBusy(null);
    }
  }

  async function openIdentity(booking: AdminBooking) {
    if (!room) return;
    setIdentityBusy(booking.id);
    try {
      const response = await adminApi.get<IdentityResponse>(
        `/rooms/${room.id}/participants/${booking.participantId}/identity`,
      );
      const identity = response.identity;
      setIdentityModal({
        participantId: booking.participantId,
        name: booking.name,
        existing: identity,
        realName: identity?.realName ?? "",
        alipayPhone: identity?.alipayPhone ?? "",
        documentType: identity?.documentType ?? "id_card",
        documentNumber: identity?.documentNumber ?? "",
        reason: "",
      });
      setIdentityError(null);
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setIdentityBusy(null);
    }
  }

  async function saveIdentity(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!room || !identityModal) return;
    if (!identityModal.reason.trim()) {
      setIdentityError("必须填写更正原因");
      return;
    }
    setIdentitySaving(true);
    setIdentityError(null);
    try {
      await adminApi.put<IdentityResponse>(
        `/rooms/${room.id}/participants/${identityModal.participantId}/identity`,
        {
          realName: identityModal.realName,
          alipayPhone: identityModal.alipayPhone,
          documentType: identityModal.documentType,
          documentNumber: identityModal.documentNumber,
          reason: identityModal.reason.trim(),
        },
      );
      notify("身份信息已保存");
      setIdentityModal(null);
      refresh();
    } catch (err) {
      setIdentityError(errorMessage(err));
    } finally {
      setIdentitySaving(false);
    }
  }

  async function loadManualIdentity(booking: AdminBooking | undefined) {
    if (!room || !booking) {
      setManualIdentity(null);
      return;
    }
    setManualIdentityLoading(true);
    try {
      const response = await adminApi.get<IdentityResponse>(
        `/rooms/${room.id}/participants/${booking.participantId}/identity`,
      );
      setManualIdentity(response.identity);
      if (response.identity === null) {
        setManualRealName(booking.name);
      }
    } catch (err) {
      setManualPaymentError(errorMessage(err));
    } finally {
      setManualIdentityLoading(false);
    }
  }

  function openManualPayment() {
    setManualBookingId("");
    setManualKind("manual_compensation");
    setManualAmount("");
    setManualNote("");
    setManualIdentity(null);
    setManualRealName("");
    setManualAlipayPhone("");
    setManualDocumentType("id_card");
    setManualDocumentNumber("");
    setManualPaymentError(null);
    setManualPaymentOpen(true);
  }

  async function submitManualPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!room) return;
    const booking = detail?.bookings.find((item) => item.id === manualBookingId);
    if (!booking) {
      setManualPaymentError("请选择参与者");
      return;
    }
    const cents = centsFromYuan(manualAmount);
    if (cents === null || cents <= 0) {
      setManualPaymentError("付款金额必须是大于 0 的金额");
      return;
    }
    if (!manualNote.trim()) {
      setManualPaymentError("必须填写付款备注");
      return;
    }
    if (!manualIdentity) {
      if (!manualRealName.trim() || !manualAlipayPhone.trim() || !manualDocumentNumber.trim()) {
        setManualPaymentError("没有身份记录时必须填写姓名、支付宝手机号和证件信息");
        return;
      }
    }
    const ok = await confirm({
      title: "手工创建付款",
      message: `确认给 ${booking.name} 创建 ${formatMoney(cents)} 的手工付款？备注：${manualNote.trim()}`,
      confirmLabel: "创建付款",
      danger: true,
    });
    if (!ok) return;
    setManualPaymentSaving(true);
    setManualPaymentError(null);
    const payload: ManualPaymentPayload = {
      roomId: room.id,
      participantId: booking.participantId,
      bookingId: booking.id,
      kind: manualKind,
      amountCents: cents,
      adminNote: manualNote.trim(),
    };
    if (!manualIdentity) {
      payload.identity = {
        realName: manualRealName.trim(),
        alipayPhone: manualAlipayPhone.trim(),
        documentType: manualDocumentType,
        documentNumber: manualDocumentNumber.trim(),
      };
    }
    try {
      await adminApi.post("/payments", payload);
      notify("手工付款已创建");
      setManualPaymentOpen(false);
      refresh();
    } catch (err) {
      setManualPaymentError(errorMessage(err));
    } finally {
      setManualPaymentSaving(false);
    }
  }

  function openArchiveCorrection() {
    if (!detail || detail.archiveReasonCorrectionOptions.length === 0) return;
    setArchiveCorrectionReason(detail.archiveReasonCorrectionOptions[0]);
    setArchiveCorrectionNote("");
    setArchiveCorrectionError(null);
    setArchiveCorrectionOpen(true);
  }

  async function submitArchiveCorrection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!room || !detail || !archiveCorrectionReason) return;
    if (!archiveCorrectionNote.trim()) {
      setArchiveCorrectionError("必须填写更正说明");
      return;
    }
    setArchiveCorrectionSaving(true);
    setArchiveCorrectionError(null);
    try {
      await adminApi.post(`/rooms/${room.id}/actions`, {
        action: "correct_archive_reason",
        reason: archiveCorrectionReason,
        note: archiveCorrectionNote.trim(),
        expectedCurrentReason: detail.room.archiveReason,
      });
      notify("结束原因已更正");
      setArchiveCorrectionOpen(false);
      refresh();
    } catch (err) {
      setArchiveCorrectionError(errorMessage(err));
    } finally {
      setArchiveCorrectionSaving(false);
    }
  }

  function openRestore(booking: AdminBooking) {
    setRestoreBooking(booking);
    setRestoreNote("");
    setRestoreError(null);
  }

  async function submitRestore(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!room || !restoreBooking) return;
    if (!restoreNote.trim()) {
      setRestoreError("必须填写恢复说明");
      return;
    }
    setRestoreSaving(true);
    setRestoreError(null);
    try {
      await adminApi.post(`/rooms/${room.id}/actions`, {
        action: "restore_attendance",
        bookingId: restoreBooking.id,
        note: restoreNote.trim(),
      });
      notify("到场记录已恢复");
      setRestoreBooking(null);
      refresh();
    } catch (err) {
      setRestoreError(errorMessage(err));
    } finally {
      setRestoreSaving(false);
    }
  }

  async function publishDraft() {
    if (!room || room.status !== "draft") return;
    const ok = await confirm({
      title: "开放预约",
      message: [room.internalLabel, formatDateTime(room.startsAt), room.mapGroup.name,
        room.instructions.player1.name, room.instructions.player2.name, room.questionnaire.name,
        "开放后参与者可以预约该房间。"].join("\n"),
      confirmLabel: "开放预约"
    });
    if (!ok) return;
    setActionBusy("publish");
    try {
      await adminApi.post(`/rooms/${room.id}/publish`);
      notify("已开放预约");
      refresh();
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setActionBusy(null);
    }
  }

  async function runAction(
    action: string,
    body: Record<string, unknown>,
    successMessage: string,
    busyKey: string,
  ): Promise<boolean> {
    if (!room) return false;
    setActionBusy(busyKey);
    try {
      await adminApi.post(`/rooms/${room.id}/actions`, { action, ...body });
      notify(successMessage);
      refresh();
      void loadMonitor();
      return true;
    } catch (err) {
      notify(errorMessage(err), "error");
      return false;
    } finally {
      setActionBusy(null);
    }
  }

  async function forceArchive() {
    if (!canForceArchive) return;
    const ok = await confirm({
      title: "强制归档",
      message: `确认强制归档「${room?.internalLabel ?? ""}」？归档原因：${ARCHIVE_REASON_LABELS[archiveReason]}。未完成问卷的参与者不会被自动标记完成。`,
      confirmLabel: "强制归档",
      danger: true,
    });
    if (!ok) return;
    await runAction("force_archive", { reason: archiveReason }, "房间已归档", "archive");
  }

  async function submitExtend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const minutes = Number(extendMinutes);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) {
      setExtendError("延长分钟数必须是 1 到 1440 之间的数字");
      return;
    }
    const ok = await runAction(
      "extend_wait",
      { minutes: Math.round(minutes) },
      `等待窗口已延长 ${Math.round(minutes)} 分钟`,
      "extend",
    );
    if (ok) {
      setExtendOpen(false);
      setExtendError(null);
    }
  }

  async function resendQuestionnaire() {
    if (!room) return;
    setActionBusy("resend");
    try {
      const response = await adminApi.post<ResendQuestionnaireResponse>(`/rooms/${room.id}/actions`, {
        action: "resend_questionnaire",
      });
      setQuestionnaireLinks(response.links);
      notify(`已生成 ${response.links.length} 个问卷链接`);
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setActionBusy(null);
    }
  }

  async function markCompleted(participant: AdminRoomParticipant | { role: number; name: string }) {
    if (!detail) return;
    const booking = findBookingForParticipant(detail, participant);
    if (!booking) {
      notify("未找到该参与者的预约记录，无法标记完成", "error");
      return;
    }
    const ok = await confirm({
      title: "标记完成",
      message: `确认将 ${participant.name} 标记为已完成？此操作会修改参与者状态，但不会代替问卷提交。`,
      confirmLabel: "标记完成",
    });
    if (!ok) return;
    await runAction(
      "mark_completed",
      { participantId: booking.participantId },
      `${participant.name} 已标记完成`,
      `complete-${booking.participantId}`,
    );
    refresh();
  }

  async function disableParticipant(participant: AdminRoomParticipant | { role: number; name: string }) {
    if (!detail) return;
    const booking = findBookingForParticipant(detail, participant);
    if (!booking) {
      notify("未找到该参与者的预约记录，无法停用", "error");
      return;
    }
    const ok = await confirm({
      title: "停用参与者",
      message: `确认停用 ${participant.name}？停用后仍可登录，但不能预约新的场次。已有实验记录、预约和付款数据会保留。`,
      confirmLabel: "停用",
      danger: true,
    });
    if (!ok) return;
    await runAction(
      "disable_participant",
      { participantId: booking.participantId },
      `${participant.name} 已停用`,
      `disable-${booking.participantId}`,
    );
    refresh();
  }

  async function submitJatos(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail) return;
    setJatosError(null);
    if (!jatosParticipantId) {
      setJatosError("请选择参与者");
      return;
    }
    if (!jatosStudyResultId.trim() || !jatosComponentResultId.trim()) {
      setJatosError("JATOS study result ID 和 component result ID 必填");
      return;
    }
    let answers: unknown;
    try {
      answers = JSON.parse(jatosAnswers);
    } catch {
      setJatosError("问卷答案不是有效的 JSON");
      return;
    }
    if (answers === null || typeof answers !== "object" || Array.isArray(answers)) {
      setJatosError("问卷答案必须是 JSON 对象");
      return;
    }
    const participantName =
      detail.participants.find((item) => {
        const booking = findBookingForParticipant(detail, item);
        return booking?.participantId === jatosParticipantId;
      })?.name ?? jatosParticipantId;
    const ok = await confirm({
      title: "从 JATOS 补齐问卷结果",
      message: `确认用 JATOS 结果补齐 ${participantName} 的问卷？补齐后问卷会标记为完成，答案会写入平台副本，并清理该参与者的问卷草稿。`,
      confirmLabel: "补齐结果",
      danger: true,
    });
    if (!ok) return;
    setJatosSubmitting(true);
    try {
      await adminApi.post(`/rooms/${detail.room.id}/actions`, {
        action: "import_jatos_result",
        participantId: jatosParticipantId,
        jatosWorkerId: jatosWorkerId.trim() || undefined,
        jatosStudyResultId: jatosStudyResultId.trim(),
        jatosComponentResultId: jatosComponentResultId.trim(),
        answers,
      });
      notify("JATOS 结果已补齐");
      setJatosAnswers("");
      refresh();
    } catch (err) {
      setJatosError(errorMessage(err));
    } finally {
      setJatosSubmitting(false);
    }
  }

  function openPayment(payment: Payment) {
    setPaymentModal({
      payment,
      amount: yuanFromCents(payment.overrideAmountCents ?? payment.totalCents),
      note: payment.note ?? "",
    });
    setPaymentError(null);
  }

  async function savePayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!paymentModal || !paymentModal.payment.id) return;
    const cents = centsFromYuan(paymentModal.amount);
    if (cents === null) {
      setPaymentError("覆盖金额必须是非负金额");
      return;
    }
    if (!paymentModal.note.trim()) {
      setPaymentError("覆盖金额必须填写备注");
      return;
    }
    const ok = await confirm({
      title: "覆盖付款金额",
      message: `确认将合计金额覆盖为 ${formatMoney(cents)}？\n备注：${paymentModal.note.trim()}`,
      confirmLabel: "覆盖金额",
      danger: true,
    });
    if (!ok) return;
    setPaymentSaving(true);
    setPaymentError(null);
    try {
      await adminApi.patch(`/payments/${paymentModal.payment.id}`, {
        overrideAmountCents: cents,
        adminNote: paymentModal.note.trim(),
      });
      notify("付款金额已覆盖");
      setPaymentModal(null);
      refresh();
    } catch (err) {
      setPaymentError(errorMessage(err));
    } finally {
      setPaymentSaving(false);
    }
  }

  async function markPaid(payment: Payment) {
    if (!payment.id) return;
    const ok = await confirm({
      title: "标记已支付",
      message: `确认将 ${formatMoney(payment.totalCents)} 标记为已支付？该操作会记录支付时间并写入审计日志。`,
      confirmLabel: "标记已支付",
    });
    if (!ok) return;
    setPaymentBusy(payment.id);
    try {
      await adminApi.patch(`/payments/${payment.id}`, {
        status: "paid",
        overrideAmountCents: payment.overrideAmountCents,
        adminNote: payment.note,
      });
      notify("已标记为已支付");
      refresh();
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setPaymentBusy(null);
    }
  }

  async function voidPayment(payment: Payment) {
    if (!payment.id) return;
    const ok = await confirm({
      title: "撤销付款",
      message: `确认撤销这笔 ${formatMoney(payment.totalCents)} 的手工付款？撤销后记录会被删除，仅允许撤销未支付的手工付款。`,
      confirmLabel: "撤销付款",
      danger: true,
    });
    if (!ok) return;
    setPaymentBusy(payment.id);
    try {
      await adminApi.delete(`/payments/${payment.id}`);
      notify("手工付款已撤销");
      refresh();
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setPaymentBusy(null);
    }
  }

  async function markPending(payment: Payment) {
    if (!payment.id) return;
    const ok = await confirm({
      title: "设为待支付",
      message: "确认将该付款记录恢复为待支付？支付时间会清除。",
      confirmLabel: "设为待支付",
    });
    if (!ok) return;
    setPaymentBusy(payment.id);
    try {
      await adminApi.patch(`/payments/${payment.id}`, {
        status: "pending",
        overrideAmountCents: payment.overrideAmountCents,
        adminNote: payment.note,
      });
      notify("已设为待支付");
      refresh();
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setPaymentBusy(null);
    }
  }

  async function downloadRoomJson() {
    if (!detail) return;
    try {
      await adminDownload(`/rooms/${detail.room.id}/export.json`);
    } catch (err) {
      notify(errorMessage(err), "error");
    }
  }

  async function downloadAnalysisZip() {
    if (!detail) return;
    try {
      await downloadAnalysis(detail.room);
    } catch (err) {
      notify(errorMessage(err), "error");
    }
  }

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      notify("链接已复制");
    } catch {
      notify("无法访问剪贴板，请手动复制链接", "error");
    }
  }

  if (loading && !detail) {
    return (
      <div>
        <PageHeader title="房间详情" />
        <LoadingBlock rows={8} label="正在加载房间详情" />
      </div>
    );
  }

  if (error && !detail) {
    return (
      <div>
        <PageHeader
          title="房间详情"
          actions={
            <Link className="admin-btn admin-btn-secondary" to="/admin/rooms">
              返回房间列表
            </Link>
          }
        />
        <ErrorNotice message={error} onRetry={() => void loadDetail()} />
      </div>
    );
  }

  if (!detail || !room) {
    return (
      <div>
        <PageHeader title="房间详情" />
        <EmptyState title="房间不存在" description="该房间可能已被删除。" />
      </div>
    );
  }

  const monitorParticipantRows =
    monitor?.participants.map((participant) => {
      const detailParticipant = detail.participants.find((item) => item.role === participant.role);
      return { monitor: participant, detail: detailParticipant };
    }) ?? [];

  const pendingPayments = detail.payments.filter((payment) => payment.status === "pending");
  const pendingPaymentCents = pendingPayments.reduce(
    (sum, payment) => sum + payment.totalCents,
    0,
  );
  const resolutionBookings = detail.bookings.filter(b => b.canResolve || b.allowRebook != null);
  const questionnairePendingCount = detail.participants.filter(
    (participant) => isEarlyExitArchive(room) ? participant.needsShowupQuestionnaire :
      participant.instructionStartedAt !== null &&
      participant.questionnaireStatus !== "completed",
  ).length;
  const questionnaireStage =
    room.status === "questionnaire" || isEarlyExitArchive(room);
  const openSlots = Math.max(0, room.capacity - room.bookedCount);
  const canAddBooking =
    ["open", "full"].includes(room.status) && openSlots > 0;
  const overviewTasks: {
    key: string;
    title: string;
    note: string;
    actionLabel: string;
    onAction: () => void;
  }[] = [];
  if (pendingPayments.length > 0) {
    overviewTasks.push({
      key: "payments",
      title: `${pendingPayments.length} 笔付款待支付`,
      note: `合计 ${formatMoney(pendingPaymentCents)}，等待标记已支付。`,
      actionLabel: "去付款",
      onAction: () => setTab("payments"),
    });
  }
  if (questionnaireStage && questionnairePendingCount > 0) {
    overviewTasks.push({
      key: "questionnaire",
      title: `${questionnairePendingCount} 名参与者尚未提交问卷`,
      note: "可以重发问卷链接，并确认提交状态。",
      actionLabel: "去监控",
      onAction: () => setTab("monitor"),
    });
  }
  if (room.status === "draft") {
    overviewTasks.push({
      key: "draft",
      title: "房间仍是草稿",
      note: "开放预约前可以继续修改配置。",
      actionLabel: "编辑配置",
      onAction: beginEdit,
    });
  }
  if (canAddBooking) {
    overviewTasks.push({
      key: "open-slots",
      title: `${openSlots} 个名额待报名`,
      note: "报名开放中，可以继续添加预约。",
      actionLabel: "去预约",
      onAction: () => setTab("bookings"),
    });
  }

  return (
    <div className="admin-room-detail">
      <PageHeader
        title={room.internalLabel}
        meta={
          <>
            <span className="admin-page-meta-item admin-mono" title={room.id}>
              房间 {room.id.length > 8 ? `${room.id.slice(0, 8)}…` : room.id}
            </span>
            <span className="admin-page-meta-item">
              <RoomStatusChip status={room.status} />
              {room.archiveReason ? (
                <span>{ARCHIVE_REASON_LABELS[room.archiveReason] ?? room.archiveReason}</span>
              ) : null}
            </span>
          </>
        }
        actions={
          <>
            <Link className="admin-btn admin-btn-secondary" to="/admin/rooms">
              返回列表
            </Link>
            {room.status === "draft" && (
              <button type="button" className="admin-btn admin-btn-primary" onClick={publishDraft}
                disabled={roomStarted || actionBusy !== null || savingEdit || editing}
                title={roomStarted ? "请先把开始时间改为未来时间" : undefined}>开放预约</button>
            )}
            <button
              type="button"
              className={room.status === "draft" ? "admin-btn admin-btn-secondary" : "admin-btn admin-btn-primary"}
              onClick={() => setTab("monitor")}
              data-testid="room-start-matching-monitor"
            >
              <Activity size={16} />
              打开监控
            </button>
          </>
        }
      />

      <div className="room-summary" role="group" aria-label="房间摘要">
        <div className="room-summary-item">
          <span className="room-summary-label">开始时间</span>
          <span className="room-summary-value">{formatDateTime(room.startsAt)}</span>
        </div>
        <div className="room-summary-item">
          <span className="room-summary-label">报名</span>
          <span className="room-summary-value">
            {room.bookedCount} / {room.capacity}
          </span>
        </div>
        <div className="room-summary-item">
          <span className="room-summary-label">地图组</span>
          <span className="room-summary-value">
            {room.mapGroup.name} v{room.mapGroup.version}
            <span className="room-summary-note">
              {room.mapGroup.rows} × {room.mapGroup.cols}
            </span>
          </span>
        </div>
        <div className="room-summary-item">
          <span className="room-summary-label">问卷</span>
          <span className="room-summary-value">
            {room.questionnaire.name} v{room.questionnaire.version}
          </span>
        </div>
      </div>

      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}

      <div className="admin-tabs" role="tablist" aria-label="房间详情分区">
        {TABS.map((entry, index) => (
          <button
            key={entry.key}
            ref={(node) => {
              tabRefs.current[index] = node;
            }}
            id={`room-tab-${entry.key}`}
            type="button"
            role="tab"
            aria-selected={tab === entry.key}
            aria-controls={`room-panel-${entry.key}`}
            tabIndex={tab === entry.key ? 0 : -1}
            className={tab === entry.key ? "active" : undefined}
            onClick={() => setTab(entry.key)}
            onKeyDown={(event) => onTabKeyDown(event, index)}
            data-testid={`room-tab-${entry.key}`}
          >
            {entry.label}
          </button>
        ))}
      </div>

      {tab === "overview" ? (
        <div
          className="admin-stack"
          role="tabpanel"
          id="room-panel-overview"
          aria-labelledby="room-tab-overview"
        >
          {resolutionBookings.length > 0 && (
            <section className="admin-card">
              <CardHeader icon={ListChecks} title="处理未完成的预约" />
              <div className="admin-action-list">
                {resolutionBookings.map(booking => <ResolutionRow key={booking.id}
                  booking={booking} roomId={room.id} reload={loadDetail}/>)}
              </div>
            </section>
          )}
          {overviewTasks.length > 0 ? (
            <section className="admin-card">
              <CardHeader
                icon={ListChecks}
                title="待处理"
                meta={<span>{overviewTasks.length} 项</span>}
              />
              <ul className="room-task-list">
                {overviewTasks.map((task) => (
                  <li className="room-task" key={task.key}>
                    <div className="room-task-main">
                      <span className="room-task-title">{task.title}</span>
                      <span className="room-task-note">{task.note}</span>
                    </div>
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary admin-btn-sm"
                      onClick={task.onAction}
                    >
                      {task.actionLabel}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="admin-card">
            <CardHeader
              icon={Users}
              title="参与者"
              meta={
                <>
                  <span>{detail.participants.length} 人</span>
                  {detail.jatosStudyCode ? (
                    <span className="admin-mono">JATOS {detail.jatosStudyCode}</span>
                  ) : null}
                </>
              }
            />
            {detail.participants.length > 0 && (
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>参与者</th>
                      <th>分析编号</th>
                      <th>指导语</th>
                      <th>理解测验</th>
                      <th>问卷</th>
                      <th>完成时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.participants.map((participant) => (
                      <tr key={participant.id}>
                        <td>
                          {participant.name}
                          <div className="admin-cell-sub">
                            玩家 {participant.role} · {participant.phoneMasked}
                          </div>
                        </td>
                        <td className="admin-mono">{participant.analysisCode}</td>
                        <td>{participant.instructionCompletedAt ? "已完成" : "未完成"}</td>
                        <td>
                          {participant.comprehensionPassedAt
                            ? `通过（${participant.comprehensionAttempts} 次）`
                            : participant.comprehensionAttempts > 0
                              ? `未通过（${participant.comprehensionAttempts} 次）`
                              : "未提交"}
                        </td>
                        <td>
                          <QuestionnaireStatusChip status={participant.questionnaireStatus} />
                        </td>
                        <td>{formatDateTime(participant.completedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <div className="admin-card overview-config">
            <section className="overview-fields">
              <CardHeader
                icon={Settings2}
                title="房间配置"
                actions={
                  canEdit && !editing ? (
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary admin-btn-sm"
                      onClick={beginEdit}
                      data-testid="room-edit"
                    >
                      编辑配置
                    </button>
                  ) : undefined
                }
              />

              {editing && editForm ? (
                <form onSubmit={saveEdit}>
                  <InlineNotice tone="info">
                    {lockStartsAt
                      ? "非草稿房间不可修改开始时间。地图组、指导语、问卷与窗口配置的变动会写入配置变更历史。"
                      : "保存后配置变动会写入配置变更历史。开始时间之后不能再修改配置。"}
                  </InlineNotice>
                  <RoomConfigFields
                    form={editForm}
                    errors={editErrors}
                    options={options}
                    onChange={setEditForm}
                    lockStartsAt={lockStartsAt}
                    disabled={savingEdit || !canEdit}
                  />
                  {editError ? <InlineNotice tone="error">{editError}</InlineNotice> : null}
                  <div className="admin-form-actions">
                    <button
                      type="submit"
                      className="admin-btn admin-btn-primary"
                      disabled={savingEdit || !canEdit}
                      data-testid="room-edit-save"
                    >
                      {savingEdit ? "保存中" : "保存配置"}
                    </button>
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary"
                      onClick={() => setEditing(false)}
                      disabled={savingEdit}
                    >
                      取消
                    </button>
                  </div>
                </form>
              ) : (
                <div className="admin-detail-groups">
                  <section className="admin-detail-group">
                    <SectionHeader title="地图与兵力" />
                    <dl className="admin-detail-list">
                      <div>
                        <dt>地图组</dt>
                        <dd>
                          {room.mapGroup.name} v{room.mapGroup.version}
                        </dd>
                      </div>
                      <div>
                        <dt>模式</dt>
                        <dd>{room.mapGroup.mode === "both" ? "Both 单图" : "A/B 双图"}</dd>
                      </div>
                      <div>
                        <dt>尺寸</dt>
                        <dd className="admin-mono">
                          {room.mapGroup.rows} × {room.mapGroup.cols}
                        </dd>
                      </div>
                      <div>
                        <dt>地图</dt>
                        <dd>
                          {room.mapGroup.maps.map((map) => (
                            <div key={map.slot}>
                              {map.slot}：{map.name}
                            </div>
                          ))}
                        </dd>
                      </div>
                      <div>
                        <dt>兵力方案</dt>
                        <dd>
                          {room.mapGroup.troopProfile.name} v{room.mapGroup.troopProfile.version}
                        </dd>
                      </div>
                    </dl>
                  </section>

                  <section className="admin-detail-group">
                    <SectionHeader title="材料" />
                    <dl className="admin-detail-list">
                      <div>
                        <dt>玩家 1 指导语</dt>
                        <dd>
                          {room.instructions.player1.name} v{room.instructions.player1.version}
                        </dd>
                      </div>
                      <div>
                        <dt>玩家 2 指导语</dt>
                        <dd>
                          {room.instructions.player2.name} v{room.instructions.player2.version}
                        </dd>
                      </div>
                      <div>
                        <dt>问卷</dt>
                        <dd>
                          {room.questionnaire.name} v{room.questionnaire.version}
                        </dd>
                      </div>
                    </dl>
                  </section>

                  <section className="admin-detail-group">
                    <SectionHeader title="报酬（继承自地图组）" />
                    <dl className="admin-detail-list">
                      <div>
                        <dt>基础费</dt>
                        <dd className="admin-mono">{formatMoney(room.mapGroup.payment.basePayCents)}</dd>
                      </div>
                      <div>
                        <dt>绩效单价</dt>
                        <dd className="admin-mono">
                          {formatMoney(room.mapGroup.payment.performanceRateCents)} / 士兵
                        </dd>
                      </div>
                      <div>
                        <dt>绩效保底</dt>
                        <dd className="admin-mono">{formatMoney(room.mapGroup.payment.performanceFloorCents)}</dd>
                      </div>
                      <div>
                        <dt>绩效上限</dt>
                        <dd className="admin-mono">{formatMoney(room.mapGroup.payment.performanceCapCents)}</dd>
                      </div>
                      <div>
                        <dt>到场费</dt>
                        <dd className="admin-mono">{formatMoney(room.mapGroup.payment.showupPayCents)}</dd>
                      </div>
                      <div>
                        <dt>量表费</dt>
                        <dd className="admin-mono">{formatMoney(room.mapGroup.payment.scalePayCents ?? 0)}</dd>
                      </div>
                    </dl>
                  </section>

                  <section className="admin-detail-group">
                    <SectionHeader title="窗口与记录" />
                    <dl className="admin-detail-list">
                      <div>
                        <dt>等待窗口</dt>
                        <dd>{formatDuration(room.waitWindowSeconds)}</dd>
                      </div>
                      <div>
                        <dt>重连窗口</dt>
                        <dd>{formatDuration(room.reconnectWindowSeconds)}</dd>
                      </div>
                      <div>
                        <dt>配置锁定</dt>
                        <dd>{room.configLockedAt ? formatDateTime(room.configLockedAt) : "未锁定"}</dd>
                      </div>
                      <div>
                        <dt>发布时间</dt>
                        <dd>{formatDateTime(room.publishedAt)}</dd>
                      </div>
                      <div>
                        <dt>创建时间</dt>
                        <dd>{formatDateTime(room.createdAt)}</dd>
                      </div>
                    </dl>
                  </section>
                </div>
              )}
            </section>

            <section className="overview-board">
              <CardHeader icon={LayoutGrid} title="地图预览" />
              <RoomMapPreview
                mapGroup={previewMapGroup}
                loading={optionsLoading || previewLoading}
                error={previewError}
              />
            </section>
          </div>
        </div>
      ) : null}

      {tab === "bookings" ? (
        <div
          className="admin-stack"
          role="tabpanel"
          id="room-panel-bookings"
          aria-labelledby="room-tab-bookings"
        >
          <section className="admin-card">
            <CardHeader
              icon={UserPlus}
              title="添加预约"
              meta={
                <span>
                  {searchingParticipants
                    ? "正在加载候选参与者"
                    : `候选 ${candidates?.length ?? 0} 人`}
                </span>
              }
            />
            {!["open", "full"].includes(room.status) ? (
              <InlineNotice tone="warning">
                只有已开放预约的房间可以添加预约。当前状态：{ROOM_STATUS_LABELS[room.status]}。
              </InlineNotice>
            ) : !canAddBooking ? (
              <InlineNotice tone="warning">
                该场次已满（{room.bookedCount} / {room.capacity}），无法添加预约。
              </InlineNotice>
            ) : null}
            <form className="admin-inline-form" onSubmit={searchParticipants}>
              <Field label="按姓名搜索参与者" htmlFor="booking-search">
                <input
                  id="booking-search"
                  className="admin-input"
                  value={candidateQuery}
                  onChange={(event) => setCandidateQuery(event.target.value)}
                  placeholder="输入姓名或备注"
                />
              </Field>
              <button type="submit" className="admin-btn admin-btn-secondary" disabled={searchingParticipants}>
                <Search size={15} />
                {searchingParticipants ? "搜索中" : "搜索"}
              </button>
            </form>
            <form className="admin-inline-form" onSubmit={addBooking}>
              <Field label="选择参与者" htmlFor="booking-participant">
                <select
                  id="booking-participant"
                  className="admin-select"
                  value={selectedParticipantId}
                  onChange={(event) => setSelectedParticipantId(event.target.value)}
                  disabled={!canAddBooking}
                  data-testid="booking-participant"
                >
                  <option value="">请选择</option>
                  {(candidates ?? []).map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.name}（{candidate.phoneMasked}）
                    </option>
                  ))}
                </select>
              </Field>
              <button
                type="submit"
                className="admin-btn admin-btn-primary"
                disabled={addingBooking || !canAddBooking}
                data-testid="booking-add-submit"
              >
                <UserPlus size={15} />
                {addingBooking ? "添加中" : "添加预约"}
              </button>
            </form>
            {bookingError ? <InlineNotice tone="error">{bookingError}</InlineNotice> : null}
            <p className="admin-hint">
              参与者必须已签署当前知情同意书，且没有其他有效预约。
            </p>
          </section>

          <section className="admin-card">
            <CardHeader
              icon={CalendarDays}
              title="预约名单"
              meta={<span>共 {detail.bookings.length} 条记录</span>}
            />
            {detail.bookings.length === 0 ? (
              <EmptyState compact title="暂无预约" />
            ) : (
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>参与者</th>
                      <th>参与者状态</th>
                      <th>预约状态</th>
                      <th>到场时间</th>
                      <th>创建时间</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.bookings.map((booking) => (
                      <tr key={booking.id}>
                        <td>
                          {booking.name}
                          <div className="admin-cell-sub admin-mono">{booking.phoneMasked}</div>
                        </td>
                        <td>
                          <ParticipantStatusChip status={booking.participantStatus} />
                        </td>
                        <td>
                          <BookingStatusChip status={booking.status} />
                        </td>
                        <td>{formatDateTime(booking.attendedAt)}</td>
                        <td>{formatDateTime(booking.createdAt)}</td>
                        <td className="admin-actions-cell">
                          <button
                            type="button"
                            className="admin-btn admin-btn-ghost admin-btn-sm"
                            onClick={() => void openIdentity(booking)}
                            disabled={identityBusy === booking.id}
                            data-testid={`booking-identity-${booking.id}`}
                          >
                            <Eye size={13} />
                            身份信息
                          </button>
                          {booking.canRestoreAttendance ? (
                            <button
                              type="button"
                              className="admin-btn admin-btn-secondary admin-btn-sm"
                              onClick={() => openRestore(booking)}
                              data-testid={`booking-restore-${booking.id}`}
                            >
                              恢复到场
                            </button>
                          ) : null}
                          {["booked", "attended"].includes(booking.status) &&
                          !["instructions", "playing", "questionnaire", "archived"].includes(room.status) ? (
                            <button
                              type="button"
                              className="admin-btn admin-btn-ghost admin-btn-sm"
                              onClick={() => void removeBooking(booking)}
                              disabled={bookingBusy === booking.id}
                            >
                              移除
                            </button>
                          ) : null}
                          {canMarkAbsent(detail, booking) ? (
                            <button
                              type="button"
                              className="admin-btn admin-btn-ghost admin-btn-sm"
                              onClick={() => void markAbsent(booking)}
                              disabled={bookingBusy === booking.id}
                            >
                              标记缺席
                            </button>
                          ) : null}
                          {room.status !== "archived" ? (
                            <>
                              <button
                                type="button"
                                className="admin-btn admin-btn-ghost admin-btn-sm"
                                onClick={() => void markCompleted({
                                  role: detail.participants.find(
                                    (item) => item.name === booking.name,
                                  )?.role ?? 1,
                                  name: booking.name,
                                })}
                                disabled={actionBusy !== null}
                              >
                                标记完成
                              </button>
                            </>
                          ) : null}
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

      {tab === "monitor" ? (
        <div
          className="admin-stack"
          role="tabpanel"
          id="room-panel-monitor"
          aria-labelledby="room-tab-monitor"
        >
          {monitorError ? <ErrorNotice message={monitorError} onRetry={() => void loadMonitor()} /> : null}
          {monitorLoading && !monitor ? <LoadingBlock rows={5} label="正在加载监控" /> : null}
          {monitor ? (
            <>
              <section className="admin-card">
                <CardHeader
                  icon={Activity}
                  title="运行状态"
                  meta={<span>自动刷新 3 秒</span>}
                />
                <div className="room-console-stats">
                  <div className="room-console-stat">
                    <div className="room-console-stat-label">阶段</div>
                    <div className="room-console-stat-value">{phaseLabel(monitor.phase)}</div>
                  </div>
                  <div className="room-console-stat">
                    <div className="room-console-stat-label">Trial / 回合</div>
                    <div className="room-console-stat-value">
                      {monitor.trialIndex === null || monitor.trialIndex === undefined
                        ? "—"
                        : monitor.trialIndex + 1}
                      {" / "}
                      {monitor.round ?? "—"}
                    </div>
                  </div>
                  <div className="room-console-stat">
                    <div className="room-console-stat-label">回合倒计时</div>
                    <div className="room-console-stat-value">
                      {monitor.turnDeadline
                        ? formatCountdown(secondsUntil(monitor.turnDeadline, now))
                        : "—"}
                    </div>
                  </div>
                  <div className="room-console-stat">
                    <div className="room-console-stat-label">休息倒计时</div>
                    <div className="room-console-stat-value">
                      {monitor.restDeadline
                        ? formatCountdown(secondsUntil(monitor.restDeadline, now))
                        : "—"}
                    </div>
                  </div>
                </div>
              </section>

              <section className="admin-card">
                <CardHeader
                  icon={Users}
                  title="参与者"
                  meta={<span>{monitor.participants.length} 人</span>}
                />
                {monitor.participants.length > 0 && (
                  <div className="admin-table-wrap">
                    <table className="admin-table">
                      <thead>
                        <tr>
                          <th>角色 / 姓名</th>
                          <th>在线</th>
                          <th>指导语</th>
                          <th>理解测验</th>
                          <th>问卷</th>
                          <th>断线至</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {monitorParticipantRows.map(({ monitor: participant, detail: detailParticipant }) => (
                          <tr key={participant.role}>
                            <td>
                              {participant.name}
                              <div className="admin-cell-sub">玩家 {participant.role}</div>
                            </td>
                            <td>
                              <span
                                className={`room-presence ${participant.online ? "is-online" : "is-offline"}`}
                              >
                                {participant.online ? "在线" : "离线"}
                              </span>
                            </td>
                            <td>{participant.instructionCompleted ? "已完成" : "未完成"}</td>
                            <td>
                              {participant.comprehensionPassed
                                ? `第 ${participant.comprehensionAttempts} 次提交通过`
                                : participant.comprehensionAttempts > 0
                                  ? `未通过，已提交 ${participant.comprehensionAttempts} 次`
                                  : "未提交"}
                            </td>
                            <td>
                              <QuestionnaireStatusChip status={participant.questionnaireStatus} />
                            </td>
                            <td>{formatDateTime(participant.disconnectedUntil)}</td>
                            <td className="admin-actions-cell">
                              {detailParticipant?.instructionStartedAt != null ? null : (
                                <button
                                  type="button"
                                  className="admin-btn admin-btn-ghost admin-btn-sm"
                                  onClick={() => void markCompleted(
                                    detailParticipant ?? { role: participant.role, name: participant.name },
                                  )}
                                  disabled={actionBusy !== null}
                                >
                                  <CheckCircle2 size={13} />
                                  标记完成
                                </button>
                              )}
                              <button
                                type="button"
                                className="admin-btn admin-btn-ghost admin-btn-sm"
                                onClick={() => void disableParticipant(
                                  detailParticipant ?? { role: participant.role, name: participant.name },
                                )}
                                disabled={actionBusy !== null}
                              >
                                <UserX size={13} />
                                停用
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="admin-card room-operations">
                <CardHeader icon={Settings2} title="房间操作" />
                <div className="admin-action-list">
                  <div className="admin-action-row">
                    <div className="admin-action-main">
                      <div className="admin-action-title">等待窗口</div>
                      <div className="admin-action-detail">
                        当前 {formatDuration(room.waitWindowSeconds)}
                      </div>
                    </div>
                    <div className="admin-action-controls">
                      <button
                        type="button"
                        className="admin-btn admin-btn-secondary"
                        onClick={() => {
                          setExtendMinutes("5");
                          setExtendError(null);
                          setExtendOpen(true);
                        }}
                        disabled={room.status !== "waiting" || actionBusy !== null}
                      >
                        <TimerReset size={15} />
                        延长等待窗口
                      </button>
                    </div>
                  </div>

                  <div className="admin-action-row">
                    <div className="admin-action-main">
                      <div className="admin-action-title">问卷链接</div>
                      <div className="admin-action-detail">
                        {room.status === "questionnaire"
                          ? "问卷阶段"
                          : isEarlyExitArchive(room)
                            ? (questionnairePendingCount ? "提前结束待问卷" : "无需催交")
                            : "当前不在问卷阶段"}
                      </div>
                    </div>
                    <div className="admin-action-controls">
                      <button
                        type="button"
                        className="admin-btn admin-btn-secondary"
                        onClick={() => void resendQuestionnaire()}
                        disabled={actionBusy !== null || !canResendQuestionnaire}
                      >
                        <Send size={15} />
                        重发问卷链接
                      </button>
                    </div>
                  </div>
                </div>
                {questionnaireLinks.length > 0 ? (
                  <div className="admin-import-report">
                    <SectionHeader title="问卷链接" />
                    <div className="room-link-list">
                      {questionnaireLinks.map((link) => (
                        <div className="room-link-row" key={link.participantId}>
                          <span className="room-link-name">
                            {participantNameById.get(link.participantId) ?? link.participantId}
                          </span>
                          <span className="admin-url-cell">{link.url}</span>
                          <button
                            type="button"
                            className="admin-btn admin-btn-secondary admin-btn-sm"
                            onClick={() => void copyLink(link.url)}
                          >
                            <Copy size={13} />
                            复制
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
                <div className="room-danger-zone">
                  <SectionHeader title="归档管理" meta={<span>归档后不能恢复</span>} />
                  <div className="admin-action-list">
                    <div className="admin-action-row">
                      <div className="admin-action-main">
                        <div className="admin-action-title">强制归档</div>
                        <div className="admin-action-detail">
                          {canForceArchive
                            ? "选择结束原因后归档，操作不可撤销。"
                            : "房间已归档，不能再次归档。"}
                        </div>
                        {canForceArchive ? (
                          <Field
                            label="结束原因"
                            htmlFor="archive-reason"
                            className="admin-action-field"
                          >
                            <select
                              id="archive-reason"
                              className="admin-select"
                              value={archiveReason}
                              onChange={(event) => setArchiveReasonChoice(event.target.value)}
                            >
                              {archiveOptions.map((reason) => (
                                <option key={reason} value={reason}>
                                  {ARCHIVE_REASON_LABELS[reason]}
                                </option>
                              ))}
                            </select>
                          </Field>
                        ) : null}
                      </div>
                      <div className="admin-action-controls">
                        {detail.archiveReasonCorrectionOptions.length > 0 ? (
                          <button
                            type="button"
                            className="admin-btn admin-btn-secondary"
                            onClick={openArchiveCorrection}
                            disabled={actionBusy !== null}
                            data-testid="room-correct-archive-reason"
                          >
                            <Archive size={15} />
                            更正结束原因
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="admin-btn admin-btn-danger"
                          onClick={() => void forceArchive()}
                          disabled={actionBusy !== null || !canForceArchive}
                        >
                          <Archive size={15} />
                          强制归档
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </section>

              <div className="room-console-grid">
                <details className="admin-card">
                  <summary><TimerReset size={18} /> 计时器 <span>{monitor.timers.length} 条</span></summary>
                  {monitor.timers.length === 0 ? (
                    <p className="admin-hint">暂无计时器。</p>
                  ) : (
                    <div className="admin-table-wrap">
                      <table className="admin-table admin-compact-table">
                        <thead>
                          <tr>
                            <th>类型</th>
                            <th>到期时间</th>
                            <th>状态</th>
                            <th>触发时间</th>
                          </tr>
                        </thead>
                        <tbody>
                          {monitor.timers.map((timer, index) => (
                            <tr key={`${timer.kind}-${index}`}>
                              <td className="admin-mono">{timer.kind}</td>
                              <td>{formatDateTime(timer.dueAt)}</td>
                              <td>{timer.status}</td>
                              <td>{formatDateTime(timer.firedAt)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </details>

                <details className="admin-card">
                  <summary><History size={18} /> 最近事件 <span>{monitor.events.length} 条</span></summary>
                  {monitor.events.length === 0 ? (
                    <p className="admin-hint">暂无事件。</p>
                  ) : (
                    <div className="admin-table-wrap">
                      <table className="admin-table admin-compact-table">
                        <thead>
                          <tr>
                            <th>事件</th>
                            <th>时间</th>
                            <th>数据</th>
                          </tr>
                        </thead>
                        <tbody>
                          {monitor.events.map((event, index) => (
                            <tr key={`${event.type}-${index}`}>
                              <td>
                                <span className="admin-event-type">{event.type}</span>
                              </td>
                              <td>{formatDateTime(event.createdAt)}</td>
                              <td>
                                {event.payload ? (
                                  <JsonDetails value={event.payload} label="事件数据" />
                                ) : (
                                  "—"
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </details>
              </div>

              <section className="admin-card">
                <CardHeader
                  icon={History}
                  title="Trial 记录"
                  meta={<span>{monitor.trials.length} 条</span>}
                />
                {monitor.trials.length === 0 ? (
                  <p className="admin-hint">暂无 Trial 记录。</p>
                ) : (
                  <div className="admin-table-wrap">
                    <table className="admin-table admin-compact-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>类型</th>
                          <th>开始</th>
                          <th>结束</th>
                          <th>胜者</th>
                          <th>结束原因</th>
                        </tr>
                      </thead>
                      <tbody>
                        {monitor.trials.map((trial) => (
                          <tr key={trial.trialIndex}>
                            <td className="admin-mono">{trial.trialIndex + 1}</td>
                            <td>{trial.isPractice ? "练习" : `正式 ${trial.formalTrial}`}</td>
                            <td>{formatDateTime(trial.startedAt)}</td>
                            <td>{formatDateTime(trial.endedAt)}</td>
                            <td>{trial.winner ?? "—"}</td>
                            <td>{trial.endReason ?? "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          ) : null}
        </div>
      ) : null}

      {tab === "data" ? (
        <div
          className="admin-stack"
          role="tabpanel"
          id="room-panel-data"
          aria-labelledby="room-tab-data"
        >
          <section className="admin-card">
            <CardHeader icon={Download} title="数据导出" />
            <div className="admin-btn-row">
              <button
                type="button"
                className="admin-btn admin-btn-primary"
                onClick={() => void downloadRoomJson()}
                data-testid="room-download-json"
              >
                <FileJson size={16} />
                下载完整 JSON
              </button>
              <button
                type="button"
                className="admin-btn admin-btn-primary"
                onClick={() => void downloadAnalysisZip()}
                data-testid="room-download-analysis"
              >
                <Download size={16} />
                下载分析 ZIP
              </button>
            </div>
            <p className="admin-hint room-card-note">
              分析 ZIP 使用假名分析编号，不包含姓名和手机号。
            </p>
          </section>

          <section className="admin-card">
            <CardHeader
              icon={Link2}
              title="问卷链接"
              meta={
                <span>
                  {room.status === "questionnaire"
                    ? "问卷阶段"
                    : isEarlyExitArchive(room)
                      ? (questionnairePendingCount ? "提前结束待问卷" : "无需催交")
                      : "当前不在问卷阶段"}
                </span>
              }
              actions={
                <button
                  type="button"
                  className="admin-btn admin-btn-secondary admin-btn-sm"
                  onClick={() => void resendQuestionnaire()}
                  disabled={actionBusy !== null || !canResendQuestionnaire}
                >
                  <Send size={14} />
                  获取问卷链接
                </button>
              }
            />
            {questionnaireLinks.length === 0 ? (
              <p className="admin-hint room-card-note">尚未生成链接。</p>
            ) : (
              <div className="room-link-list">
                {questionnaireLinks.map((link) => (
                  <div className="room-link-row" key={link.participantId}>
                    <span className="room-link-name">
                      {participantNameById.get(link.participantId) ?? link.participantId}
                    </span>
                    <span className="admin-url-cell">{link.url}</span>
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary admin-btn-sm"
                      onClick={() => void copyLink(link.url)}
                    >
                      <Copy size={13} />
                      复制
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="admin-card">
            <CardHeader
              icon={Database}
              title="从 JATOS 补齐问卷结果"
              meta={
                <>
                  {detail.jatosStudyCode ? (
                    <span className="admin-mono">study code {detail.jatosStudyCode}</span>
                  ) : null}
                  <span>按结果 ID 幂等保存</span>
                </>
              }
              actions={
                detail.jatosAdminUrl ? (
                  <a
                    className="admin-btn admin-btn-secondary admin-btn-sm"
                    href={detail.jatosAdminUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <ExternalLink size={14} />
                    打开 JATOS 后台
                  </a>
                ) : undefined
              }
            />
            <form onSubmit={submitJatos}>
              <div className="admin-form-row">
                <Field label="参与者" htmlFor="jatos-participant">
                  <select
                    id="jatos-participant"
                    className="admin-select"
                    value={jatosParticipantId}
                    onChange={(event) => setJatosParticipantId(event.target.value)}
                  >
                    <option value="">请选择</option>
                    {detail.participants.map((participant) => {
                      const booking = findBookingForParticipant(detail, participant);
                      return (
                        <option
                          key={participant.id}
                          value={booking?.participantId ?? ""}
                          disabled={!booking}
                        >
                          玩家 {participant.role} · {participant.name}
                          {booking ? "" : "（缺少 participantId）"}
                        </option>
                      );
                    })}
                  </select>
                </Field>
                <Field label="JATOS worker ID（可选）" htmlFor="jatos-worker">
                  <input
                    id="jatos-worker"
                    className="admin-input"
                    value={jatosWorkerId}
                    onChange={(event) => setJatosWorkerId(event.target.value)}
                  />
                </Field>
              </div>
              <div className="admin-form-row">
                <Field label="JATOS study result ID" htmlFor="jatos-study-result">
                  <input
                    id="jatos-study-result"
                    className="admin-input"
                    value={jatosStudyResultId}
                    onChange={(event) => setJatosStudyResultId(event.target.value)}
                  />
                </Field>
                <Field label="JATOS component result ID" htmlFor="jatos-component-result">
                  <input
                    id="jatos-component-result"
                    className="admin-input"
                    value={jatosComponentResultId}
                    onChange={(event) => setJatosComponentResultId(event.target.value)}
                  />
                </Field>
              </div>
              <Field label="问卷答案 JSON" htmlFor="jatos-answers" hint="必须是包含题目 ID 与答案的对象。">
                <textarea
                  id="jatos-answers"
                  className="admin-textarea"
                  value={jatosAnswers}
                  onChange={(event) => setJatosAnswers(event.target.value)}
                  placeholder='{"q1": "option_a"}'
                />
              </Field>
              {jatosError ? <InlineNotice tone="error">{jatosError}</InlineNotice> : null}
              <div className="admin-submit-row">
                <button
                  type="submit"
                  className="admin-btn admin-btn-primary"
                  disabled={jatosSubmitting}
                  data-testid="jatos-import-submit"
                >
                  {jatosSubmitting ? "补齐中" : "补齐结果"}
                </button>
              </div>
            </form>
          </section>

          <section className="admin-card">
            <CardHeader
              icon={History}
              title="配置记录"
              meta={<span>共 {detail.configRevisions.length} 次变更</span>}
            />
            <SectionHeader title="变更历史" />
            {detail.configRevisions.length === 0 ? (
              <p className="admin-hint">暂无配置变更记录。</p>
            ) : (
              <div className="admin-table-wrap">
                <table className="admin-table admin-compact-table">
                  <thead>
                    <tr>
                      <th>版本</th>
                      <th>记录时间</th>
                      <th>配置</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...detail.configRevisions].reverse().map((revision) => (
                      <tr key={revision.revision}>
                        <td className="admin-mono">#{revision.revision}</td>
                        <td>{formatDateTime(revision.createdAt)}</td>
                        <td>
                          <JsonDetails value={revision.config} label="查看配置" />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="admin-form-section">
              <SectionHeader
                title="配置快照"
                meta={detail.configSnapshot ? <span>已锁定</span> : <span>未锁定</span>}
              />
              {detail.configSnapshot ? (
                <JsonDetails value={detail.configSnapshot} label="查看最终配置快照" />
              ) : (
                <p className="admin-hint">房间尚未锁定配置。进入指导语阶段时会生成配置快照。</p>
              )}
            </div>
          </section>
        </div>
      ) : null}

      {tab === "payments" ? (
        <div
          className="admin-stack"
          role="tabpanel"
          id="room-panel-payments"
          aria-labelledby="room-tab-payments"
        >
          <section className="admin-card">
            <CardHeader
              icon={Wallet}
              title="付款明细"
              meta={
                detail.payments.length === 0
                  ? "尚无付款记录"
                  : pendingPayments.length > 0
                    ? `共 ${detail.payments.length} 笔 · 待支付 ${pendingPayments.length} 笔 ${formatMoney(pendingPaymentCents)}`
                    : `共 ${detail.payments.length} 笔`
              }
              actions={
                <button
                  type="button"
                  className="admin-btn admin-btn-secondary"
                  disabled={!detail.bookings.some(b => b.allowRebook == null)}
                  onClick={openManualPayment}
                  data-testid="payment-manual-open"
                >
                  <Wallet size={15} />
                  手工创建付款
                </button>
              }
            />
            {detail.payments.length === 0 ? (
              <EmptyState
                icon={Wallet}
                compact
                title="暂无付款记录"
                description="完成问卷后生成完成报酬；进入过指导语者提交后测问卷后生成到场费。"
              />
            ) : (
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>参与者</th>
                      <th>来源</th>
                      <th className="admin-num">基础费</th>
                      <th className="admin-num">绩效费</th>
                      <th className="admin-num">到场费</th>
                      <th className="admin-num">量表费</th>
                      <th className="admin-num">覆盖金额</th>
                      <th className="admin-num">合计</th>
                      <th>状态</th>
                      <th>备注</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.payments.map((payment, index) => (
                      <tr key={payment.id ?? index}>
                        <td>
                          {payment.name ?? "—"}
                          <div className="admin-cell-sub admin-mono">
                            {payment.analysisCode ?? "无分析编号"}
                          </div>
                        </td>
                        <td>{paymentSourceLabel(payment.source)}</td>
                        <td className="admin-amount">{formatMoney(payment.basePayCents)}</td>
                        <td className="admin-amount">{formatMoney(payment.performancePayCents)}</td>
                        <td className="admin-amount">{formatMoney(payment.showupPayCents)}</td>
                        <td className="admin-amount">{formatMoney(payment.scalePayCents)}</td>
                        <td className="admin-amount">{formatMoney(payment.overrideAmountCents)}</td>
                        <td className="admin-amount admin-total">{formatMoney(payment.totalCents)}</td>
                        <td>
                          <PaymentStatusChip status={payment.status} />
                        </td>
                        <td className="admin-cell-sub">{payment.note ?? "—"}</td>
                        <td className="admin-actions-cell">
                          <button
                            type="button"
                            className="admin-btn admin-btn-ghost admin-btn-sm"
                            onClick={() => openPayment(payment)}
                            disabled={!payment.id}
                          >
                            覆盖金额
                          </button>
                          {payment.status === "pending" ? (
                            <button
                              type="button"
                              className="admin-btn admin-btn-ghost admin-btn-sm"
                              onClick={() => void markPaid(payment)}
                              disabled={!payment.id || paymentBusy === payment.id}
                            >
                              标记已支付
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="admin-btn admin-btn-ghost admin-btn-sm"
                              onClick={() => void markPending(payment)}
                              disabled={!payment.id || paymentBusy === payment.id}
                            >
                              设为待支付
                            </button>
                          )}
                          {(payment.source ?? "computed") !== "computed" &&
                          payment.status === "pending" ? (
                            <button
                              type="button"
                              className="admin-btn admin-btn-ghost admin-btn-sm"
                              onClick={() => void voidPayment(payment)}
                              disabled={!payment.id || paymentBusy === payment.id}
                              data-testid={`payment-void-${payment.id ?? ""}`}
                            >
                              撤销付款
                            </button>
                          ) : null}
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

      {extendOpen ? (
        <Modal
          title="延长等待窗口"
          onClose={() => setExtendOpen(false)}
          footer={
            <>
              <button type="button" className="admin-btn admin-btn-secondary" onClick={() => setExtendOpen(false)}>
                取消
              </button>
              <button
                type="submit"
                form="extend-wait-form"
                className="admin-btn admin-btn-primary"
                disabled={actionBusy === "extend"}
              >
                {actionBusy === "extend" ? "保存中" : "延长"}
              </button>
            </>
          }
        >
          <form id="extend-wait-form" onSubmit={submitExtend}>
            <p className="admin-hint">仅在房间处于等待阶段时可用。延长后配置变更会记录到历史。</p>
            <Field label="延长分钟数" htmlFor="extend-minutes" error={extendError}>
              <input
                id="extend-minutes"
                className="admin-input"
                type="number"
                min="1"
                max="1440"
                value={extendMinutes}
                onChange={(event) => setExtendMinutes(event.target.value)}
              />
            </Field>
          </form>
        </Modal>
      ) : null}

      {paymentModal ? (
        <Modal
          title="覆盖付款金额"
          onClose={() => setPaymentModal(null)}
          footer={
            <>
              <button type="button" className="admin-btn admin-btn-secondary" onClick={() => setPaymentModal(null)}>
                取消
              </button>
              <button
                type="submit"
                form="payment-override-form"
                className="admin-btn admin-btn-danger"
                disabled={paymentSaving}
                data-testid="payment-override-submit"
              >
                {paymentSaving ? "保存中" : "保存覆盖金额"}
              </button>
            </>
          }
        >
          <form id="payment-override-form" onSubmit={savePayment}>
            <div className="admin-payment-summary" style={{ marginBottom: "16px" }}>
              <span>自动金额 {formatMoney(
                paymentModal.payment.basePayCents +
                  paymentModal.payment.performancePayCents +
                  paymentModal.payment.showupPayCents +
                  paymentModal.payment.scalePayCents,
              )}</span>
              <span>当前合计 {formatMoney(paymentModal.payment.totalCents)}</span>
            </div>
            <Field label="覆盖金额（元）" htmlFor="payment-override-amount" error={paymentError}>
              <input
                id="payment-override-amount"
                className="admin-input"
                type="number"
                min="0"
                step="0.01"
                value={paymentModal.amount}
                onChange={(event) =>
                  setPaymentModal({ ...paymentModal, amount: event.target.value })
                }
                data-testid="payment-override-amount"
              />
            </Field>
            <Field
              label="备注"
              htmlFor="payment-override-note"
              hint="覆盖金额必须填写备注，备注会写入审计日志。"
            >
              <textarea
                id="payment-override-note"
                className="admin-textarea"
                value={paymentModal.note}
                onChange={(event) => setPaymentModal({ ...paymentModal, note: event.target.value })}
                style={{ minHeight: "90px" }}
                data-testid="payment-override-note"
              />
            </Field>
          </form>
        </Modal>
      ) : null}

      {identityModal ? (
        <Modal
          title={identityModal.existing ? "更正身份信息" : "录入身份信息"}
          onClose={() => setIdentityModal(null)}
          footer={
            <>
              <button
                type="button"
                className="admin-btn admin-btn-secondary"
                onClick={() => setIdentityModal(null)}
              >
                取消
              </button>
              <button
                type="submit"
                form="identity-form"
                className="admin-btn admin-btn-primary"
                disabled={identitySaving}
                data-testid="identity-save"
              >
                {identitySaving ? "保存中" : "保存身份信息"}
              </button>
            </>
          }
        >
          <form id="identity-form" onSubmit={saveIdentity}>
            <p className="admin-hint">
              参与者：{identityModal.name}。更正后会立即影响支付名单和报销清单。
            </p>
            <Field label="真实姓名" htmlFor="identity-real-name">
              <input
                id="identity-real-name"
                className="admin-input"
                value={identityModal.realName}
                onChange={(event) =>
                  setIdentityModal({ ...identityModal, realName: event.target.value })
                }
              />
            </Field>
            <Field label="支付宝手机号" htmlFor="identity-alipay-phone">
              <input
                id="identity-alipay-phone"
                className="admin-input"
                value={identityModal.alipayPhone}
                onChange={(event) =>
                  setIdentityModal({ ...identityModal, alipayPhone: event.target.value })
                }
              />
            </Field>
            <Field label="证件类型" htmlFor="identity-document-type">
              <select
                id="identity-document-type"
                className="admin-select"
                value={identityModal.documentType}
                onChange={(event) =>
                  setIdentityModal({
                    ...identityModal,
                    documentType: event.target.value as "id_card" | "passport",
                  })
                }
              >
                <option value="id_card">身份证</option>
                <option value="passport">护照</option>
              </select>
            </Field>
            <Field label="证件号码" htmlFor="identity-document-number">
              <input
                id="identity-document-number"
                className="admin-input"
                value={identityModal.documentNumber}
                onChange={(event) =>
                  setIdentityModal({ ...identityModal, documentNumber: event.target.value })
                }
              />
            </Field>
            <Field
              label="更正原因"
              hint="必填，会写入管理端审计；不要在原因中填写证件号码、支付宝手机号等敏感信息。"
            >
              <textarea
                className="admin-textarea"
                value={identityModal.reason}
                onChange={(event) =>
                  setIdentityModal({ ...identityModal, reason: event.target.value })
                }
                style={{ minHeight: "80px" }}
                data-testid="identity-reason"
              />
            </Field>
            {identityError ? <InlineNotice tone="error">{identityError}</InlineNotice> : null}
          </form>
        </Modal>
      ) : null}

      {manualPaymentOpen ? (
        <Modal
          title="手工创建付款"
          onClose={() => setManualPaymentOpen(false)}
          footer={
            <>
              <button
                type="button"
                className="admin-btn admin-btn-secondary"
                onClick={() => setManualPaymentOpen(false)}
              >
                取消
              </button>
              <button
                type="submit"
                form="manual-payment-form"
                className="admin-btn admin-btn-danger"
                disabled={manualPaymentSaving}
                data-testid="payment-manual-submit"
              >
                {manualPaymentSaving ? "创建中" : "创建付款"}
              </button>
            </>
          }
        >
          <form id="manual-payment-form" onSubmit={submitManualPayment}>
            <Field label="参与者" htmlFor="manual-payment-booking">
              <select
                id="manual-payment-booking"
                className="admin-select"
                value={manualBookingId}
                onChange={(event) => {
                  const booking = detail.bookings.find(
                    (item) => item.id === event.target.value,
                  );
                  setManualBookingId(event.target.value);
                  setManualIdentity(null);
                  if (booking && booking.status !== "attended") {
                    setManualKind("manual_compensation");
                  }
                  void loadManualIdentity(booking);
                }}
                data-testid="payment-manual-booking"
              >
                <option value="">请选择</option>
                {detail.bookings.filter(b => b.allowRebook == null).map((booking) => (
                  <option key={booking.id} value={booking.id}>
                    {booking.name}（{BOOKING_STATUS_LABELS[booking.status]}）
                  </option>
                ))}
              </select>
            </Field>
            <Field label="付款类型" htmlFor="manual-payment-kind">
              <select
                id="manual-payment-kind"
                className="admin-select"
                value={manualKind}
                onChange={(event) =>
                  setManualKind(
                    event.target.value as
                      | "manual_showup"
                      | "manual_completion"
                      | "manual_compensation",
                  )
                }
              >
                <option value="manual_showup">到场费</option>
                <option value="manual_completion">完成报酬补偿</option>
                <option value="manual_compensation">其他补偿</option>
              </select>
            </Field>
            <Field label="金额（元）" htmlFor="manual-payment-amount">
              <input
                id="manual-payment-amount"
                className="admin-input"
                type="number"
                min="0.01"
                step="0.01"
                value={manualAmount}
                onChange={(event) => setManualAmount(event.target.value)}
                data-testid="payment-manual-amount"
              />
            </Field>
            <Field
              label="备注"
              hint="必填。备注会进入付款记录和分析导出，不要填写姓名、手机号或证件号。"
            >
              <textarea
                className="admin-textarea"
                value={manualNote}
                onChange={(event) => setManualNote(event.target.value)}
                style={{ minHeight: "80px" }}
                data-testid="payment-manual-note"
              />
            </Field>
            <p className="admin-hint">
              支付截止日期按问卷提交时间计算；没有问卷提交记录时按创建时间计算。
            </p>
            {manualIdentityLoading ? (
              <p className="admin-hint">正在读取身份信息…</p>
            ) : manualIdentity ? (
              <InlineNotice tone="info">
                已有身份记录：{manualIdentity.realName}，支付宝手机号{" "}
                {manualIdentity.alipayPhone}。需要修改请先使用预约表中的“身份信息”。
              </InlineNotice>
            ) : (
              <>
                <p className="admin-hint">
                  该参与者还没有身份记录，必须同时录入姓名、支付宝手机号和证件信息。
                </p>
                <Field label="真实姓名">
                  <input
                    className="admin-input"
                    value={manualRealName}
                    onChange={(event) => setManualRealName(event.target.value)}
                  />
                </Field>
                <Field label="支付宝手机号">
                  <input
                    className="admin-input"
                    value={manualAlipayPhone}
                    onChange={(event) => setManualAlipayPhone(event.target.value)}
                  />
                </Field>
                <Field label="证件类型">
                  <select
                    className="admin-select"
                    value={manualDocumentType}
                    onChange={(event) =>
                      setManualDocumentType(
                        event.target.value as "id_card" | "passport",
                      )
                    }
                  >
                    <option value="id_card">身份证</option>
                    <option value="passport">护照</option>
                  </select>
                </Field>
                <Field label="证件号码">
                  <input
                    className="admin-input"
                    value={manualDocumentNumber}
                    onChange={(event) => setManualDocumentNumber(event.target.value)}
                  />
                </Field>
              </>
            )}
            {manualPaymentError ? (
              <InlineNotice tone="error">{manualPaymentError}</InlineNotice>
            ) : null}
          </form>
        </Modal>
      ) : null}

      {archiveCorrectionOpen && detail ? (
        <Modal
          title="更正结束原因"
          onClose={() => setArchiveCorrectionOpen(false)}
          footer={
            <>
              <button
                type="button"
                className="admin-btn admin-btn-secondary"
                onClick={() => setArchiveCorrectionOpen(false)}
              >
                取消
              </button>
              <button
                type="submit"
                form="archive-correction-form"
                className="admin-btn admin-btn-danger"
                disabled={archiveCorrectionSaving}
                data-testid="archive-correction-submit"
              >
                {archiveCorrectionSaving ? "保存中" : "确认更正"}
              </button>
            </>
          }
        >
          <form id="archive-correction-form" onSubmit={submitArchiveCorrection}>
            <p className="admin-hint">
              当前结束原因：
              {detail.room.archiveReason
                ? ARCHIVE_REASON_LABELS[detail.room.archiveReason]
                : "—"}
              。更正只修改结束原因和归档快照，不修改预约状态、到场时间或付款。
            </p>
            <Field label="目标结束原因" htmlFor="archive-correction-reason">
              <select
                id="archive-correction-reason"
                className="admin-select"
                value={archiveCorrectionReason}
                onChange={(event) =>
                  setArchiveCorrectionReason(event.target.value as ArchiveReason)
                }
              >
                {detail.archiveReasonCorrectionOptions.map((reason) => (
                  <option key={reason} value={reason}>
                    {ARCHIVE_REASON_LABELS[reason]}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label="更正说明"
              hint="必填。说明更正依据，会写入房间事件和管理端审计。"
            >
              <textarea
                className="admin-textarea"
                value={archiveCorrectionNote}
                onChange={(event) => setArchiveCorrectionNote(event.target.value)}
                style={{ minHeight: "80px" }}
                data-testid="archive-correction-note"
              />
            </Field>
            {archiveCorrectionError ? (
              <InlineNotice tone="error">{archiveCorrectionError}</InlineNotice>
            ) : null}
          </form>
        </Modal>
      ) : null}

      {restoreBooking ? (
        <Modal
          title="恢复到场"
          onClose={() => setRestoreBooking(null)}
          footer={
            <>
              <button
                type="button"
                className="admin-btn admin-btn-secondary"
                onClick={() => setRestoreBooking(null)}
              >
                取消
              </button>
              <button
                type="submit"
                form="restore-attendance-form"
                className="admin-btn admin-btn-danger"
                disabled={restoreSaving}
                data-testid="restore-attendance-submit"
              >
                {restoreSaving ? "保存中" : "确认恢复"}
              </button>
            </>
          }
        >
          <form id="restore-attendance-form" onSubmit={submitRestore}>
            <p className="admin-hint">
              参与者：{restoreBooking.name}。原到场时间：
              {formatDateTime(restoreBooking.attendedAt)}。恢复后可能重新计算付款，
              并影响参与者的预约资格。
            </p>
            <Field label="恢复说明" hint="必填，会写入房间事件和管理端审计。">
              <textarea
                className="admin-textarea"
                value={restoreNote}
                onChange={(event) => setRestoreNote(event.target.value)}
                style={{ minHeight: "80px" }}
                data-testid="restore-attendance-note"
              />
            </Field>
            {restoreError ? <InlineNotice tone="error">{restoreError}</InlineNotice> : null}
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
