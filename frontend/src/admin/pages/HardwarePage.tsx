import { useCallback, useEffect, useRef, useState } from "react";
import { Cpu, HardDrive, RefreshCw, Trash2 } from "lucide-react";
import { adminApi, errorMessage } from "../api";
import {
  CardHeader,
  ErrorNotice,
  InlineNotice,
  LoadingBlock,
  PageHeader,
  StatusChip,
  formatBytes,
  useUi,
} from "../ui";
import "../admin-hardware.css";

const POLL_INTERVAL_MS = 3000;
const HISTORY_LIMIT = 60;
const SPARK_WIDTH = 240;
const SPARK_HEIGHT = 64;
const SPARK_PAD = 4;

type TargetKey = "media" | "docker" | "backups";

interface HardwareStats {
  sampledAtMs: number;
  uptimeSeconds: number;
  cpu: { percent: number; cores: number; loadAvg: number[] };
  memory: {
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    percent: number;
    swapTotalBytes: number;
    swapUsedBytes: number;
  };
  network: { bytesRecv: number; bytesSent: number };
  diskIo: { readBytes: number; writeBytes: number } | null;
  disk: { totalBytes: number; usedBytes: number; freeBytes: number; percent: number };
  process: { rssBytes: number };
}

interface HardwareStorage {
  sampledAt: string;
  disk: { totalBytes: number; usedBytes: number; freeBytes: number; percent: number };
  database: { sizeBytes: number };
  media: {
    assetCount: number;
    fileCount: number;
    usedBytes: number;
    cleanable: { count: number; bytes: number; assetCount: number; fileCount: number };
  };
  docker: {
    available: boolean;
    error?: string;
    images?: { count: number; sizeBytes: number };
    imagesCleanable?: { count: number; sizeBytes: number };
    buildCache?: { sizeBytes: number; cleanableBytes: number };
  };
  backups: {
    available: boolean;
    totalBytes?: number;
    dailyCount?: number;
    weeklyCount?: number;
    manualCount?: number;
    incompleteCount?: number;
    cleanable?: { count: number; bytes: number };
  };
  hostdAvailable: boolean;
}

interface SamplePoint {
  cpu: number;
  memory: number;
  rxRate: number;
  txRate: number;
  readRate: number;
  writeRate: number;
}

interface CleanupResponse {
  reclaimedBytes: number;
}

interface SparkSeries {
  values: number[];
  className: string;
}

function formatRate(bytesPerSecond: number): string {
  return `${formatBytes(Math.max(0, Math.round(bytesPerSecond)))}/s`;
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`;
  return `${minutes} 分钟`;
}

function isTargetDisabled(key: TargetKey, storage: HardwareStorage): boolean {
  if (key === "media") return storage.media.cleanable.count <= 0;
  if (key === "docker") {
    if (!storage.docker.available) return true;
    const bytes =
      (storage.docker.imagesCleanable?.sizeBytes ?? 0) +
      (storage.docker.buildCache?.cleanableBytes ?? 0);
    return bytes <= 0;
  }
  if (!storage.backups.available) return true;
  return (storage.backups.cleanable?.count ?? 0) <= 0;
}

function Sparkline({
  series,
  fixedMax,
  ariaLabel,
  testId,
}: {
  series: SparkSeries[];
  fixedMax?: number;
  ariaLabel: string;
  testId?: string;
}) {
  const dataMax = Math.max(1, ...series.flatMap((item) => item.values));
  const maxValue = fixedMax ?? dataMax;
  const stepX = SPARK_WIDTH / (HISTORY_LIMIT - 1);
  const plotHeight = SPARK_HEIGHT - SPARK_PAD * 2;
  const baseline = SPARK_HEIGHT - SPARK_PAD;
  const pointFor = (value: number, index: number, total: number): [number, number] => {
    const x = SPARK_WIDTH - (total - 1 - index) * stepX;
    const clamped = Math.min(Math.max(value, 0), maxValue);
    const y = SPARK_PAD + plotHeight * (1 - clamped / maxValue);
    return [x, y];
  };
  return (
    <svg
      viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`}
      preserveAspectRatio="none"
      className="hw-spark"
      role="img"
      aria-label={ariaLabel}
      data-testid={testId}
    >
      <line
        x1={0}
        y1={baseline}
        x2={SPARK_WIDTH}
        y2={baseline}
        className="hw-spark-grid"
        vectorEffect="non-scaling-stroke"
      />
      {series.map((item, seriesIndex) => {
        if (item.values.length < 2) return null;
        const coords = item.values.map((value, index) =>
          pointFor(value, index, item.values.length),
        );
        const line = coords
          .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
          .join(" ");
        const first = coords[0];
        const last = coords[coords.length - 1];
        const area = `M ${first[0].toFixed(1)} ${baseline.toFixed(1)} L ${line.replace(/,/g, " ")} L ${last[0].toFixed(1)} ${baseline.toFixed(1)} Z`;
        return (
          <g key={seriesIndex} className={item.className}>
            <path d={area} className="hw-spark-area" />
            <polyline
              points={line}
              className="hw-spark-line"
              vectorEffect="non-scaling-stroke"
            />
          </g>
        );
      })}
    </svg>
  );
}

