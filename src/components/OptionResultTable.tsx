import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import type { OptionTableRow, VolatilityCondition } from '../types/optionTable';

export type SortField =
  | 'symbol'
  | 'underlyingPrice'
  | 'conditionStatus'
  | 'st14Direction'
  | 'atmImpliedVolatility'
  | 'hv10'
  | 'hv30'
  | 'ivRank'
  | 'ivPercentile'
  | 'monthlyPcr'
  | 'futuresOiDelta'
  | 'monthlyPutOiDelta'
  | 'monthlyCallOiDelta'
  | 'rsi14'
  | 'adx14'
  | 'chop14'
  | 'earningsInProgress'
  | 'nextEarningsDisplay'
  | 'action';

export type SortDirection = 'asc' | 'desc';

interface OptionResultTableProps {
  rows: OptionTableRow[];
  sortField: SortField;
  sortDirection: SortDirection;
  onSort: (field: SortField) => void;
  selectedSymbol: string | null;
  onSelectRow: (row: OptionTableRow) => void;
}

const CONDITION_RANK: Record<VolatilityCondition, number> = {
  'Rich Volatility': 5,
  'Elevated Volatility': 4,
  Neutral: 3,
  'Subdued Volatility': 2,
  'Low Volatility': 1,
};

export function getConditionTextClass(status: VolatilityCondition): string {
  switch (status) {
    case 'Rich Volatility':
      return 'text-rose-700';
    case 'Elevated Volatility':
      return 'text-amber-700';
    case 'Neutral':
      return 'text-slate-700';
    case 'Subdued Volatility':
      return 'text-sky-700';
    case 'Low Volatility':
      return 'text-emerald-700';
  }
}

function compareNullableNumbers(
  a: number | null | undefined,
  b: number | null | undefined,
  factor: number,
): number {
  const aValid = typeof a === 'number' && Number.isFinite(a);
  const bValid = typeof b === 'number' && Number.isFinite(b);
  if (!aValid && !bValid) return 0;
  if (!aValid) return 1;
  if (!bValid) return -1;
  return (a - b) * factor;
}

export function sortOptionRows(
  rows: OptionTableRow[],
  field: SortField,
  direction: SortDirection,
): OptionTableRow[] {
  const factor = direction === 'asc' ? 1 : -1;
  return rows.slice().sort((a, b) => {
    // Keep Fyers-scanned rows above pending rows when sorting by scan-derived metrics
    if (
      field !== 'symbol' &&
      field !== 'underlyingPrice' &&
      field !== 'earningsInProgress' &&
      field !== 'nextEarningsDisplay' &&
      a.scanned !== b.scanned
    ) {
      return a.scanned ? -1 : 1;
    }

    switch (field) {
      case 'symbol':
        return a.symbol.localeCompare(b.symbol) * factor;
      case 'underlyingPrice':
        return (a.underlyingPrice - b.underlyingPrice) * factor;
      case 'conditionStatus':
        return (CONDITION_RANK[a.conditionStatus] - CONDITION_RANK[b.conditionStatus]) * factor;
      case 'st14Direction': {
        const rank = (dir: OptionTableRow['st14Direction']) =>
          dir === 'BULLISH' ? 2 : dir === 'BEARISH' ? 1 : 0;
        return (rank(a.st14Direction) - rank(b.st14Direction)) * factor;
      }
      case 'atmImpliedVolatility':
        return (a.atmImpliedVolatility - b.atmImpliedVolatility) * factor;
      case 'hv10':
        return (a.hv10 - b.hv10) * factor;
      case 'hv30':
        return (a.hv30 - b.hv30) * factor;
      case 'ivRank':
        return (a.ivRank - b.ivRank) * factor;
      case 'ivPercentile':
        return (a.ivPercentile - b.ivPercentile) * factor;
      case 'monthlyPcr':
        return compareNullableNumbers(a.monthlyPcr, b.monthlyPcr, factor);
      case 'futuresOiDelta':
        return compareNullableNumbers(a.futuresOiDelta, b.futuresOiDelta, factor);
      case 'monthlyPutOiDelta':
        return compareNullableNumbers(a.monthlyPutOiDelta, b.monthlyPutOiDelta, factor);
      case 'monthlyCallOiDelta':
        return compareNullableNumbers(a.monthlyCallOiDelta, b.monthlyCallOiDelta, factor);
      case 'rsi14':
        return compareNullableNumbers(a.rsi14, b.rsi14, factor);
      case 'adx14':
        return compareNullableNumbers(a.adx14, b.adx14, factor);
      case 'chop14':
        return compareNullableNumbers(a.chop14, b.chop14, factor);
      case 'earningsInProgress':
        return a.earningsInProgress.localeCompare(b.earningsInProgress) * factor;
      case 'nextEarningsDisplay':
        return a.nextEarningsDisplay.localeCompare(b.nextEarningsDisplay) * factor;
      case 'action':
        return a.action.localeCompare(b.action) * factor;
    }
  });
}

