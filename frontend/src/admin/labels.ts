import type {
  ArchiveReason,
  BookingStatus,
  GameRuleProfile,
  LogisticsMode,
  MapGroupMode,
  MapSlot,
  ParticipantStatus,
  PaymentStatus,
  QuestionnaireStatus,
  RoomStatus,
  SelectionMode,
  VersionStatus,
  WeightMode,
} from "../shared/types";

export type ChipTone = "neutral" | "success" | "warning" | "error" | "info";

export const ROOM_STATUS_LABELS: Record<RoomStatus, string> = {
  draft: "草稿",
  open: "可报名",
  full: "已满",
  waiting: "等待中",
  instructions: "指导语",
  playing: "对局中",
  questionnaire: "问卷中",
  archived: "已归档",
};

export function roomStatusTone(status: RoomStatus): ChipTone {
  switch (status) {
    case "open":
      return "info";
    case "full":
      return "warning";
    case "waiting":
      return "warning";
    case "instructions":
      return "info";
    case "playing":
      return "info";
    case "questionnaire":
      return "warning";
    case "archived":
      return "neutral";
    default:
      return "neutral";
  }
}

export const PARTICIPANT_STATUS_LABELS: Record<ParticipantStatus, string> = {
  eligible: "可参与",
  completed: "已完成",
  disabled: "已停用",
  merged: "已合并",
};

export function participantStatusTone(status: ParticipantStatus): ChipTone {
  switch (status) {
    case "eligible":
      return "info";
    case "completed":
      return "success";
    case "disabled":
      return "error";
    case "merged":
      return "neutral";
    default:
      return "neutral";
  }
}

export const BOOKING_STATUS_LABELS: Record<BookingStatus, string> = {
  booked: "已预约",
  canceled: "已取消",
  attended: "已到场",
  no_show: "缺席",
};

export function bookingStatusTone(status: BookingStatus): ChipTone {
  switch (status) {
    case "booked":
      return "info";
    case "attended":
      return "success";
    case "no_show":
      return "error";
    case "canceled":
      return "neutral";
    default:
      return "neutral";
  }
}

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  pending: "待支付",
  paid: "已支付",
};

export function paymentStatusTone(status: PaymentStatus): ChipTone {
  return status === "paid" ? "success" : "warning";
}

export const PAYMENT_SOURCE_LABELS: Record<string, string> = {
  computed: "自动",
  manual_showup: "手工到场费",
  manual_completion: "手工完成补偿",
  manual_compensation: "手工补偿",
};

export function paymentSourceLabel(source: string | null | undefined): string {
  return PAYMENT_SOURCE_LABELS[source ?? "computed"] ?? source ?? "自动";
}

export const VERSION_STATUS_LABELS: Record<VersionStatus, string> = {
  draft: "草稿",
  published: "已发布",
  archived: "已归档",
};

export function versionStatusTone(status: VersionStatus): ChipTone {
  switch (status) {
    case "draft":
      return "neutral";
    case "published":
      return "success";
    case "archived":
      return "neutral";
    default:
      return "neutral";
  }
}

export const QUESTIONNAIRE_STATUS_LABELS: Record<QuestionnaireStatus, string> = {
  not_started: "未开始",
  in_progress: "填写中",
  completed: "已完成",
};

export function questionnaireStatusTone(status: QuestionnaireStatus): ChipTone {
  switch (status) {
    case "completed":
      return "success";
    case "in_progress":
      return "info";
    default:
      return "neutral";
  }
}

export const ARCHIVE_REASON_LABELS: Record<ArchiveReason, string> = {
  completed: "正常完成",
  not_full: "人数不足",
  no_show: "参与者缺席",
  no_start: "未开始",
  abandoned: "参与者离开",
  technical_abort: "技术中断",
  questionnaire_incomplete: "问卷未完成",
  admin_aborted: "主试中止",
  admin_cancelled: "主试取消",
};

export function archiveReasonOptionsForStatus(
  status: RoomStatus,
  started: boolean,
): ArchiveReason[] {
  switch (status) {
    case "draft":
    case "open":
    case "full":
      return [started ? "admin_aborted" : "admin_cancelled"];
    case "waiting":
    case "instructions":
    case "playing":
      return ["admin_aborted"];
    case "questionnaire":
      return ["questionnaire_incomplete"];
    default:
      return [];
  }
}

export function defaultArchiveReasonForStatus(
  status: RoomStatus,
  started: boolean,
): ArchiveReason {
  switch (status) {
    case "draft":
    case "open":
    case "full":
      return started ? "admin_aborted" : "admin_cancelled";
    case "questionnaire":
      return "questionnaire_incomplete";
    default:
      return "admin_aborted";
  }
}

export const QUESTION_TYPE_LABELS: Record<string, string> = {
  single_choice: "单选",
  multiple_choice: "多选",
  likert: "李克特量表",
  text: "文本",
  short_text: "单行填空",
  number: "数字",
  real_name: "真实姓名",
  alipay_phone: "支付宝手机号",
  identity_document: "身份证明",
  svo_slider: "SVO 分配题",
  rmet_item: "眼区测验题",
};

export const MAP_GROUP_MODE_LABELS: Record<MapGroupMode, string> = {
  both: "Both 单图",
  ab: "A/B 双图",
};

export const MAP_SLOT_LABELS: Record<MapSlot, string> = {
  Both: "Both",
  A: "A",
  B: "B",
};

export const SELECTION_MODE_LABELS: Record<SelectionMode, string> = {
  discrete: "逐格选择",
  continuous: "连续集合区",
};

export const WEIGHT_MODE_LABELS: Record<WeightMode, string> = {
  player: "玩家调整权重",
  equal: "固定等权",
};

export const LOGISTICS_MODE_LABELS: Record<LogisticsMode, string> = {
  off: "关闭战后耗损",
  dynamic6: "动态耗损（距离常数 6）",
};

export function selectionUnitLabel(mode: SelectionMode): string {
  return mode === "continuous" ? "集合区线段" : "格子";
}

export function selectionLimitLabel(
  mode: SelectionMode,
  limit: number | null,
): string {
  const unit = mode === "continuous" ? "条" : "格";
  return limit === null ? "不限" : `每回合最多 ${limit} ${unit}`;
}

export function ruleSummary(rule: GameRuleProfile): string {
  const parts = [
    SELECTION_MODE_LABELS[rule.selectionMode],
    selectionLimitLabel(rule.selectionMode, rule.selectionLimit),
  ];
  if (rule.selectionMode === "continuous" && rule.weightMode) {
    parts.push(WEIGHT_MODE_LABELS[rule.weightMode]);
  }
  parts.push(LOGISTICS_MODE_LABELS[rule.logisticsMode]);
  return parts.join(" · ");
}

export const PHASE_LABELS: Record<string, string> = {
  waiting: "等待开始",
  instructions: "指导语",
  turn: "回合进行中",
  rest: "休息",
  questionnaire: "问卷填写",
  archived: "已归档",
  bookable: "可报名",
  playing: "对局中",
};

export function phaseLabel(phase: string | null): string {
  if (!phase) return "无运行阶段";
  return PHASE_LABELS[phase] ?? phase;
}
