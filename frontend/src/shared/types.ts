export type ParticipantStatus = "eligible" | "completed" | "disabled" | "merged";
export type RoomStatus =
  | "draft"
  | "open"
  | "full"
  | "waiting"
  | "instructions"
  | "playing"
  | "questionnaire"
  | "archived";
export type RoomSection = "draft" | "open" | "in_progress" | "unpaid" | "archived";
export type ArchiveReason =
  | "completed"
  | "not_full"
  | "no_show"
  | "no_start"
  | "abandoned"
  | "technical_abort"
  | "questionnaire_incomplete"
  | "admin_aborted"
  | "admin_cancelled";
export type ExitReason = "manual" | "inactivity";
export type RewardKind = "completion" | "showup" | "manual" | "none";
export type PaymentSource =
  | "computed"
  | "manual_showup"
  | "manual_completion"
  | "manual_compensation";
export type BookingStatus = "booked" | "canceled" | "attended" | "no_show";
export type QuestionnaireStatus = "not_started" | "in_progress" | "completed";
export type VersionStatus = "draft" | "published" | "archived";
export type PaymentStatus = "pending" | "paid";
export type MapGroupMode = "both" | "ab";
export type MapSlot = "Both" | "A" | "B";
export type PieceInkMode = "white" | "dark" | "auto";
export type SelectionMode = "discrete" | "continuous";
export type WeightMode = "player" | "equal";
export type LogisticsMode = "off" | "dynamic6";
export type MapSurfaceType = "cells" | "grass";
export type MapDividerType = "none" | "river" | "image";
export type MapDividerDirection = "horizontal" | "vertical";
export type PresentationSelection = "continuous" | "cells";
export type PresentationCombat = "fire" | "red_border" | "none";
export type PresentationLoss = "grain" | "none";
export type PresentationSpeed = "slow" | "normal" | "fast";
export type DocumentType = "id_card" | "passport";
export type Role = 1 | 2;

export interface GameRuleProfile {
  selectionMode: SelectionMode;
  selectionLimit: number | null;
  weightMode: WeightMode | null;
  logisticsMode: LogisticsMode;
  logisticsConstant: number;
}

export interface MapSurface {
  type: MapSurfaceType;
  seed?: number | null;
  version?: number | null;
}

export interface MapDivider {
  type: MapDividerType;
  direction?: MapDividerDirection | null;
  assetId?: string | null;
}

export interface BoardPresentation {
  selection: PresentationSelection;
  combat: PresentationCombat;
  loss: PresentationLoss;
  speed: PresentationSpeed;
}

export interface SelectionSegment {
  start: number;
  end: number;
  weight?: number;
}

export interface ParticipantMe {
  id: string;
  name: string;
  phoneMasked: string;
  status: ParticipantStatus;
  canBook: boolean;
  hasPendingQuestionnaire: boolean;
  hasShowupQuestionnaire: boolean;
  hasPayment: boolean;
  consentRequired: boolean;
  consentVersion: { id: string; version: number; publishedAt: string | null } | null;
  completedExperiments: number;
  isDisabled: boolean;
  isCompleted: boolean;
}

export interface ConsentDocument {
  versionId: string;
  version: number;
  markdown: string;
  html: string;
  publishedAt: string | null;
}

export interface BookableRoom {
  id: string;
  startsAt: string;
  bookedCount: number;
  capacity: number;
  full: boolean;
  canBook: boolean;
  alreadyBooked: boolean;
}

export interface CurrentRoom {
  roomId: string;
  startsAt: string;
  bookedCount: number;
  capacity: number;
  status: RoomStatus;
  archiveReason: ArchiveReason | null;
  canEnter: boolean;
  canCancel: boolean;
  bookingStatus: BookingStatus;
  role: Role | null;
  instructionCompleted: boolean;
  questionnaireStatus: QuestionnaireStatus | null;
  completedAt: string | null;
}

