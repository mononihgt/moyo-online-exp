import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Copy,
  Lock,
  Plus,
  Save,
  Scale,
  Trash2,
} from "lucide-react";
import type {
  LogisticsMode,
  SelectionMode,
  WeightMode,
} from "../../shared/types";
import { formatDateTime } from "../../shared/format";
import { adminApi, errorMessage } from "../api";
import type {
  GameRuleProfile,
  GameRuleProfileListResponse,
  GameRuleProfileResponse,
  GameRuleProfileVersion,
} from "../types";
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
import {
  LOGISTICS_MODE_LABELS,
  SELECTION_MODE_LABELS,
  WEIGHT_MODE_LABELS,
  selectionLimitLabel,
  selectionUnitLabel,
} from "../labels";
import "../admin-materials.css";
import { ArchiveMaterial, Face, Library } from "../Library";

type Selection = string | "new" | null;

interface RuleDraft {
  name: string;
  selectionMode: SelectionMode;
  weightMode: WeightMode;
  logisticsMode: LogisticsMode;
  logisticsConstant: string;
  discreteLimitText: string;
  discreteUnlimited: boolean;
  continuousLimitText: string;
  continuousUnlimited: boolean;
}

function emptyDraft(): RuleDraft {
  return {
    name: "",
    selectionMode: "discrete",
    weightMode: "player",
    logisticsMode: "off",
    logisticsConstant: "6",
    discreteLimitText: "",
    discreteUnlimited: true,
    continuousLimitText: "",
    continuousUnlimited: false,
  };
}

function draftFromVersion(version: GameRuleProfileVersion): RuleDraft {
  const limitText =
    version.selectionLimit === null ? "" : String(version.selectionLimit);
  const unlimited = version.selectionLimit === null;
  return {
    name: version.name,
    selectionMode: version.selectionMode,
    weightMode:
      version.selectionMode === "continuous"
        ? version.weightMode ?? "player"
        : "player",
    logisticsMode: version.logisticsMode,
    logisticsConstant: String(version.logisticsConstant),
    discreteLimitText: limitText,
    discreteUnlimited: unlimited,
    continuousLimitText: limitText,
    continuousUnlimited: unlimited,
  };
}

function parseLimit(
  text: string,
  unlimited: boolean,
): { value: number | null; error: string | null } {
  if (unlimited) return { value: null, error: null };
  const trimmed = text.trim();
  if (trimmed === "") {
    return { value: null, error: "请填写正整数上限，或选择不限" };
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return { value: null, error: "每回合选择上限必须是正整数，或选择不限" };
  }
  return { value: parsed, error: null };
}

function buildPayload(draft: RuleDraft): {
  payload: {
    name: string;
    selectionMode: SelectionMode;
    selectionLimit: number | null;
    weightMode: WeightMode | null;
    logisticsMode: LogisticsMode;
    logisticsConstant: number;
  } | null;
  errors: string[];
} {
  const errors: string[] = [];
  const name = draft.name.trim();
  if (!name) errors.push("请填写方案名称");
  if (name.length > 200) errors.push("方案名称不能超过 200 个字符");
  const limit =
    draft.selectionMode === "discrete"
      ? parseLimit(draft.discreteLimitText, draft.discreteUnlimited)
      : parseLimit(draft.continuousLimitText, draft.continuousUnlimited);
  if (limit.error) errors.push(limit.error);
  if (
    draft.selectionMode === "continuous" &&
    draft.weightMode !== "player" &&
    draft.weightMode !== "equal"
  ) {
    errors.push("连续模式必须选择权重方式");
  }
  if (draft.logisticsMode !== "off" && draft.logisticsMode !== "dynamic6") {
    errors.push("请选择后勤模式");
  }
  const logisticsConstant = draft.selectionMode === "discrete" && draft.logisticsMode === "off"
    ? 6
    : Number(draft.logisticsConstant);
  if (!Number.isInteger(logisticsConstant) || logisticsConstant < 2 || logisticsConstant > 2147483647) {
    errors.push("后勤耗损常数必须为 2 至 2147483647 的整数");
  }
  if (errors.length > 0) return { payload: null, errors };
  return {
    payload: {
      name,
      selectionMode: draft.selectionMode,
      selectionLimit: limit.value,
      weightMode:
        draft.selectionMode === "continuous" ? draft.weightMode : null,
      logisticsMode: draft.logisticsMode,
      logisticsConstant,
    },
    errors: [],
  };
}

