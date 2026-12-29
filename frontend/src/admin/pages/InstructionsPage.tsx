import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Copy,
  BookOpen,
  ImagePlus,
  ListChecks,
  Lock,
  Plus,
  Save,
  Trash2,
  Upload,
} from "lucide-react";
import type {
  ComprehensionQuestion,
  InstructionVersion,
  MapGroupVersion,
  MediaAsset,
} from "../../shared/types";
import { formatDateTime, naturalCompare } from "../../shared/format";
import { adminApi, errorMessage, imageUploadForm } from "../api";
import type {
  InstructionListResponse,
  MapGroupListResponse,
  MediaListResponse,
  MediaUploadResponse,
} from "../types";
import { MarkdownPreview } from "../MarkdownPreview";
import {
  CardHeader,
  EmptyState,
  ErrorNotice,
  Field,
  InlineNotice,
  LoadingBlock,
  Modal,
  PageHeader,
  SectionHeader,
  StatusChip,
  VersionStatusChip,
  useUi,
} from "../ui";
import { MAP_GROUP_MODE_LABELS } from "../labels";
import "../admin-materials.css";
import { ArchiveMaterial, Face, Library, MaterialCard, Thumbnail } from "../Library";

type Selection = string | "new" | null;
type Role = 1 | 2;

interface DraftQuizOption {
  value: string;
  label: string;
}

interface DraftQuizQuestion {
  id: string;
  prompt: string;
  imageAssetId: string;
  options: DraftQuizOption[];
  correctValue: string;
  hint: string;
  explanation: string;
}

interface DraftState {
  mapGroupVersionId: string;
  role: Role;
  markdown: string;
  minReadingSeconds: string;
  comprehensionQuestions: DraftQuizQuestion[];
}

const DEFAULT_MIN_SECONDS = "120";

function emptyDraft(mapGroupVersionId = ""): DraftState {
  return {
    mapGroupVersionId,
    role: 1,
    markdown: "",
    minReadingSeconds: DEFAULT_MIN_SECONDS,
    comprehensionQuestions: [],
  };
}

function draftQuizQuestion(questions: DraftQuizQuestion[]): DraftQuizQuestion {
  let index = questions.length + 1;
  const existing = new Set(questions.map((question) => question.id));
  while (existing.has(`quiz_${index}`)) index += 1;
  return {
    id: `quiz_${index}`,
    prompt: "",
    imageAssetId: "",
    options: [
      { value: "opt_1", label: "" },
      { value: "opt_2", label: "" },
    ],
    correctValue: "",
    hint: "",
    explanation: "",
  };
}

function draftFromVersion(version: InstructionVersion): DraftState {
  return {
    mapGroupVersionId: "",
    role: version.role,
    markdown: version.contentMarkdown,
    minReadingSeconds: String(version.minReadingSeconds),
    comprehensionQuestions: (version.comprehensionQuestions ?? []).map((question) => ({
      id: question.id,
      prompt: question.prompt,
      imageAssetId: question.imageAssetId ?? "",
      options: question.options.map((option) => ({ ...option })),
      correctValue: question.correctValue,
      hint: question.hint ?? "",
      explanation: question.explanation ?? "",
    })),
  };
}

function draftQuizFromPreset(question: ComprehensionQuestion): DraftQuizQuestion {
  return {
    id: question.id,
    prompt: question.prompt,
    imageAssetId: question.imageAssetId ?? "",
    options: question.options.map((option) => ({ ...option })),
    correctValue: question.correctValue,
    hint: question.hint ?? "",
    explanation: question.explanation ?? "",
  };
}

function buildComprehensionPayload(
  draft: DraftQuizQuestion[],
): { questions: ComprehensionQuestion[]; errors: string[] } {
  const errors: string[] = [];
  const questions: ComprehensionQuestion[] = [];
  const seenIds = new Set<string>();
  draft.forEach((question, index) => {
    const prefix = `理解测验第 ${index + 1} 题`;
    const id = question.id.trim();
    if (!id) errors.push(`${prefix}缺少 id`);
    if (seenIds.has(id)) errors.push(`${prefix}的 id 重复`);
    seenIds.add(id);
    const prompt = question.prompt.trim();
    if (!prompt) errors.push(`${prefix}的题干不能为空`);
    const options: { value: string; label: string }[] = [];
    const seenLabels = new Set<string>();
    question.options.forEach((option, optionIndex) => {
      const label = option.label.trim();
      if (!label) errors.push(`${prefix}第 ${optionIndex + 1} 个选项的文字不能为空`);
      if (label && seenLabels.has(label)) errors.push(`${prefix}的选项文字重复：${label}`);
      seenLabels.add(label);
      if (label) options.push({ value: option.value, label });
    });
    if (options.length < 2 || options.length > 6) {
      errors.push(`${prefix}需要 2 到 6 个选项`);
    }
    if (!options.some((option) => option.value === question.correctValue)) {
      errors.push(`${prefix}需要标记一个正确答案`);
    }
    const payload: ComprehensionQuestion = {
      id,
      prompt,
      options,
      correctValue: question.correctValue,
    };
    if (question.imageAssetId) payload.imageAssetId = question.imageAssetId;
    const hint = question.hint.trim();
    if (hint) payload.hint = hint;
    const explanation = question.explanation.trim();
    if (explanation) payload.explanation = explanation;
    questions.push(payload);
  });
  return { questions, errors };
}

function derivedName(prefix: string, role: Role): string {
  return `${prefix}-${role === 1 ? "A" : "B"}`;
}

function mergeMedia(current: MediaAsset[], added: MediaAsset[]): MediaAsset[] {
  const byId = new Map<string, MediaAsset>();
  for (const asset of [...added, ...current]) byId.set(asset.id, asset);
  return Array.from(byId.values()).sort((left, right) =>
    naturalCompare(left.filename, right.filename),
  );
}