export interface Payment {
  id?: string;
  analysisCode: string | null;
  participantId?: string;
  name?: string;
  roomId?: string;
  roomStartsAt?: string;
  roomStatus?: RoomStatus;
  roomArchiveReason?: ArchiveReason | null;
  basePayCents: number;
  performancePayCents: number;
  showupPayCents: number;
  scalePayCents: number;
  overrideAmountCents: number | null;
  totalCents: number;
  source?: PaymentSource;
  status: PaymentStatus;
  computedAt: string | null;
  deadlineAt: string;
  paidAt: string | null;
  note: string | null;
}

export interface ExperimentRecord {
  externalPaid?: boolean | null;
  roomId: string;
  startsAt: string;
  roomStatus: RoomStatus;
  archiveReason: ArchiveReason | null;
  bookingStatus: BookingStatus;
  role: Role | null;
  instructionCompleted: boolean;
  questionnaireStatus: QuestionnaireStatus | null;
  completedAt: string | null;
  payment: Payment | null;
  selfAttended: boolean;
  selfExited: boolean;
  selfExitReason: ExitReason | null;
  earlyExit: boolean;
  canRebook: boolean;
  questionnaireRequired: boolean;
  showupPayCents: number;
  hasManualPayment: boolean;
  rewardKind: RewardKind;
}

export interface MediaAsset {
  assetId: string;
  id: string;
  kind: string;
  filename: string;
  contentType: string;
  sha256: string;
  sizeBytes: number;
  width: number;
  height: number;
  url: string;
}

export interface TroopProfileRow {
  soldiersA: number;
  soldiersB: number;
}

export interface TroopProfileVersion {
  id: string;
  profileId: string;
  name: string;
  builtIn: boolean;
  version: number;
  rows: TroopProfileRow[];
  practiceTrials: number;
  formalTrials: number;
  status: VersionStatus;
  contentHash: string | null;
  publishedAt: string | null;
  createdAt: string;
}

export interface TroopProfile {
  id: string;
  name: string;
  builtIn: boolean;
  createdAt: string;
  versions: TroopProfileVersion[];
}

export interface MapGroupPayment {
  basePayCents: number;
  performanceRateCents: number;
  performanceFloorCents: number;
  performanceCapCents: number;
  showupPayCents: number;
  scalePayCents: number;
}

export interface TroopProfileRef {
  profileId: string;
  versionId: string;
  name: string;
  version: number;
  builtIn: boolean;
  rows: TroopProfileRow[];
}

export interface MapInfo {
  slot: MapSlot;
  name: string;
  description: string;
  sizeToken: string;
  factorLevel: string;
  playerSuffix: MapSlot;
  cells: (string | null)[];
  colors: (string | null)[];
  landmarkCells: number[];
  surface: MapSurface;
  divider: MapDivider;
}

export interface MapGroupVersion {
  id: string;
  versionId: string;
  name: string;
  version: number;
  mode: MapGroupMode;
  rows: number;
  cols: number;
  spawns: { A: number; B: number };
  practiceTrials: number;
  formalTrials: number;
  practiceTurnCap: number;
  practiceTurnSeconds: number;
  formalTurnCap: number;
  formalTurnSeconds: number;
  restSeconds: number;
  randomizeFormal: boolean;
  pieceInk: PieceInkMode;
  maxSelectionCells: number | null;
  gameRuleProfile: GameRuleProfile;
  presentation: BoardPresentation;
  factors: Record<string, string>;
  payment: MapGroupPayment;
  profile: TroopProfileRef;
  maps: MapInfo[];
  status: VersionStatus;
  contentHash: string | null;
  publishedAt: string | null;
  createdAt: string;
}

export interface MapGroupSummary {
  id: string;
  versionId: string;
  name: string;
  version: number;
  mode: MapGroupMode;
  rows: number;
  cols: number;
  practiceTrials: number;
  formalTrials: number;
  factors: Record<string, string>;
  maps: { slot: MapSlot; name: string; description: string; factorLevel: string }[];
  troopProfile: {
    id: string;
    versionId: string;
    name: string;
    version: number;
    builtIn: boolean;
  };
  payment: MapGroupPayment;
}