export function GameRuleProfilesPage() {
  const [showEditor, setShowEditor] = useState(false);
  const { notify, confirm } = useUi();
  const [profiles, setProfiles] = useState<GameRuleProfile[]>([]);
  const [selection, setSelection] = useState<Selection>(null);
  const [draft, setDraft] = useState<RuleDraft>(() => emptyDraft());
  const [freshNew, setFreshNew] = useState(false);
  const [continuousTouched, setContinuousTouched] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [copySource, setCopySource] = useState<GameRuleProfileVersion | null>(null);
  const [copyName, setCopyName] = useState("");
  const [copyError, setCopyError] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);

  const allVersions = profiles.flatMap((profile) =>
    profile.versions.map((version) => ({ profile, version })),
  );
  const selectedEntry =
    selection !== "new" && selection !== null
      ? allVersions.find((entry) => entry.version.id === selection) ?? null
      : null;
  const selectedVersion = selectedEntry?.version ?? null;
  const isNew = selection === "new";
  const readOnly = selectedVersion !== null && selectedVersion.status !== "draft";

  const applyVersion = useCallback((version: GameRuleProfileVersion) => {
    setSelection(version.id);
    setDraft(draftFromVersion(version));
    setFreshNew(false);
    setContinuousTouched(true);
    setValidationErrors([]);
    setSaveError(null);
  }, []);

  const reload = useCallback(
    async (preferredId?: string): Promise<GameRuleProfileVersion[]> => {
      const response = await adminApi.get<GameRuleProfileListResponse>(
        "/game-rule-profiles",
      );
      setProfiles(response.profiles);
      const versions = response.profiles.flatMap((profile) =>
        profile.versions.map((version) => ({ profile, version })),
      );
      if (preferredId) {
        const target = versions.find((entry) => entry.version.id === preferredId);
        if (target) applyVersion(target.version);
      }
      return versions.map((entry) => entry.version);
    },
    [applyVersion],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const response = await adminApi.get<GameRuleProfileListResponse>(
          "/game-rule-profiles",
        );
        if (cancelled) return;
        setProfiles(response.profiles);
        const versions = response.profiles.flatMap((profile) =>
          profile.versions.map((version) => ({ profile, version })),
        );
        const preferred =
          versions.find((entry) => entry.version.status === "published") ??
          versions[0] ??
          null;
        if (preferred) applyVersion(preferred.version);
        setError(null);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyVersion]);

  function startNew() {
    setShowEditor(true);
    setSelection("new");
    setDraft(emptyDraft());
    setFreshNew(true);
    setContinuousTouched(false);
    setValidationErrors([]);
    setSaveError(null);
  }

  function startNextVersion(version: GameRuleProfileVersion) {
    setSelection("new");
    setDraft(draftFromVersion(version));
    setFreshNew(false);
    setContinuousTouched(true);
    setValidationErrors([]);
    setSaveError(null);
    notify("已基于当前版本载入新草稿，保存后生成下一版本");
  }

  function updateDraft(patch: Partial<RuleDraft>) {
    if (readOnly) return;
    setDraft((current) => ({ ...current, ...patch }));
  }

  function changeSelectionMode(mode: SelectionMode) {
    if (readOnly) return;
    if (
      mode === "continuous" &&
      freshNew &&
      !continuousTouched &&
      draft.continuousLimitText.trim() === "" &&
      !draft.continuousUnlimited
    ) {
      setContinuousTouched(true);
      setDraft((current) => ({
        ...current,
        selectionMode: "continuous",
        continuousLimitText: "3",
      }));
      return;
    }
    setDraft((current) => ({ ...current, selectionMode: mode }));
  }

  async function persistDraft(showNotice: boolean): Promise<string | null> {
    const result = buildPayload(draft);
    setValidationErrors(result.errors);
    if (!result.payload) {
      setSaveError(null);
      if (showNotice) notify("请先修正游戏规则方案错误", "error");
      return null;
    }
    setSaving(true);
    setSaveError(null);
    try {
      if (isNew || selection === null) {
        const response = await adminApi.post<GameRuleProfileResponse>(
          "/game-rule-profiles",
          result.payload,
        );
        await reload(response.gameRuleProfile.id);
        if (showNotice) {
          notify(`规则方案草稿已创建，版本 ${response.gameRuleProfile.version}`);
        }
        return response.gameRuleProfile.id;
      }
      const response = await adminApi.patch<GameRuleProfileResponse>(
        `/game-rule-profiles/${selection}`,
        result.payload,
      );
      await reload(response.gameRuleProfile.id);
      if (showNotice) notify("游戏规则方案草稿已保存");
      return response.gameRuleProfile.id;
    } catch (err) {
      setSaveError(errorMessage(err));
      if (showNotice) notify(errorMessage(err), "error");
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function handleSave() {
    await persistDraft(true);
  }

  async function handlePublish() {
    const check = buildPayload(draft);
    setValidationErrors(check.errors);
    if (!check.payload) {
      notify("请先修正游戏规则方案错误", "error");
      return;
    }
    const ok = await confirm({
      title: "发布游戏规则方案",
      message:
        "发布后同名已发布的版本会归档。已有地图组仍保留对旧版本的引用，但不能新绑定已归档版本。发布后本版本不可修改。",
      confirmLabel: "发布",
    });
    if (!ok) return;
    setPublishing(true);
    setSaveError(null);
    try {
      const id = await persistDraft(false);
      if (!id) return;
      await adminApi.post(`/game-rule-profiles/${id}/publish`);
      await reload(id);
      notify("游戏规则方案已发布");
    } catch (err) {
      setSaveError(errorMessage(err));
      notify(errorMessage(err), "error");
    } finally {
      setPublishing(false);
    }
  }

  async function handleDelete() {
    if (selectedVersion === null || deleting) return;
    const ok = await confirm({
      title: "删除草稿",
      message: `确认删除「${selectedVersion.name} · 第 ${selectedVersion.version} 版」？删除后无法恢复。`,
      confirmLabel: "删除草稿",
      danger: true,
    });
    if (!ok) return;
    setDeleting(true);
    setSaveError(null);
    try {
      await adminApi.delete(`/game-rule-profiles/${selectedVersion.id}`);
      const remaining = await reload();
      const preferred =
        remaining.find(
          (version) =>
            version.status === "published" &&
            version.name === selectedVersion.name,
        ) ??
        remaining.find((version) => version.status === "published") ??
        remaining[0] ??
        null;
      if (preferred) {
        applyVersion(preferred);
      } else {
        setSelection(null);
        setDraft(emptyDraft());
        setFreshNew(false);
        setContinuousTouched(false);
      }
      notify("草稿已删除");
    } catch (err) {
      setSaveError(errorMessage(err));
      notify(errorMessage(err), "error");
    } finally {
      setDeleting(false);
    }
  }

  function openCopy(version: GameRuleProfileVersion) {
    setCopySource(version);
    setCopyName(`${version.name}-copy`);
    setCopyError(null);
  }

  async function handleCopy() {
    if (!copySource) return;
    const trimmedName = copyName.trim();
    if (!trimmedName) {
      setCopyError("请填写方案名称");
      return;
    }
    setCopying(true);
    setCopyError(null);
    try {
      const response = await adminApi.post<GameRuleProfileResponse>(
        `/game-rule-profiles/${copySource.id}/copy`,
        { name: trimmedName },
      );
      setCopySource(null);
      await reload(response.gameRuleProfile.id);
      notify(
        `已复制为草稿：${response.gameRuleProfile.name} · 第 ${response.gameRuleProfile.version} 版`,
      );
    } catch (err) {
      setCopyError(errorMessage(err));
    } finally {
      setCopying(false);
    }
  }

  const activeLimit =
    draft.selectionMode === "discrete"
      ? {
          text: draft.discreteLimitText,
          unlimited: draft.discreteUnlimited,
        }
      : {
          text: draft.continuousLimitText,
          unlimited: draft.continuousUnlimited,
        };
  const activeLimitError = parseLimit(activeLimit.text, activeLimit.unlimited).error;
  const previewLimit = activeLimitError === null
    ? parseLimit(activeLimit.text, activeLimit.unlimited).value
    : null;

  const editorTitle = isNew
    ? draft.name.trim()
      ? `${draft.name.trim()} · 新草稿`
      : "新建游戏规则方案"
    : selectedVersion
      ? `${selectedVersion.name} · 第 ${selectedVersion.version} 版`
      : "游戏规则方案";

  return (
    <div className="admin-troop-page admin-rule-page">
      <PageHeader
        title="游戏规则"
        actions={
          <button
            type="button"
            className="admin-btn admin-btn-primary"
            onClick={startNew}
            disabled={loading}
            data-testid="game-rule-create"
          >
            <Plus size={16} />
            新建方案
          </button>
        }
      />

      {error ? <ErrorNotice message={error} onRetry={() => void reload()} /> : null}

      {loading ? (
        <LoadingBlock rows={6} label="正在加载游戏规则方案" />
      ) : profiles.length === 0 && selection !== "new" ? (
        <EmptyState
          icon={Scale}
          title="暂无游戏规则方案"
          description="发布游戏规则方案后，地图组才能绑定选择、权重与耗损规则。"
          action={
            <button type="button" className="admin-btn admin-btn-secondary" onClick={startNew}>
              新建方案
            </button>
          }
        />
      ) : (
        <Library batch={{kind:"game-rule-profiles", items:profiles.flatMap(profile => profile.versions.map(version => ({...version,name:profile.name}))), refresh:reload}}
          title="游戏规则" error={error} open={showEditor} close={() => setShowEditor(false)} resume={isNew ? () => setShowEditor(true) : undefined}>
          <aside className="admin-card admin-sticky-side admin-version-side">
            <h2 className="admin-sr-only">规则方案与版本</h2>
            {profiles.map((profile) => (
              <div key={profile.id} className="admin-profile-group">
                <div className="admin-profile-group-head" title={profile.name}>
                  <span>{profile.name}</span>
                </div>
                <div className="admin-version-list">
                  {[...profile.versions]
                    .sort((left, right) => right.version - left.version)
                    .map((version) => (
                      <button
                        type="button"
                        key={version.id}
                        className={`admin-version-item${
                          selection === version.id ? " active" : ""
                        }`}
                        data-phase={version.status}
                        onClick={() => { if (selection !== version.id) applyVersion(version); setShowEditor(true); }}
                        data-testid={`game-rule-version-${version.id}`}
                      >
                        <Face name={profile.name} status={version.status} version={version.version}>
                          <span className="rule-preview">
                            <strong>{SELECTION_MODE_LABELS[version.selectionMode]}</strong>
                            {version.weightMode === "player" ? "玩家调整权重" : version.weightMode === "equal" ? "固定等权" : "逐格选择"}
                          </span>
                        </Face>
                        <div className="admin-version-item-head">
                          <span>第 {version.version} 版</span>
                          <VersionStatusChip status={version.status} />
                        </div>
                        <div className="admin-version-item-meta">
                          {SELECTION_MODE_LABELS[version.selectionMode]} ·{" "}
                          {selectionLimitLabel(
                            version.selectionMode,
                            version.selectionLimit,
                          )}
                        </div>
                        <div className="admin-version-item-meta">
                          {version.selectionMode === "continuous"
                            ? version.weightMode
                              ? WEIGHT_MODE_LABELS[version.weightMode]
                              : "权重方式未知"
                            : "无权重"}{" "}
                          · {LOGISTICS_MODE_LABELS[version.logisticsMode]}
                          {(version.selectionMode === "continuous" || version.logisticsMode === "dynamic6") &&
                            ` · 耗损常数 ${version.logisticsConstant}`}
                        </div>
                        <div className="admin-version-item-meta">
                          {version.referencedMapGroups.length > 0
                            ? `引用：${version.referencedMapGroups
                                .map((group) => `${group.name} v${group.version}`)
                                .join("、")}`
                            : "未被地图组引用"}
                        </div>
                        {version.publishedAt ? (
                          <div className="admin-version-item-meta">
                            发布 {formatDateTime(version.publishedAt)}
                          </div>
                        ) : null}
                      </button>
                    ))}
                </div>
              </div>
            ))}
            {isNew ? (
              <div className="admin-version-item active admin-version-item--static admin-version-item--new">
                <div className="admin-version-item-head">
                  <span>新草稿</span>
                  <StatusChip>未保存</StatusChip>
                </div>
                <div className="admin-version-item-meta">
                  {draft.name.trim() ? `${draft.name.trim()} · 保存后生成版本号` : "保存后生成版本号"}
                </div>
              </div>
            ) : null}
          </aside>

          <section className="admin-card">
            <CardHeader
              title={editorTitle}
              meta={
                selectedVersion ? (
                  <VersionStatusChip status={selectedVersion.status} />
                ) : (
                  <StatusChip>未保存</StatusChip>
                )
              }
              actions={
                readOnly ? (
                  <>
                    <ArchiveMaterial kind="game-rule-profiles" item={selectedVersion} refresh={reload} close={setShowEditor} />
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary"
                      onClick={() => openCopy(selectedVersion as GameRuleProfileVersion)}
                      data-testid="game-rule-copy"
                    >
                      <Copy size={15} />
                      复制
                    </button>
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary"
                      onClick={() => selectedVersion && startNextVersion(selectedVersion)}
                      data-testid="game-rule-new-version"
                    >
                      <Plus size={15} />
                      新建下一版本
                    </button>
                  </>
                ) : (
                  <>
                    {selectedVersion !== null ? (
                      <>
                        <button
                          type="button"
                          className="admin-btn admin-btn-sm admin-material-danger"
                          onClick={() => void handleDelete()}
                          disabled={deleting || saving || publishing}
                          aria-haspopup="dialog"
                          data-testid="game-rule-delete"
                        >
                          <Trash2 size={15} />
                          {deleting ? "删除中" : "删除草稿"}
                        </button>
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary"
                          onClick={() => openCopy(selectedVersion)}
                          disabled={saving || publishing}
                          data-testid="game-rule-copy"
                        >
                          <Copy size={15} />
                          复制
                        </button>
                      </>
                    ) : null}
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary"
                      onClick={() => void handleSave()}
                      disabled={saving || publishing}
                      data-testid="game-rule-save"
                    >
                      <Save size={15} />
                      {saving ? "保存中" : "保存草稿"}
                    </button>
                    <button
                      type="button"
                      className="admin-btn admin-btn-primary"
                      onClick={() => void handlePublish()}
                      disabled={saving || publishing}
                      data-testid="game-rule-publish"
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
            {readOnly ? (
              <div className="admin-readonly-banner">
                <Lock size={14} />
                已发布版本只读。复制或新建下一版本后可继续修改。
              </div>
            ) : null}
            {selectedVersion && selectedVersion.referencedMapGroups.length > 0 ? (
              <InlineNotice tone="info">
                被 {selectedVersion.referencedMapGroups.length} 个地图组引用：
                {selectedVersion.referencedMapGroups
                  .map(
                    (group) =>
                      `${group.name} 第 ${group.version} 版（${group.status === "draft" ? "草稿" : group.status === "published" ? "已发布" : "已归档"}）`,
                  )
                  .join("、")}
                。已归档版本不能用于新绑定。
              </InlineNotice>
            ) : null}

            <section className="admin-form-section">
              <SectionHeader index="01" title="基本信息" />
              <div className="admin-form-grid">
                <Field
                  className="admin-col-6"
                  label="方案名称"
                  htmlFor="game-rule-name"
                  hint={
                    isNew
                      ? "名称已存在时，会在该方案下生成下一个版本。"
                      : undefined
                  }
                >
                  <input
                    id="game-rule-name"
                    className="admin-input"
                    value={draft.name}
                    onChange={(event) => updateDraft({ name: event.target.value })}
                    disabled={readOnly}
                    placeholder="例如：7×7 连续集合区规则"
                    data-testid="game-rule-name"
                  />
                </Field>
                <Field className="admin-col-6" label="规则摘要">
                  <div className="admin-readonly-value" data-testid="game-rule-summary">
                    {SELECTION_MODE_LABELS[draft.selectionMode]} ·{" "}
                    {selectionLimitLabel(
                      draft.selectionMode,
                      activeLimitError === null ? previewLimit : null,
                    )}
                    {draft.selectionMode === "continuous"
                      ? ` · ${WEIGHT_MODE_LABELS[draft.weightMode]}`
                      : ""}
                    {" · "}
                    {LOGISTICS_MODE_LABELS[draft.logisticsMode]}
                  </div>
                </Field>
              </div>
            </section>

            <section className="admin-form-section">
              <SectionHeader index="02" title="选择规则" />
              <div className="admin-form-grid">
                <Field className="admin-col-6" label="选择模式">
                  <div
                    className="admin-rule-choice-row"
                    role="radiogroup"
                    aria-label="选择模式"
                  >
                    <label className="admin-check-item">
                      <input
                        type="radio"
                        name="game-rule-selection-mode"
                        checked={draft.selectionMode === "discrete"}
                        onChange={() => changeSelectionMode("discrete")}
                        disabled={readOnly}
                        data-testid="game-rule-mode-discrete"
                      />
                      <span>逐格选择</span>
                    </label>
                    <label className="admin-check-item">
                      <input
                        type="radio"
                        name="game-rule-selection-mode"
                        checked={draft.selectionMode === "continuous"}
                        onChange={() => changeSelectionMode("continuous")}
                        disabled={readOnly}
                        data-testid="game-rule-mode-continuous"
                      />
                      <span>连续集合区</span>
                    </label>
                  </div>
                </Field>
                <Field
                  className="admin-col-6"
                  label={
                    draft.selectionMode === "continuous"
                      ? "每回合最多选择的集合区条数"
                      : "每回合最多选择的格子数"
                  }
                  htmlFor="game-rule-selection-limit"
                  error={activeLimitError}
                >
                  <div className="admin-rule-limit-row">
                    <input
                      id="game-rule-selection-limit"
                      className="admin-input admin-num-input"
                      type="number"
                      min="1"
                      step="1"
                      value={activeLimit.text}
                      placeholder={activeLimit.unlimited ? "不限" : "例如：3"}
                      onChange={(event) => {
                        if (draft.selectionMode === "discrete") {
                          updateDraft({ discreteLimitText: event.target.value });
                        } else {
                          setContinuousTouched(true);
                          updateDraft({ continuousLimitText: event.target.value });
                        }
                      }}
                      disabled={readOnly || activeLimit.unlimited}
                      data-testid="game-rule-selection-limit"
                    />
                    <label className="admin-check-item">
                      <input
                        type="checkbox"
                        checked={activeLimit.unlimited}
                        onChange={(event) => {
                          if (draft.selectionMode === "discrete") {
                            updateDraft({ discreteUnlimited: event.target.checked });
                          } else {
                            setContinuousTouched(true);
                            updateDraft({ continuousUnlimited: event.target.checked });
                          }
                        }}
                        disabled={readOnly}
                        data-testid="game-rule-selection-unlimited"
                      />
                      <span>不限</span>
                    </label>
                  </div>
                </Field>
                {draft.selectionMode === "continuous" ? (
                  <Field className="admin-col-6" label="权重方式" htmlFor="game-rule-weight-mode">
                    <select
                      id="game-rule-weight-mode"
                      className="admin-select"
                      value={draft.weightMode}
                      onChange={(event) =>
                        updateDraft({ weightMode: event.target.value as WeightMode })
                      }
                      disabled={readOnly}
                      data-testid="game-rule-weight-mode"
                    >
                      <option value="player">玩家自行调整权重</option>
                      <option value="equal">固定等权</option>
                    </select>
                  </Field>
                ) : null}
                <Field className="admin-col-6" label="后勤模式" htmlFor="game-rule-logistics-mode">
                  <select
                    id="game-rule-logistics-mode"
                    className="admin-select"
                    value={draft.logisticsMode}
                    onChange={(event) =>
                      updateDraft({ logisticsMode: event.target.value as LogisticsMode })
                    }
                    disabled={readOnly}
                    data-testid="game-rule-logistics-mode"
                  >
                    <option value="off">关闭战后耗损</option>
                    <option value="dynamic6">动态耗损</option>
                  </select>
                </Field>
                {(draft.selectionMode === "continuous" || draft.logisticsMode === "dynamic6") && (
                  <Field className="admin-col-6" label="后勤耗损常数" htmlFor="game-rule-logistics-constant">
                    <input
                      id="game-rule-logistics-constant"
                      className="admin-input"
                      type="number"
                      min={2}
                      max={2147483647}
                      step={1}
                      value={draft.logisticsConstant}
                      onChange={(event) => updateDraft({ logisticsConstant: event.target.value })}
                      disabled={readOnly}
                    />
                  </Field>
                )}
              </div>
            </section>

            <section className="admin-form-section">
              <SectionHeader index="03" title="规则预览" />
              <div className="admin-rule-preview" data-testid="game-rule-preview">
                <dl className="admin-rule-preview-grid">
                  <div>
                    <dt>每回合选择</dt>
                    <dd>
                      {SELECTION_MODE_LABELS[draft.selectionMode]} ·{" "}
                      {selectionLimitLabel(
                        draft.selectionMode,
                        activeLimitError === null ? previewLimit : null,
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>选择单位</dt>
                    <dd>
                      {draft.selectionMode === "continuous"
                        ? `每条横向或纵向线段，按${selectionUnitLabel(draft.selectionMode)}计数`
                        : "逐格点击，按不同格子计数"}
                    </dd>
                  </div>
                  <div>
                    <dt>权重</dt>
                    <dd>
                      {draft.selectionMode === "continuous"
                        ? draft.weightMode === "player"
                          ? "直接输入整数百分比，其他集合区自动调整，合计为 100%"
                          : "每条等权，不显示权重输入"
                        : "逐格选择不使用权重"}
                    </dd>
                  </div>
                  <div>
                    <dt>战后耗损</dt>
                    <dd>
                      {draft.selectionMode === "continuous" && "连续行军按耗损率分配兵力。"}
                      {draft.logisticsMode === "dynamic6" ? "战后按耗损率逐格扣减兵力。" : "关闭战后耗损。"}
                      {(draft.selectionMode === "continuous" || draft.logisticsMode === "dynamic6") &&
                        `耗损率为 1 / max(${draft.logisticsConstant || "常数"} − 距中心的格数, 2)。`}
                    </dd>
                  </div>
                </dl>
              </div>
            </section>
          </section>
        </Library>
      )}

      {copySource ? (
        <Modal
          title="复制游戏规则方案"
          onClose={() => {
            if (!copying) setCopySource(null);
          }}
          footer={
            <>
              <button
                type="button"
                className="admin-btn admin-btn-secondary"
                onClick={() => setCopySource(null)}
                disabled={copying}
              >
                取消
              </button>
              <button
                type="button"
                className="admin-btn admin-btn-primary"
                onClick={() => void handleCopy()}
                disabled={copying}
                data-testid="game-rule-copy-confirm"
              >
                <Copy size={15} />
                {copying ? "复制中" : "创建草稿"}
              </button>
            </>
          }
        >
          <Field label="来源">
            <div className="admin-readonly-value">
              {copySource.name} · 第 {copySource.version} 版
            </div>
          </Field>
          <Field
            label="方案名称"
            htmlFor="game-rule-copy-name"
            hint="不能与现有方案重名。原值会完整保留。"
          >
            <input
              id="game-rule-copy-name"
              className="admin-input"
              value={copyName}
              onChange={(event) => setCopyName(event.target.value)}
              data-testid="game-rule-copy-name"
            />
          </Field>
          {copyError ? <InlineNotice tone="error">{copyError}</InlineNotice> : null}
        </Modal>
      ) : null}
    </div>
  );
}
