import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, ListChecks, RefreshCw, Wallet } from "lucide-react";
import type { BulkPaymentRecord } from "../../shared/types";
import { formatDateTime, formatMoney, formatShanghaiDate } from "../../shared/format";
import { adminApi, errorMessage } from "../api";
import type { BulkMarkPaidResponse, BulkPaymentsResponse } from "../types";
import { ARCHIVE_REASON_LABELS, paymentSourceLabel } from "../labels";
import {
  EmptyState,
  ErrorNotice,
  Field,
  InlineNotice,
  LoadingBlock,
  PageHeader,
  PaymentStatusChip,
  useUi,
} from "../ui";
import "../admin-payments.css";

interface DateRange {
  from: string;
  to: string;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function defaultDateRange(): DateRange {
  const now = Date.now();
  return {
    from: formatShanghaiDate(new Date(now - 6 * 86400_000)),
    to: formatShanghaiDate(new Date(now)),
  };
}

function readDateRange(params: URLSearchParams): DateRange {
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  if (DATE_PATTERN.test(from) && DATE_PATTERN.test(to) && from <= to) {
    return { from, to };
  }
  return defaultDateRange();
}

function rangeErrorFor(range: DateRange): string | null {
  if (!range.from || !range.to) return "请选择开始日期和结束日期";
  if (range.from > range.to) return "开始日期不能晚于结束日期";
  return null;
}

export function BulkPaymentsPage() {
  const { notify, confirm } = useUi();
  const [searchParams, setSearchParams] = useSearchParams();
  const [draftRange, setDraftRange] = useState<DateRange>(() => readDateRange(searchParams));
  const [appliedRange, setAppliedRange] = useState<DateRange>(draftRange);
  const appliedRangeRef = useRef<DateRange>(draftRange);
  const [payments, setPayments] = useState<BulkPaymentRecord[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [marking, setMarking] = useState(false);

  const load = useCallback(async (range: DateRange) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        from: range.from,
        to: range.to,
      });
      const response = await adminApi.get<BulkPaymentsResponse>(
        `/payments/bulk?${params.toString()}`,
      );
      setPayments(response.payments);
      setSelectedIds(
        new Set(
          response.payments
            .filter((payment) => payment.status === "pending")
            .map((payment) => payment.paymentId),
        ),
      );
    } catch (err) {
      setError(errorMessage(err));
      setPayments([]);
      setSelectedIds(new Set());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(appliedRange);
  }, [appliedRange, load]);

  const draftRangeError = rangeErrorFor(draftRange);
  const rangeDirty =
    draftRange.from !== appliedRange.from || draftRange.to !== appliedRange.to;

  const selectablePayments = useMemo(
    () => payments.filter((payment) => payment.status === "pending"),
    [payments],
  );
  const selectedPayments = useMemo(
    () => selectablePayments.filter((payment) => selectedIds.has(payment.paymentId)),
    [selectablePayments, selectedIds],
  );
  const selectedTotalCents = useMemo(
    () => selectedPayments.reduce((total, payment) => total + payment.totalCents, 0),
    [selectedPayments],
  );
  const pendingTotalCents = useMemo(
    () => selectablePayments.reduce((total, payment) => total + payment.totalCents, 0),
    [selectablePayments],
  );
  const selectedAll =
    selectablePayments.length > 0 && selectedPayments.length === selectablePayments.length;
  const selectedSome = selectedPayments.length > 0 && !selectedAll;

  function updateRange(part: "from" | "to", value: string) {
    setDraftRange((current) => ({ ...current, [part]: value }));
  }

  function applyRange() {
    if (draftRangeError) return;
    const nextRange = { ...draftRange };
    appliedRangeRef.current = nextRange;
    setAppliedRange(nextRange);
    setSearchParams({ from: nextRange.from, to: nextRange.to }, { replace: true });
  }

  function togglePayment(paymentId: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(paymentId)) {
        next.delete(paymentId);
      } else {
        next.add(paymentId);
      }
      return next;
    });
  }

  function selectAll() {
    setSelectedIds(new Set(selectablePayments.map((payment) => payment.paymentId)));
  }

  function invertSelection() {
    setSelectedIds(
      new Set(
        selectablePayments
          .filter((payment) => !selectedIds.has(payment.paymentId))
          .map((payment) => payment.paymentId),
      ),
    );
  }

  async function markSelectedPaid() {
    if (selectedPayments.length === 0 || marking) return;
    const ok = await confirm({
      title: "批量标记已支付",
      message: [
        `将选中的 ${selectedPayments.length} 笔付款标记为已支付，合计 ${formatMoney(
          selectedTotalCents,
        )}。`,
        "服务端只更新待支付记录，已支付记录会被跳过并统计。",
        "该操作会写入审计日志。",
      ].join("\n"),
      confirmLabel: "标记已支付",
    });
    if (!ok) return;
    setMarking(true);
    try {
      const response = await adminApi.post<BulkMarkPaidResponse>(
        "/payments/bulk-mark-paid",
        { paymentIds: selectedPayments.map((payment) => payment.paymentId) },
      );
      notify(
        `已标记 ${response.updated} 笔付款为已支付，跳过 ${response.skipped} 笔已支付记录`,
      );
      await load(appliedRangeRef.current);
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setMarking(false);
    }
  }

  const backTo = `/admin/payments?${new URLSearchParams({
    from: appliedRange.from,
    to: appliedRange.to,
  }).toString()}`;

  return (
    <div>
      <PageHeader
        title="批量付款"
        meta="北京时间，含首尾两天"
        actions={
          <Link className="admin-btn admin-btn-secondary" to={backTo}>
            <ArrowLeft size={16} />
            返回付款列表
          </Link>
        }
      />

      <InlineNotice tone="warning">
        该页面包含完整被试手机号，访问与操作会写入审计日志。请勿在公共环境中展示或截图。
      </InlineNotice>

      <div className="admin-filter-bar">
        <Field label="开始日期" htmlFor="bulk-range-from" className="admin-filter-sm">
          <input
            id="bulk-range-from"
            className="admin-input"
            type="date"
            value={draftRange.from}
            onChange={(event) => updateRange("from", event.target.value)}
            data-testid="bulk-range-from"
          />
        </Field>
        <Field label="结束日期" htmlFor="bulk-range-to" className="admin-filter-sm">
          <input
            id="bulk-range-to"
            className="admin-input"
            type="date"
            value={draftRange.to}
            onChange={(event) => updateRange("to", event.target.value)}
            data-testid="bulk-range-to"
          />
        </Field>
        <div className="admin-bulk-filter-actions">
          <button
            type="button"
            className={`admin-btn ${rangeDirty ? "admin-btn-primary" : "admin-btn-secondary"}`}
            onClick={applyRange}
            disabled={draftRangeError !== null || loading}
            data-testid="bulk-refresh"
          >
            <RefreshCw size={16} className={loading ? "admin-spin" : undefined} />
            {rangeDirty ? "应用日期" : "刷新"}
          </button>
        </div>
      </div>

      {draftRangeError ? <InlineNotice tone="error">{draftRangeError}</InlineNotice> : null}

      {error ? (
        <ErrorNotice
          message={error}
          onRetry={() => void load(appliedRangeRef.current)}
        />
      ) : null}

      {!loading && payments.length > 0 ? (
        <section className="admin-bulk-summary" data-testid="bulk-summary" aria-label="付款选择汇总">
          <div className="admin-bulk-summary-stats">
            <div className="admin-bulk-stat">
              <span className="admin-bulk-stat-label">已选</span>
              <strong className="admin-bulk-stat-value">
                {selectedPayments.length}
                <span className="admin-bulk-stat-unit">笔</span>
              </strong>
            </div>
            <div
              className={`admin-bulk-stat admin-bulk-stat--total${
                selectedPayments.length === 0 ? " is-empty" : ""
              }`}
            >
              <span className="admin-bulk-stat-label">已选合计</span>
              <strong className="admin-bulk-stat-value" data-testid="bulk-selected-total">
                {formatMoney(selectedTotalCents)}
              </strong>
            </div>
            <div className="admin-bulk-stat">
              <span className="admin-bulk-stat-label">待支付合计</span>
              <strong className="admin-bulk-stat-value">{formatMoney(pendingTotalCents)}</strong>
              <span className="admin-bulk-stat-sub">{selectablePayments.length} 笔待支付</span>
            </div>
          </div>
          <div className="admin-bulk-summary-actions">
            <div className="admin-bulk-selection-links">
              <button
                type="button"
                className="admin-link-button"
                onClick={selectAll}
                disabled={selectablePayments.length === 0}
                data-testid="bulk-select-all-button"
              >
                全选
              </button>
              <button
                type="button"
                className="admin-link-button"
                onClick={invertSelection}
                disabled={selectablePayments.length === 0}
                data-testid="bulk-invert-selection"
              >
                反选
              </button>
            </div>
            <button
              type="button"
              className="admin-btn admin-btn-primary admin-bulk-mark-paid"
              onClick={() => void markSelectedPaid()}
              disabled={
                selectedPayments.length === 0 || marking || rangeDirty || loading
              }
              data-testid="bulk-mark-paid"
            >
              <ListChecks size={16} />
              {marking ? "处理中" : "标记已支付"}
            </button>
          </div>
        </section>
      ) : null}

      {loading ? (
        <LoadingBlock rows={8} label="正在加载区间付款记录" />
      ) : error ? null : payments.length === 0 ? (
        <EmptyState
          icon={Wallet}
          compact
          title="该日期区间没有付款记录"
          description="调整日期范围后刷新。"
        />
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table admin-bulk-table">
            <thead>
              <tr>
                <th className="admin-bulk-check-head">
                  <input
                    type="checkbox"
                    aria-label="全选待支付记录"
                    checked={selectedAll}
                    ref={(node) => {
                      if (node) node.indeterminate = selectedSome;
                    }}
                    onChange={(event) => {
                      if (event.target.checked) {
                        selectAll();
                      } else {
                        setSelectedIds(new Set());
                      }
                    }}
                    disabled={selectablePayments.length === 0}
                    data-testid="bulk-select-all"
                  />
                </th>
                <th>参与者</th>
                <th>房间</th>
                <th className="admin-num">金额</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((payment) => {
                const selectable = payment.status === "pending";
                return (
                  <tr
                    key={payment.paymentId}
                    data-testid={`bulk-payment-row-${payment.paymentId}`}
                  >
                    <td className="admin-bulk-check-cell">
                      <input
                        type="checkbox"
                        aria-label={`选择 ${payment.name} 的付款`}
                        checked={selectable && selectedIds.has(payment.paymentId)}
                        disabled={!selectable}
                        onChange={() => togglePayment(payment.paymentId)}
                        data-testid={`bulk-payment-checkbox-${payment.paymentId}`}
                      />
                    </td>
                    <td>
                      <div className="admin-cell-stack">
                        <span className="admin-bulk-name">{payment.name}</span>
                        <span className="admin-mono admin-bulk-phone">
                          {payment.alipayPhone ?? payment.phone}
                        </span>
                        {payment.alipayPhone === null ? (
                          <span className="admin-cell-sub">
                            未录入支付宝手机号，显示登录手机号
                          </span>
                        ) : null}
                        {(payment.source ?? "computed") !== "computed" ? (
                          <span className="admin-cell-sub">
                            {paymentSourceLabel(payment.source)}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td>
                      <div className="admin-cell-stack">
                        <span className="admin-nowrap">
                          {formatDateTime(payment.roomStartsAt)}
                        </span>
                        <span className="admin-cell-sub">
                          {payment.archiveReason
                            ? ARCHIVE_REASON_LABELS[payment.archiveReason]
                            : "—"}
                        </span>
                      </div>
                    </td>
                    <td className="admin-amount admin-total">
                      {formatMoney(payment.totalCents)}
                    </td>
                    <td>
                      <div className="admin-cell-stack admin-bulk-status">
                        <PaymentStatusChip status={payment.status} />
                        {payment.paidAt ? (
                          <span className="admin-cell-sub admin-nowrap">
                            支付 {formatDateTime(payment.paidAt)}
                          </span>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