export interface InstructionVersion {
  id: string;
  versionId: string;
  name: string;
  version: number;
  role: Role;
  mapGroupPrefix: string;
  minReadingSeconds: number;
  comprehensionQuestions: ComprehensionQuestion[];
  contentMarkdown: string;
  contentHtml: string;
  contentHash: string | null;
  status: VersionStatus;
  publishedAt: string | null;
  createdAt: string;
}

export interface ComprehensionOption {
  value: string;
  label: string;
}

export interface ComprehensionQuestion {
  id: string;
  prompt: string;
  imageAssetId?: string;
  options: ComprehensionOption[];
  correctValue: string;
  hint?: string;
  explanation?: string;
}

export interface ComprehensionResult {
  correct: boolean;
  hint?: string;
  explanation?: string;
}

export interface ComprehensionAttempt {
  attempt: number;
  answers: Record<string, string>;
  results: Record<string, ComprehensionResult>;
  passed: boolean;
}

export interface ComprehensionState {
  required: boolean;
  questions: Omit<ComprehensionQuestion, "correctValue" | "hint" | "explanation">[];
  passed: boolean;
  attemptCount: number;
  lastAttempt: ComprehensionAttempt | null;
}

export type QuestionType =
  | "single_choice"
  | "multiple_choice"
  | "likert"
  | "text"
  | "short_text"
  | "number"
  | "real_name"
  | "alipay_phone"
  | "identity_document"
  | "svo_slider"
  | "rmet_item";

export type ProtectedQuestionType = "real_name" | "alipay_phone" | "identity_document";

export interface QuestionnaireOption {
  value: string;
  label: string;
}

export interface QuestionnaireQuestion {
  id: string;
  type: QuestionType;
  label: string;
  required: boolean;
  options?: QuestionnaireOption[];
  min?: number;
  max?: number;
  minLabel?: string;
  maxLabel?: string;
  maxLength?: number;
  help?: string;
  selfValues?: number[];
  otherValues?: number[];
  example?: boolean;
  examplePosition?: number;
  imageAssetId?: string;
  imageUrl?: string;
  answerKey?: string;
  genderKey?: RmetGender;
}

export type RmetGender = "male" | "female";

export interface RmetAnswer {
  state?: string;
  gender?: RmetGender;
}

export interface IdentityDocumentAnswer {
  documentType: DocumentType;
  number: string;
}

export interface GlossaryEntry {
  term: string;
  english?: string;
  englishNote?: string;
  chineseNote?: string;
  example?: string;
}

export interface QuestionnairePage {
  id: string;
  title?: string;
  description?: string;
  descriptionHtml?: string;
  audience?: "formal";
  questions: QuestionnaireQuestion[];
}

export interface QuestionnaireSchema {
  title: string;
  description?: string;
  glossary?: GlossaryEntry[];
  pages: QuestionnairePage[];
}

export interface QuestionnaireVersion {
  id: string;
  versionId: string;
  name: string;
  version: number;
  contentHash: string | null;
  protectedQuestionIds: string[];
  status: VersionStatus;
  publishedAt: string | null;
  createdAt: string;
  schema: QuestionnaireSchema;
}

export interface RoomSummary {
  id: string;
  internalLabel: string;
  startsAt: string;
  status: RoomStatus;
  archiveReason: ArchiveReason | null;
  bookedCount: number;
  capacity: number;
  mapGroup: MapGroupSummary;
  instructions: {
    player1: { id: string; name: string; version: number };
    player2: { id: string; name: string; version: number };
  };
  questionnaire: { id: string; name: string; version: number };
  waitWindowSeconds: number;
  reconnectWindowSeconds: number;
  configLockedAt: string | null;
  publishedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
}

export interface AdminParticipant {
  id: string;
  name: string;
  phoneMasked: string;
  status: ParticipantStatus;
  mergedIntoId: string | null;
  mergedIntoName: string | null;
  consentedAt: string | null;
  notes: string | null;
  createdAt: string;
}

export interface AdminBooking {
  canResolve: boolean;
  externalPaid: boolean | null;
  allowRebook: boolean | null;
  otherRoomResult: "questionnaire" | "payment" | null;
  id: string;
  participantId: string;
  name: string;
  phoneMasked: string;
  participantStatus: ParticipantStatus;
  status: BookingStatus;
  createdAt: string;
  canceledAt: string | null;
  attendedAt: string | null;
  canRestoreAttendance: boolean;
}