function StorageMeter({ percent, tone }: { percent: number; tone?: "warning" | "error" }) {
  const clamped = Math.min(100, Math.max(0, percent));
  return (
    <div className="hw-meter" aria-hidden="true">
      <span
        className={`hw-meter-fill${tone ? ` is-${tone}` : ""}`}
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

function diskTone(percent: number): "warning" | "error" | undefined {
  if (percent >= 90) return "error";
  if (percent >= 80) return "warning";
  return undefined;
}

export function HardwarePage() {
  const { notify, confirm } = useUi();
  const [stats, setStats] = useState<HardwareStats | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [history, setHistory] = useState<SamplePoint[]>([]);
  const prevRef = useRef<HardwareStats | null>(null);
  const fetchingRef = useRef(false);
  const [storage, setStorage] = useState<HardwareStorage | null>(null);
  const [storageLoading, setStorageLoading] = useState(true);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<TargetKey>>(new Set());
  const [cleaning, setCleaning] = useState(false);

  const loadStats = useCallback(async () => {
    if (fetchingRef.current) return;
    fetchingRef.current = true;
    try {
      const next = await adminApi.get<HardwareStats>("/hardware/stats");
      const previous = prevRef.current;
      const point: SamplePoint = {
        cpu: next.cpu.percent,
        memory: next.memory.percent,
        rxRate: 0,
        txRate: 0,
        readRate: 0,
        writeRate: 0,
      };
      if (previous) {
        const seconds = (next.sampledAtMs - previous.sampledAtMs) / 1000;
        if (seconds > 0) {
          point.rxRate = Math.max(
            0,
            (next.network.bytesRecv - previous.network.bytesRecv) / seconds,
          );
          point.txRate = Math.max(
            0,
            (next.network.bytesSent - previous.network.bytesSent) / seconds,
          );
          if (next.diskIo && previous.diskIo) {
            point.readRate = Math.max(
              0,
              (next.diskIo.readBytes - previous.diskIo.readBytes) / seconds,
            );
            point.writeRate = Math.max(
              0,
              (next.diskIo.writeBytes - previous.diskIo.writeBytes) / seconds,
            );
          }
        }
      }
      prevRef.current = next;
      setStats(next);
      setStatsError(null);
      setHistory((current) => [...current.slice(-(HISTORY_LIMIT - 1)), point]);
    } catch (err) {
      setStatsError(errorMessage(err));
    } finally {
      fetchingRef.current = false;
    }
  }, []);

  useEffect(() => {
    let timer: number | null = null;
    const start = () => {
      if (timer !== null) return;
      void loadStats();
      timer = window.setInterval(() => void loadStats(), POLL_INTERVAL_MS);
    };
    const stop = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") start();
      else stop();
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [loadStats]);

  const loadStorage = useCallback(async () => {
    setStorageLoading(true);
    setStorageError(null);
    try {
      setStorage(await adminApi.get<HardwareStorage>("/hardware/storage"));
    } catch (err) {
      setStorageError(errorMessage(err));
    } finally {
      setStorageLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStorage();
  }, [loadStorage]);

  useEffect(() => {
    if (!storage) return;
    setSelected((current) => {
      const next = new Set<TargetKey>();
      for (const key of current) {
        if (!isTargetDisabled(key, storage)) next.add(key);
      }
      return next.size === current.size ? current : next;
    });
  }, [storage]);

  function toggleTarget(key: TargetKey) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const latest = history.length > 0 ? history[history.length - 1] : null;
  const cpuValues = history.map((point) => point.cpu);
  const memoryValues = history.map((point) => point.memory);
  const rxValues = history.map((point) => point.rxRate);
  const txValues = history.map((point) => point.txRate);
  const readValues = history.map((point) => point.readRate);
  const writeValues = history.map((point) => point.writeRate);

  const dockerAvailable = Boolean(storage?.docker.available);
  const dockerImages = storage?.docker.images;
  const dockerImagesCleanable = storage?.docker.imagesCleanable;
  const dockerBuildCache = storage?.docker.buildCache;
  const dockerCleanableBytes =
    (dockerImagesCleanable?.sizeBytes ?? 0) +
    (dockerBuildCache?.cleanableBytes ?? 0);
  const backupsAvailable = Boolean(storage?.backups.available);
  const backupsCleanable = storage?.backups.cleanable;

  const targetOptions: {
    key: TargetKey;
    label: string;
    description: string;
    disabled: boolean;
  }[] = [
    {
      key: "media",
      label: "平台",
      description: !storage
        ? "未被引用的媒体文件"
        : storage.media.cleanable.count > 0
          ? `未被引用的媒体文件 · 可清理 ${storage.media.cleanable.count} 个 · ${formatBytes(storage.media.cleanable.bytes)} · 媒体目录共 ${formatBytes(storage.media.usedBytes)}`
          : `未被引用的媒体文件 · 暂无可清理 · 媒体目录共 ${formatBytes(storage.media.usedBytes)}`,
      disabled: !storage || isTargetDisabled("media", storage),
    },
    {
      key: "docker",
      label: "Docker",
      description: !storage
        ? "Docker 构建缓存与未使用镜像"
        : !dockerAvailable
          ? `Docker 构建缓存与未使用镜像 · ${storage.docker.error ?? "维护服务不可用"}`
          : `Docker 构建缓存与未使用镜像 · 可清理 ${formatBytes(dockerCleanableBytes)} · 当前镜像 ${formatBytes(dockerImages?.sizeBytes ?? 0)}、缓存 ${formatBytes(dockerBuildCache?.sizeBytes ?? 0)}`,
      disabled: !storage || isTargetDisabled("docker", storage),
    },
    {
      key: "backups",
      label: "备份",
      description: !storage
        ? "超出保留期的备份与临时目录"
        : !backupsAvailable
          ? `超出保留期的备份与临时目录 · ${storage.hostdAvailable ? "备份目录不可用" : "维护服务不可用"}`
          : `超出保留期的备份、手动快照与临时目录 · 可清理 ${backupsCleanable?.count ?? 0} 项 · ${formatBytes(backupsCleanable?.bytes ?? 0)} · 备份共 ${formatBytes(storage.backups.totalBytes ?? 0)}`,
      disabled: !storage || isTargetDisabled("backups", storage),
    },
  ];

  const knownBytes = storage
    ? storage.media.usedBytes +
      storage.database.sizeBytes +
      (dockerAvailable
        ? (dockerImages?.sizeBytes ?? 0) + (dockerBuildCache?.sizeBytes ?? 0)
        : 0) +
      (backupsAvailable ? storage.backups.totalBytes ?? 0 : 0)
    : 0;
  const otherBytes = storage ? Math.max(0, storage.disk.usedBytes - knownBytes) : 0;
  const storageRows: { label: string; bytes: number | null; detail: string }[] = storage
    ? [
        {
          label: "平台媒体",
          bytes: storage.media.usedBytes,
          detail: `${storage.media.assetCount} 个素材 · ${storage.media.fileCount} 个文件`,
        },
        {
          label: "数据库",
          bytes: storage.database.sizeBytes,
          detail: "MariaDB moyo",
        },
        {
          label: "Docker 镜像",
          bytes: dockerAvailable ? dockerImages?.sizeBytes ?? 0 : null,
          detail: dockerAvailable ? `${dockerImages?.count ?? 0} 个镜像` : "不可用",
        },
        {
          label: "Docker 构建缓存",
          bytes: dockerAvailable ? dockerBuildCache?.sizeBytes ?? 0 : null,
          detail: dockerAvailable
            ? `可清理 ${formatBytes(dockerBuildCache?.cleanableBytes ?? 0)}`
            : "不可用",
        },
        {
          label: "备份",
          bytes: backupsAvailable ? storage.backups.totalBytes ?? 0 : null,
          detail: backupsAvailable
            ? `${storage.backups.dailyCount ?? 0} 每日 · ${storage.backups.weeklyCount ?? 0} 每周 · ${storage.backups.manualCount ?? 0} 手动`
            : "不可用",
        },
        {
          label: "其他",
          bytes: otherBytes,
          detail: "系统、日志与其他卷",
        },
      ]
    : [];

  async function handleCleanup() {
    if (selected.size === 0 || cleaning) return;
    const keys = (["media", "docker", "backups"] as TargetKey[]).filter((key) =>
      selected.has(key),
    );
    const labels: Record<TargetKey, string> = {
      media: "平台未引用媒体文件",
      docker: "Docker 构建缓存与未使用镜像",
      backups: "可清理的备份与临时目录",
    };
    const confirmed = await confirm({
      title: "确认清理",
      message: `将清理：${keys.map((key) => labels[key]).join("、")}。删除后无法恢复。`,
      confirmLabel: "清理",
      cancelLabel: "取消",
      danger: true,
    });
    if (!confirmed) return;
    setCleaning(true);
    try {
      const response = await adminApi.post<CleanupResponse>("/hardware/cleanup", {
        targets: keys,
      });
      notify(`清理完成，释放 ${formatBytes(response.reclaimedBytes)}`);
      setSelected(new Set());
      await loadStorage();
    } catch (err) {
      notify(errorMessage(err), "error");
      await loadStorage();
    } finally {
      setCleaning(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="硬件管理"
        meta={
          statsError ? (
            <StatusChip tone="warning">连接中断</StatusChip>
          ) : stats ? (
            <StatusChip tone="success">实时</StatusChip>
          ) : (
            <StatusChip>加载中</StatusChip>
          )
        }
        actions={
          <button
            type="button"
            className="admin-btn admin-btn-secondary"
            onClick={() => void loadStorage()}
            disabled={storageLoading}
            data-testid="hardware-refresh"
          >
            <RefreshCw size={15} className={storageLoading ? "admin-spin" : undefined} />
            刷新存储
          </button>
        }
      />

      <div className="admin-stack">
        {statsError ? (
          <InlineNotice tone="warning">实时数据连接中断，显示最近一次采样</InlineNotice>
        ) : null}
        {!stats && !statsError ? <LoadingBlock rows={4} label="正在读取硬件状态" /> : null}

        {stats ? (
          <>
            <section className="admin-card">
              <CardHeader title="系统" icon={Cpu} />
              <div className="hw-summary-grid">
                <div className="hw-summary-item">
                  <span className="hw-summary-label">运行时间</span>
                  <span className="hw-summary-value">{formatUptime(stats.uptimeSeconds)}</span>
                </div>
                <div className="hw-summary-item">
                  <span className="hw-summary-label">负载 (1 / 5 / 15 分钟)</span>
                  <span className="hw-summary-value" data-testid="hardware-load">
                    {stats.cpu.loadAvg.map((value) => value.toFixed(2)).join(" / ")}
                  </span>
                </div>
                <div className="hw-summary-item">
                  <span className="hw-summary-label">处理核心</span>
                  <span className="hw-summary-value">{stats.cpu.cores}</span>
                </div>
                <div className="hw-summary-item">
                  <span className="hw-summary-label">平台进程内存</span>
                  <span className="hw-summary-value">{formatBytes(stats.process.rssBytes)}</span>
                </div>
                <div className="hw-summary-item">
                  <span className="hw-summary-label">内存</span>
                  <span className="hw-summary-value">
                    {formatBytes(stats.memory.usedBytes)} / {formatBytes(stats.memory.totalBytes)}
                  </span>
                </div>
              </div>
            </section>

            <div className="hw-charts">
              <section className="admin-card hw-chart-card" data-testid="hardware-chart-cpu">
                <div className="hw-chart-head">
                  <div>
                    <h2 className="hw-chart-title">CPU 使用率</h2>
                    <div className="hw-chart-sub">
                      {stats.cpu.cores} 核 · 负载{" "}
                      {stats.cpu.loadAvg.map((value) => value.toFixed(2)).join(" / ")}
                    </div>
                  </div>
                  <div className="hw-chart-value" data-testid="hardware-stat-cpu">
                    {stats.cpu.percent.toFixed(1)}%
                  </div>
                </div>
                <Sparkline
                  series={[{ values: cpuValues, className: "hw-series-accent" }]}
                  fixedMax={100}
                  ariaLabel={`CPU 使用率最近曲线，当前 ${stats.cpu.percent.toFixed(1)}%`}
                />
              </section>

              <section className="admin-card hw-chart-card" data-testid="hardware-chart-memory">
                <div className="hw-chart-head">
                  <div>
                    <h2 className="hw-chart-title">内存使用率</h2>
                    <div className="hw-chart-sub">
                      {formatBytes(stats.memory.usedBytes)} / {formatBytes(stats.memory.totalBytes)}
                      {stats.memory.swapTotalBytes > 0
                        ? ` · 交换 ${formatBytes(stats.memory.swapUsedBytes)}`
                        : ""}
                    </div>
                  </div>
                  <div className="hw-chart-value" data-testid="hardware-stat-memory">
                    {stats.memory.percent.toFixed(1)}%
                  </div>
                </div>
                <Sparkline
                  series={[{ values: memoryValues, className: "hw-series-accent" }]}
                  fixedMax={100}
                  ariaLabel={`内存使用率最近曲线，当前 ${stats.memory.percent.toFixed(1)}%`}
                />
              </section>

              <section className="admin-card hw-chart-card" data-testid="hardware-chart-network">
                <div className="hw-chart-head">
                  <div>
                    <h2 className="hw-chart-title">网络</h2>
                    <div className="hw-chart-sub hw-legend">
                      <span className="hw-legend-item hw-series-info">
                        下行 {latest ? formatRate(latest.rxRate) : "—"}
                      </span>
                      <span className="hw-legend-item hw-series-muted">
                        上行 {latest ? formatRate(latest.txRate) : "—"}
                      </span>
                    </div>
                  </div>
                </div>
                <Sparkline
                  series={[
                    { values: rxValues, className: "hw-series-info" },
                    { values: txValues, className: "hw-series-muted" },
                  ]}
                  ariaLabel="网络下行与上行速率最近曲线"
                />
              </section>

              <section className="admin-card hw-chart-card" data-testid="hardware-chart-disk-io">
                <div className="hw-chart-head">
                  <div>
                    <h2 className="hw-chart-title">磁盘读写</h2>
                    <div className="hw-chart-sub hw-legend">
                      <span className="hw-legend-item hw-series-info">
                        读取 {latest ? formatRate(latest.readRate) : "—"}
                      </span>
                      <span className="hw-legend-item hw-series-muted">
                        写入 {latest ? formatRate(latest.writeRate) : "—"}
                      </span>
                    </div>
                  </div>
                </div>
                <Sparkline
                  series={[
                    { values: readValues, className: "hw-series-info" },
                    { values: writeValues, className: "hw-series-muted" },
                  ]}
                  ariaLabel="磁盘读取与写入速率最近曲线"
                />
              </section>
            </div>
          </>
        ) : null}

        {storageError ? (
          <ErrorNotice message={storageError} onRetry={() => void loadStorage()} />
        ) : null}
        {storageLoading && !storage ? (
          <LoadingBlock rows={4} label="正在读取存储占用" />
        ) : null}

        {storage ? (
          <>
            <section className="admin-card" data-testid="hardware-storage">
              <CardHeader title="存储占用" icon={HardDrive} />
              <div className="hw-disk">
                <div className="hw-disk-head">
                  <span>磁盘用量</span>
                  <span className="hw-mono">
                    {formatBytes(storage.disk.usedBytes)} / {formatBytes(storage.disk.totalBytes)} ·{" "}
                    {storage.disk.percent.toFixed(1)}%
                  </span>
                </div>
                <StorageMeter percent={storage.disk.percent} tone={diskTone(storage.disk.percent)} />
                <div className="hw-disk-foot">剩余 {formatBytes(storage.disk.freeBytes)}</div>
              </div>
              <div className="hw-storage-list">
                {storageRows.map((row) => {
                  const percent =
                    row.bytes === null || storage.disk.totalBytes <= 0
                      ? 0
                      : (row.bytes / storage.disk.totalBytes) * 100;
                  return (
                    <div className="hw-storage-row" key={row.label}>
                      <div className="hw-storage-row-head">
                        <span className="hw-storage-label">{row.label}</span>
                        <span className="hw-storage-size hw-mono">
                          {row.bytes === null ? "—" : formatBytes(row.bytes)}
                        </span>
                      </div>
                      <div className="hw-meter hw-meter--thin" aria-hidden="true">
                        <span
                          className="hw-meter-fill"
                          style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
                        />
                      </div>
                      <div className="hw-storage-detail">{row.detail}</div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="admin-card" data-testid="hardware-cleanup">
              <CardHeader title="清理" icon={Trash2} />
              <div className="hw-cleanup-list">
                {targetOptions.map((option) => (
                  <label
                    className={`hw-cleanup-row${option.disabled ? " is-disabled" : ""}`}
                    key={option.key}
                  >
                    <input
                      type="checkbox"
                      checked={selected.has(option.key)}
                      disabled={option.disabled || cleaning}
                      onChange={() => toggleTarget(option.key)}
                      data-testid={`hardware-cleanup-${option.key}`}
                    />
                    <span className="hw-cleanup-body">
                      <span className="hw-cleanup-title">{option.label}</span>
                      <span className="hw-cleanup-desc">{option.description}</span>
                    </span>
                  </label>
                ))}
              </div>
              <div className="hw-cleanup-foot">
                <span className="hw-cleanup-hint">删除后无法恢复</span>
                <button
                  type="button"
                  className="admin-btn admin-btn-danger"
                  disabled={selected.size === 0 || cleaning}
                  onClick={() => void handleCleanup()}
                  data-testid="hardware-cleanup-submit"
                >
                  {cleaning ? (
                    <RefreshCw size={15} className="admin-spin" />
                  ) : (
                    <Trash2 size={15} />
                  )}
                  {cleaning ? "正在清理…" : "清理所选"}
                </button>
              </div>
            </section>
          </>
        ) : null}
      </div>
    </div>
  );
}