function formatCompactOi(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e7) return `${(abs / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e5) return `${(abs / 1e5).toFixed(2)} L`;
  if (abs >= 1e3) return `${(abs / 1e3).toFixed(1)} K`;
  return abs.toLocaleString('en-IN');
}

function OiDeltaCell({
  totalOi,
  deltaOi,
  changePct,
}: {
  totalOi: number | null | undefined;
  deltaOi: number | null | undefined;
  changePct: number | null | undefined;
}) {
  const hasTotal = typeof totalOi === 'number' && Number.isFinite(totalOi);
  const hasDelta = typeof deltaOi === 'number' && Number.isFinite(deltaOi);
  if (!hasTotal && !hasDelta) {
    return <span className="text-slate-400">—</span>;
  }

  const deltaColor = !hasDelta
    ? 'text-slate-400'
    : deltaOi > 0
      ? 'text-emerald-700'
      : deltaOi < 0
        ? 'text-rose-700'
        : 'text-slate-500';
  const sign = hasDelta ? (deltaOi > 0 ? '+' : deltaOi < 0 ? '-' : '') : '';
  const pctStr =
    typeof changePct === 'number' && Number.isFinite(changePct)
      ? ` (${changePct > 0 ? '+' : ''}${changePct.toFixed(1)}%)`
      : '';

  return (
    <>
      <div className="text-slate-900 font-medium">
        {hasTotal ? formatCompactOi(totalOi) : '—'}
      </div>
      <div className={`text-[11px] font-mono tabular-nums font-medium ${deltaColor}`}>
        {hasDelta ? `Δ ${sign}${formatCompactOi(deltaOi)}${pctStr}` : 'Δ —'}
      </div>
    </>
  );
}

function DeltaLine({
  delta,
  decimals = 2,
  suffix = '',
  prefix = '',
}: {
  delta: number | null | undefined;
  decimals?: number;
  suffix?: string;
  prefix?: string;
}) {
  if (typeof delta !== 'number' || !Number.isFinite(delta)) {
    return <div className="text-[11px] font-mono tabular-nums text-slate-400">Δ —</div>;
  }
  const colorClass =
    delta > 0 ? 'text-emerald-700' : delta < 0 ? 'text-rose-700' : 'text-slate-500';
  const sign = delta > 0 ? '+' : delta < 0 ? '-' : '';
  const absFormatted = Math.abs(delta).toFixed(decimals);
  return (
    <div className={`text-[11px] font-mono tabular-nums font-medium ${colorClass}`}>
      Δ {sign}
      {prefix}
      {absFormatted}
      {suffix}
    </div>
  );
}

function SortIcon({
  active,
  direction,
}: {
  active: boolean;
  direction: SortDirection;
}) {
  if (!active) {
    return <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />;
  }
  return direction === 'asc' ? (
    <ArrowUp className="h-3.5 w-3.5 text-sky-600" aria-hidden="true" />
  ) : (
    <ArrowDown className="h-3.5 w-3.5 text-sky-600" aria-hidden="true" />
  );
}

export function OptionResultTable({
  rows,
  sortField,
  sortDirection,
  onSort,
  selectedSymbol,
  onSelectRow,
}: OptionResultTableProps) {
  const topScrollRef = useRef<HTMLDivElement | null>(null);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const syncingSourceRef = useRef<'top' | 'bottom' | null>(null);
  const [tableScrollWidth, setTableScrollWidth] = useState(0);

  useEffect(() => {
    const tableEl = tableRef.current;
    const containerEl = tableScrollRef.current;
    if (!tableEl || !containerEl) return;

    const updateWidth = () => {
      setTableScrollWidth(tableEl.scrollWidth);
    };
    updateWidth();

    const observer = new ResizeObserver(updateWidth);
    observer.observe(tableEl);
    observer.observe(containerEl);
    return () => observer.disconnect();
  }, [rows.length]);

  const handleTopScroll = () => {
    const topEl = topScrollRef.current;
    const bottomEl = tableScrollRef.current;
    if (!topEl || !bottomEl) return;
    if (syncingSourceRef.current === 'bottom') {
      syncingSourceRef.current = null;
      return;
    }
    syncingSourceRef.current = 'top';
    bottomEl.scrollLeft = topEl.scrollLeft;
    requestAnimationFrame(() => {
      if (syncingSourceRef.current === 'top') syncingSourceRef.current = null;
    });
  };

  const handleBottomScroll = () => {
    const topEl = topScrollRef.current;
    const bottomEl = tableScrollRef.current;
    if (!topEl || !bottomEl) return;
    if (syncingSourceRef.current === 'top') {
      syncingSourceRef.current = null;
      return;
    }
    syncingSourceRef.current = 'bottom';
    topEl.scrollLeft = bottomEl.scrollLeft;
    requestAnimationFrame(() => {
      if (syncingSourceRef.current === 'bottom') syncingSourceRef.current = null;
    });
  };

  const renderHeaderButton = (
    label: string,
    field: SortField,
    align: 'left' | 'right' = 'left',
  ) => (
    <button
      type="button"
      onClick={() => onSort(field)}
      className={`inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 hover:text-slate-950 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 rounded px-1 py-0.5 ${
        align === 'right' ? 'ml-auto' : ''
      }`}
    >
      <span>{label}</span>
      <SortIcon active={sortField === field} direction={sortDirection} />
    </button>
  );

  return (
    <div className="border border-slate-200 rounded-lg bg-white overflow-hidden shadow-xs">
      {/* Synchronized Top Horizontal Scrollbar */}
      <div
        ref={topScrollRef}
        onScroll={handleTopScroll}
        aria-label="Top horizontal table scrollbar"
        className="overflow-x-auto overflow-y-hidden border-b border-slate-200 bg-slate-50 h-3.5"
      >
        <div
          style={{ width: tableScrollWidth > 0 ? `${tableScrollWidth}px` : '100%' }}
          className="h-px"
        />
      </div>

      <div
        ref={tableScrollRef}
        onScroll={handleBottomScroll}
        className="overflow-x-auto"
      >
        <table ref={tableRef} className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50">
              <th className="py-2.5 px-3 text-left sticky left-0 bg-slate-50 z-10 border-r border-slate-200/80">
                {renderHeaderButton('Stock Name', 'symbol', 'left')}
              </th>
              <th className="py-2.5 px-3 text-right">
                {renderHeaderButton('Underlying Price', 'underlyingPrice', 'right')}
              </th>
              <th className="py-2.5 px-3 text-left">
                {renderHeaderButton('Condition Eval status', 'conditionStatus', 'left')}
              </th>
              <th className="py-2.5 px-3 text-left">
                {renderHeaderButton('ST(14,3,3)', 'st14Direction', 'left')}
              </th>
              <th className="py-2.5 px-3 text-right">
                {renderHeaderButton('ATM IV', 'atmImpliedVolatility', 'right')}
              </th>
              <th className="py-2.5 px-3 text-right">
                {renderHeaderButton('HV (10)', 'hv10', 'right')}
              </th>
              <th className="py-2.5 px-3 text-right">
                {renderHeaderButton('HV (30)', 'hv30', 'right')}
              </th>
              <th className="py-2.5 px-3 text-right">
                {renderHeaderButton('IVR', 'ivRank', 'right')}
              </th>
              <th className="py-2.5 px-3 text-right">
                {renderHeaderButton('IVP', 'ivPercentile', 'right')}
              </th>
              <th className="py-2.5 px-3 text-right">
                {renderHeaderButton('Monthly PCR', 'monthlyPcr', 'right')}
              </th>
              <th className="py-2.5 px-3 text-right">
                {renderHeaderButton('Fut OI Δ', 'futuresOiDelta', 'right')}
              </th>
              <th className="py-2.5 px-3 text-right">
                {renderHeaderButton('Put OI Δ (M)', 'monthlyPutOiDelta', 'right')}
              </th>
              <th className="py-2.5 px-3 text-right">
                {renderHeaderButton('Call OI Δ (M)', 'monthlyCallOiDelta', 'right')}
              </th>
              <th className="py-2.5 px-3 text-right">
                {renderHeaderButton('RSI(14) D', 'rsi14', 'right')}
              </th>
              <th className="py-2.5 px-3 text-right">
                {renderHeaderButton('ADX(14) D', 'adx14', 'right')}
              </th>
              <th className="py-2.5 px-3 text-right">
                {renderHeaderButton('Chop(14) D', 'chop14', 'right')}
              </th>
              <th className="py-2.5 px-3 text-left">
                {renderHeaderButton('Action', 'action', 'left')}
              </th>
              <th className="py-2.5 px-3 text-left text-xs font-semibold text-slate-700 whitespace-nowrap">
                Option Strategy
              </th>
              <th className="py-2.5 px-3 text-left">
                {renderHeaderButton('Earnings Now', 'earningsInProgress', 'left')}
              </th>
              <th className="py-2.5 px-3 text-left">
                {renderHeaderButton('Next Earnings Time', 'nextEarningsDisplay', 'left')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-[13px]">
            {rows.map((row) => {
              const isSelected = selectedSymbol === row.symbol;
              const condColor = row.scanned
                ? getConditionTextClass(row.conditionStatus)
                : 'text-slate-400';
              const earningsClass =
                row.earningsInProgress === 'Yes'
                  ? 'text-amber-700 font-semibold'
                  : row.earningsInProgress === 'N/A (Index)'
                    ? 'text-slate-400'
                    : 'text-slate-700';
              const nextEarningsClass =
                row.nextEarningsConfirmed === true
                  ? 'text-sky-700 font-medium'
                  : row.nextEarningsConfirmed === null
                    ? 'text-slate-400'
                    : 'text-slate-600';

              const priceDeltaSign =
                row.underlyingPriceDelta !== null && row.underlyingPriceDelta > 0
                  ? '+'
                  : row.underlyingPriceDelta !== null && row.underlyingPriceDelta < 0
                    ? '-'
                    : '';
              const priceDeltaColor =
                (row.underlyingPriceDelta ?? row.changePct) >= 0
                  ? 'text-emerald-700'
                  : 'text-rose-700';

              const rsiColor =
                row.rsi14 === null
                  ? 'text-slate-400'
                  : row.rsi14 >= 70
                    ? 'text-rose-700 font-semibold'
                    : row.rsi14 <= 30
                      ? 'text-emerald-700 font-semibold'
                      : 'text-slate-900 font-medium';

              const adxColor =
                row.adx14 === null
                  ? 'text-slate-400'
                  : row.adx14 >= 25
                    ? 'text-sky-700 font-semibold'
                    : 'text-slate-800 font-medium';

              const chopColor =
                row.chop14 === null
                  ? 'text-slate-400'
                  : row.chop14 >= 61.8
                    ? 'text-amber-700 font-semibold'
                    : row.chop14 <= 38.2
                      ? 'text-emerald-700 font-semibold'
                      : 'text-slate-800 font-medium';

              return (
                <tr
                  key={row.symbol}
                  onClick={() => onSelectRow(row)}
                  className={`group cursor-pointer transition-colors ${
                    isSelected ? 'bg-sky-50' : 'hover:bg-slate-50'
                  }`}
                >
                  <td
                    className={`py-2.5 px-3 whitespace-nowrap sticky left-0 z-10 border-r border-slate-200/80 transition-colors ${
                      isSelected ? 'bg-sky-50' : 'bg-white group-hover:bg-slate-50'
                    }`}
                  >
                    <div className="font-semibold text-slate-900">{row.symbol}</div>
                    <div className="text-[11px] text-slate-500">
                      Lot {row.lotSize} ·{' '}
                      {row.optionExpiryDate &&
                      row.futuresExpiryDate &&
                      row.optionExpiryDate !== row.futuresExpiryDate
                        ? `Opt ${row.optionExpiryDate} · Fut ${row.futuresExpiryDate}`
                        : `Exp ${row.futuresExpiryDate || row.nearestExpiry}`}
                      {row.scanned ? ` · IV/HV10 ${row.ivHvRatio.toFixed(2)}` : ''}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {row.underlyingPrice > 0 ? (
                      <>
                        <div className="text-slate-900 font-medium">
                          {row.underlyingPrice.toLocaleString('en-IN', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </div>
                        <div className={`text-[11px] font-medium ${priceDeltaColor}`}>
                          {row.underlyingPriceDelta !== null
                            ? `Δ ${priceDeltaSign}₹${Math.abs(row.underlyingPriceDelta).toFixed(2)} (${row.changePct >= 0 ? '+' : ''}${row.changePct.toFixed(2)}%)`
                            : `${row.changePct >= 0 ? '+' : ''}${row.changePct.toFixed(2)}%`}
                        </div>
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    {row.scanned ? (
                      <>
                        <div className={`font-semibold ${condColor}`}>
                          {row.conditionStatus}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {row.conditionSubtitle} ·{' '}
                          <span
                            className={
                              row.strictRuleMatch
                                ? 'text-emerald-700 font-medium'
                                : 'text-amber-700 font-medium'
                            }
                          >
                            {row.strictRuleMatch ? 'Strict Match' : 'Nearest'}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="text-xs text-slate-400">Awaiting Fyers Scan</div>
                    )}
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    {row.st14Direction ? (
                      <>
                        <div
                          className={`text-xs font-semibold ${
                            row.st14Direction === 'BULLISH'
                              ? 'text-emerald-700'
                              : 'text-rose-700'
                          }`}
                        >
                          {row.st14Direction === 'BULLISH' ? '▲ Bullish' : '▼ Bearish'}
                        </div>
                        {row.st14Value !== null && (
                          <div className="text-[11px] font-mono tabular-nums text-slate-500">
                            {row.st14Value.toLocaleString('en-IN', {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </div>
                        )}
                      </>
                    ) : (
                      <span className="text-slate-400 text-xs">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {row.scanned ? (
                      <>
                        <div className="text-slate-900 font-medium">
                          {row.atmImpliedVolatility.toFixed(2)}%
                        </div>
                        <DeltaLine delta={row.atmIvDelta} decimals={2} />
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {row.scanned ? (
                      <>
                        <div className="text-slate-800 font-medium">{row.hv10.toFixed(2)}%</div>
                        <DeltaLine delta={row.hv10Delta} decimals={2} />
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {row.scanned ? (
                      <>
                        <div className="text-slate-800 font-medium">{row.hv30.toFixed(2)}%</div>
                        <DeltaLine delta={row.hv30Delta} decimals={2} />
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {row.scanned ? (
                      <>
                        <div className="text-slate-900 font-medium">{row.ivRank.toFixed(1)}</div>
                        <DeltaLine delta={row.ivRankDelta} decimals={1} />
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {row.scanned ? (
                      <>
                        <div className="text-slate-800 font-medium">
                          {row.ivPercentile.toFixed(1)}%
                        </div>
                        <DeltaLine delta={row.ivPercentileDelta} decimals={1} />
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {row.monthlyPcr !== null ? (
                      <>
                        <div
                          className={
                            row.monthlyPcr >= 1.2
                              ? 'text-emerald-700 font-semibold'
                              : row.monthlyPcr <= 0.7
                                ? 'text-rose-700 font-semibold'
                                : 'text-slate-900 font-medium'
                          }
                        >
                          {row.monthlyPcr.toFixed(2)}
                        </div>
                        <DeltaLine delta={row.monthlyPcrDelta} decimals={2} />
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    <OiDeltaCell
                      totalOi={row.futuresOi}
                      deltaOi={row.futuresOiDelta}
                      changePct={row.futuresOiChangePct}
                    />
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    <OiDeltaCell
                      totalOi={row.monthlyPutOi}
                      deltaOi={row.monthlyPutOiDelta}
                      changePct={row.monthlyPutOiChangePct}
                    />
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    <OiDeltaCell
                      totalOi={row.monthlyCallOi}
                      deltaOi={row.monthlyCallOiDelta}
                      changePct={row.monthlyCallOiChangePct}
                    />
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {row.rsi14 !== null ? (
                      <>
                        <div className={rsiColor}>{row.rsi14.toFixed(1)}</div>
                        <DeltaLine delta={row.rsi14Delta} decimals={1} />
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {row.adx14 !== null ? (
                      <>
                        <div className={adxColor}>{row.adx14.toFixed(1)}</div>
                        <DeltaLine delta={row.adx14Delta} decimals={1} />
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {row.chop14 !== null ? (
                      <>
                        <div className={chopColor}>{row.chop14.toFixed(1)}</div>
                        <DeltaLine delta={row.chop14Delta} decimals={1} />
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className={`py-2.5 px-3 font-semibold whitespace-nowrap ${condColor}`}>
                    {row.scanned ? row.action : <span className="text-slate-400 font-normal">—</span>}
                  </td>
                  <td className="py-2.5 px-3 text-slate-800 min-w-[230px]">
                    {row.scanned ? (
                      <div className="flex items-center justify-between gap-2">
                        <span>{row.optionStrategy}</span>
                        <span className="text-[11px] font-semibold text-sky-700 whitespace-nowrap">
                          Strikes →
                        </span>
                      </div>
                    ) : (
                      <span className="text-xs font-medium text-sky-700">
                        View Strategy →
                      </span>
                    )}
                  </td>
                  <td className={`py-2.5 px-3 whitespace-nowrap ${earningsClass}`}>
                    {row.earningsInProgress === 'Yes' ? 'Yes (Active)' : row.earningsInProgress}
                  </td>
                  <td className={`py-2.5 px-3 whitespace-nowrap ${nextEarningsClass}`}>
                    {row.nextEarningsDisplay}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