export interface AdminRoomParticipant {
  participantId: string;
  needsShowupQuestionnaire: boolean;
  id: string;
  role: Role;
  analysisCode: string;
  name: string;
  phoneMasked: string;
  participantStatus: ParticipantStatus;
  instructionStartedAt: string | null;
  instructionCompletedAt: string | null;
  instructionConnectedSeconds: number;
  comprehensionPassedAt: string | null;
  comprehensionAttempts: number;
  questionnaireStatus: QuestionnaireStatus;
  completedAt: string | null;
  online: boolean;
}

export interface RoomDetail {
  room: RoomSummary;
  config: Record<string, unknown>;
  configRevisions: { revision: number; createdAt: string; config: Record<string, unknown> }[];
  configSnapshot: Record<string, unknown> | null;
  bookings: AdminBooking[];
  participants: AdminRoomParticipant[];
  payments: Payment[];
  archiveReasonCorrectionOptions: ArchiveReason[];
  jatosAdminUrl: string | null;
  jatosStudyCode: string | null;
}

export interface RoomMonitor {
  room: RoomSummary;
  phase: string | null;
  trialIndex: number | null;
  round: number | null;
  turnDeadline: string | null;
  restDeadline: string | null;
  participants: {
    role: Role;
    name: string;
    online: boolean;
    instructionCompleted: boolean;
    comprehensionPassed: boolean;
    comprehensionAttempts: number;
    questionnaireStatus: QuestionnaireStatus;
    disconnectedUntil: string | null;
  }[];
  trials: {
    trialIndex: number;
    isPractice: boolean;
    formalTrial: number;
    startedAt: string | null;
    endedAt: string | null;
    winner: number | null;
    endReason: string | null;
  }[];
  events: { type: string; createdAt: string; payload: Record<string, unknown> | null }[];
  timers: { kind: string; dueAt: string; status: string; firedAt: string | null }[];
}

export interface PaymentAdmin extends Payment {
  participantId: string;
  name: string;
  phoneMasked: string;
  roomStartsAt: string;
}

export interface BulkPaymentRecord {
  paymentId: string;
  participantId: string;
  analysisCode: string | null;
  name: string;
  phone: string;
  alipayPhone: string | null;
  roomId: string;
  roomStartsAt: string;
  archiveReason: ArchiveReason | null;
  totalCents: number;
  source?: PaymentSource;
  status: PaymentStatus;
  paidAt: string | null;
}

export interface AuditEntry {
  id: string;
  adminUserId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  payload: Record<string, unknown> | null;
  createdAt: string;
}

export interface JatosSyncStatus {
  configured: boolean;
  intervalSeconds: number;
  status: "ok" | "error" | "disabled" | null;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  lastImported: number;
  lastSkipped: number;
}

export interface AdminSettings {
  jatosBaseUrl: string;
  jatosStudyCode: string;
  jatosStudyId: string;
  contactInfo: string | null;
  timezone: string;
  hasJatosToken: boolean;
  publicBaseUrl: string;
  jatosSync: JatosSyncStatus;
}

export interface QuestionnaireContext {
  roomId: string;
  analysisCode: string;
  completed: boolean;
  questionnaire: QuestionnaireVersion;
  questionnaireKind?: "formal" | "early_exit";
  draftAnswers: Record<string, unknown> | null;
  existingAnswers: Record<string, unknown> | null;
  redirectUrl: string;
  platformBaseUrl: string;
}

export interface BoardState {
  rows: number;
  cols: number;
  owners: number[];
  soldiers: number[];
}

export interface ConditionVisual {
  color: string | null;
  backgroundAssetId: string | null;
}

export interface TrialParameters {
  initialSoldiersA: number;
  initialSoldiersB: number;
  reinforcementA: number;
  reinforcementB: number;
  sourceIndex: number | null;
}

