import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { getConditionTextClass } from './OptionResultTable';
import { safeJsonFetch } from '../lib/safeJsonFetch';
import type {
  OptionTableRow,
  StockStrategyResponse,
  StrategyBlueprint,
} from '../types/optionTable';

interface StockStrategyPageProps {
  row: OptionTableRow | null;
  availableRows: OptionTableRow[];
  isConnected: boolean;
  onSelectSymbol: (symbol: string) => void;
  onBack: () => void;
  onConnectFyers: () => void;
}

function formatCurrency(val: number): string {
  const abs = Math.abs(val);
  const formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
  return val < 0 ? `-₹${formatted}` : `₹${formatted}`;
}

function PayoffChart({
  strategy,
  spotPrice,
}: {
  strategy: StrategyBlueprint;
  spotPrice: number;
}) {
  const points = strategy.payoffCurve;
  if (points.length < 2) return null;

  const width = 760;
  const height = 240;
  const padLeft = 64;
  const padRight = 24;
  const padTop = 24;
  const padBottom = 34;

  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const minX = points[0].underlying;
  const maxX = points[points.length - 1].underlying;
  const xSpan = Math.max(1, maxX - minX);

  const pnls = points.map((p) => p.pnlPerLot);
  const rawMinY = Math.min(0, ...pnls);
  const rawMaxY = Math.max(0, ...pnls);
  const yPad = Math.max(500, (rawMaxY - rawMinY) * 0.12);
  const minY = rawMinY - yPad;
  const maxY = rawMaxY + yPad;
  const ySpan = Math.max(1, maxY - minY);

  const toX = (x: number) => padLeft + ((x - minX) / xSpan) * plotW;
  const toY = (y: number) => padTop + ((maxY - y) / ySpan) * plotH;

  const zeroY = toY(0);
  const spotX = toX(Math.max(minX, Math.min(maxX, spotPrice)));

  const linePath = points
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${toX(pt.underlying).toFixed(1)} ${toY(pt.pnlPerLot).toFixed(1)}`)
    .join(' ');

  const firstX = toX(points[0].underlying).toFixed(1);
  const lastX = toX(points[points.length - 1].underlying).toFixed(1);
  const areaPath = `${linePath} L ${lastX} ${zeroY.toFixed(1)} L ${firstX} ${zeroY.toFixed(1)} Z`;

  return (
    <div className="w-full overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto min-w-[540px]"
        role="img"
        aria-label={`Expiry payoff diagram for ${strategy.name}`}
      >
        <defs>
          <clipPath id={`profit-clip-${strategy.id}`}>
            <rect x={padLeft} y={padTop} width={plotW} height={Math.max(0, zeroY - padTop)} />
          </clipPath>
          <clipPath id={`loss-clip-${strategy.id}`}>
            <rect
              x={padLeft}
              y={zeroY}
              width={plotW}
              height={Math.max(0, padTop + plotH - zeroY)}
            />
          </clipPath>
        </defs>

        {/* Horizontal Zero Line */}
        <line
          x1={padLeft}
          y1={zeroY}
          x2={padLeft + plotW}
          y2={zeroY}
          stroke="#94a3b8"
          strokeWidth="1"
          strokeDasharray="4 4"
        />

        {/* Current Spot Marker */}
        <line
          x1={spotX}
          y1={padTop}
          x2={spotX}
          y2={padTop + plotH}
          stroke="#0284c7"
          strokeWidth="1.2"
          strokeDasharray="3 3"
        />
        <text
          x={spotX}
          y={padTop - 6}
          textAnchor="middle"
          fill="#0369a1"
          fontSize="10"
          fontWeight="600"
          fontFamily="JetBrains Mono, monospace"
        >
          Spot {spotPrice.toFixed(0)}
        </text>

        {/* Shaded Profit & Loss Regions */}
        <path
          d={areaPath}
          fill="#10b981"
          fillOpacity="0.18"
          clipPath={`url(#profit-clip-${strategy.id})`}
        />
        <path
          d={areaPath}
          fill="#f43f5e"
          fillOpacity="0.16"
          clipPath={`url(#loss-clip-${strategy.id})`}
        />

        {/* Payoff Line */}
        <path d={linePath} fill="none" stroke="#0f172a" strokeWidth="2.2" />

        {/* Leg Strike Markers */}
        {strategy.legs.map((leg, i) => {
          const lx = toX(leg.strike);
          if (lx < padLeft || lx > padLeft + plotW) return null;
          const color = leg.side === 'SELL' ? '#e11d48' : '#059669';
          return (
            <g key={`${leg.strike}-${leg.optionType}-${leg.side}-${i}`}>
              <line
                x1={lx}
                y1={padTop + 8}
                x2={lx}
                y2={padTop + plotH}
                stroke={color}
                strokeOpacity="0.45"
                strokeWidth="1"
              />
              <circle cx={lx} cy={zeroY} r="3.5" fill={color} />
            </g>
          );
        })}

        {/* Axis Labels */}
        <text
          x={padLeft - 8}
          y={zeroY + 3}
          textAnchor="end"
          fill="#475569"
          fontSize="10"
          fontFamily="JetBrains Mono, monospace"
        >
          ₹0
        </text>
        <text
          x={padLeft - 8}
          y={padTop + 10}
          textAnchor="end"
          fill="#047857"
          fontSize="10"
          fontWeight="600"
          fontFamily="JetBrains Mono, monospace"
        >
          {formatCurrency(Math.round(rawMaxY))}
        </text>
        <text
          x={padLeft - 8}
          y={padTop + plotH}
          textAnchor="end"
          fill="#be123c"
          fontSize="10"
          fontWeight="600"
          fontFamily="JetBrains Mono, monospace"
        >
          {formatCurrency(Math.round(rawMinY))}
        </text>

        <text
          x={padLeft}
          y={height - 10}
          textAnchor="start"
          fill="#475569"
          fontSize="10"
          fontFamily="JetBrains Mono, monospace"
        >
          {minX.toFixed(0)}
        </text>
        <text
          x={padLeft + plotW}
          y={height - 10}
          textAnchor="end"
          fill="#475569"
          fontSize="10"
          fontFamily="JetBrains Mono, monospace"
        >
          {maxX.toFixed(0)}
        </text>
      </svg>
    </div>
  );
}

