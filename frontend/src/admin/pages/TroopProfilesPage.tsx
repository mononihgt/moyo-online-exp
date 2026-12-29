import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Copy, Lock, Plus, Save, SlidersHorizontal, Trash2 } from "lucide-react";
import type { TroopProfile, TroopProfileRow, TroopProfileVersion } from "../../shared/types";
import { formatDateTime } from "../../shared/format";
import { adminApi, errorMessage } from "../api";
import type {
  TroopProfileDraftPayload,
  TroopProfileListResponse,
  TroopProfileResponse,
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
import "../admin-materials.css";
import { ArchiveMaterial, Face, Library } from "../Library";

type Selection = string | "new" | null;

interface RowDraft {
  soldiersA: string;
  soldiersB: string;
}

const DEFAULT_ROWS: TroopProfileRow[] = [
  { soldiersA: 10, soldiersB: 10 },
  { soldiersA: 10, soldiersB: 10 },
  { soldiersA: 10, soldiersB: 10 },
  { soldiersA: 10, soldiersB: 10 },
  { soldiersA: 10, soldiersB: 10 },
  { soldiersA: 10, soldiersB: 10 },
  { soldiersA: 10, soldiersB: 10 },
];

function rowsFromVersion(version: TroopProfileVersion): RowDraft[] {
  return version.rows.map((row) => ({
    soldiersA: String(row.soldiersA),
    soldiersB: String(row.soldiersB),
  }));
}

function defaultRowDrafts(): RowDraft[] {
  return DEFAULT_ROWS.map((row) => ({
    soldiersA: String(row.soldiersA),
    soldiersB: String(row.soldiersB),
  }));
}

function parsePositiveInteger(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1) return null;
  return parsed;
}

function rowLabel(index: number): string {
  return index === 0 ? "练习行" : `正式第 ${index} 行`;
}

function buildPayload(
  name: string,
  rows: RowDraft[],
): { payload: TroopProfileDraftPayload | null; errors: string[] } {
  const errors: string[] = [];
  const trimmedName = name.trim();
  if (!trimmedName) errors.push("请填写方案名称");
  if (rows.length < 2) errors.push("至少需要一行练习配置和一行正式配置");
  const parsedRows: TroopProfileRow[] = [];
  rows.forEach((row, index) => {
    const soldiersA = parsePositiveInteger(row.soldiersA);
    const soldiersB = parsePositiveInteger(row.soldiersB);
    if (soldiersA === null) {
      errors.push(`${rowLabel(index)}的玩家 A 兵力必须是正整数`);
    }
    if (soldiersB === null) {
      errors.push(`${rowLabel(index)}的玩家 B 兵力必须是正整数`);
    }
    if (soldiersA !== null && soldiersB !== null) {
      parsedRows.push({ soldiersA, soldiersB });
    }
  });
  if (errors.length > 0) return { payload: null, errors };
  return {
    payload: {
      name: trimmedName,
      rows: parsedRows,
    },
    errors: [],
  };
}