export interface PartnerState {
  online: boolean;
  entered: boolean;
  startRequested: boolean;
  instructionCompleted: boolean;
  comprehensionRequired?: boolean;
  comprehensionPassed?: boolean;
  submitted?: boolean;
  ready?: boolean;
  disconnectedUntil: string | null;
}

export interface InstructionPreload {
  images: string[];
  boardAssetIds: string[];
}

export interface InstructionState {
  role: Role;
  contentMarkdown: string;
  contentHtml: string;
  minReadingSeconds: number;
  connectedSeconds: number;
  completed: boolean;
  materialsReady: boolean;
  preload: InstructionPreload;
  ready: boolean;
  comprehension: ComprehensionState;
  partnerCompleted: boolean;
  partnerComprehensionRequired: boolean;
  partnerReady: boolean;
  bothCompleted: boolean;
  bothReady: boolean;
  canEnterGame: boolean;
  enterRequested: boolean;
  bothEnterRequested: boolean;
}

export interface TrialScores {
  player1: number;
  player2: number;
}

export interface GameState extends TrialParameters {
  phase: "turn" | "rest" | "questionnaire" | string;
  trialIndex: number;
  gameNumber: number;
  totalTrials: number;
  practiceTrials: number;
  formalTrials: number;
  isPractice: boolean | null;
  formalTrial: number | null;
  round: number;
  turnCount: number;
  turnSeconds: number;
  restSeconds: number;
  board: BoardState | null;
  visuals: ConditionVisual[];
  pieceInk: PieceInkMode;
  maxSelectionCells: number | null;
  gameRuleProfile?: GameRuleProfile;
  presentation?: BoardPresentation;
  surface?: MapSurface;
  divider?: MapDivider;
  map?: {
    surface?: MapSurface;
    divider?: MapDivider;
    presentation?: BoardPresentation;
  };
  turnDeadline: string | null;
  restDeadline: string | null;
  resultStartedAt?: string | null;
  resultEndsAt?: string | null;
  resultDisplayMs?: number | null;
  resultTiming?: { combatMs: number; holdMs: number; lossMs: number } | null;
  resultPaused?: boolean;
  resultPausedRemainingMs?: number | null;
  result?: TurnResultMessage | null;
  submitted: boolean;
  submittedCells: number[] | null;
  submittedSegments?: SelectionSegment[] | null;
  selectionEditing?: boolean;
  partnerSubmitted: boolean;
  restReady: Record<string, boolean>;
  finalSoldiers: TrialScores | null;
}

export interface RoomStateMessage {
  type: "room_state";
  roomId: string;
  status: RoomStatus;
  archiveReason: ArchiveReason | null;
  serverNow: string;
  startsAt: string;
  waitDeadline: string;
  bookedCount: number;
  capacity: number;
  phase: string | null;
  role: Role | null;
  self: {
    startRequested: boolean;
    instructionCompleted: boolean;
    comprehensionPassed: boolean;
    questionnaireStatus: QuestionnaireStatus | null;
    completedAt: string | null;
    canExit: boolean;
  };
  partner: PartnerState;
  instruction?: InstructionState;
  game?: GameState;
  questionnaire?: { url: string | null; status: QuestionnaireStatus; submitted: boolean };
  archive?: {
    reason: ArchiveReason;
    canRebook: boolean;
    selfExited: boolean;
    selfExitReason: ExitReason | null;
    partnerExitReason: ExitReason | null;
    selfAttended: boolean;
    earlyExit: boolean;
    questionnaireRequired: boolean;
    showupPayCents: number;
    externalPaid?: boolean | null;
    hasManualPayment: boolean;
    rewardKind: RewardKind;
  };
}

export interface TurnMessage {
  type: "turn";
  roomId: string;
  trialIndex: number;
  round: number;
  turnCount: number | null;
  turnSeconds: number | null;
  deadline: string | null;
  board: BoardState;
  submitted: boolean;
  submittedCells: number[] | null;
  submittedSegments?: SelectionSegment[] | null;
  selectionEditing?: boolean;
  partnerSubmitted: boolean;
  gameRuleProfile?: GameRuleProfile;
  presentation?: BoardPresentation;
  initialSoldiersA?: number;
  initialSoldiersB?: number;
  reinforcementA?: number;
  reinforcementB?: number;
  sourceIndex?: number | null;
}