export function StockStrategyPage({
  row,
  availableRows,
  isConnected,
  onSelectSymbol,
  onBack,
  onConnectFyers,
}: StockStrategyPageProps) {
  const [data, setData] = useState<StockStrategyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedStrategyId, setSelectedStrategyId] = useState<string>('');

  // Optional custom override inputs to test predictable strike shifts across regimes
  const [customIv, setCustomIv] = useState<string>(
    row && row.scanned && row.atmImpliedVolatility > 0
      ? row.atmImpliedVolatility.toFixed(2)
      : '',
  );
  const [customHv10, setCustomHv10] = useState<string>(
    row && row.scanned && row.hv10 > 0 ? row.hv10.toFixed(2) : '',
  );
  const [customIvRank, setCustomIvRank] = useState<string>(
    row && row.scanned ? row.ivRank.toFixed(1) : '',
  );
  const [customIvp, setCustomIvp] = useState<string>(
    row && row.scanned ? row.ivPercentile.toFixed(1) : '',
  );

  const loadStrategy = useCallback(
    async (
      overrideIv?: number,
      overrideHv?: number,
      overrideRank?: number,
      overrideIvp?: number,
    ) => {
      if (!row) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        const useIv =
          overrideIv ??
          (row.scanned && row.atmImpliedVolatility > 0 ? row.atmImpliedVolatility : undefined);
        const useHv =
          overrideHv ?? (row.scanned && row.hv10 > 0 ? row.hv10 : undefined);
        const useRank = overrideRank ?? (row.scanned ? row.ivRank : undefined);
        const useIvp = overrideIvp ?? (row.scanned ? row.ivPercentile : undefined);

        if (useIv && useIv > 0) params.set('atmIv', String(useIv));
        if (useHv && useHv > 0) params.set('hv10', String(useHv));
        if (row.scanned && row.hv30 > 0) params.set('hv30', String(row.hv30));
        if (useRank !== undefined) params.set('ivRank', String(useRank));
        if (useIvp !== undefined) params.set('ivPercentile', String(useIvp));
        if (row.underlyingPrice > 0) {
          params.set('spot', String(row.underlyingPrice));
          params.set('changePct', String(row.changePct));
        }

        const qs = params.toString();
        const url = `/api/strategy/${encodeURIComponent(row.symbol)}${qs ? `?${qs}` : ''}`;
        const res = await safeJsonFetch<StockStrategyResponse>(url, {
          credentials: 'include',
        });
        if (!res.ok || !res.data) {
          throw new Error(res.errorMessage || 'Failed to construct option strategy');
        }
        setData(res.data);
        setSelectedStrategyId(res.data.strategies[0]?.id || '');
        setCustomIv(res.data.atmImpliedVolatility.toFixed(2));
        setCustomHv10(res.data.hv10.toFixed(2));
        setCustomIvRank(res.data.ivRank.toFixed(1));
        setCustomIvp(res.data.ivPercentile.toFixed(1));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load option strategy');
      } finally {
        setLoading(false);
      }
    },
    [row],
  );

  useEffect(() => {
    loadStrategy();
  }, [loadStrategy]);

  const handleApplyOverrides = (e: FormEvent) => {
    e.preventDefault();
    const ivNum = Number(customIv);
    const hvNum = Number(customHv10);
    const rankNum = Number(customIvRank);
    const ivpNum = Number(customIvp);
    if (!Number.isFinite(ivNum) || ivNum <= 0 || !Number.isFinite(hvNum) || hvNum <= 0) {
      return;
    }
    loadStrategy(
      ivNum,
      hvNum,
      Number.isFinite(rankNum) ? rankNum : undefined,
      Number.isFinite(ivpNum) ? ivpNum : undefined,
    );
  };

  if (!row) {
    return (
      <div className="border border-slate-200 rounded-lg bg-white px-6 py-12 text-center space-y-3 shadow-xs">
        <p className="text-sm text-slate-700">
          Loading Nifty F&amp;O stocks to build your Prediction Option Strategy...
        </p>
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors"
        >
          Return to Scanner
        </button>
      </div>
    );
  }

  const activeStrategy =
    data?.strategies.find((s) => s.id === selectedStrategyId) || data?.strategies[0] || null;

  const sellLegs = activeStrategy?.legs.filter((l) => l.side === 'SELL') ?? [];
  const buyLegs = activeStrategy?.legs.filter((l) => l.side === 'BUY') ?? [];

  return (
    <div className="space-y-6">
      {/* Breadcrumb / Back Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Scanner</span>
          </button>
          <div>
            <h1 className="text-xl font-bold text-slate-950 tracking-tight">
              {row.symbol} — Predictable Option Strategy
            </h1>
            <p className="text-xs text-slate-600">
              {row.companyName} · Lot Size {row.lotSize.toLocaleString('en-IN')} · Forthcoming Futures Expiry{' '}
              {data?.nearestExpiry || row.nearestExpiry}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {availableRows.length > 0 && (
            <select
              aria-label="Select Nifty F&O stock for strategy"
              value={row.symbol}
              onChange={(e) => onSelectSymbol(e.target.value)}
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-900 focus:border-sky-600 focus:outline-none max-w-[240px]"
            >
              {availableRows.map((item) => (
                <option key={item.symbol} value={item.symbol}>
                  {item.symbol}
                  {item.scanned ? ` · ${item.conditionStatus} (${item.ivHvRatio.toFixed(2)})` : ''}
                </option>
              ))}
            </select>
          )}
          {!isConnected && (
            <button
              type="button"
              onClick={onConnectFyers}
              className="px-3 py-1.5 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-700 transition-colors whitespace-nowrap"
            >
              Connect Fyers for Live Option LTP
            </button>
          )}
          <button
            type="button"
            onClick={() => loadStrategy()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Strikes</span>
          </button>
        </div>
      </div>

      {loading && !data ? (
        <div className="border border-slate-200 rounded-lg bg-white px-6 py-12 text-center text-xs text-slate-500 shadow-xs">
          Loading real NSE F&amp;O strike ladder and computing predictable legs for {row.symbol}...
        </div>
      ) : error ? (
        <div
          role="alert"
          className="border border-rose-300 bg-rose-50 rounded-lg px-5 py-4 text-xs text-rose-800"
        >
          {error}
        </div>
      ) : data && activeStrategy ? (
        <>
          {/* Underlying & Volatility Metrics Summary Strip */}
          <section className="border border-slate-200 rounded-lg bg-white p-5 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-4 text-xs shadow-xs">
            <div>
              <div className="text-slate-500">Spot Price</div>
              <div className="font-mono tabular-nums text-base font-bold text-slate-950 mt-0.5">
                ₹{data.spotPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
              <div className={`font-mono text-[11px] font-medium ${data.changePct >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                {data.changePct >= 0 ? '+' : ''}
                {data.changePct.toFixed(2)}%
              </div>
            </div>
            <div>
              <div className="text-slate-500">ATM Strike</div>
              <div className="font-mono tabular-nums text-base font-bold text-sky-700 mt-0.5">
                {data.atmStrike.toLocaleString('en-IN')}
              </div>
              <div className="text-[11px] text-slate-500">{data.daysToExpiry}d to expiry</div>
            </div>
            <div>
              <div className="text-slate-500">ATM IV</div>
              <div className="font-mono tabular-nums text-base font-bold text-slate-900 mt-0.5">
                {data.atmImpliedVolatility.toFixed(2)}%
              </div>
              <div className="text-[11px] text-slate-500">
                {data.dataSource === 'LIVE_FYERS' ? 'Live Fyers IV' : 'Baseline Est.'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">HV (10) / HV (30)</div>
              <div className="font-mono tabular-nums text-sm font-semibold text-slate-900 mt-0.5">
                {data.hv10.toFixed(2)}% / {data.hv30.toFixed(2)}%
              </div>
              <div className="text-[11px] text-slate-500">Realized vol</div>
            </div>
            <div>
              <div className="text-slate-500">ATM IV / HV(10)</div>
              <div className="font-mono tabular-nums text-base font-bold text-slate-950 mt-0.5">
                {data.ivHvRatio.toFixed(2)}
              </div>
              <div className="text-[11px] text-slate-500">Classification ratio</div>
            </div>
            <div>
              <div className="text-slate-500">Condition Status</div>
              <div className={`text-sm font-semibold mt-0.5 ${getConditionTextClass(data.conditionStatus)}`}>
                {data.conditionStatus}
              </div>
              <div className={`text-[11px] font-medium ${getConditionTextClass(data.conditionStatus)}`}>
                Action: {data.action}
              </div>
            </div>
            <div>
              <div className="text-slate-500">1-SD Expected Move</div>
              <div className="font-mono tabular-nums text-sm font-semibold text-slate-900 mt-0.5">
                ±₹{activeStrategy.expectedMovePts.toFixed(2)}
              </div>
              <div className="font-mono text-[11px] text-slate-500">
                {activeStrategy.expectedRangeLow.toFixed(0)} – {activeStrategy.expectedRangeHigh.toFixed(0)}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Earnings Status</div>
              <div className="text-sm font-semibold text-slate-900 mt-0.5">
                {data.earningsInProgress === 'Yes' ? 'Yes (Active)' : data.earningsInProgress}
              </div>
              <div className="text-[11px] text-slate-500 truncate" title={data.nextEarningsDisplay}>
                {data.nextEarningsDisplay}
              </div>
            </div>
          </section>

          {/* Strategy Variant Selector + IV Override Controls */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
            <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 border border-slate-200 rounded-lg">
              {data.strategies.map((strat) => (
                <button
                  key={strat.id}
                  type="button"
                  onClick={() => setSelectedStrategyId(strat.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    activeStrategy.id === strat.id
                      ? 'bg-sky-600 text-white font-semibold shadow-xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'
                  }`}
                >
                  {strat.name}
                </button>
              ))}
            </div>

            <form onSubmit={handleApplyOverrides} className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-600 font-medium">IV / HV10:</span>
              <input
                type="number"
                step="0.1"
                min="1"
                aria-label="Scenario ATM IV %"
                value={customIv}
                onChange={(e) => setCustomIv(e.target.value)}
                className="w-16 rounded-md border border-slate-300 bg-white px-2 py-1.5 font-mono tabular-nums text-slate-900 focus:border-sky-600 focus:outline-none"
              />
              <span className="text-slate-400">/</span>
              <input
                type="number"
                step="0.1"
                min="1"
                aria-label="Scenario HV10 %"
                value={customHv10}
                onChange={(e) => setCustomHv10(e.target.value)}
                className="w-16 rounded-md border border-slate-300 bg-white px-2 py-1.5 font-mono tabular-nums text-slate-900 focus:border-sky-600 focus:outline-none"
              />
              <span className="text-slate-600 font-medium">IVR:</span>
              <input
                type="number"
                step="0.1"
                min="0"
                max="100"
                aria-label="Scenario IV Rank"
                value={customIvRank}
                onChange={(e) => setCustomIvRank(e.target.value)}
                className="w-16 rounded-md border border-slate-300 bg-white px-2 py-1.5 font-mono tabular-nums text-slate-900 focus:border-sky-600 focus:outline-none"
              />
              <span className="text-slate-600 font-medium">IVP:</span>
              <input
                type="number"
                step="0.1"
                min="0"
                max="100"
                aria-label="Scenario IVP %"
                value={customIvp}
                onChange={(e) => setCustomIvp(e.target.value)}
                className="w-16 rounded-md border border-slate-300 bg-white px-2 py-1.5 font-mono tabular-nums text-slate-900 focus:border-sky-600 focus:outline-none"
              />
              <button
                type="submit"
                disabled={loading}
                className="px-3 py-1.5 font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                Recompute Strikes
              </button>
            </form>
          </div>

          {/* Core Strategy Blueprint Summary */}
          <section className="border border-slate-200 rounded-lg bg-white p-6 space-y-5 shadow-xs">
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div className="space-y-1 max-w-3xl">
                <div className="text-xs text-sky-700 font-semibold">
                  {activeStrategy.categoryLabel} · {activeStrategy.bias}
                </div>
                <h2 className="text-lg font-bold text-slate-950">{activeStrategy.name}</h2>
                <p className="text-sm text-slate-600">{activeStrategy.summary}</p>
              </div>
              <div className="text-right font-mono tabular-nums">
                <div className="text-xs text-slate-500">
                  Net {activeStrategy.premiumType === 'CREDIT' ? 'Credit Received' : 'Debit Paid'}
                </div>
                <div
                  className={`text-lg font-bold ${
                    activeStrategy.premiumType === 'CREDIT' ? 'text-emerald-700' : 'text-sky-700'
                  }`}
                >
                  ₹{activeStrategy.netPremiumPerUnit.toFixed(2)} / sh
                </div>
                <div className="text-xs text-slate-500">
                  ₹{activeStrategy.netPremiumPerLot.toLocaleString('en-IN')} / lot ({data.lotSize})
                </div>
              </div>
            </div>

            {/* Explicit Selling vs Hedge / Long Strikes Breakdown */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 py-2">
              <div className="border border-slate-200 rounded-md bg-slate-50 p-4 space-y-2">
                <div className="text-xs font-semibold text-rose-700">
                  Strikes to Sell (Short Legs)
                </div>
                <div className="text-sm font-medium text-slate-900">
                  {activeStrategy.sellingSummary}
                </div>
                {sellLegs.length === 0 ? (
                  <p className="text-xs text-slate-600">
                    This volatility-expansion setup buys options only and sells no short strikes.
                  </p>
                ) : (
                  <ul className="space-y-1.5 text-xs">
                    {sellLegs.map((leg, i) => (
                      <li
                        key={`${leg.contractTicker}-${i}`}
                        className="flex items-center justify-between gap-2 text-slate-700"
                      >
                        <span>
                          <strong className="font-mono text-rose-700">
                            SELL {leg.strike} {leg.optionType}
                          </strong>{' '}
                          <span className="text-slate-500">
                            ({leg.moneyness} · {leg.role})
                          </span>
                        </span>
                        <span className="font-mono tabular-nums text-slate-900 font-medium">
                          ₹{leg.premium.toFixed(2)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="border border-slate-200 rounded-md bg-slate-50 p-4 space-y-2">
                <div className="text-xs font-semibold text-emerald-700">
                  Hedges / Long Strikes to Buy (Buy Legs)
                </div>
                <div className="text-sm font-medium text-slate-900">
                  {activeStrategy.hedgeOrLongSummary}
                </div>
                <ul className="space-y-1.5 text-xs">
                  {buyLegs.map((leg, i) => (
                    <li
                      key={`${leg.contractTicker}-${i}`}
                      className="flex items-center justify-between gap-2 text-slate-700"
                    >
                      <span>
                        <strong className="font-mono text-emerald-700">
                          BUY {leg.strike} {leg.optionType}
                        </strong>{' '}
                        <span className="text-slate-500">
                          ({leg.moneyness} · {leg.role})
                        </span>
                      </span>
                      <span className="font-mono tabular-nums text-slate-900 font-medium">
                        ₹{leg.premium.toFixed(2)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {/* Leg-by-Leg Execution Table */}
            <div className="border border-slate-200 rounded-md overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700">
                      <th className="py-2.5 px-3.5">Side</th>
                      <th className="py-2.5 px-3.5">Leg Role</th>
                      <th className="py-2.5 px-3.5 text-right">Strike</th>
                      <th className="py-2.5 px-3.5">Type</th>
                      <th className="py-2.5 px-3.5">Moneyness</th>
                      <th className="py-2.5 px-3.5">Expiry</th>
                      <th className="py-2.5 px-3.5">Contract Symbol</th>
                      <th className="py-2.5 px-3.5 text-right">Premium</th>
                      <th className="py-2.5 px-3.5 text-right">IV (%)</th>
                      <th className="py-2.5 px-3.5 text-right">Delta</th>
                      <th className="py-2.5 px-3.5 text-right">Lot Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {activeStrategy.legs.map((leg, idx) => (
                      <tr key={`${leg.contractTicker}-${idx}`} className="hover:bg-slate-50">
                        <td
                          className={`py-2.5 px-3.5 font-mono font-bold ${
                            leg.side === 'BUY' ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {leg.side}
                        </td>
                        <td className="py-2.5 px-3.5 text-slate-800">{leg.role}</td>
                        <td className="py-2.5 px-3.5 text-right font-mono tabular-nums font-semibold text-slate-950">
                          {leg.strike.toLocaleString('en-IN')}
                        </td>
                        <td className="py-2.5 px-3.5 font-mono text-slate-800">{leg.optionType}</td>
                        <td className="py-2.5 px-3.5 text-xs text-slate-600">{leg.moneyness}</td>
                        <td className="py-2.5 px-3.5 font-mono text-xs text-slate-700 whitespace-nowrap">
                          {leg.expiryDate}
                        </td>
                        <td className="py-2.5 px-3.5 font-mono text-xs text-sky-700 font-medium whitespace-nowrap">
                          {leg.contractTicker}
                        </td>
                        <td className="py-2.5 px-3.5 text-right font-mono tabular-nums text-slate-900 font-medium">
                          ₹{leg.premium.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3.5 text-right font-mono tabular-nums text-slate-700">
                          {leg.iv.toFixed(2)}%
                        </td>
                        <td className="py-2.5 px-3.5 text-right font-mono tabular-nums text-slate-700">
                          {leg.delta !== undefined ? leg.delta.toFixed(2) : '—'}
                        </td>
                        <td className="py-2.5 px-3.5 text-right font-mono tabular-nums text-slate-800">
                          ₹{Math.round(leg.premium * data.lotSize).toLocaleString('en-IN')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Payoff Metrics + Expiry Payoff Curve */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start pt-2">
              <div className="lg:col-span-4 space-y-4">
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="border border-slate-200 rounded-md bg-slate-50 p-3">
                    <div className="text-slate-600">Max Profit (1 Lot)</div>
                    <div className="font-mono tabular-nums text-base font-bold text-emerald-700 mt-1">
                      {activeStrategy.maxProfitPerLot === null
                        ? 'Uncapped'
                        : formatCurrency(activeStrategy.maxProfitPerLot)}
                    </div>
                  </div>
                  <div className="border border-slate-200 rounded-md bg-slate-50 p-3">
                    <div className="text-slate-600">Max Loss (1 Lot)</div>
                    <div className="font-mono tabular-nums text-base font-bold text-rose-700 mt-1">
                      {activeStrategy.maxLossPerLot === null
                        ? 'Uncapped'
                        : formatCurrency(activeStrategy.maxLossPerLot)}
                    </div>
                  </div>
                  <div className="col-span-2 border border-slate-200 rounded-md bg-slate-50 p-3">
                    <div className="text-slate-600">Breakeven Price(s) at Expiry</div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-slate-950 mt-1">
                      {activeStrategy.breakevens.length > 0
                        ? activeStrategy.breakevens
                            .map((be) => `₹${be.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`)
                            .join('  &  ')
                        : 'See payoff curve'}
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-800">Execution Checklist</div>
                  <ul className="space-y-1.5 text-xs text-slate-600 list-disc pl-4">
                    {activeStrategy.executionNotes.map((note, idx) => (
                      <li key={idx}>{note}</li>
                    ))}
                  </ul>
                </div>
              </div>

              <div className="lg:col-span-8 border border-slate-200 rounded-md bg-slate-50 p-4 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-800">
                    Payoff Diagram at Expiry (1 Lot = {data.lotSize} qty)
                  </span>
                  <span className="text-slate-500">
                    {activeStrategy.legs.some((l) => l.priceSource === 'LIVE_FYERS')
                      ? 'Priced from live Fyers Option Chain LTP'
                      : 'Priced with Black-Scholes IV estimate'}
                  </span>
                </div>
                <PayoffChart strategy={activeStrategy} spotPrice={data.spotPrice} />
              </div>
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}
