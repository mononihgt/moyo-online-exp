import { useCallback, useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ClipboardList,
  Lock,
  Plus,
  Save,
  Trash2,
} from "lucide-react";
import type {
  MediaAsset,
  ProtectedQuestionType,
  QuestionType,
  QuestionnaireOption,
  QuestionnairePage,
  QuestionnaireQuestion,
  QuestionnaireSchema,
  QuestionnaireVersion,
} from "../../shared/types";
import { formatDateTime } from "../../shared/format";
import { adminApi, errorMessage } from "../api";
import type { MediaListResponse, QuestionnaireListResponse } from "../types";
import {
  CardHeader,
  EmptyState,
  ErrorNotice,
  Field,
  InlineNotice,
  JsonDetails,
  LoadingBlock,
  PageHeader,
  SectionHeader,
  StatusChip,
  VersionStatusChip,
  useUi,
} from "../ui";
import { QUESTION_TYPE_LABELS } from "../labels";
import "../admin-questionnaire-builder.css";
import { ArchiveMaterial, Face, Library } from "../Library";

type Selection = string | "new" | null;

interface VersionGroup {
  name: string;
  items: QuestionnaireVersion[];
}

function groupVersionsByName(versions: QuestionnaireVersion[]): VersionGroup[] {
  const groups: VersionGroup[] = [];
  const byName = new Map<string, VersionGroup>();
  for (const version of versions) {
    const group = byName.get(version.name);
    if (group) {
      group.items.push(version);
    } else {
      const created: VersionGroup = { name: version.name, items: [version] };
      byName.set(version.name, created);
      groups.push(created);
    }
  }
  return groups;
}

const PROTECTED_TYPES: ProtectedQuestionType[] = [
  "real_name",
  "alipay_phone",
  "identity_document",
];

function isProtectedType(type: QuestionType): type is ProtectedQuestionType {
  return type === "real_name" || type === "alipay_phone" || type === "identity_document";
}

const PROTECTED_DEFAULT_LABELS: Record<ProtectedQuestionType, string> = {
  real_name: "真实姓名",
  alipay_phone: "支付宝手机号",
  identity_document: "身份证明",
};

function defaultLabelForType(type: QuestionType): string {
  return isProtectedType(type) ? PROTECTED_DEFAULT_LABELS[type] : "";
}

interface DraftQuestion {
  id: string;
  type: QuestionType;
  label: string;
  required: boolean;
  options: QuestionnaireOption[];
  min: string;
  max: string;
  minLabel: string;
  maxLabel: string;
  maxLength: string;
  help: string;
  selfValues: string;
  otherValues: string;
  example: boolean;
  examplePosition: string;
  imageAssetId: string;
  answerKey: string;
  genderKey: string;
}

interface DraftPage {
  id: string;
  title: string;
  description: string;
  audience: "" | "formal";
  questions: DraftQuestion[];
}

interface DraftGlossaryEntry {
  term: string;
  english: string;
  englishNote: string;
  chineseNote: string;
  example: string;
}

interface QuestionnaireDraft {
  name: string;
  title: string;
  description: string;
  glossary: DraftGlossaryEntry[];
  pages: DraftPage[];
}

function uniqueId(prefix: string, existing: Set<string>): string {
  let index = existing.size + 1;
  let candidate = `${prefix}_${index}`;
  while (existing.has(candidate)) {
    index += 1;
    candidate = `${prefix}_${index}`;
  }
  return candidate;
}

function allQuestionIds(draft: QuestionnaireDraft): Set<string> {
  return new Set(
    draft.pages.flatMap((page) => page.questions.map((question) => question.id)),
  );
}

function allPageIds(draft: QuestionnaireDraft): Set<string> {
  return new Set(draft.pages.map((page) => page.id));
}

function newQuestion(id: string, type: QuestionType = "text"): DraftQuestion {
  return {
    id,
    type,
    label: defaultLabelForType(type),
    required: true,
    options:
      type === "single_choice" ||
      type === "multiple_choice" ||
      type === "rmet_item"
        ? [
            { value: "opt_1", label: "" },
            { value: "opt_2", label: "" },
          ]
        : [],
    min: type === "likert" ? "1" : "",
    max: type === "likert" ? "5" : "",
    minLabel: "",
    maxLabel: "",
    maxLength: "",
    help: "",
    selfValues: "",
    otherValues: "",
    example: false,
    examplePosition: "",
    imageAssetId: "",
    answerKey: "",
    genderKey: "",
  };
}

function emptyDraft(): QuestionnaireDraft {
  const question = newQuestion("q_1", "single_choice");
  return {
    name: "",
    title: "",
    description: "",
    glossary: [],
    pages: [{ id: "page_1", title: "", description: "", audience: "", questions: [question] }],
  };
}

function draftQuestionFromSchema(question: QuestionnaireQuestion): DraftQuestion {
  return {
    id: question.id,
    type: question.type,
    label: question.label,
    required: question.required,
    options: (question.options ?? []).map((option) => ({ ...option })),
    min: question.min === undefined || question.min === null ? "" : String(question.min),
    max: question.max === undefined || question.max === null ? "" : String(question.max),
    minLabel: question.minLabel ?? "",
    maxLabel: question.maxLabel ?? "",
    maxLength:
      question.maxLength === undefined || question.maxLength === null
        ? ""
        : String(question.maxLength),
    help: question.help ?? "",
    selfValues: (question.selfValues ?? []).join(","),
    otherValues: (question.otherValues ?? []).join(","),
    example: question.example === true,
    examplePosition:
      question.examplePosition === undefined || question.examplePosition === null
        ? ""
        : String(question.examplePosition),
    imageAssetId: question.imageAssetId ?? "",
    answerKey: question.answerKey ?? "",
    genderKey: question.genderKey ?? "",
  };
}

function draftPageFromSchema(page: QuestionnairePage): DraftPage {
  return {
    id: page.id,
    title: page.title ?? "",
    description: page.description ?? "",
    audience: page.audience === "formal" ? "formal" : "",
    questions: page.questions.map(draftQuestionFromSchema),
  };
}

function draftFromVersion(version: QuestionnaireVersion): QuestionnaireDraft {
  return {
    name: version.name,
    title: version.schema.title,
    description: version.schema.description ?? "",
    glossary: (version.schema.glossary ?? []).map((entry) => ({
      term: entry.term,
      english: entry.english ?? "",
      englishNote: entry.englishNote ?? "",
      chineseNote: entry.chineseNote ?? "",
      example: entry.example ?? "",
    })),
    pages: version.schema.pages.map(draftPageFromSchema),
  };
}

function parseOptionalNumber(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseOptionalInteger(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) ? parsed : null;
}

function protectedTypeCount(draft: QuestionnaireDraft, type: ProtectedQuestionType): number {
  return draft.pages.reduce(
    (total, page) =>
      total + page.questions.filter((question) => question.type === type).length,
    0,
  );
}

function protectedIssueMessages(draft: QuestionnaireDraft): string[] {
  return PROTECTED_TYPES.flatMap((type) => {
    const count = protectedTypeCount(draft, type);
    const label = QUESTION_TYPE_LABELS[type] ?? type;
    if (count === 0) return [`缺少受保护字段：${label}`];
    if (count > 1) return [`受保护字段重复：${label}（${count} 题）`];
    return [];
  });
}

function protectedCoveredCount(draft: QuestionnaireDraft): number {
  return PROTECTED_TYPES.filter((type) => protectedTypeCount(draft, type) === 1).length;
}