export function TroopProfilesPage() {
  const [showEditor, setShowEditor] = useState(false);
  const { notify, confirm } = useUi();
  const [profiles, setProfiles] = useState<TroopProfile[]>([]);
  const [selection, setSelection] = useState<Selection>(null);
  const [name, setName] = useState("");
  const [rows, setRows] = useState<RowDraft[]>(() => defaultRowDrafts());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [copySource, setCopySource] = useState<TroopProfileVersion | null>(null);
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
  const selectedProfile = selectedEntry?.profile ?? null;
  const isNew = selection === "new";
  const readOnly = selectedVersion !== null && selectedVersion.status !== "draft";
  const builtIn = selectedProfile?.builtIn ?? false;
  const formalTrials = Math.max(0, rows.length - 1);

  const applyVersion = useCallback((version: TroopProfileVersion) => {
    setSelection(version.id);
    setName(version.name);
    setRows(rowsFromVersion(version));
    setValidationErrors([]);
    setSaveError(null);
  }, []);

  const reload = useCallback(
    async (preferredId?: string): Promise<TroopProfileVersion[]> => {
      const response = await adminApi.get<TroopProfileListResponse>("/troop-profiles");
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
        const response = await adminApi.get<TroopProfileListResponse>("/troop-profiles");
        if (cancelled) return;
        setProfiles(response.profiles);
        const versions = response.profiles.flatMap((profile) =>
          profile.versions.map((version) => ({ profile, version })),
        );
        const preferred =
          versions.find(
            (entry) => entry.profile.builtIn && entry.version.status === "published",
          ) ??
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
    setName("");
    setRows(defaultRowDrafts());
    setValidationErrors([]);
    setSaveError(null);
  }

  function startNextVersion(version: TroopProfileVersion) {
    setSelection("new");
    setName(version.name);
    setRows(rowsFromVersion(version));
    setValidationErrors([]);
    setSaveError(null);
    notify("已基于当前版本载入新草稿，保存后生成下一版本");
  }

  function updateRow(index: number, field: "soldiersA" | "soldiersB", value: string) {
    if (readOnly) return;
    setRows((current) =>
      current.map((row, rowIndex) =>
        rowIndex === index ? { ...row, [field]: value } : row,
      ),
    );
  }

  function addFormalRow() {
    if (readOnly) return;
    setRows((current) => {
      const last = current[current.length - 1];
      return [
        ...current,
        {
          soldiersA: last?.soldiersA ?? "7",
          soldiersB: last?.soldiersB ?? "7",
        },
      ];
    });
  }

  function removeFormalRow(index: number) {
    if (readOnly || index === 0) return;
    if (rows.length <= 2) {
      notify("至少需要保留一行正式配置", "error");
      return;
    }
    setRows((current) => current.filter((_, rowIndex) => rowIndex !== index));
  }

  async function persistDraft(showNotice: boolean): Promise<string | null> {
    const result = buildPayload(name, rows);
    setValidationErrors(result.errors);
    if (!result.payload) {
      setSaveError(null);
      if (showNotice) notify("请先修正兵力配置方案错误", "error");
      return null;
    }
    setSaving(true);
    setSaveError(null);
    try {
      if (isNew || selection === null) {
        const response = await adminApi.post<TroopProfileResponse>(
          "/troop-profiles",
          result.payload,
        );
        await reload(response.troopProfile.id);
        if (showNotice) {
          notify(`方案草稿已创建，版本 ${response.troopProfile.version}`);
        }
        return response.troopProfile.id;
      }
      const response = await adminApi.patch<TroopProfileResponse>(
        `/troop-profiles/${selection}`,
        { rows: result.payload.rows },
      );
      await reload(response.troopProfile.id);
      if (showNotice) notify("兵力配置方案草稿已保存");
      return response.troopProfile.id;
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
    const check = buildPayload(name, rows);
    setValidationErrors(check.errors);
    if (!check.payload) {
      notify("请先修正兵力配置方案错误", "error");
      return;
    }
    const ok = await confirm({
      title: "发布兵力配置方案",
      message:
        "发布后同名已发布的版本会归档。已使用旧版本创建的地图组不受影响。发布后本版本不可修改。",
      confirmLabel: "发布",
    });
    if (!ok) return;
    setPublishing(true);
    setSaveError(null);
    try {
      const id = await persistDraft(false);
      if (!id) return;
      await adminApi.post(`/troop-profiles/${id}/publish`);
      await reload(id);
      notify("兵力配置方案已发布");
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
      await adminApi.delete(`/troop-profiles/${selectedVersion.id}`);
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
        setName("");
        setRows(defaultRowDrafts());
      }
      notify("草稿已删除");
    } catch (err) {
      setSaveError(errorMessage(err));
      notify(errorMessage(err), "error");
    } finally {
      setDeleting(false);
    }
  }

  function openCopy(version: TroopProfileVersion) {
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
      const response = await adminApi.post<TroopProfileResponse>(
        `/troop-profiles/${copySource.id}/copy`,
        { name: trimmedName },
      );
      setCopySource(null);
      await reload(response.troopProfile.id);
      notify(`已复制为草稿：${response.troopProfile.name} · 第 ${response.troopProfile.version} 版`);
    } catch (err) {
      setCopyError(errorMessage(err));
    } finally {
      setCopying(false);
    }
  }

  const editorTitle = isNew
    ? "新建兵力配置方案"
    : selectedVersion
      ? `${selectedVersion.name} · 第 ${selectedVersion.version} 版`
      : "兵力配置方案";

  return (
    <div className="admin-troop-page">
      <PageHeader
        title="兵力方案"
        actions={
          <button
            type="button"
            className="admin-btn admin-btn-primary"
            onClick={startNew}
            data-testid="troop-profile-create"
          >
            <Plus size={16} />
            新建方案
          </button>
        }
      />

      {error ? <ErrorNotice message={error} onRetry={() => void reload()} /> : null}

      {loading ? (
        <LoadingBlock rows={6} label="正在加载兵力配置方案" />
      ) : profiles.length === 0 && selection !== "new" ? (
        <EmptyState
          icon={SlidersHorizontal}
          title="暂无兵力配置方案"
          description="发布方案后，才能创建使用该方案的地图组。"
          action={
            <button type="button" className="admin-btn admin-btn-secondary" onClick={startNew}>
              新建方案
            </button>
          }
        />
      ) : (
        <Library batch={{kind:"troop-profiles", items:profiles.filter(profile => !profile.builtIn).flatMap(profile => profile.versions.map(version => ({...version,name:profile.name}))), refresh:reload}}
          title="兵力方案" error={error} open={showEditor} close={() => setShowEditor(false)} resume={isNew ? () => setShowEditor(true) : undefined}>
          <aside className="admin-card admin-sticky-side admin-version-side">
            <h2 className="admin-sr-only">方案与版本</h2>
            {profiles.map((profile) => (
              <div key={profile.id} className="admin-profile-group">
                <div className="admin-profile-group-head" title={profile.name}>
                  <span>{profile.name}</span>
                  {profile.builtIn ? <StatusChip tone="info">内置</StatusChip> : null}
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
                        data-testid={`troop-profile-version-${version.id}`}
                      >
                        <Face name={profile.name} status={version.status} version={version.version}>
                          <span className="troop-pair">
                            <b>{version.rows[1]?.soldiersA ?? version.rows[0].soldiersA}</b>
                            <b><span>{version.rows[1]?.soldiersB ?? version.rows[0].soldiersB}</span></b>
                          </span>
                        </Face>
                        <div className="admin-version-item-head">
                          <span>第 {version.version} 版</span>
                          <VersionStatusChip status={version.status} />
                        </div>
                        <div className="admin-version-item-meta">
                          练习 1 局 + 正式 {version.formalTrials} 局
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
                  {name.trim() ? `${name.trim()} · 保存后生成版本号` : "保存后生成版本号"}
                </div>
              </div>
            ) : null}
          </aside>

          <section className="admin-card">
            <CardHeader
              title={editorTitle}
              meta={
                <>
                  {selectedVersion ? (
                    <VersionStatusChip status={selectedVersion.status} />
                  ) : (
                    <StatusChip>未保存</StatusChip>
                  )}
                  {builtIn ? <StatusChip tone="info">内置方案</StatusChip> : null}
                </>
              }
              actions={
                readOnly ? (
                  builtIn ? (
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary"
                      onClick={() => selectedVersion && openCopy(selectedVersion)}
                      data-testid="troop-profile-copy"
                    >
                      <Copy size={15} />
                      复制为自定义方案
                    </button>
                  ) : (
                    <>
                    <ArchiveMaterial kind="troop-profiles" item={selectedVersion} refresh={reload} close={setShowEditor} />
                    <button
                      type="button"
                      className="admin-btn admin-btn-secondary"
                      onClick={() => selectedVersion && startNextVersion(selectedVersion)}
                      data-testid="troop-profile-new-version"
                    >
                      <Plus size={15} />
                      新建下一版本
                    </button>
                    </>
                  )
                ) : (
                  <>
                    {selectedVersion !== null && !builtIn ? (
                      <button
                        type="button"
                        className="admin-btn admin-btn-sm admin-material-danger"
                        onClick={handleDelete}
                        disabled={deleting || saving || publishing}
                        aria-haspopup="dialog"
                        data-testid="troop-profile-delete"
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
                      data-testid="troop-profile-save"
                    >
                      <Save size={15} />
                      {saving ? "保存中" : "保存草稿"}
                    </button>
                    <button
                      type="button"
                      className="admin-btn admin-btn-primary"
                      onClick={() => void handlePublish()}
                      disabled={saving || publishing}
                      data-testid="troop-profile-publish"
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

            <section className="admin-form-section">
              <SectionHeader index="01" title="基本信息" />
              <div className="admin-form-grid">
                <Field
                  className="admin-col-6"
                  label="方案名称"
                  htmlFor={isNew ? "troop-profile-name" : undefined}
                  hint={isNew ? "名称已存在时，会在该方案下生成下一个版本。" : undefined}
                >
                  {isNew ? (
                    <input
                      id="troop-profile-name"
                      className="admin-input"
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      placeholder="例如：默认兵力方案"
                      data-testid="troop-profile-name"
                    />
                  ) : (
                    <div className="admin-readonly-value" data-testid="troop-profile-name">
                      {name}
                    </div>
                  )}
                </Field>
                <Field className="admin-col-6" label="对局结构">
                  <div className="admin-profile-summary">
                    <span className="admin-chip">练习 1 局</span>
                    <span className="admin-chip">正式 {formalTrials} 局</span>
                    <span className="admin-hint">共 {rows.length} 行</span>
                  </div>
                </Field>
              </div>
            </section>

            <section className="admin-form-section">
              <SectionHeader
                index="02"
                title="A/B 兵力"
                meta={<span>出生格初始兵力，同时作为每格每回合增援</span>}
              />
              <div className="admin-table-wrap">
                <table className="admin-table admin-compact-table admin-troop-table">
                  <thead>
                    <tr>
                      <th className="admin-material-row-col">行</th>
                      <th className="admin-material-num-cell">玩家 A 兵力（人）</th>
                      <th className="admin-material-num-cell">玩家 B 兵力（人）</th>
                      <th className="admin-material-ratio-cell">比例</th>
                      {!readOnly ? (
                        <th className="admin-material-action-cell">操作</th>
                      ) : null}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => {
                      const soldiersA = parsePositiveInteger(row.soldiersA);
                      const soldiersB = parsePositiveInteger(row.soldiersB);
                      return (
                        <tr key={index}>
                          <td>
                            <div className="admin-troop-row-label">
                              <span className="admin-troop-row-no">{index + 1}</span>
                              <span className="admin-cell-sub">
                                {index === 0 ? "练习" : `正式第 ${index} 行`}
                              </span>
                            </div>
                          </td>
                          <td className="admin-material-num-cell">
                            {readOnly ? (
                              <span className="admin-num">{row.soldiersA}</span>
                            ) : (
                              <input
                                className="admin-input admin-num-input"
                                type="number"
                                min="1"
                                step="1"
                                value={row.soldiersA}
                                onChange={(event) =>
                                  updateRow(index, "soldiersA", event.target.value)
                                }
                                aria-label={`${rowLabel(index)}玩家 A 兵力`}
                                data-testid={`troop-profile-row-${index}-a`}
                              />
                            )}
                          </td>
                          <td className="admin-material-num-cell">
                            {readOnly ? (
                              <span className="admin-num">{row.soldiersB}</span>
                            ) : (
                              <input
                                className="admin-input admin-num-input"
                                type="number"
                                min="1"
                                step="1"
                                value={row.soldiersB}
                                onChange={(event) =>
                                  updateRow(index, "soldiersB", event.target.value)
                                }
                                aria-label={`${rowLabel(index)}玩家 B 兵力`}
                                data-testid={`troop-profile-row-${index}-b`}
                              />
                            )}
                          </td>
                          <td className="admin-material-ratio-cell">
                            {soldiersA !== null && soldiersB !== null ? (
                              <>
                                <div className="admin-troop-ratio-wrap">
                                  <span className="admin-troop-ratio-text" aria-hidden="true">
                                    {soldiersA} : {soldiersB}
                                  </span>
                                  <div className="admin-troop-ratio" aria-hidden="true">
                                    <span
                                      className="admin-troop-ratio-a"
                                      style={{ flexGrow: soldiersA }}
                                    />
                                    <span
                                      className="admin-troop-ratio-b"
                                      style={{ flexGrow: soldiersB }}
                                    />
                                  </div>
                                </div>
                                <span className="admin-sr-only">
                                  玩家 A 与玩家 B 兵力比 {soldiersA} 比 {soldiersB}
                                </span>
                              </>
                            ) : (
                              <span className="admin-troop-ratio-empty">待填写</span>
                            )}
                          </td>
                          {!readOnly ? (
                            <td className="admin-material-action-cell">
                              {index === 0 ? (
                                <span className="admin-cell-sub">不可删除</span>
                              ) : (
                                <button
                                  type="button"
                                  className="admin-btn admin-btn-ghost admin-btn-sm"
                                  onClick={() => removeFormalRow(index)}
                                  disabled={rows.length <= 2}
                                  aria-label={`删除正式第 ${index} 行`}
                                  data-testid={`troop-profile-remove-row-${index}`}
                                >
                                  <Trash2 size={14} />
                                </button>
                              )}
                            </td>
                          ) : null}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {!readOnly ? (
                <div className="admin-add-button-row">
                  <button
                    type="button"
                    className="admin-btn admin-btn-secondary admin-btn-sm"
                    onClick={addFormalRow}
                    data-testid="troop-profile-add-row"
                  >
                    <Plus size={14} />
                    添加正式行
                  </button>
                </div>
              ) : null}
            </section>
          </section>
        </Library>
      )}

      {copySource ? (
        <Modal
          title="复制为自定义方案"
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
                data-testid="troop-profile-copy-confirm"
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
            htmlFor="troop-profile-copy-name"
            hint="不能与现有方案重名。"
          >
            <input
              id="troop-profile-copy-name"
              className="admin-input"
              value={copyName}
              onChange={(event) => setCopyName(event.target.value)}
              data-testid="troop-profile-copy-name"
            />
          </Field>
          {copyError ? <InlineNotice tone="error">{copyError}</InlineNotice> : null}
        </Modal>
      ) : null}
    </div>
  );
}