export interface TurnResultMessage {
  type: "turn_result";
  roomId: string;
  trialIndex: number;
  round: number;
  selections?: { player1: number[]; player2: number[] };
  selectionSources?: { player1: string | null; player2: string | null };
  autoSelected?: { player1: boolean; player2: boolean };
  warLocation: number[];
  warLost?: { player1: number[]; player2: number[] };
  logistics?: { player1: number; player2: number };
  postCombatBoard?: BoardState;
  logisticsByCell?: number[];
  resultStartedAt?: string;
  resultEndsAt?: string;
  resultTiming?: { combatMs: number; holdMs: number; lossMs: number };
  resultPaused?: boolean;
  resultPausedRemainingMs?: number | null;
  presentation?: BoardPresentation;
  gameRuleProfile?: GameRuleProfile;
  serverNow?: string;
  board: BoardState;
  trialEnded: boolean;
  resultDisplayMs?: number;
  nextRound?: number;
  deadline?: string;
  initialSoldiersA?: number;
  initialSoldiersB?: number;
  reinforcementA?: number;
  reinforcementB?: number;
  sourceIndex?: number | null;
}

export interface RestMessage {
  type: "rest";
  roomId: string;
  trialIndex: number;
  round: number;
  completedTrialIndex: number;
  completedIsPractice: boolean;
  completedFormalTrial: number;
  nextTrialIndex: number | null;
  nextIsPractice: boolean | null;
  nextFormalTrial: number | null;
  restSeconds: number;
  formalTrials: number;
  finalSoldiers: TrialScores | null;
  deadline: string | null;
  ready: Record<string, boolean>;
}

export interface TrialStartMessage extends TrialParameters {
  type: "trial_start";
  roomId: string;
  trialIndex: number;
  gameNumber: number;
  totalTrials: number;
  practiceTrials: number;
  formalTrials: number;
  isPractice: boolean;
  formalTrial: number;
  round: number;
  turnCount: number;
  turnSeconds: number;
  board: BoardState;
  visuals: ConditionVisual[];
  pieceInk: PieceInkMode;
  maxSelectionCells?: number | null;
  gameRuleProfile?: GameRuleProfile;
  presentation?: BoardPresentation;
  surface?: MapSurface;
  divider?: MapDivider;
  map?: {
    surface?: MapSurface;
    divider?: MapDivider;
    presentation?: BoardPresentation;
  };
}

export type ServerMessage =
  | RoomStateMessage
  | TurnMessage
  | {
      type: "selection_edit_started";
      roomId: string;
      trialIndex: number;
      round: number;
      clientMsgId: string;
      selectionEditing: boolean;
    }
  | TurnResultMessage
  | RestMessage
  | TrialStartMessage
  | { type: "game_start"; roomId: string; totalTrials: number }
  | { type: "partner_state"; roomId: string; partner: PartnerState }
  | { type: "instruction_state"; roomId: string; instruction: InstructionState }
  | { type: "rest_complete"; roomId: string; trialIndex: number; round: number }
  | { type: "game_over"; roomId: string; trialsCompleted: number; questionnaireUrl: string | null }
  | { type: "questionnaire_required"; roomId: string; url: string | null; status: QuestionnaireStatus }
  | {
      type: "room_archived";
      roomId: string;
      reason: ArchiveReason | null;
      selfExited: boolean;
      selfExitReason: ExitReason | null;
      partnerExitReason: ExitReason | null;
      selfAttended: boolean;
      earlyExit: boolean;
      selfQuestionnaireStatus: QuestionnaireStatus | null;
      selfCompleted: boolean;
      questionnaireRequired: boolean;
      showupPayCents: number;
      externalPaid?: boolean | null;
      hasManualPayment: boolean;
      canRebook: boolean;
      rewardKind: RewardKind;
    }
  | {
      type: "inactivity_warning";
      roomId: string;
      remainingSeconds: number;
    }
  | { type: "error"; code: string; message: string }
  | { type: "pong"; serverNow: string };