function parseValueList(value: string): number[] | null {
  const parts = value
    .split(/[,，\s]+/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (parts.length !== 9) return null;
  const numbers = parts.map((part) => Number(part));
  if (numbers.some((item) => !Number.isInteger(item) || item < 0)) return null;
  return numbers;
}

function buildQuestionnairePayload(draft: QuestionnaireDraft): {
  name: string;
  schema: QuestionnaireSchema;
  errors: string[];
} {
  const errors: string[] = [];
  const name = draft.name.trim();
  if (!name) errors.push("请填写版本名称");
  const title = draft.title.trim();
  if (!title) errors.push("请填写问卷标题");
  if (draft.pages.length === 0) errors.push("问卷至少需要一个页面");
  const glossary = draft.glossary
    .filter(
      (entry) =>
        entry.term.trim() ||
        entry.english.trim() ||
        entry.englishNote.trim() ||
        entry.chineseNote.trim() ||
        entry.example.trim(),
    )
    .map((entry, index) => {
      const term = entry.term.trim();
      if (!term) errors.push(`词义表第 ${index + 1} 条缺少词条`);
      const payload: NonNullable<QuestionnaireSchema["glossary"]>[number] = { term };
      if (entry.english.trim()) payload.english = entry.english.trim();
      if (entry.englishNote.trim()) payload.englishNote = entry.englishNote.trim();
      if (entry.chineseNote.trim()) payload.chineseNote = entry.chineseNote.trim();
      if (entry.example.trim()) payload.example = entry.example.trim();
      return payload;
    });
  const seenPages = new Set<string>();
  const seenQuestions = new Set<string>();
  const pages = draft.pages.map((page, pageIndex) => {
    const pageId = page.id.trim();
    if (!pageId) {
      errors.push(`第 ${pageIndex + 1} 页的页面 id 不能为空`);
    } else if (seenPages.has(pageId)) {
      errors.push(`页面 id 重复：${pageId}`);
    }
    seenPages.add(pageId);
    if (page.questions.length === 0) {
      errors.push(`第 ${pageIndex + 1} 页至少需要一道题目`);
    }
    const questions = page.questions.map((question, questionIndex) => {
      const prefix = `第 ${pageIndex + 1} 页第 ${questionIndex + 1} 题`;
      const questionId = question.id.trim();
      if (!questionId) {
        errors.push(`${prefix}的题目 id 不能为空`);
      } else if (seenQuestions.has(questionId)) {
        errors.push(`题目 id 重复：${questionId}`);
      }
      seenQuestions.add(questionId);
      const label = question.label.trim();
      if (!label) errors.push(`${prefix}的题干不能为空`);
      const base: QuestionnaireSchema["pages"][number]["questions"][number] = {
        id: questionId,
        type: question.type,
        label,
        required: isProtectedType(question.type) ? true : question.required,
      };
      if (
        question.type === "single_choice" ||
        question.type === "multiple_choice" ||
        question.type === "rmet_item"
      ) {
        if (question.type === "rmet_item" && question.options.length !== 4) {
          errors.push(`${prefix}眼区测验题必须恰好有 4 个选项`);
        } else if (question.options.length < 2) {
          errors.push(`${prefix}至少需要两个选项`);
        }
        const seenValues = new Set<string>();
        const options: QuestionnaireOption[] = [];
        question.options.forEach((option, optionIndex) => {
          const value = option.value.trim();
          const optionLabel = option.label.trim();
          if (!value) errors.push(`${prefix}第 ${optionIndex + 1} 个选项的值不能为空`);
          if (!optionLabel) errors.push(`${prefix}第 ${optionIndex + 1} 个选项的文案不能为空`);
          if (value && seenValues.has(value)) {
            errors.push(`${prefix}的选项值重复：${value}`);
          }
          seenValues.add(value);
          if (value && optionLabel) options.push({ value, label: optionLabel });
        });
        base.options = options;
      }
      if (question.type === "likert") {
        const minimum = parseOptionalInteger(question.min);
        const maximum = parseOptionalInteger(question.max);
        if (minimum === null || maximum === null || minimum >= maximum) {
          errors.push(`${prefix}的李克特量表需要整数 min < max`);
        } else {
          base.min = minimum;
          base.max = maximum;
        }
        const minLabel = question.minLabel.trim();
        const maxLabel = question.maxLabel.trim();
        if (minLabel) base.minLabel = minLabel;
        if (maxLabel) base.maxLabel = maxLabel;
      }
      if (question.type === "number") {
        const minimum = parseOptionalNumber(question.min);
        const maximum = parseOptionalNumber(question.max);
        if (question.min.trim() !== "" && minimum === null) {
          errors.push(`${prefix}的最小值必须是数字`);
        }
        if (question.max.trim() !== "" && maximum === null) {
          errors.push(`${prefix}的最大值必须是数字`);
        }
        if (minimum !== null && maximum !== null && minimum > maximum) {
          errors.push(`${prefix}的最小值不能大于最大值`);
        }
        if (minimum !== null) base.min = minimum;
        if (maximum !== null) base.max = maximum;
      }
      if (question.type === "short_text") {
        const maxLength = parseOptionalInteger(question.maxLength);
        if (question.maxLength.trim() !== "") {
          if (maxLength === null || maxLength <= 0) {
            errors.push(`${prefix}的最大字数必须是正整数`);
          } else {
            base.maxLength = maxLength;
          }
        }
      }
      if (question.type === "svo_slider") {
        const selfValues = parseValueList(question.selfValues);
        const otherValues = parseValueList(question.otherValues);
        if (selfValues === null) errors.push(`${prefix}的你获得金额必须是 9 个非负整数`);
        if (otherValues === null) errors.push(`${prefix}的对方获得金额必须是 9 个非负整数`);
        if (selfValues !== null) base.selfValues = selfValues;
        if (otherValues !== null) base.otherValues = otherValues;
        if (question.example) {
          const position = parseOptionalInteger(question.examplePosition);
          if (position === null || position < 0 || position > 8) {
            errors.push(`${prefix}的示例位置必须是 0 到 8 的整数`);
          } else {
            base.example = true;
            base.examplePosition = position;
          }
          if (question.required) {
            errors.push(`${prefix}的示例条不能设置为必答`);
          }
        }
      }
      if (question.type === "rmet_item") {
        if (!question.imageAssetId) {
          errors.push(`${prefix}必须选择图片`);
        } else {
          base.imageAssetId = question.imageAssetId;
        }
        const answerKey = question.answerKey.trim();
        if (
          answerKey &&
          question.options.some((option) => option.value === answerKey)
        ) {
          base.answerKey = answerKey;
        } else if (answerKey) {
          errors.push(`${prefix}的正确答案必须属于选项`);
        }
        if (question.genderKey === "male" || question.genderKey === "female") {
          base.genderKey = question.genderKey;
        } else if (question.genderKey) {
          errors.push(`${prefix}的人物性别无效`);
        }
      }
      const help = question.help.trim();
      if (help) base.help = help;
      return base;
    });
    const pagePayload: QuestionnaireSchema["pages"][number] = { id: pageId, questions };
    const pageTitle = page.title.trim();
    if (pageTitle) pagePayload.title = pageTitle;
    const pageDescription = page.description.trim();
    if (pageDescription) pagePayload.description = pageDescription;
    if (page.audience === "formal") pagePayload.audience = "formal";
    return pagePayload;
  });
  if (errors.length > 0) {
    return { name, schema: { title, pages: [] }, errors };
  }
  const schema: QuestionnaireSchema = { title, pages };
  const description = draft.description.trim();
  if (description) schema.description = description;
  if (glossary.length > 0) schema.glossary = glossary;
  return { name, schema, errors: [] };
}

function QuestionPreviewItem({
  question,
  mediaById,
}: {
  question: DraftQuestion;
  mediaById: Map<string, MediaAsset>;
}) {
  const min = parseOptionalInteger(question.min);
  const max = parseOptionalInteger(question.max);
  const selfValues = (question.selfValues || "")
    .split(/[,，\s]+/)
    .filter((value) => value !== "");
  const otherValues = (question.otherValues || "")
    .split(/[,，\s]+/)
    .filter((value) => value !== "");
  const image =
    question.type === "rmet_item" ? mediaById.get(question.imageAssetId) : undefined;
  return (
    <div className="q-item">
      <div className="q-label">
        {question.label || "（未填写题干）"}
        {question.required ? <span className="q-required">*</span> : null}
      </div>
      {question.help.trim() ? <div className="q-help">{question.help}</div> : null}
      {isProtectedType(question.type) ? (
        <div className="q-badge-row">
          <StatusChip tone="info">受保护字段 · 必填</StatusChip>
        </div>
      ) : null}
      {question.type === "single_choice" || question.type === "multiple_choice" ? (
        <div className="q-options">
          {question.options.map((option, index) => (
            <label className="q-option" key={index}>
              <input
                type={question.type === "single_choice" ? "radio" : "checkbox"}
                disabled
                aria-label={option.label || `选项 ${index + 1}`}
              />
              <span>{option.label || option.value || `选项 ${index + 1}`}</span>
            </label>
          ))}
        </div>
      ) : null}
      {question.type === "likert" && min !== null && max !== null && min < max ? (
        <div>
          <div className="q-scale">
            {Array.from({ length: Math.min(max - min + 1, 30) }, (_, index) => (
              <span key={index}>{min + index}</span>
            ))}
            {max - min + 1 > 30 ? <span>… {max}</span> : null}
          </div>
          {question.minLabel || question.maxLabel ? (
            <div className="q-scale-labels">
              <span>{question.minLabel}</span>
              <span>{question.maxLabel}</span>
            </div>
          ) : null}
        </div>
      ) : null}
      {question.type === "text" ? (
        <textarea disabled aria-label="文本输入预览" rows={3} />
      ) : null}
      {question.type === "short_text" ? (
        <input
          type="text"
          disabled
          aria-label="单行填空预览"
          maxLength={parseOptionalInteger(question.maxLength) ?? undefined}
        />
      ) : null}
      {question.type === "number" ? (
        <input type="number" disabled aria-label="数字输入预览" />
      ) : null}
      {question.type === "real_name" ? (
        <input
          type="text"
          disabled
          autoComplete="name"
          aria-label="真实姓名输入预览"
          placeholder="真实姓名"
        />
      ) : null}
      {question.type === "alipay_phone" ? (
        <input
          type="tel"
          disabled
          autoComplete="tel"
          aria-label="支付宝手机号输入预览"
          placeholder="支付宝手机号"
        />
      ) : null}
      {question.type === "identity_document" ? (
        <div className="q-identity-preview">
          <select disabled aria-label="证件类型预览">
            <option>身份证</option>
            <option>护照</option>
          </select>
          <input type="text" disabled aria-label="证件号码预览" placeholder="证件号码" />
        </div>
      ) : null}
      {question.type === "svo_slider" ? (
        <div>
          {selfValues.length > 0 ? (
            <div className="q-svo-grid">
              {selfValues.map((value, index) => (
                <div className="q-svo-cell" key={index}>
                  <span className="q-svo-self">你 {value}</span>
                  <span className="q-svo-other">对方 {otherValues[index] ?? "—"}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="q-note">尚未填写分配金额。</div>
          )}
          {question.example ? <div className="q-note">说明中的只读示例条</div> : null}
        </div>
      ) : null}
      {question.type === "rmet_item" ? (
        <div>
          {image ? (
            <>
              <img
                className="q-rmet-image"
                src={image.url}
                alt={image.filename}
                width={image.width}
                height={image.height}
              />
              <div className="q-asset-meta">
                <span className="q-asset-name" title={image.filename}>
                  {image.filename}
                </span>
                <span className="q-asset-dimensions">
                  {image.width} × {image.height}
                </span>
              </div>
            </>
          ) : (
            <div className="q-note">未选择图片</div>
          )}
          <div className="q-options">
            {question.options.map((option, index) => (
              <label className="q-option" key={index}>
                <input type="radio" disabled aria-label={option.label || `选项 ${index + 1}`} />
                <span>{option.label || `选项 ${index + 1}`}</span>
              </label>
            ))}
          </div>
          <div className="q-note">该题还会要求判断图中人物性别。</div>
        </div>
      ) : null}
    </div>
  );
}

function QuestionnairePreview({
  draft,
  media,
}: {
  draft: QuestionnaireDraft;
  media: MediaAsset[];
}) {
  const mediaById = new Map(media.map((asset) => [asset.id, asset]));
  return (
    <div className="admin-question-preview">
      <div className="q-cover">
        <h3>{draft.title || "（未填写问卷标题）"}</h3>
        {draft.description.trim() ? <p className="q-subtitle">{draft.description}</p> : null}
      </div>
      {draft.pages.length === 0 ? <p className="admin-hint">暂无页面。</p> : null}
      {draft.pages.map((page, pageIndex) => (
        <section className="q-page" key={pageIndex}>
          <div className="q-page-head">
            <span className="q-page-number">第 {pageIndex + 1} 页</span>
            <div className="q-page-head-main">
              <h4>{page.title.trim() || "未填写页面标题"}</h4>
              <span className="q-page-id">{page.id || "（无页面 id）"}</span>
            </div>
            {page.audience === "formal" ? (
              <StatusChip tone="info">仅正式完成实验</StatusChip>
            ) : null}
          </div>
          {page.description.trim() ? (
            <p className="q-page-description">{page.description}</p>
          ) : null}
          {page.questions.length === 0 ? (
            <p className="admin-hint">本页暂无题目。</p>
          ) : (
            page.questions.map((question, questionIndex) => (
              <QuestionPreviewItem
                key={questionIndex}
                question={question}
                mediaById={mediaById}
              />
            ))
          )}
        </section>
      ))}
      {draft.glossary.length > 0 ? (
        <section className="q-page q-glossary">
          <div className="q-glossary-head">
            <h4>词义表</h4>
            <span>{draft.glossary.length} 条</span>
          </div>
          <div className="q-glossary-terms">
            {draft.glossary
              .filter((entry) => entry.term.trim())
              .map((entry, index) => (
                <StatusChip key={index}>{entry.term.trim()}</StatusChip>
              ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

export function QuestionnairesPage() {
  const [showEditor, setShowEditor] = useState(false);
  const { notify, confirm } = useUi();
  const [versions, setVersions] = useState<QuestionnaireVersion[]>([]);
  const [selection, setSelection] = useState<Selection>(null);
  const [draft, setDraft] = useState<QuestionnaireDraft>(() => emptyDraft());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [media, setMedia] = useState<MediaAsset[]>([]);
  const [presetBusy, setPresetBusy] = useState<string | null>(null);

  const selected =
    selection !== "new" && selection !== null
      ? versions.find((version) => version.id === selection) ?? null
      : null;
  const isNew = selection === "new";
  const readOnly = selected !== null && selected.status !== "draft";

  const applyVersion = useCallback((version: QuestionnaireVersion | null) => {
    if (version === null) {
      setSelection(null);
      setDraft(emptyDraft());
      return;
    }
    setSelection(version.id);
    setDraft(draftFromVersion(version));
    setValidationErrors([]);
    setSaveError(null);
  }, []);

  const loadVersions = useCallback(
    async (preferredId?: string) => {
      const response = await adminApi.get<QuestionnaireListResponse>("/questionnaires");
      setVersions(response.questionnaires);
      const targetId = preferredId ?? (selection !== "new" ? selection : null);
      if (targetId) {
        const version = response.questionnaires.find((item) => item.id === targetId);
        applyVersion(version ?? null);
      } else if (selection === null) {
        const preferred =
          response.questionnaires.find((item) => item.status === "published") ??
          response.questionnaires[0] ??
          null;
        applyVersion(preferred);
      }
    },
    [selection, applyVersion],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const response = await adminApi.get<QuestionnaireListResponse>("/questionnaires");
        if (cancelled) return;
        setVersions(response.questionnaires);
        const preferred =
          response.questionnaires.find((item) => item.status === "published") ??
          response.questionnaires[0] ??
          null;
        applyVersion(preferred);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
      try {
        const mediaResponse = await adminApi.get<MediaListResponse>("/media?limit=100");
        if (cancelled) return;
        setMedia(
          mediaResponse.media.filter((asset) => asset.contentType.startsWith("image/")),
        );
      } catch {
        // 图片列表加载失败时仍可手动填写资产 id
      }
    })();
    return () => {
      cancelled = true;
    };
    // 首次进入时加载问卷版本
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function startNew() {
    setShowEditor(true);
    setSelection("new");
    setDraft(emptyDraft());
    setValidationErrors([]);
    setSaveError(null);
  }

  function updateQuestion(
    pageIndex: number,
    questionIndex: number,
    patch: Partial<DraftQuestion>,
  ) {
    setDraft((current) => ({
      ...current,
      pages: current.pages.map((page, pIndex) =>
        pIndex === pageIndex
          ? {
              ...page,
              questions: page.questions.map((question, qIndex) =>
                qIndex === questionIndex ? { ...question, ...patch } : question,
              ),
            }
          : page,
      ),
    }));
  }

  function protectedTypeUsedElsewhere(
    type: ProtectedQuestionType,
    pageIndex: number,
    questionIndex: number,
  ): boolean {
    return draft.pages.some((page, pIndex) =>
      page.questions.some(
        (question, qIndex) =>
          !(pIndex === pageIndex && qIndex === questionIndex) && question.type === type,
      ),
    );
  }

  function changeQuestionType(pageIndex: number, questionIndex: number, type: QuestionType) {
    if (isProtectedType(type)) {
      const alreadyUsed = draft.pages.some((page, pIndex) =>
        page.questions.some(
          (question, qIndex) =>
            !(pIndex === pageIndex && qIndex === questionIndex) &&
            question.type === type,
        ),
      );
      if (alreadyUsed) {
        notify(
          `受保护字段「${PROTECTED_DEFAULT_LABELS[type]}」已存在，每种受保护类型只能有一题`,
          "error",
        );
        return;
      }
    }
    setDraft((current) => ({
      ...current,
      pages: current.pages.map((page, pIndex) =>
        pIndex === pageIndex
          ? {
              ...page,
              questions: page.questions.map((question, qIndex) => {
                if (qIndex !== questionIndex) return question;
                return {
                  ...question,
                  type,
                  required: isProtectedType(type) ? true : question.required,
                  label: question.label.trim()
                    ? question.label
                    : defaultLabelForType(type),
                  options:
                    (type === "single_choice" || type === "multiple_choice") &&
                    question.options.length < 2
                      ? [
                          { value: "", label: "" },
                          { value: "", label: "" },
                        ]
                      : question.options,
                  min: type === "likert" ? question.min || "1" : question.min,
                  max: type === "likert" ? question.max || "5" : question.max,
                };
              }),
            }
          : page,
      ),
    }));
  }

  function addPage() {
    setDraft((current) => {
      const pageId = uniqueId("page", allPageIds(current));
      const questionId = uniqueId("q", allQuestionIds(current));
      return {
        ...current,
        pages: [
          ...current.pages,
          {
            id: pageId,
            title: "",
            description: "",
            audience: "",
            questions: [newQuestion(questionId, "text")],
          },
        ],
      };
    });
  }

  async function insertPreset(key: string) {
    if (presetBusy !== null) return;
    setPresetBusy(key);
    try {
      const response = await adminApi.post<{
        preset: { key: string; label: string };
        pages: QuestionnairePage[];
        glossary: NonNullable<QuestionnaireSchema["glossary"]>;
      }>(`/questionnaire-presets/${key}/materialize`, {});
      const existingPageIds = new Set(draft.pages.map((page) => page.id));
      const existingQuestionIds = new Set(
        draft.pages.flatMap((page) => page.questions.map((question) => question.id)),
      );
      const conflicts = response.pages.flatMap((page) => {
        const pageConflict = existingPageIds.has(page.id) ? [page.id] : [];
        const questionConflicts = page.questions
          .filter((question) => existingQuestionIds.has(question.id))
          .map((question) => question.id);
        return [...pageConflict, ...questionConflicts];
      });
      if (conflicts.length > 0) {
        notify(`无法插入：页面或题目 id 已存在（${conflicts.join("、")}）`, "error");
        return;
      }
      const newPages = response.pages.map(draftPageFromSchema);
      setDraft((current) => {
        const glossary = [...current.glossary];
        for (const entry of response.glossary) {
          if (glossary.some((item) => item.term === entry.term)) continue;
          glossary.push({
            term: entry.term,
            english: entry.english ?? "",
            englishNote: entry.englishNote ?? "",
            chineseNote: entry.chineseNote ?? "",
            example: entry.example ?? "",
          });
        }
        return { ...current, pages: [...current.pages, ...newPages], glossary };
      });
      notify(`已插入${response.preset.label}，共 ${newPages.length} 页`);
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setPresetBusy(null);
    }
  }

  async function removePage(pageIndex: number) {
    if (draft.pages.length <= 1) {
      notify("问卷至少需要一个页面", "error");
      return;
    }
    const ok = await confirm({
      title: "删除页面",
      message: `确认删除第 ${pageIndex + 1} 页及其 ${draft.pages[pageIndex]?.questions.length ?? 0} 道题目？`,
      confirmLabel: "删除页面",
      danger: true,
    });
    if (!ok) return;
    setDraft((current) => ({
      ...current,
      pages: current.pages.filter((_, index) => index !== pageIndex),
    }));
  }

  function movePage(pageIndex: number, direction: -1 | 1) {
    setDraft((current) => {
      const target = pageIndex + direction;
      if (target < 0 || target >= current.pages.length) return current;
      const pages = [...current.pages];
      [pages[pageIndex], pages[target]] = [pages[target], pages[pageIndex]];
      return { ...current, pages };
    });
  }

  function addQuestion(pageIndex: number) {
    setDraft((current) => {
      const questionId = uniqueId("q", allQuestionIds(current));
      return {
        ...current,
        pages: current.pages.map((page, index) =>
          index === pageIndex
            ? { ...page, questions: [...page.questions, newQuestion(questionId)] }
            : page,
        ),
      };
    });
  }

  async function removeQuestion(pageIndex: number, questionIndex: number) {
    const question = draft.pages[pageIndex]?.questions[questionIndex];
    const ok = await confirm({
      title: "删除题目",
      message: `确认删除题目「${question?.label || question?.id || questionIndex + 1}」？`,
      confirmLabel: "删除题目",
      danger: true,
    });
    if (!ok) return;
    setDraft((current) => ({
      ...current,
      pages: current.pages.map((page, index) =>
        index === pageIndex
          ? {
              ...page,
              questions: page.questions.filter((_, qIndex) => qIndex !== questionIndex),
            }
          : page,
      ),
    }));
  }

  function moveQuestion(pageIndex: number, questionIndex: number, direction: -1 | 1) {
    setDraft((current) => ({
      ...current,
      pages: current.pages.map((page, index) => {
        if (index !== pageIndex) return page;
        const target = questionIndex + direction;
        if (target < 0 || target >= page.questions.length) return page;
        const questions = [...page.questions];
        [questions[questionIndex], questions[target]] = [
          questions[target],
          questions[questionIndex],
        ];
        return { ...page, questions };
      }),
    }));
  }

  function addOption(pageIndex: number, questionIndex: number) {
    const question = draft.pages[pageIndex]?.questions[questionIndex];
    if (!question) return;
    updateQuestion(pageIndex, questionIndex, {
      options: [...question.options, { value: "", label: "" }],
    });
  }

  function updateOption(
    pageIndex: number,
    questionIndex: number,
    optionIndex: number,
    patch: Partial<QuestionnaireOption>,
  ) {
    const question = draft.pages[pageIndex]?.questions[questionIndex];
    if (!question) return;
    updateQuestion(pageIndex, questionIndex, {
      options: question.options.map((option, index) =>
        index === optionIndex ? { ...option, ...patch } : option,
      ),
    });
  }

  function removeOption(pageIndex: number, questionIndex: number, optionIndex: number) {
    const question = draft.pages[pageIndex]?.questions[questionIndex];
    if (!question) return;
    if (question.options.length <= 2) {
      notify("单选或多选至少需要两个选项", "error");
      return;
    }
    updateQuestion(pageIndex, questionIndex, {
      options: question.options.filter((_, index) => index !== optionIndex),
    });
  }

  async function persistDraft(showNotice: boolean): Promise<string | null> {
    const result = buildQuestionnairePayload(draft);
    setValidationErrors(result.errors);
    if (result.errors.length > 0) {
      setSaveError(null);
      notify("请先修正问卷配置错误", "error");
      return null;
    }
    setSaving(true);
    setSaveError(null);
    try {
      if (isNew || selection === null) {
        const response = await adminApi.post<{ questionnaire: QuestionnaireVersion }>(
          "/questionnaires",
          { name: result.name, schemaJson: result.schema },
        );
        await loadVersions(response.questionnaire.id);
        if (showNotice) notify(`问卷草稿已创建，版本 ${response.questionnaire.version}`);
        return response.questionnaire.id;
      }
      const response = await adminApi.patch<{ questionnaire: QuestionnaireVersion }>(
        `/questionnaires/${selection}`,
        { name: result.name, schemaJson: result.schema },
      );
      await loadVersions(response.questionnaire.id);
      if (showNotice) notify("问卷草稿已保存");
      return response.questionnaire.id;
    } catch (err) {
      setSaveError(errorMessage(err));
      notify(errorMessage(err), "error");
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function handleSave() {
    await persistDraft(true);
  }

  async function handlePublish() {
    const result = buildQuestionnairePayload(draft);
    setValidationErrors(result.errors);
    if (result.errors.length > 0) {
      notify("请先修正问卷配置错误", "error");
      return;
    }
    const protectedIssues = protectedIssueMessages(draft);
    if (protectedIssues.length > 0) {
      notify(protectedIssues.join("；"), "error");
      return;
    }
    const ok = await confirm({
      title: "发布问卷版本",
      message:
        "发布后同名已发布的问卷会归档，新进入房间的参与者将使用该版本。发布后本版本不可修改。",
      confirmLabel: "发布",
    });
    if (!ok) return;
    setPublishing(true);
    setSaveError(null);
    try {
      const id = await persistDraft(false);
      if (!id) return;
      await adminApi.post(`/questionnaires/${id}/publish`);
      await loadVersions(id);
      notify("问卷版本已发布");
    } catch (err) {
      setSaveError(errorMessage(err));
      notify(errorMessage(err), "error");
    } finally {
      setPublishing(false);
    }
  }

  async function handleDelete() {
    if (selected === null || deleting) return;
    const ok = await confirm({
      title: "删除草稿",
      message: `确认删除「${selected.name} · 第 ${selected.version} 版」？删除后无法恢复。`,
      confirmLabel: "删除草稿",
      danger: true,
    });
    if (!ok) return;
    setDeleting(true);
    setSaveError(null);
    try {
      await adminApi.delete(`/questionnaires/${selected.id}`);
      const response = await adminApi.get<QuestionnaireListResponse>("/questionnaires");
      setVersions(response.questionnaires);
      const preferred =
        response.questionnaires.find(
          (version) =>
            version.status === "published" && version.name === selected.name,
        ) ??
        response.questionnaires.find((version) => version.status === "published") ??
        response.questionnaires[0] ??
        null;
      applyVersion(preferred);
      notify("草稿已删除");
    } catch (err) {
      setSaveError(errorMessage(err));
      notify(errorMessage(err), "error");
    } finally {
      setDeleting(false);
    }
  }

  const publishedCount = versions.filter((version) => version.status === "published").length;
  const versionGroups = groupVersionsByName(versions);
  const pageCount = draft.pages.length;
  const questionCount = draft.pages.reduce((total, page) => total + page.questions.length, 0);
  const draftJSON = buildQuestionnairePayload(draft);
  const protectedIssues = protectedIssueMessages(draft);
  const protectedCovered = protectedCoveredCount(draft);
  const publishBlocked = protectedIssues.length > 0;
  const editorTitle = isNew
    ? "新建问卷"
    : selected
      ? `${selected.name} · 第 ${selected.version} 版`
      : "问卷编辑器";

  return (
    <div>
      <PageHeader
        title="问卷"
        meta={
          versions.length > 0 ? (
            <>
              <span>
                <strong>{versions.length}</strong> 个版本
              </span>
              <span>
                <strong>{publishedCount}</strong> 个已发布
              </span>
            </>
          ) : undefined
        }
        actions={
          <button
            type="button"
            className="admin-btn admin-btn-primary"
            onClick={startNew}
            data-testid="questionnaire-create"
          >
            <Plus size={16} />
            新建问卷
          </button>
        }
      />

      {error ? <ErrorNotice message={error} onRetry={() => void loadVersions()} /> : null}

      {loading ? (
        <LoadingBlock rows={6} label="正在加载问卷版本" />
      ) : versions.length === 0 && selection !== "new" ? (
        <EmptyState
          icon={ClipboardList}
          title="尚未创建问卷"
          description="创建并发布问卷版本后，才能在创建 Room 时选择。"
          action={
            <button type="button" className="admin-btn admin-btn-primary" onClick={startNew}>
              新建问卷
            </button>
          }
        />
      ) : (
        <Library batch={{kind:"questionnaires", items:versions, refresh:loadVersions}}
          title="问卷" error={error} open={showEditor} close={() => setShowEditor(false)} resume={isNew ? () => setShowEditor(true) : undefined}>
          <aside className="admin-card admin-sticky-side admin-version-side">
            <CardHeader title="版本" meta={<span>{versions.length} 个</span>} />
            {versionGroups.map((group) => (
              <div key={group.name} className="admin-profile-group">
                <div className="admin-profile-group-head" title={group.name}>
                  <span>{group.name}</span>
                  <span className="questionnaire-version-group-count">
                    {group.items.length} 版
                  </span>
                </div>
                <div className="admin-version-list">
                  {group.items.map((version) => (
                    <button
                      type="button"
                      key={version.id}
                      className={`admin-version-item${selection === version.id ? " active" : ""}`}
                      aria-current={selection === version.id ? "true" : undefined}
                      data-phase={version.status}
                      onClick={() => { if (selection !== version.id) applyVersion(version); setShowEditor(true); }}
                      data-testid={`questionnaire-version-${version.id}`}
                    >
                      <Face name={version.name} kind="survey" status={version.status} version={version.version}/>
                      <div className="admin-version-item-head">
                        <span className="questionnaire-version-name">
                          第 {version.version} 版
                        </span>
                        <VersionStatusChip status={version.status} />
                      </div>
                      <div
                        className="questionnaire-version-title"
                        title={version.schema.title}
                      >
                        {version.schema.title}
                      </div>
                      <div className="admin-version-item-meta">
                        {version.schema.pages.length} 页 ·{" "}
                        {version.schema.pages.reduce(
                          (total, page) => total + page.questions.length,
                          0,
                        )}{" "}
                        题
                      </div>
                      <div className="admin-version-item-meta questionnaire-version-time">
                        {version.publishedAt
                          ? `发布 ${formatDateTime(version.publishedAt)}`
                          : `创建 ${formatDateTime(version.createdAt)}`}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {versions.length === 0 ? (
              <p className="admin-hint">暂无历史版本。</p>
            ) : null}
            {isNew ? (
              <div className="admin-version-item active admin-version-item--static admin-version-item--new">
                <div className="admin-version-item-head">
                  <span>新草稿</span>
                  <StatusChip>未保存</StatusChip>
                </div>
                <div className="admin-version-item-meta">保存后生成版本号</div>
              </div>
            ) : null}
          </aside>

          <section className="admin-card">
            <CardHeader
              title={editorTitle}
              meta={
                <>
                  {selected ? <VersionStatusChip status={selected.status} /> : null}
                  {selected?.publishedAt ? (
                    <span>发布于 {formatDateTime(selected.publishedAt)}</span>
                  ) : null}
                  <span>
                    {pageCount} 页 · {questionCount} 题
                  </span>
                  <span
                    className={`admin-chip${
                      protectedCovered === PROTECTED_TYPES.length ? " admin-chip-success" : ""
                    }`}
                  >
                    受保护字段 {protectedCovered}/3
                  </span>
                </>
              }
              actions={
                readOnly ? (
                  <ArchiveMaterial kind="questionnaires" item={selected} refresh={loadVersions} close={setShowEditor} />
                ) : (
                  <>
                    {selected !== null ? (
                      // ui-craft-detect-ignore-next-line handleDelete 内调用 confirm() 二次确认
                      <button
                        type="button"
                        className="admin-btn admin-btn-danger"
                        onClick={() => void handleDelete()}
                        disabled={deleting || saving || publishing}
                        data-testid="questionnaire-delete"
                      >
                        <Trash2 size={15} />
                        {deleting ? "删除中" : "删除草稿"}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary"
                      onClick={() => void handleSave()}
                      disabled={saving || publishing}
                      data-testid="questionnaire-save"
                    >
                      <Save size={15} />
                      {saving ? "保存中" : "保存草稿"}
                    </button>
                    <button
                      type="button"
                      className="admin-btn admin-btn-primary"
                      onClick={() => void handlePublish()}
                      disabled={saving || publishing || publishBlocked}
                      title={publishBlocked ? protectedIssues.join("；") : undefined}
                      data-testid="questionnaire-publish"
                    >
                      <CheckCircle2 size={15} />
                      {publishing ? "发布中" : "发布"}
                    </button>
                  </>
                )
              }
            />

            {validationErrors.length > 0 ? (
              <InlineNotice tone="error">
                <ul className="admin-validation-list">
                  {validationErrors.map((message, index) => (
                    <li key={`${message}-${index}`}>{message}</li>
                  ))}
                </ul>
              </InlineNotice>
            ) : null}
            {saveError ? <InlineNotice tone="error">{saveError}</InlineNotice> : null}
            {!readOnly && protectedIssues.length > 0 ? (
              <InlineNotice tone="warning">
                <div data-testid="questionnaire-protected-status">
                  发布前需要真实姓名、支付宝手机号、身份证明各恰好一题，且始终必填。
                  <ul className="admin-validation-list">
                    {protectedIssues.map((message) => (
                      <li key={message}>{message}</li>
                    ))}
                  </ul>
                </div>
              </InlineNotice>
            ) : null}

            {readOnly ? (
              <div className="admin-stack">
                <div className="admin-readonly-banner">
                  <Lock size={14} />
                  已发布版本只读。新建草稿并发布新版本后可继续修改。
                </div>
                <div>
                  <SectionHeader
                    title="预览"
                    meta={
                      <span>
                        {pageCount} 页 · {questionCount} 题
                      </span>
                    }
                  />
                  <div className="questionnaire-readonly-preview">
                    <QuestionnairePreview draft={draft} media={media} />
                  </div>
                </div>
                {selected ? (
                  <JsonDetails value={selected.schema} label="查看问卷 schema JSON" />
                ) : null}
              </div>
            ) : (
              <div className="admin-split-editor questionnaire-editor-split">
                <div className="questionnaire-editor-main">
                  <section className="admin-form-section">
                    <SectionHeader index="01" title="基本信息" />
                    <div className="admin-form-grid">
                      <Field className="admin-col-6" label="版本名称" htmlFor="questionnaire-name">
                        <input
                          id="questionnaire-name"
                          className="admin-input"
                          value={draft.name}
                          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                          placeholder="例如：正式问卷"
                          data-testid="questionnaire-name"
                        />
                      </Field>
                      <Field className="admin-col-6" label="问卷标题" htmlFor="questionnaire-title">
                        <input
                          id="questionnaire-title"
                          className="admin-input"
                          value={draft.title}
                          onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                          data-testid="questionnaire-title"
                        />
                      </Field>
                      <Field className="admin-col-12" label="问卷说明" htmlFor="questionnaire-description">
                        <textarea
                          id="questionnaire-description"
                          className="admin-textarea questionnaire-textarea-sm"
                          value={draft.description}
                          onChange={(event) =>
                            setDraft({ ...draft, description: event.target.value })
                          }
                          data-testid="questionnaire-description"
                        />
                      </Field>
                    </div>
                  </section>

                  <section className="admin-form-section">
                    <SectionHeader
                      index="02"
                      title="页面与题目"
                      meta={
                        <span>
                          {pageCount} 页 · {questionCount} 题
                        </span>
                      }
                      actions={
                        <>
                          <button
                            type="button"
                            className="admin-btn admin-btn-secondary admin-btn-sm"
                            onClick={() => void insertPreset("svo_primary")}
                            disabled={presetBusy !== null}
                            data-testid="questionnaire-insert-svo"
                          >
                            <Plus size={14} />
                            {presetBusy === "svo_primary" ? "插入中" : "插入 SVO 量表"}
                          </button>
                          <button
                            type="button"
                            className="admin-btn admin-btn-secondary admin-btn-sm"
                            onClick={() => void insertPreset("rmet_adult_zh")}
                            disabled={presetBusy !== null}
                            data-testid="questionnaire-insert-rmet"
                          >
                            <Plus size={14} />
                            {presetBusy === "rmet_adult_zh" ? "插入中" : "插入眼区测验"}
                          </button>
                        </>
                      }
                    />

                    {draft.pages.map((page, pageIndex) => (
                    <div
                      className="admin-page-editor-row questionnaire-page-card"
                      key={`page-${pageIndex}`}
                    >
                      <div className="admin-page-editor-head questionnaire-page-head">
                        <div className="questionnaire-page-head-main">
                          <h4>第 {pageIndex + 1} 页</h4>
                          <span className="questionnaire-page-title">
                            {page.title.trim() || "未填写页面标题"}
                          </span>
                          <span className="admin-chip">{page.questions.length} 题</span>
                          {page.audience === "formal" ? (
                            <StatusChip tone="info">仅正式完成实验</StatusChip>
                          ) : null}
                        </div>
                        <div className="admin-inline-actions">
                          <button
                            type="button"
                            className="admin-btn admin-btn-ghost admin-btn-sm"
                            onClick={() => movePage(pageIndex, -1)}
                            disabled={pageIndex === 0}
                            aria-label="上移页面"
                          >
                            <ArrowUp size={14} />
                          </button>
                          <button
                            type="button"
                            className="admin-btn admin-btn-ghost admin-btn-sm"
                            onClick={() => movePage(pageIndex, 1)}
                            disabled={pageIndex === draft.pages.length - 1}
                            aria-label="下移页面"
                          >
                            <ArrowDown size={14} />
                          </button>
                          {/* ui-craft-detect-ignore-next-line removePage 内调用 confirm() 二次确认 */}
                          <button
                            type="button"
                            className="admin-btn admin-btn-ghost admin-btn-sm"
                            onClick={() => void removePage(pageIndex)}
                            aria-label="删除页面"
                            data-testid={`questionnaire-remove-page-${pageIndex}`}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                      <div className="admin-form-row">
                        <Field
                          label="页面 id"
                          htmlFor={`questionnaire-page-id-${pageIndex}`}
                        >
                          <input
                            id={`questionnaire-page-id-${pageIndex}`}
                            className="admin-input"
                            value={page.id}
                            onChange={(event) =>
                              setDraft((current) => ({
                                ...current,
                                pages: current.pages.map((item, index) =>
                                  index === pageIndex ? { ...item, id: event.target.value } : item,
                                ),
                              }))
                            }
                            data-testid={`questionnaire-page-id-${pageIndex}`}
                          />
                        </Field>
                        <Field
                          label="页面标题（可选）"
                          htmlFor={`questionnaire-page-title-${pageIndex}`}
                        >
                          <input
                            id={`questionnaire-page-title-${pageIndex}`}
                            className="admin-input"
                            value={page.title}
                            onChange={(event) =>
                              setDraft((current) => ({
                                ...current,
                                pages: current.pages.map((item, index) =>
                                  index === pageIndex
                                    ? { ...item, title: event.target.value }
                                    : item,
                                ),
                              }))
                            }
                          />
                        </Field>
                      </div>
                      <Field label="填写范围">
                        <label className="admin-check-item">
                          <input
                            type="checkbox"
                            checked={page.audience === "formal"}
                            onChange={(event) =>
                              setDraft((current) => ({
                                ...current,
                                pages: current.pages.map((item, index) =>
                                  index === pageIndex
                                    ? {
                                        ...item,
                                        audience: event.target.checked ? "formal" : "",
                                      }
                                    : item,
                                ),
                              }))
                            }
                          />
                          <span>仅正式完成实验的参与者填写</span>
                        </label>
                      </Field>
                      <Field
                        label="页面说明（可选，支持 Markdown）"
                        htmlFor={`questionnaire-page-description-${pageIndex}`}
                      >
                        <textarea
                          id={`questionnaire-page-description-${pageIndex}`}
                          className="admin-textarea questionnaire-textarea-sm"
                          value={page.description}
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              pages: current.pages.map((item, index) =>
                                index === pageIndex
                                  ? { ...item, description: event.target.value }
                                  : item,
                              ),
                            }))
                          }
                        />
                      </Field>

                      {page.questions.map((question, questionIndex) => (
                        <div
                          className="admin-question-editor admin-quiz-editor-card questionnaire-question-card"
                          key={`question-${pageIndex}-${questionIndex}`}
                          data-testid={`questionnaire-question-${pageIndex}-${questionIndex}`}
                        >
                          <div className="admin-question-editor-head questionnaire-question-head">
                            <div className="questionnaire-question-head-main">
                              <div className="questionnaire-question-title-row">
                                <span className="questionnaire-question-number">
                                  第 {questionIndex + 1} 题
                                </span>
                                <span className="questionnaire-question-title">
                                  {question.label.trim() || "未填写题干"}
                                </span>
                              </div>
                              <div className="questionnaire-question-meta">
                                <StatusChip>{QUESTION_TYPE_LABELS[question.type]}</StatusChip>
                                <label
                                  className={`questionnaire-question-required${
                                    isProtectedType(question.type) || question.required
                                      ? " is-required"
                                      : ""
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={
                                      isProtectedType(question.type)
                                        ? true
                                        : question.required
                                    }
                                    disabled={isProtectedType(question.type)}
                                    onChange={(event) =>
                                      updateQuestion(pageIndex, questionIndex, {
                                        required: event.target.checked,
                                      })
                                    }
                                    data-testid={`questionnaire-required-${pageIndex}-${questionIndex}`}
                                  />
                                  {isProtectedType(question.type) ? (
                                    <Lock size={12} className="admin-inline-icon" />
                                  ) : null}
                                  <span>
                                    {isProtectedType(question.type) ? "始终必填" : "必答"}
                                  </span>
                                </label>
                                <span className="admin-question-id">{question.id}</span>
                              </div>
                            </div>
                            <div className="admin-inline-actions">
                              <button
                                type="button"
                                className="admin-btn admin-btn-ghost admin-btn-sm"
                                onClick={() => moveQuestion(pageIndex, questionIndex, -1)}
                                disabled={questionIndex === 0}
                                aria-label="上移题目"
                              >
                                <ArrowUp size={14} />
                              </button>
                              <button
                                type="button"
                                className="admin-btn admin-btn-ghost admin-btn-sm"
                                onClick={() => moveQuestion(pageIndex, questionIndex, 1)}
                                disabled={questionIndex === page.questions.length - 1}
                                aria-label="下移题目"
                              >
                                <ArrowDown size={14} />
                              </button>
                              {/* ui-craft-detect-ignore-next-line removeQuestion 内调用 confirm() 二次确认 */}
                              <button
                                type="button"
                                className="admin-btn admin-btn-ghost admin-btn-sm"
                                onClick={() => void removeQuestion(pageIndex, questionIndex)}
                                aria-label="删除题目"
                                data-testid={`questionnaire-remove-question-${pageIndex}-${questionIndex}`}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </div>
                          <div className="admin-form-row">
                            <Field
                              label="题目 id"
                              htmlFor={`questionnaire-question-id-${pageIndex}-${questionIndex}`}
                            >
                              <input
                                id={`questionnaire-question-id-${pageIndex}-${questionIndex}`}
                                className="admin-input"
                                value={question.id}
                                onChange={(event) =>
                                  updateQuestion(pageIndex, questionIndex, {
                                    id: event.target.value,
                                  })
                                }
                                data-testid={`questionnaire-question-id-${pageIndex}-${questionIndex}`}
                              />
                            </Field>
                            <Field
                              label="题型"
                              htmlFor={`questionnaire-question-type-${pageIndex}-${questionIndex}`}
                            >
                              <select
                                id={`questionnaire-question-type-${pageIndex}-${questionIndex}`}
                                className="admin-select"
                                value={question.type}
                                onChange={(event) =>
                                  changeQuestionType(
                                    pageIndex,
                                    questionIndex,
                                    event.target.value as QuestionType,
                                  )
                                }
                                data-testid={`questionnaire-question-type-${pageIndex}-${questionIndex}`}
                              >
                                {(Object.keys(QUESTION_TYPE_LABELS) as QuestionType[]).map(
                                  (type) => {
                                    const takenElsewhere =
                                      isProtectedType(type) &&
                                      protectedTypeUsedElsewhere(
                                        type,
                                        pageIndex,
                                        questionIndex,
                                      );
                                    return (
                                      <option key={type} value={type} disabled={takenElsewhere}>
                                        {QUESTION_TYPE_LABELS[type]}
                                        {takenElsewhere ? "（已使用）" : ""}
                                      </option>
                                    );
                                  },
                                )}
                              </select>
                            </Field>
                          </div>
                          <Field
                            label="题干"
                            htmlFor={`questionnaire-question-label-${pageIndex}-${questionIndex}`}
                          >
                            <input
                              id={`questionnaire-question-label-${pageIndex}-${questionIndex}`}
                              className="admin-input"
                              value={question.label}
                              onChange={(event) =>
                                updateQuestion(pageIndex, questionIndex, {
                                  label: event.target.value,
                                })
                              }
                              data-testid={`questionnaire-question-label-${pageIndex}-${questionIndex}`}
                            />
                          </Field>
                          <Field
                            label="帮助文本（可选）"
                            htmlFor={`questionnaire-question-help-${pageIndex}-${questionIndex}`}
                          >
                            <input
                              id={`questionnaire-question-help-${pageIndex}-${questionIndex}`}
                              className="admin-input"
                              value={question.help}
                              onChange={(event) =>
                                updateQuestion(pageIndex, questionIndex, {
                                  help: event.target.value,
                                })
                              }
                            />
                          </Field>

                          {isProtectedType(question.type) ? (
                            <InlineNotice tone="info">
                              受保护字段会加密存储，始终必填；每种受保护类型每份问卷只能有一题。
                            </InlineNotice>
                          ) : null}

                          {question.type === "short_text" ? (
                            <div className="admin-form-grid">
                              <Field
                                className="admin-col-6"
                                label="最大字数（可选）"
                                htmlFor={`questionnaire-question-max-length-${pageIndex}-${questionIndex}`}
                                hint="留空表示不限制。"
                              >
                                <input
                                  id={`questionnaire-question-max-length-${pageIndex}-${questionIndex}`}
                                  className="admin-input"
                                  type="number"
                                  min="1"
                                  step="1"
                                  value={question.maxLength}
                                  onChange={(event) =>
                                    updateQuestion(pageIndex, questionIndex, {
                                      maxLength: event.target.value,
                                    })
                                  }
                                  data-testid={`questionnaire-question-max-length-${pageIndex}-${questionIndex}`}
                                />
                              </Field>
                            </div>
                          ) : null}

                          {question.type === "single_choice" ||
                          question.type === "multiple_choice" ||
                          question.type === "rmet_item" ? (
                            <div className="questionnaire-options-editor">
                              <div className="admin-label">
                                {question.type === "rmet_item"
                                  ? "选项（依次对应左上、右上、左下、右下）"
                                  : "选项"}
                              </div>
                              {question.options.map((option, optionIndex) => (
                                <div
                                  className="admin-option-row"
                                  key={`option-${optionIndex}`}
                                >
                                  <input
                                    className="admin-input"
                                    value={option.value}
                                    placeholder="值"
                                    aria-label={`选项 ${optionIndex + 1} 的值`}
                                    onChange={(event) =>
                                      updateOption(
                                        pageIndex,
                                        questionIndex,
                                        optionIndex,
                                        { value: event.target.value },
                                      )
                                    }
                                  />
                                  <input
                                    className="admin-input"
                                    value={option.label}
                                    placeholder="显示文案"
                                    aria-label={`选项 ${optionIndex + 1} 的文案`}
                                    onChange={(event) =>
                                      updateOption(
                                        pageIndex,
                                        questionIndex,
                                        optionIndex,
                                        { label: event.target.value },
                                      )
                                    }
                                  />
                                  <button
                                    type="button"
                                    className="admin-btn admin-btn-ghost admin-btn-sm"
                                    onClick={() =>
                                      removeOption(pageIndex, questionIndex, optionIndex)
                                    }
                                    disabled={
                                      question.type === "rmet_item"
                                        ? question.options.length <= 4
                                        : question.options.length <= 2
                                    }
                                    aria-label="删除选项"
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              ))}
                              <div className="admin-add-button-row">
                                <button
                                  type="button"
                                  className="admin-btn admin-btn-secondary admin-btn-sm"
                                  onClick={() => addOption(pageIndex, questionIndex)}
                                  disabled={
                                    question.type === "rmet_item" &&
                                    question.options.length >= 4
                                  }
                                >
                                  <Plus size={13} />
                                  添加选项
                                </button>
                              </div>
                            </div>
                          ) : null}

                          {question.type === "svo_slider" ? (
                            <div className="questionnaire-question-extra">
                              <div className="admin-form-row">
                                <Field
                                  label="你获得的金额（9 个，逗号分隔）"
                                  htmlFor={`questionnaire-svo-self-${pageIndex}-${questionIndex}`}
                                >
                                  <input
                                    id={`questionnaire-svo-self-${pageIndex}-${questionIndex}`}
                                    className="admin-input"
                                    value={question.selfValues}
                                    placeholder="85,76,68,59,50,41,33,24,15"
                                    onChange={(event) =>
                                      updateQuestion(pageIndex, questionIndex, {
                                        selfValues: event.target.value,
                                      })
                                    }
                                  />
                                </Field>
                                <Field
                                  label="对方获得的金额（9 个，逗号分隔）"
                                  htmlFor={`questionnaire-svo-other-${pageIndex}-${questionIndex}`}
                                >
                                  <input
                                    id={`questionnaire-svo-other-${pageIndex}-${questionIndex}`}
                                    className="admin-input"
                                    value={question.otherValues}
                                    placeholder="15,19,24,28,33,37,41,46,50"
                                    onChange={(event) =>
                                      updateQuestion(pageIndex, questionIndex, {
                                        otherValues: event.target.value,
                                      })
                                    }
                                  />
                                </Field>
                              </div>
                              <div className="admin-form-row">
                                <Field label="示例条">
                                  <label className="admin-check-item">
                                    <input
                                      type="checkbox"
                                      checked={question.example}
                                      onChange={(event) =>
                                        updateQuestion(pageIndex, questionIndex, {
                                          example: event.target.checked,
                                          required: event.target.checked
                                            ? false
                                            : question.required,
                                        })
                                      }
                                    />
                                    <span>这是说明中的只读示例条</span>
                                  </label>
                                </Field>
                                <Field
                                  label="示例选中位置（0 到 8）"
                                  htmlFor={`questionnaire-svo-example-${pageIndex}-${questionIndex}`}
                                >
                                  <input
                                    id={`questionnaire-svo-example-${pageIndex}-${questionIndex}`}
                                    className="admin-input"
                                    type="number"
                                    min="0"
                                    max="8"
                                    step="1"
                                    value={question.examplePosition}
                                    disabled={!question.example}
                                    onChange={(event) =>
                                      updateQuestion(pageIndex, questionIndex, {
                                        examplePosition: event.target.value,
                                      })
                                    }
                                  />
                                </Field>
                              </div>
                            </div>
                          ) : null}

                          {question.type === "rmet_item" ? (
                            <div className="questionnaire-question-extra">
                              <div className="admin-form-row admin-form-row-3">
                                <Field
                                  label="图片资产"
                                  htmlFor={`questionnaire-rmet-image-${pageIndex}-${questionIndex}`}
                                >
                                  <select
                                    id={`questionnaire-rmet-image-${pageIndex}-${questionIndex}`}
                                    className="admin-select"
                                    value={question.imageAssetId}
                                    onChange={(event) =>
                                      updateQuestion(pageIndex, questionIndex, {
                                        imageAssetId: event.target.value,
                                      })
                                    }
                                  >
                                    <option value="">请选择图片</option>
                                    {media.map((asset) => (
                                      <option key={asset.id} value={asset.id}>
                                        {asset.filename}
                                      </option>
                                    ))}
                                  </select>
                                </Field>
                                <Field label="正确词（可选）" htmlFor={`questionnaire-rmet-answer-${pageIndex}-${questionIndex}`}>
                                  <select
                                    id={`questionnaire-rmet-answer-${pageIndex}-${questionIndex}`}
                                    className="admin-select"
                                    value={question.answerKey}
                                    onChange={(event) =>
                                      updateQuestion(pageIndex, questionIndex, {
                                        answerKey: event.target.value,
                                      })
                                    }
                                  >
                                    <option value="">不设置</option>
                                    {question.options
                                      .filter((option) => option.value)
                                      .map((option) => (
                                        <option key={option.value} value={option.value}>
                                          {option.label || option.value}
                                        </option>
                                      ))}
                                  </select>
                                </Field>
                                <Field
                                  label="人物性别（可选）"
                                  htmlFor={`questionnaire-rmet-gender-${pageIndex}-${questionIndex}`}
                                >
                                  <select
                                    id={`questionnaire-rmet-gender-${pageIndex}-${questionIndex}`}
                                    className="admin-select"
                                    value={question.genderKey}
                                    onChange={(event) =>
                                      updateQuestion(pageIndex, questionIndex, {
                                        genderKey: event.target.value,
                                      })
                                    }
                                  >
                                    <option value="">不设置</option>
                                    <option value="male">男</option>
                                    <option value="female">女</option>
                                  </select>
                                </Field>
                              </div>
                            </div>
                          ) : null}

                          {question.type === "likert" ? (
                            <div className="admin-form-row">
                              <Field
                                label="最小整数"
                                htmlFor={`questionnaire-question-min-${pageIndex}-${questionIndex}`}
                              >
                                <input
                                  id={`questionnaire-question-min-${pageIndex}-${questionIndex}`}
                                  className="admin-input"
                                  type="number"
                                  step="1"
                                  value={question.min}
                                  onChange={(event) =>
                                    updateQuestion(pageIndex, questionIndex, {
                                      min: event.target.value,
                                    })
                                  }
                                  data-testid={`questionnaire-question-min-${pageIndex}-${questionIndex}`}
                                />
                              </Field>
                              <Field
                                label="最大整数"
                                htmlFor={`questionnaire-question-max-${pageIndex}-${questionIndex}`}
                              >
                                <input
                                  id={`questionnaire-question-max-${pageIndex}-${questionIndex}`}
                                  className="admin-input"
                                  type="number"
                                  step="1"
                                  value={question.max}
                                  onChange={(event) =>
                                    updateQuestion(pageIndex, questionIndex, {
                                      max: event.target.value,
                                    })
                                  }
                                  data-testid={`questionnaire-question-max-${pageIndex}-${questionIndex}`}
                                />
                              </Field>
                              <Field
                                label="最小端标签（可选）"
                                htmlFor={`questionnaire-question-min-label-${pageIndex}-${questionIndex}`}
                              >
                                <input
                                  id={`questionnaire-question-min-label-${pageIndex}-${questionIndex}`}
                                  className="admin-input"
                                  value={question.minLabel}
                                  onChange={(event) =>
                                    updateQuestion(pageIndex, questionIndex, {
                                      minLabel: event.target.value,
                                    })
                                  }
                                />
                              </Field>
                              <Field
                                label="最大端标签（可选）"
                                htmlFor={`questionnaire-question-max-label-${pageIndex}-${questionIndex}`}
                              >
                                <input
                                  id={`questionnaire-question-max-label-${pageIndex}-${questionIndex}`}
                                  className="admin-input"
                                  value={question.maxLabel}
                                  onChange={(event) =>
                                    updateQuestion(pageIndex, questionIndex, {
                                      maxLabel: event.target.value,
                                    })
                                  }
                                />
                              </Field>
                            </div>
                          ) : null}

                          {question.type === "number" ? (
                            <div className="admin-form-row">
                              <Field
                                label="最小值（可选）"
                                htmlFor={`questionnaire-question-number-min-${pageIndex}-${questionIndex}`}
                              >
                                <input
                                  id={`questionnaire-question-number-min-${pageIndex}-${questionIndex}`}
                                  className="admin-input"
                                  type="number"
                                  step="any"
                                  value={question.min}
                                  onChange={(event) =>
                                    updateQuestion(pageIndex, questionIndex, {
                                      min: event.target.value,
                                    })
                                  }
                                />
                              </Field>
                              <Field
                                label="最大值（可选）"
                                htmlFor={`questionnaire-question-number-max-${pageIndex}-${questionIndex}`}
                              >
                                <input
                                  id={`questionnaire-question-number-max-${pageIndex}-${questionIndex}`}
                                  className="admin-input"
                                  type="number"
                                  step="any"
                                  value={question.max}
                                  onChange={(event) =>
                                    updateQuestion(pageIndex, questionIndex, {
                                      max: event.target.value,
                                    })
                                  }
                                />
                              </Field>
                            </div>
                          ) : null}
                        </div>
                      ))}

                      <div className="admin-add-button-row">
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary admin-btn-sm"
                          onClick={() => addQuestion(pageIndex)}
                          data-testid={`questionnaire-add-question-${pageIndex}`}
                        >
                          <Plus size={14} />
                          添加题目
                        </button>
                      </div>
                    </div>
                  ))}

                  <div className="admin-add-button-row">
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary"
                      onClick={addPage}
                      data-testid="questionnaire-add-page"
                    >
                      <Plus size={15} />
                      添加页面
                    </button>
                  </div>
                  </section>

                  <section
                    className="admin-form-section questionnaire-glossary"
                    data-testid="questionnaire-glossary-editor"
                  >
                    <SectionHeader
                      title="词义表"
                      meta={<span>{draft.glossary.length} 条</span>}
                      actions={
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary admin-btn-sm"
                          onClick={() =>
                            setDraft((current) => ({
                              ...current,
                              glossary: [
                                ...current.glossary,
                                {
                                  term: "",
                                  english: "",
                                  englishNote: "",
                                  chineseNote: "",
                                  example: "",
                                },
                              ],
                            }))
                          }
                        >
                          <Plus size={14} />
                          添加词条
                        </button>
                      }
                    />
                    {draft.glossary.length === 0 ? (
                      <p className="admin-hint">尚未添加词义。</p>
                    ) : null}
                    {draft.glossary.map((entry, entryIndex) => (
                      <div key={entryIndex} className="admin-form-row admin-form-row-3">
                        <Field
                          label="词条"
                          htmlFor={`questionnaire-glossary-term-${entryIndex}`}
                        >
                          <input
                            id={`questionnaire-glossary-term-${entryIndex}`}
                            className="admin-input"
                            value={entry.term}
                            onChange={(event) =>
                              setDraft((current) => ({
                                ...current,
                                glossary: current.glossary.map((item, index) =>
                                  index === entryIndex
                                    ? { ...item, term: event.target.value }
                                    : item,
                                ),
                              }))
                            }
                          />
                        </Field>
                        <Field
                          label="英文"
                          htmlFor={`questionnaire-glossary-english-${entryIndex}`}
                        >
                          <input
                            id={`questionnaire-glossary-english-${entryIndex}`}
                            className="admin-input"
                            value={entry.english}
                            onChange={(event) =>
                              setDraft((current) => ({
                                ...current,
                                glossary: current.glossary.map((item, index) =>
                                  index === entryIndex
                                    ? { ...item, english: event.target.value }
                                    : item,
                                ),
                              }))
                            }
                          />
                        </Field>
                        <Field
                          label="中文注释"
                          htmlFor={`questionnaire-glossary-chinese-note-${entryIndex}`}
                        >
                          <input
                            id={`questionnaire-glossary-chinese-note-${entryIndex}`}
                            className="admin-input"
                            value={entry.chineseNote}
                            onChange={(event) =>
                              setDraft((current) => ({
                                ...current,
                                glossary: current.glossary.map((item, index) =>
                                  index === entryIndex
                                    ? { ...item, chineseNote: event.target.value }
                                    : item,
                                ),
                              }))
                            }
                          />
                        </Field>
                        <Field
                          label="英文注释"
                          htmlFor={`questionnaire-glossary-english-note-${entryIndex}`}
                        >
                          <input
                            id={`questionnaire-glossary-english-note-${entryIndex}`}
                            className="admin-input"
                            value={entry.englishNote}
                            onChange={(event) =>
                              setDraft((current) => ({
                                ...current,
                                glossary: current.glossary.map((item, index) =>
                                  index === entryIndex
                                    ? { ...item, englishNote: event.target.value }
                                    : item,
                                ),
                              }))
                            }
                          />
                        </Field>
                        <Field
                          label="例句"
                          htmlFor={`questionnaire-glossary-example-${entryIndex}`}
                        >
                          <input
                            id={`questionnaire-glossary-example-${entryIndex}`}
                            className="admin-input"
                            value={entry.example}
                            onChange={(event) =>
                              setDraft((current) => ({
                                ...current,
                                glossary: current.glossary.map((item, index) =>
                                  index === entryIndex
                                    ? { ...item, example: event.target.value }
                                    : item,
                                ),
                              }))
                            }
                          />
                        </Field>
                        <div className="questionnaire-glossary-remove">
                          <button
                            type="button"
                            className="admin-btn admin-btn-secondary admin-btn-sm"
                            onClick={() =>
                              setDraft((current) => ({
                                ...current,
                                glossary: current.glossary.filter(
                                  (_item, index) => index !== entryIndex,
                                ),
                              }))
                            }
                            aria-label={`删除词条 ${entry.term || entryIndex + 1}`}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </section>
                </div>

                <div className="admin-sticky-side questionnaire-preview-rail">
                  <SectionHeader
                    index="03"
                    title="预览"
                    meta={
                      <span>
                        {pageCount} 页 · {questionCount} 题
                      </span>
                    }
                  />
                  <QuestionnairePreview draft={draft} media={media} />
                  {draftJSON.errors.length === 0 ? (
                    <div className="questionnaire-json-details">
                      <JsonDetails value={draftJSON.schema} label="查看当前 schema JSON" />
                    </div>
                  ) : null}
                </div>
              </div>
            )}
          </section>
        </Library>
      )}
    </div>
  );
}