export function InstructionsPage() {
  const [showEditor, setShowEditor] = useState(false);
  const { notify, confirm } = useUi();
  const [versions, setVersions] = useState<InstructionVersion[]>([]);
  const [mapGroups, setMapGroups] = useState<MapGroupVersion[]>([]);
  const [selection, setSelection] = useState<Selection>(null);
  const [draft, setDraft] = useState<DraftState>(() => emptyDraft());
  const [savedMarkdown, setSavedMarkdown] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [media, setMedia] = useState<MediaAsset[]>([]);
  const [assetQuery, setAssetQuery] = useState("");
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyGroupId, setCopyGroupId] = useState("");
  const [copyRole, setCopyRole] = useState<Role>(1);
  const [copying, setCopying] = useState(false);
  const [quizPresetBusy, setQuizPresetBusy] = useState(false);
  const quizSectionRef = useRef<HTMLElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const selected =
    selection !== "new" && selection !== null
      ? versions.find((version) => version.id === selection) ?? null
      : null;
  const isNew = selection === "new";
  const readOnly = selected !== null && selected.status !== "draft";

  const publishedGroups = mapGroups.filter((group) => group.status === "published");
  const selectedGroup =
    publishedGroups.find(
      (group) =>
        group.versionId === draft.mapGroupVersionId || group.id === draft.mapGroupVersionId,
    ) ?? null;
  const selectedGroupPrefix = selectedGroup?.name ?? null;
  const previewName =
    selectedGroupPrefix !== null ? derivedName(selectedGroupPrefix, draft.role) : null;

  const savedComprehension =
    selected !== null
      ? JSON.stringify(draftFromVersion(selected).comprehensionQuestions)
      : "[]";
  const dirty =
    isNew ||
    (selected !== null &&
      (draft.markdown !== savedMarkdown ||
        draft.minReadingSeconds !== String(selected.minReadingSeconds) ||
        JSON.stringify(draft.comprehensionQuestions) !== savedComprehension));

  const applyVersion = useCallback((version: InstructionVersion | null) => {
    if (version === null) {
      setSelection(null);
      setDraft(emptyDraft());
      setSavedMarkdown("");
      return;
    }
    setSelection(version.id);
    setDraft(draftFromVersion(version));
    setSavedMarkdown(version.contentMarkdown);
  }, []);

  const loadMedia = useCallback(async () => {
    try {
      const response = await adminApi.get<MediaListResponse>("/media?limit=100");
      const images = response.media.filter((asset) =>
        asset.contentType.startsWith("image/"),
      );
      images.sort((left, right) => naturalCompare(left.filename, right.filename));
      setMedia(images);
      setMediaError(null);
    } catch (err) {
      setMediaError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const [instructionResponse, mapGroupResponse] = await Promise.all([
          adminApi.get<InstructionListResponse>("/instructions"),
          adminApi.get<MapGroupListResponse>("/map-groups"),
        ]);
        if (cancelled) return;
        setVersions(instructionResponse.instructions);
        setMapGroups(mapGroupResponse.mapGroups);
        const preferred =
          instructionResponse.instructions.find((item) => item.status === "published") ??
          instructionResponse.instructions[0] ??
          null;
        applyVersion(preferred);
        if (preferred === null) {
          const firstGroup =
            mapGroupResponse.mapGroups.find((group) => group.status === "published") ?? null;
          setDraft(emptyDraft(firstGroup?.versionId ?? ""));
        }
        setError(null);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    void loadMedia();
    return () => {
      cancelled = true;
    };
  }, [applyVersion, loadMedia]);

  const loadVersions = useCallback(
    async (preferredId?: string) => {
      const response = await adminApi.get<InstructionListResponse>("/instructions");
      setVersions(response.instructions);
      const targetId = preferredId ?? (selection !== "new" ? selection : null);
      if (targetId) {
        const version = response.instructions.find((item) => item.id === targetId);
        applyVersion(version ?? null);
      } else if (selection === null) {
        const preferred =
          response.instructions.find((item) => item.status === "published") ??
          response.instructions[0] ??
          null;
        applyVersion(preferred);
      }
      return response.instructions;
    },
    [selection, applyVersion],
  );

  function startNew() {
    setShowEditor(true);
    const firstGroup = publishedGroups[0] ?? null;
    setSelection("new");
    setDraft(emptyDraft(firstGroup?.versionId ?? ""));
    setSavedMarkdown("");
    setError(null);
  }

  function openCopy() {
    if (selected === null) return;
    const matchingGroup =
      publishedGroups.find((group) => group.name === selected.mapGroupPrefix) ??
      publishedGroups[0] ??
      null;
    setCopyGroupId(matchingGroup?.versionId ?? "");
    setCopyRole(selected.role);
    setCopyOpen(true);
    setError(null);
  }

  async function handleCopy() {
    if (selected === null || !copyGroupId || copying) return;
    setCopying(true);
    setError(null);
    try {
      const response = await adminApi.post<{ instruction: InstructionVersion }>(
        `/instructions/${selected.id}/copy`,
        { mapGroupVersionId: copyGroupId, role: copyRole },
      );
      await loadVersions(response.instruction.id);
      setCopyOpen(false);
      notify(
        `已复制为 ${response.instruction.name} 第 ${response.instruction.version} 版草稿`,
      );
    } catch (err) {
      setError(errorMessage(err));
      notify(errorMessage(err), "error");
    } finally {
      setCopying(false);
    }
  }

  function insertAssets(assets: MediaAsset[], notice: string) {
    const snippet = assets
      .map((asset) => `![${asset.filename}](asset://${asset.id})`)
      .join("\n\n");
    const textarea = textareaRef.current;
    if (!textarea) {
      setDraft((current) => ({ ...current, markdown: `${current.markdown}\n${snippet}` }));
      notify(notice);
      return;
    }
    const start = textarea.selectionStart ?? draft.markdown.length;
    const end = textarea.selectionEnd ?? start;
    const nextMarkdown =
      draft.markdown.slice(0, start) + snippet + draft.markdown.slice(end);
    setDraft((current) => ({ ...current, markdown: nextMarkdown }));
    const cursor = start + snippet.length;
    window.requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(cursor, cursor);
    });
    notify(notice);
  }

  function insertAsset(asset: MediaAsset) {
    insertAssets([asset], `已插入 ${asset.filename} 的图片引用`);
  }

  async function copyAssetHash(asset: MediaAsset) {
    try {
      await navigator.clipboard.writeText(asset.sha256);
      notify("SHA-256 已复制");
    } catch {
      notify("无法访问剪贴板，请手动复制", "error");
    }
  }

  async function uploadImages(files: FileList | File[]) {
    const selectedFiles = Array.from(files).sort((left, right) =>
      naturalCompare(left.name, right.name),
    );
    if (selectedFiles.length === 0) return;
    setUploading(true);
    setMediaError(null);
    const uploaded: MediaAsset[] = [];
    const failures: string[] = [];
    try {
      for (const file of selectedFiles) {
        try {
          const response = await adminApi.upload<MediaUploadResponse>(
            "/media",
            imageUploadForm(file, "instruction-image"),
          );
          uploaded.push(response.asset);
        } catch (err) {
          failures.push(`${file.name}：${errorMessage(err)}`);
        }
      }
      if (uploaded.length > 0) {
        setMedia((current) => mergeMedia(current, uploaded));
        insertAssets(uploaded, `已按文件名顺序插入 ${uploaded.length} 张图片引用`);
      }
      if (failures.length > 0) {
        setMediaError(`上传失败：${failures.join("；")}`);
      }
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function uploadQuizImage(file: File, questionIndex: number) {
    setUploading(true);
    setMediaError(null);
    try {
      const response = await adminApi.upload<MediaUploadResponse>(
        "/media",
        imageUploadForm(file, "instruction-image"),
      );
      setMedia((current) => mergeMedia(current, [response.asset]));
      patchQuizQuestion(questionIndex, { imageAssetId: response.asset.id });
      notify(`已为理解测验第 ${questionIndex + 1} 题设置配图`);
    } catch (err) {
      setMediaError(errorMessage(err));
    } finally {
      setUploading(false);
    }
  }

  function patchQuizQuestion(
    index: number,
    patch: Partial<DraftQuizQuestion>,
  ) {
    setDraft((current) => ({
      ...current,
      comprehensionQuestions: current.comprehensionQuestions.map((question, position) =>
        position === index ? { ...question, ...patch } : question,
      ),
    }));
  }

  function patchQuizOption(index: number, optionIndex: number, label: string) {
    setDraft((current) => ({
      ...current,
      comprehensionQuestions: current.comprehensionQuestions.map((question, position) =>
        position === index
          ? {
              ...question,
              options: question.options.map((option, optionPosition) =>
                optionPosition === optionIndex ? { ...option, label } : option,
              ),
            }
          : question,
      ),
    }));
  }

  function addQuizOption(index: number) {
    setDraft((current) => ({
      ...current,
      comprehensionQuestions: current.comprehensionQuestions.map((question, position) => {
        if (position !== index || question.options.length >= 6) return question;
        let optionIndex = question.options.length + 1;
        const existing = new Set(question.options.map((option) => option.value));
        while (existing.has(`opt_${optionIndex}`)) optionIndex += 1;
        return {
          ...question,
          options: [
            ...question.options,
            { value: `opt_${optionIndex}`, label: "" },
          ],
        };
      }),
    }));
  }

  function removeQuizOption(index: number, optionIndex: number) {
    setDraft((current) => ({
      ...current,
      comprehensionQuestions: current.comprehensionQuestions.map((question, position) => {
        if (position !== index || question.options.length <= 2) return question;
        const removed = question.options[optionIndex];
        const options = question.options.filter((_option, position2) => position2 !== optionIndex);
        return {
          ...question,
          options,
          correctValue:
            question.correctValue === removed.value ? "" : question.correctValue,
        };
      }),
    }));
  }

  async function insertBuiltinQuiz() {
    if (quizPresetBusy) return;
    const role = isNew ? draft.role : selected?.role ?? draft.role;
    if (draft.comprehensionQuestions.length > 0) {
      const ok = await confirm({
        title: "替换理解测验",
        message: "将用内置的 9 道题替换当前理解测验。",
        confirmLabel: "替换",
      });
      if (!ok) return;
    }
    setQuizPresetBusy(true);
    setError(null);
    try {
      const response = await adminApi.post<{
        preset: { label: string };
        questions: ComprehensionQuestion[];
      }>("/comprehension-presets/horizontal_a/materialize", { role });
      setDraft((current) => ({
        ...current,
        comprehensionQuestions: response.questions.map(draftQuizFromPreset),
      }));
      await loadMedia();
      window.requestAnimationFrame(() => {
        quizSectionRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
      });
      notify(`已填入${response.preset.label}，共 ${response.questions.length} 道题`);
    } catch (err) {
      setError(errorMessage(err));
      notify(errorMessage(err), "error");
    } finally {
      setQuizPresetBusy(false);
    }
  }

  function addQuizQuestion() {
    setDraft((current) => ({
      ...current,
      comprehensionQuestions: [
        ...current.comprehensionQuestions,
        draftQuizQuestion(current.comprehensionQuestions),
      ],
    }));
  }

  function removeQuizQuestion(index: number) {
    setDraft((current) => ({
      ...current,
      comprehensionQuestions: current.comprehensionQuestions.filter(
        (_question, position) => position !== index,
      ),
    }));
  }

  function moveQuizQuestion(index: number, direction: -1 | 1) {
    setDraft((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.comprehensionQuestions.length) return current;
      const next = [...current.comprehensionQuestions];
      [next[index], next[target]] = [next[target], next[index]];
      return { ...current, comprehensionQuestions: next };
    });
  }

  function validateDraft(): string | null {
    if (isNew) {
      if (!draft.mapGroupVersionId) return "请选择已发布的地图组";
      if (!selectedGroup) return "所选地图组不是已发布状态，请重新选择";
    }
    if (!draft.markdown.trim()) return "指导语正文不能为空";
    const seconds = Number(draft.minReadingSeconds);
    if (!Number.isInteger(seconds) || seconds < 0) {
      return "最短阅读时间必须是非负整数";
    }
    const quiz = buildComprehensionPayload(draft.comprehensionQuestions);
    if (quiz.errors.length > 0) return quiz.errors[0];
    return null;
  }

  async function persistDraft(showNotice: boolean): Promise<string | null> {
    const validation = validateDraft();
    if (validation) {
      notify(validation, "error");
      return null;
    }
    const minReadingSeconds = Number(draft.minReadingSeconds);
    const comprehensionQuestions = buildComprehensionPayload(
      draft.comprehensionQuestions,
    ).questions;
    try {
      if (isNew) {
        const response = await adminApi.post<{ instruction: InstructionVersion }>(
          "/instructions",
          {
            mapGroupVersionId: selectedGroup?.versionId ?? draft.mapGroupVersionId,
            role: draft.role,
            markdown: draft.markdown,
            minReadingSeconds,
            comprehensionQuestions,
          },
        );
        await loadVersions(response.instruction.id);
        if (showNotice) {
          notify(`已创建 ${response.instruction.name} 第 ${response.instruction.version} 版草稿`);
        }
        return response.instruction.id;
      }
      if (selected) {
        if (!dirty) return selected.id;
        await adminApi.patch<{ instruction: InstructionVersion }>(
          `/instructions/${selected.id}`,
          {
            markdown: draft.markdown,
            minReadingSeconds,
            comprehensionQuestions,
          },
        );
        await loadVersions(selected.id);
        if (showNotice) notify("草稿已保存");
        return selected.id;
      }
    } catch (err) {
      setError(errorMessage(err));
      notify(errorMessage(err), "error");
      return null;
    }
    notify("请先新建草稿", "error");
    return null;
  }

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      await persistDraft(true);
    } finally {
      setSaving(false);
    }
  }

  async function handlePublish() {
    const validation = validateDraft();
    if (validation) {
      notify(validation, "error");
      return;
    }
    const ok = await confirm({
      title: "发布指导语",
      message:
        "发布后同名已发布的指导语会归档，新进入房间的参与者将看到该版本。发布后本版本不可修改。",
      confirmLabel: "发布",
    });
    if (!ok) return;
    setPublishing(true);
    setError(null);
    try {
      const id = await persistDraft(false);
      if (!id) return;
      await adminApi.post(`/instructions/${id}/publish`);
      await loadVersions(id);
      notify("指导语已发布");
    } catch (err) {
      setError(errorMessage(err));
      notify(errorMessage(err), "error");
    } finally {
      setPublishing(false);
    }
  }

  const versionGroups = useMemo(() => {
    const ordered = [...versions].sort((left, right) => {
      const prefixOrder = naturalCompare(
        left.mapGroupPrefix,
        right.mapGroupPrefix,
      );
      if (prefixOrder !== 0) return prefixOrder;
      if (right.version !== left.version) return right.version - left.version;
      return left.role - right.role;
    });
    const groups = new Map<string, InstructionVersion[]>();
    for (const version of ordered) {
      const items = groups.get(version.mapGroupPrefix) ?? [];
      items.push(version);
      groups.set(version.mapGroupPrefix, items);
    }
    return Array.from(groups.entries()).map(([prefix, items]) => ({
      prefix,
      items,
    }));
  }, [versions]);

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
    setError(null);
    try {
      await adminApi.delete(`/instructions/${selected.id}`);
      const response = await adminApi.get<InstructionListResponse>("/instructions");
      setVersions(response.instructions);
      const preferred =
        response.instructions.find(
          (version) =>
            version.status === "published" &&
            version.mapGroupPrefix === selected.mapGroupPrefix,
        ) ??
        response.instructions.find((version) => version.status === "published") ??
        response.instructions[0] ??
        null;
      applyVersion(preferred);
      if (preferred === null) {
        setDraft(emptyDraft(publishedGroups[0]?.versionId ?? ""));
      }
      notify("草稿已删除");
    } catch (err) {
      setError(errorMessage(err));
      notify(errorMessage(err), "error");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="admin-material-page">
      <PageHeader
        title="指导语"
        meta={dirty ? <StatusChip tone="warning">未保存</StatusChip> : undefined}
        actions={
          <button
            type="button"
            className="admin-btn admin-btn-primary"
            onClick={startNew}
            data-testid="instruction-create"
          >
            <Plus size={16} />
            新建草稿
          </button>
        }
      />

      {error ? <ErrorNotice message={error} onRetry={() => void loadVersions()} /> : null}

      {loading ? (
        <LoadingBlock rows={6} label="正在加载指导语版本" />
      ) : versions.length === 0 && selection !== "new" ? (
        <EmptyState
          icon={BookOpen}
          title="尚未创建指导语"
          description="选择已发布地图组，为角色 A 与角色 B 分别创建指导语并发布后，才能创建 Room。"
          action={
            <button type="button" className="admin-btn admin-btn-secondary" onClick={startNew}>
              新建草稿
            </button>
          }
        />
      ) : (
        <Library batch={{kind:"instructions", items:versions.map(version => ({...version, name: version.mapGroupPrefix + (version.role === 1 ? " · ○ 玩家 1" : " · ◇ 玩家 2")})), refresh:loadVersions}}
          title="指导语" error={error} open={showEditor} close={() => setShowEditor(false)} resume={isNew ? () => setShowEditor(true) : undefined}>
          <aside className="admin-card admin-sticky-side admin-version-side">
            <h2 className="admin-sr-only">版本列表</h2>
            {versionGroups.map((group) => (
              <div key={group.prefix} className="admin-profile-group">
                <div className="admin-profile-group-head" title={group.prefix}>
                  <span>{group.prefix}</span>
                </div>
                <div className="admin-version-list">
                  {group.items.map((version) => (
                    <MaterialCard
                      key={version.id}
                      id={version.id}
                      status={version.status}
                      active={selection === version.id}
                      testId={`instruction-version-${version.id}`}
                      onOpen={() => { if (selection !== version.id) applyVersion(version); setShowEditor(true); }}
                    >
                      <Face name={version.mapGroupPrefix + (version.role === 1 ? " · ○ 玩家 1" : " · ◇ 玩家 2")} status={version.status} version={version.version} kind="guide">
                        {mapGroups.filter(g => g.name === version.mapGroupPrefix && g.status === "published").slice(0, 1).map(g => <Thumbnail group={g} key={g.id} />)[0]}
                      </Face>
                      <div className="admin-version-item-head">
                        <span>
                          第 {version.version} 版 · 玩家 {version.role === 1 ? "A" : "B"}
                        </span>
                        <VersionStatusChip status={version.status} />
                      </div>
                      <div className="admin-version-item-meta">
                        最短阅读 {version.minReadingSeconds} 秒
                      </div>
                      {version.publishedAt ? (
                        <div className="admin-version-item-meta">
                          发布 {formatDateTime(version.publishedAt)}
                        </div>
                      ) : null}
                    </MaterialCard>
                  ))}
                </div>
              </div>
            ))}
            {versions.length === 0 ? <p className="admin-hint">暂无历史版本。</p> : null}
            {isNew ? (
              <div className="admin-version-item active admin-version-item--static admin-version-item--new">
                <div className="admin-version-item-head">
                  <span>新草稿</span>
                  <StatusChip>未保存</StatusChip>
                </div>
                <div className="admin-version-item-meta">
                  {previewName ?? "选择地图组后生成名称"}
                </div>
              </div>
            ) : null}
          </aside>

          <section className="admin-card">
            <CardHeader
              title={
                isNew
                  ? "新建指导语"
                  : selected
                    ? `${selected.name} · 第 ${selected.version} 版`
                    : "指导语"
              }
              meta={
                selected ? (
                  <>
                    <VersionStatusChip status={selected.status} />
                    <span>玩家 {selected.role === 1 ? "A" : "B"}</span>
                    {selected.publishedAt ? (
                      <span>发布于 {formatDateTime(selected.publishedAt)}</span>
                    ) : null}
                  </>
                ) : undefined
              }
              actions={
                <>
                  <ArchiveMaterial kind="instructions" item={selected} refresh={loadVersions} close={setShowEditor} />
                  {readOnly ? null : (
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary admin-btn-sm"
                      onClick={() => void insertBuiltinQuiz()}
                      disabled={quizPresetBusy}
                      data-testid="instruction-quiz-preset-top"
                    >
                      <ListChecks size={15} />
                      {quizPresetBusy ? "填入中" : "填入内置测验"}
                    </button>
                  )}
                  {selected !== null ? (
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary admin-btn-sm"
                      onClick={openCopy}
                      data-testid="instruction-copy"
                    >
                      <Copy size={15} />
                      复制为新草稿
                    </button>
                  ) : null}
                  {readOnly ? null : (
                    <>
                      {selected !== null ? (
                        <button
                          type="button"
                          className="admin-btn admin-btn-sm admin-material-danger"
                          onClick={handleDelete}
                          disabled={deleting || saving || publishing}
                          aria-haspopup="dialog"
                          data-testid="instruction-delete"
                        >
                          <Trash2 size={15} />
                          {deleting ? "删除中" : "删除草稿"}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="admin-btn admin-btn-secondary"
                        onClick={() => void handleSave()}
                        disabled={saving || publishing || (!dirty && !isNew)}
                        data-testid="instruction-save"
                      >
                        <Save size={15} />
                        {saving ? "保存中" : "保存草稿"}
                      </button>
                      <button
                        type="button"
                        className="admin-btn admin-btn-primary"
                        onClick={() => void handlePublish()}
                        disabled={saving || publishing}
                        data-testid="instruction-publish"
                      >
                        <CheckCircle2 size={15} />
                        {publishing ? "发布中" : "发布"}
                      </button>
                    </>
                  )}
                </>
              }
            />

            {copyOpen && selected !== null ? (
              <Modal
                title="复制为新草稿"
                onClose={() => {
                  if (!copying) setCopyOpen(false);
                }}
                footer={
                  <>
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary"
                      onClick={() => setCopyOpen(false)}
                      disabled={copying}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="admin-btn admin-btn-primary"
                      onClick={() => void handleCopy()}
                      disabled={copying || !copyGroupId}
                      data-testid="instruction-copy-confirm"
                    >
                      {copying ? "复制中" : "复制"}
                    </button>
                  </>
                }
              >
                <div data-testid="instruction-copy-panel">
                  <p className="admin-hint admin-material-copy-note">
                    正文、最短阅读时间和理解测验会一起复制。
                  </p>
                  <div className="admin-form-row">
                    <Field label="目标地图组" htmlFor="instruction-copy-group">
                      <select
                        id="instruction-copy-group"
                        className="admin-select"
                        value={copyGroupId}
                        onChange={(event) => setCopyGroupId(event.target.value)}
                      >
                        {publishedGroups.map((group) => (
                          <option key={group.versionId} value={group.versionId}>
                            {group.name} · 第 {group.version} 版
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="目标角色" htmlFor="instruction-copy-role">
                      <select
                        id="instruction-copy-role"
                        className="admin-select"
                        value={copyRole}
                        onChange={(event) =>
                          setCopyRole(Number(event.target.value) === 2 ? 2 : 1)
                        }
                      >
                        <option value={1}>玩家 A（角色 1）</option>
                        <option value={2}>玩家 B（角色 2）</option>
                      </select>
                    </Field>
                  </div>
                  {copyRole !== selected.role ? (
                    <InlineNotice tone="warning">
                      目标角色与来源不同，请核对与角色有关的题目答案。
                    </InlineNotice>
                  ) : null}
                </div>
              </Modal>
            ) : null}

            {readOnly ? (
              <>
                <div className="admin-readonly-banner">
                  <Lock size={14} />
                  已发布版本只读。新建草稿并发布新版本后可继续修改。
                </div>
                <section className="admin-form-section">
                  <SectionHeader index="01" title="基本信息" />
                  <div className="admin-form-grid">
                    <Field className="admin-col-6" label="名称">
                      <div className="admin-readonly-value">{selected.name}</div>
                    </Field>
                    <Field className="admin-col-6" label="地图组">
                      <div className="admin-readonly-value">{selected.mapGroupPrefix}</div>
                    </Field>
                    <Field className="admin-col-3" label="角色">
                      <div className="admin-readonly-value">
                        玩家 {selected.role === 1 ? "A" : "B"}
                      </div>
                    </Field>
                    <Field className="admin-col-3" label="最短阅读时间（秒）">
                      <div className="admin-readonly-value">
                        {selected.minReadingSeconds} 秒
                      </div>
                    </Field>
                  </div>
                </section>
                <section className="admin-form-section">
                  <SectionHeader index="02" title="正文" />
                  {draft.markdown.trim() ? (
                    <div className="admin-material-preview admin-material-preview--readonly">
                      <MarkdownPreview markdown={draft.markdown} />
                    </div>
                  ) : (
                    <p className="admin-material-preview-empty">暂无正文</p>
                  )}
                </section>
                <section className="admin-form-section">
                  <SectionHeader
                    index="03"
                    title="理解测验"
                    meta={
                      <span>
                        {selected.comprehensionQuestions.length === 0
                          ? "未设置"
                          : `${selected.comprehensionQuestions.length} 道题`}
                      </span>
                    }
                  />
                  {selected.comprehensionQuestions.length === 0 ? (
                    <div className="admin-material-empty">
                      <p>未设置理解测验</p>
                      <span>参与者阅读完成后直接进入对局。</span>
                    </div>
                  ) : (
                    selected.comprehensionQuestions.map((question, index) => (
                      <div key={question.id} className="admin-material-quiz-readonly">
                        <p className="admin-material-quiz-prompt">
                          第 {index + 1} 题：{question.prompt}
                        </p>
                        {question.imageAssetId ? (
                          <img
                            src={`/media/${question.imageAssetId}`}
                            alt={`第 ${index + 1} 题配图`}
                          />
                        ) : null}
                        <ul className="admin-material-option-list">
                          {question.options.map((option) => (
                            <li key={option.value}>
                              <span>{option.label}</span>
                              {option.value === question.correctValue ? (
                                <StatusChip tone="success">正确答案</StatusChip>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                        {question.hint ? (
                          <p className="admin-material-quiz-note">
                            答错提示：{question.hint}
                          </p>
                        ) : null}
                        {question.explanation ? (
                          <p className="admin-material-quiz-note">
                            答对解释：{question.explanation}
                          </p>
                        ) : null}
                      </div>
                    ))
                  )}
                </section>
              </>
            ) : (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleSave();
                }}
              >
                <section className="admin-form-section">
                  <SectionHeader index="01" title="基本信息" />
                  <div className="admin-form-grid">
                    {isNew ? (
                      <>
                        <div
                          className="admin-col-6 admin-material-field-wrap"
                          data-testid="instruction-derived-name"
                        >
                          <Field label="名称">
                            <div
                              className={`admin-readonly-value${
                                previewName ? "" : " admin-material-placeholder"
                              }`}
                            >
                              {previewName ?? "选择地图组后生成"}
                            </div>
                          </Field>
                        </div>
                        <Field
                          className="admin-col-6"
                          label="地图组"
                          htmlFor="instruction-map-group"
                          error={
                            publishedGroups.length === 0
                              ? "还没有已发布的地图组，请先在地图组页发布版本。"
                              : null
                          }
                        >
                          <select
                            id="instruction-map-group"
                            className="admin-select"
                            value={draft.mapGroupVersionId}
                            onChange={(event) =>
                              setDraft({ ...draft, mapGroupVersionId: event.target.value })
                            }
                            data-testid="instruction-map-group"
                          >
                            {publishedGroups.length === 0 ? (
                              <option value="">请先发布地图组</option>
                            ) : null}
                            {publishedGroups.map((group) => (
                              <option key={group.versionId} value={group.versionId}>
                                {group.name} · 第 {group.version} 版 · {group.rows}×{group.cols}
                                （{MAP_GROUP_MODE_LABELS[group.mode]}）
                              </option>
                            ))}
                          </select>
                        </Field>
                        <Field
                          className="admin-col-3"
                          label="角色"
                          htmlFor="instruction-role"
                        >
                          <select
                            id="instruction-role"
                            className="admin-select"
                            value={draft.role}
                            onChange={(event) =>
                              setDraft({
                                ...draft,
                                role: Number(event.target.value) === 2 ? 2 : 1,
                              })
                            }
                            data-testid="instruction-role"
                          >
                            <option value={1}>玩家 A（角色 1）</option>
                            <option value={2}>玩家 B（角色 2）</option>
                          </select>
                        </Field>
                        <Field
                          className="admin-col-3"
                          label="最短阅读时间（秒）"
                          htmlFor="instruction-min-seconds"
                        >
                          <input
                            id="instruction-min-seconds"
                            className="admin-input"
                            type="number"
                            min="0"
                            step="1"
                            value={draft.minReadingSeconds}
                            onChange={(event) =>
                              setDraft({ ...draft, minReadingSeconds: event.target.value })
                            }
                            data-testid="instruction-min-seconds"
                          />
                        </Field>
                      </>
                    ) : (
                      <>
                        <Field className="admin-col-6" label="名称">
                          <div className="admin-readonly-value">{selected?.name}</div>
                        </Field>
                        <Field className="admin-col-6" label="地图组">
                          <div className="admin-readonly-value">
                            {selected?.mapGroupPrefix}
                          </div>
                        </Field>
                        <Field className="admin-col-3" label="角色">
                          <div className="admin-readonly-value">
                            玩家 {selected?.role === 2 ? "B" : "A"}
                          </div>
                        </Field>
                        <Field
                          className="admin-col-3"
                          label="最短阅读时间（秒）"
                          htmlFor="instruction-min-seconds"
                        >
                          <input
                            id="instruction-min-seconds"
                            className="admin-input"
                            type="number"
                            min="0"
                            step="1"
                            value={draft.minReadingSeconds}
                            onChange={(event) =>
                              setDraft({ ...draft, minReadingSeconds: event.target.value })
                            }
                            data-testid="instruction-min-seconds"
                          />
                        </Field>
                      </>
                    )}
                  </div>
                </section>

                <section className="admin-form-section">
                  <SectionHeader index="02" title="正文" />
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    multiple
                    hidden
                    data-testid="instruction-upload-input"
                    onChange={(event) => {
                      const files = event.target.files;
                      if (files && files.length > 0) void uploadImages(files);
                    }}
                  />
                  <div className="admin-split-editor">
                    <div>
                      <div className="admin-editor-toolbar admin-material-pane-head">
                        <span className="admin-material-pane-label">Markdown</span>
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary admin-btn-sm"
                          onClick={() => fileInputRef.current?.click()}
                          disabled={uploading}
                          data-testid="instruction-upload"
                        >
                          <Upload size={14} />
                          {uploading ? "上传中" : "上传并插入"}
                        </button>
                      </div>
                      <textarea
                        ref={textareaRef}
                        className="admin-textarea admin-material-textarea"
                        value={draft.markdown}
                        onChange={(event) =>
                          setDraft({ ...draft, markdown: event.target.value })
                        }
                        aria-label="指导语 Markdown 正文"
                        data-testid="instruction-markdown"
                      />
                    </div>
                    <div>
                      <div className="admin-editor-toolbar admin-material-pane-head">
                        <span className="admin-material-pane-label">预览</span>
                      </div>
                      {draft.markdown.trim() ? (
                        <div className="admin-material-preview">
                          <MarkdownPreview markdown={draft.markdown} />
                        </div>
                      ) : (
                        <p className="admin-material-preview-empty">暂无正文</p>
                      )}
                    </div>
                  </div>
                </section>

                <section
                  className="admin-form-section"
                  data-testid="instruction-quiz-editor"
                  ref={quizSectionRef}
                >
                  <SectionHeader
                    index="03"
                    title="理解测验"
                    meta={<span>全部答对才能进入对局；无题目则不测验</span>}
                    actions={
                      <>
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary admin-btn-sm"
                          onClick={() => void insertBuiltinQuiz()}
                          disabled={quizPresetBusy}
                          data-testid="instruction-quiz-preset"
                        >
                          <ListChecks size={14} />
                          {quizPresetBusy ? "填入中" : "填入内置题目"}
                        </button>
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary admin-btn-sm"
                          onClick={addQuizQuestion}
                          data-testid="instruction-quiz-add"
                        >
                          <Plus size={14} />
                          添加题目
                        </button>
                      </>
                    }
                  />
                  {draft.comprehensionQuestions.length === 0 ? (
                    <div className="admin-material-empty">
                      <p>未设置理解测验</p>
                      <span>参与者阅读完成后直接进入对局。</span>
                    </div>
                  ) : null}
                  {draft.comprehensionQuestions.map((question, index) => (
                    <div
                      key={question.id}
                      className="admin-quiz-editor-card admin-material-quiz-card"
                    >
                      <div className="admin-material-quiz-head">
                        <strong>第 {index + 1} 题</strong>
                        <div className="admin-inline-actions">
                          <button
                            type="button"
                            className="admin-btn admin-btn-secondary admin-btn-sm"
                            onClick={() => moveQuizQuestion(index, -1)}
                            disabled={index === 0}
                            aria-label={`上移第 ${index + 1} 题`}
                          >
                            <ArrowUp size={14} />
                          </button>
                          <button
                            type="button"
                            className="admin-btn admin-btn-secondary admin-btn-sm"
                            onClick={() => moveQuizQuestion(index, 1)}
                            disabled={index === draft.comprehensionQuestions.length - 1}
                            aria-label={`下移第 ${index + 1} 题`}
                          >
                            <ArrowDown size={14} />
                          </button>
                          <button
                            type="button"
                            className="admin-btn admin-btn-secondary admin-btn-sm"
                            onClick={() => removeQuizQuestion(index)}
                            aria-label={`删除第 ${index + 1} 题`}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                      <Field label="题干" htmlFor={`quiz-prompt-${index}`}>
                        <textarea
                          id={`quiz-prompt-${index}`}
                          className="admin-textarea admin-material-quiz-prompt-input"
                          value={question.prompt}
                          onChange={(event) =>
                            patchQuizQuestion(index, { prompt: event.target.value })
                          }
                        />
                      </Field>
                      <div className="admin-form-row">
                        <Field label="配图" htmlFor={`quiz-image-${index}`}>
                          <select
                            id={`quiz-image-${index}`}
                            className="admin-select"
                            value={question.imageAssetId}
                            onChange={(event) =>
                              patchQuizQuestion(index, {
                                imageAssetId: event.target.value,
                              })
                            }
                          >
                            <option value="">不使用配图</option>
                            {media.map((asset) => (
                              <option key={asset.id} value={asset.id}>
                                {asset.filename}
                              </option>
                            ))}
                          </select>
                        </Field>
                        <Field label="上传配图" htmlFor={`quiz-upload-${index}`}>
                          <input
                            id={`quiz-upload-${index}`}
                            className="admin-material-file-input"
                            type="file"
                            accept="image/png,image/jpeg"
                            disabled={uploading}
                            onChange={(event) => {
                              const file = event.target.files?.[0];
                              if (file) void uploadQuizImage(file, index);
                              event.target.value = "";
                            }}
                          />
                        </Field>
                      </div>
                      <div className="admin-quiz-options">
                        <span className="admin-label">选项与正确答案</span>
                        {question.options.map((option, optionIndex) => (
                          <div key={option.value} className="admin-quiz-option-row">
                            <input
                              type="radio"
                              name={`quiz-correct-${index}`}
                              checked={question.correctValue === option.value}
                              onChange={() =>
                                patchQuizQuestion(index, { correctValue: option.value })
                              }
                              aria-label={`第 ${optionIndex + 1} 个选项为正确答案`}
                            />
                            <input
                              className="admin-input"
                              value={option.label}
                              onChange={(event) =>
                                patchQuizOption(index, optionIndex, event.target.value)
                              }
                              placeholder={`选项 ${optionIndex + 1}`}
                              aria-label={`第 ${index + 1} 题第 ${optionIndex + 1} 个选项`}
                            />
                            <button
                              type="button"
                              className="admin-btn admin-btn-secondary admin-btn-sm"
                              onClick={() => removeQuizOption(index, optionIndex)}
                              disabled={question.options.length <= 2}
                              aria-label={`删除第 ${optionIndex + 1} 个选项`}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        ))}
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary admin-btn-sm"
                          onClick={() => addQuizOption(index)}
                          disabled={question.options.length >= 6}
                        >
                          <Plus size={14} />
                          添加选项
                        </button>
                      </div>
                      <div className="admin-form-row">
                        <Field label="答错提示（可选）" htmlFor={`quiz-hint-${index}`}>
                          <textarea
                            id={`quiz-hint-${index}`}
                            className="admin-textarea admin-material-quiz-note-input"
                            value={question.hint}
                            onChange={(event) =>
                              patchQuizQuestion(index, { hint: event.target.value })
                            }
                          />
                        </Field>
                        <Field
                          label="答对解释（可选）"
                          htmlFor={`quiz-explanation-${index}`}
                        >
                          <textarea
                            id={`quiz-explanation-${index}`}
                            className="admin-textarea admin-material-quiz-note-input"
                            value={question.explanation}
                            onChange={(event) =>
                              patchQuizQuestion(index, {
                                explanation: event.target.value,
                              })
                            }
                          />
                        </Field>
                      </div>
                    </div>
                  ))}
                </section>
              </form>
            )}

            {!readOnly ? (
              <section className="asset-library">
                {mediaError ? <InlineNotice tone="error">{mediaError}</InlineNotice> : null}
                  <button
                    type="button"
                    className="admin-btn admin-btn-secondary admin-btn-sm asset-upload"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploading}
                  >
                    <ImagePlus size={16} />
                    <span>{uploading ? "上传中" : "批量上传"}</span>
                  </button>
                <details>
                  <summary>
                    图片资产 <span>{media.length} 张</span>
                    {media.slice(0, 3).map(asset => <img key={asset.id} src={asset.url} alt=""
                      onError={event => { event.currentTarget.hidden = true; }} />)}
                  </summary>
                  <div className="asset-tools">
                    <input className="admin-input" type="search" aria-label="搜索图片文件名"
                      placeholder="搜索图片文件名" value={assetQuery} onChange={e => setAssetQuery(e.target.value)} />
                    <span>PNG、JPEG、WebP、GIF</span>
                  </div>
                <div className="admin-media-strip">
                  {media.filter(asset => asset.filename.toLowerCase().includes(assetQuery.trim().toLowerCase())).map((asset) => (
                    <div key={asset.id} className="admin-media-card">
                      <img
                        loading="lazy"
                        src={asset.url}
                        alt={asset.filename}
                        width={asset.width}
                        height={asset.height}
                      />
                      <div className="admin-media-card-info">
                        <div className="admin-material-asset-line">
                          <div className="admin-media-card-name" title={asset.filename}>
                            {asset.filename}
                          </div>
                          <div className="admin-material-assets-meta">
                            {asset.width}×{asset.height}
                          </div>
                          <button
                            type="button"
                            className="admin-media-hash-btn"
                            title={asset.sha256}
                            aria-label={`复制 ${asset.filename} 的 SHA-256`}
                            onClick={() => void copyAssetHash(asset)}
                          >
                            <Copy size={13} />
                          </button>
                        </div>
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary admin-btn-sm"
                          onClick={() => insertAsset(asset)}
                          data-testid={`instruction-asset-${asset.id}`}
                        >
                          插入引用
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                </details>
              </section>
            ) : null}
          </section>
        </Library>
      )}
    </div>
  );
}
