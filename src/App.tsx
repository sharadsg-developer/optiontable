import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Check, Copy, Download, Play, Search, Square, X } from 'lucide-react';
import { CONDITION_RULES } from '../server/conditionEngine';
import { isTrustedOAuthOrigin } from './lib/oauthOrigin';
import { safeJsonFetch } from './lib/safeJsonFetch';
import {
  getConditionTextClass,
  OptionResultTable,
  sortOptionRows,
  type SortDirection,
  type SortField,
} from './components/OptionResultTable';
import { ConditionRulesView } from './components/ConditionRulesView';
import { FyersSetupView } from './components/FyersSetupView';
import { StockStrategyPage } from './components/StockStrategyPage';
import type {
  AuthStatusResponse,
  FnoUniverseSymbol,
  MarketScheduleInfo,
  OptionTableRow,
  TradeAction,
  VolatilityCondition,
} from './types/optionTable';

type ActiveTab = 'scanner' | 'strategy' | 'rules' | 'setup';
type ScannerLayout = 'table' | 'grouped';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('scanner');

  // Auth & Fyers connection state
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [appId, setAppId] = useState('');
  const [secretId, setSecretId] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [exchanging, setExchanging] = useState(false);
  const [authCodeInput, setAuthCodeInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [copiedReturnUrl, setCopiedReturnUrl] = useState(false);
  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  // Nifty F&O universe & table state
  const [universe, setUniverse] = useState<FnoUniverseSymbol[]>([]);
  const [marketSchedule, setMarketSchedule] = useState<MarketScheduleInfo | null>(null);
  const [universeLoading, setUniverseLoading] = useState(true);
  const [universeError, setUniverseError] = useState<string | null>(null);

  // Scanner & Option Table rows (populated immediately from NSE master + updated live via Fyers scan)
  const [rows, setRows] = useState<OptionTableRow[]>([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState({
    processed: 0,
    total: 0,
    skipped: 0,
    lastSkipReason: null as string | null,
  });
  const [scanError, setScanError] = useState<string | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);

  // Table filter & sort controls
  const [searchQuery, setSearchQuery] = useState('');
  const [conditionFilter, setConditionFilter] = useState<VolatilityCondition | 'ALL'>('ALL');
  const [actionFilter, setActionFilter] = useState<TradeAction | 'ALL'>('ALL');
  const [instrumentFilter, setInstrumentFilter] = useState<'ALL' | 'EQ'>('ALL');
  const [sortField, setSortField] = useState<SortField>('ivRank');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  const [scannerLayout, setScannerLayout] = useState<ScannerLayout>('table');
  const [strictFilterOnly, setStrictFilterOnly] = useState(false);
  const [strategySymbol, setStrategySymbol] = useState<string | null>(null);

  const stopPopupPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const loadAuthStatus = useCallback(async () => {
    const res = await safeJsonFetch<AuthStatusResponse>('/api/auth/status', {
      credentials: 'include',
    });
    if (res.ok && res.data) {
      setAuthStatus(res.data);
      return res.data;
    }
    return null;
  }, []);

  const loadUniverse = useCallback(async (forceRefresh = false) => {
    setUniverseLoading(true);
    setUniverseError(null);
    const res = await safeJsonFetch<{
      symbols: FnoUniverseSymbol[];
      marketSchedule?: MarketScheduleInfo;
    }>(forceRefresh ? '/api/fno-universe?refresh=1' : '/api/fno-universe');
    if (res.ok && res.data?.symbols) {
      setUniverse(res.data.symbols);
      if (res.data.marketSchedule) {
        setMarketSchedule(res.data.marketSchedule);
      }
    } else if (!res.ok) {
      setUniverseError(res.errorMessage || 'Unable to load F&O universe');
    }
    setUniverseLoading(false);
  }, []);

  const loadInitialRows = useCallback(async () => {
    setInitialLoading(true);
    const res = await safeJsonFetch<{
      rows: OptionTableRow[];
      marketSchedule?: MarketScheduleInfo;
    }>('/api/initial-rows');
    if (res.ok && res.data?.rows) {
      setRows((prev) => {
        // Preserve any already-scanned rows while filling initial list
        const scannedMap = new Map(prev.filter((r) => r.scanned).map((r) => [r.symbol, r]));
        return res.data!.rows.map((r) => scannedMap.get(r.symbol) ?? r);
      });
      if (res.data.marketSchedule) {
        setMarketSchedule((prev) => ({
          ...res.data!.marketSchedule!,
          niftyMonthlyPcr:
            res.data!.marketSchedule!.niftyMonthlyPcr ?? prev?.niftyMonthlyPcr ?? null,
          niftyMonthlyPcrDelta:
            res.data!.marketSchedule!.niftyMonthlyPcrDelta ?? prev?.niftyMonthlyPcrDelta ?? null,
        }));
      }
    }
    setInitialLoading(false);
  }, []);

  useEffect(() => {
    loadAuthStatus();
    loadUniverse(false);
    loadInitialRows();
  }, [loadAuthStatus, loadUniverse, loadInitialRows]);

  const stopScan = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    setScanning(false);
  }, []);

  const startScan = useCallback(
    (forceConnected = false) => {
      if (!forceConnected && !authStatus?.connected) {
        setActiveTab('setup');
        return;
      }

      stopScan();
      setScanError(null);
      setScanProgress({ processed: 0, total: 0, skipped: 0, lastSkipReason: null });
      setScanning(true);

      const params = new URLSearchParams({
        instrument: instrumentFilter,
      });

      const es = new EventSource(`/api/scan/stream?${params.toString()}`, {
        withCredentials: true,
      });
      eventSourceRef.current = es;

      es.addEventListener('start', (evt) => {
        const payload = JSON.parse((evt as MessageEvent).data) as {
          total: number;
          marketSchedule?: MarketScheduleInfo;
        };
        setScanProgress({ processed: 0, total: payload.total, skipped: 0, lastSkipReason: null });
        if (payload.marketSchedule) {
          setMarketSchedule(payload.marketSchedule);
        }
      });

      es.addEventListener('row', (evt) => {
        const incoming = JSON.parse((evt as MessageEvent).data) as OptionTableRow;
        setRows((prev) => {
          const idx = prev.findIndex((r) => r.symbol === incoming.symbol);
          if (idx === -1) return [...prev, incoming];
          const next = prev.slice();
          next[idx] = incoming;
          return next;
        });
      });

      es.addEventListener('progress', (evt) => {
        const payload = JSON.parse((evt as MessageEvent).data) as {
          processed: number;
          total: number;
          skipped: number;
          lastSkipReason?: string | null;
        };
        setScanProgress({
          processed: payload.processed,
          total: payload.total,
          skipped: payload.skipped,
          lastSkipReason: payload.lastSkipReason ?? null,
        });
      });

      es.addEventListener('auth_expired', (evt) => {
        const payload = JSON.parse((evt as MessageEvent).data) as { message: string };
        setScanError(payload.message);
        setAuthStatus((prev) => (prev ? { ...prev, connected: false } : prev));
        es.close();
        eventSourceRef.current = null;
        setScanning(false);
      });

      es.addEventListener('scan_error', (evt) => {
        const payload = JSON.parse((evt as MessageEvent).data) as { message: string };
        setScanError(payload.message);
        es.close();
        eventSourceRef.current = null;
        setScanning(false);
      });

      es.addEventListener('done', (evt) => {
        const payload = JSON.parse((evt as MessageEvent).data) as {
          processed: number;
          total: number;
          skipped: number;
          lastSkipReason?: string | null;
        };
        setScanProgress({
          processed: payload.processed,
          total: payload.total,
          skipped: payload.skipped,
          lastSkipReason: payload.lastSkipReason ?? null,
        });
        es.close();
        eventSourceRef.current = null;
        setScanning(false);
      });

      es.onerror = () => {
        es.close();
        eventSourceRef.current = null;
        setScanning(false);
      };
    },
    [authStatus?.connected, instrumentFilter, stopScan],
  );

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPopupPolling();
        popupRef.current = null;
        setConnecting(false);
        setAuthError(null);
        loadAuthStatus().then((status) => {
          if (status?.connected) {
            startScan(true);
          }
        });
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPopupPolling();
        popupRef.current = null;
        setConnecting(false);
        setAuthError(event.data.error || 'Fyers authentication failed');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPopupPolling();
    };
  }, [loadAuthStatus, startScan, stopPopupPolling]);

  useEffect(() => {
    return () => {
      eventSourceRef.current?.close();
    };
  }, []);

  const handleConnectFyers = async () => {
    setAuthError(null);
    const trimmedAppId = appId.trim();
    const trimmedSecretId = secretId.trim();
    if ((!trimmedAppId || !trimmedSecretId) && !authStatus?.configured) {
      setAuthError('Please enter both your Fyers App ID and Secret ID before connecting.');
      return;
    }

    setConnecting(true);
    try {
      const res = await safeJsonFetch<{ url?: string; error?: string }>('/api/auth/url', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: trimmedAppId,
          secretId: trimmedSecretId,
        }),
      });

      let targetUrl = res.ok && res.data?.url ? res.data.url : '';

      // If proxy returned a transient 502/503/504 after retries and App ID is entered,
      // construct the Fyers OAuth login URL directly so login never stalls.
      if (!targetUrl && (res.status === 502 || res.status === 503 || res.status === 504) && trimmedAppId) {
        const fallbackParams = new URLSearchParams({
          client_id: trimmedAppId,
          redirect_uri: displayReturnUrl,
          response_type: 'code',
          state: crypto.randomUUID(),
        });
        targetUrl = `https://api-t1.fyers.in/api/v3/generate-authcode?${fallbackParams.toString()}`;
      }

      if (!targetUrl) {
        throw new Error(res.errorMessage || 'Unable to generate Fyers authorization URL');
      }

      if (res.ok) {
        await loadAuthStatus();
      }

      const popup = window.open(targetUrl, 'fyers_oauth_popup', 'width=640,height=740');
      if (!popup) {
        setConnecting(false);
        setAuthError('Popups are blocked. Please allow popups for this site and try again.');
        return;
      }

      popupRef.current = popup;
      stopPopupPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPopupPolling();
        popupRef.current = null;
        setConnecting(false);
        const status = await loadAuthStatus();
        if (status?.connected) {
          startScan(true);
        }
      }, 500);
    } catch (err) {
      setConnecting(false);
      setAuthError(err instanceof Error ? err.message : 'Fyers OAuth initialization failed');
    }
  };

  const handleExchangeCode = async (input: string) => {
    setAuthError(null);
    setExchanging(true);
    try {
      const res = await safeJsonFetch<{
        connected?: boolean;
        userName?: string;
        error?: string;
      }>('/api/auth/exchange-code', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          input,
          appId: appId.trim() || undefined,
          secretId: secretId.trim() || undefined,
        }),
      });
      if (!res.ok || !res.data?.connected) {
        throw new Error(res.errorMessage || 'Failed to verify Fyers auth code');
      }
      setSecretId('');
      await loadAuthStatus();
      setActiveTab('scanner');
      startScan(true);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Failed to verify Fyers auth code');
    } finally {
      setExchanging(false);
    }
  };

  const handleDisconnectFyers = async () => {
    stopScan();
    stopPopupPolling();
    if (popupRef.current && !popupRef.current.closed) {
      popupRef.current.close();
    }
    popupRef.current = null;
    setConnecting(false);
    setExchanging(false);
    setAuthCodeInput('');
    setAuthError(null);
    setScanError(null);

    // Smoothly reset UI back to Login state immediately
    setAuthStatus((prev) =>
      prev
        ? {
            ...prev,
            connected: false,
            hasSessionCredentials: false,
            userName: undefined,
            appIdPreview: undefined,
          }
        : {
            configured: false,
            hasSessionCredentials: false,
            connected: false,
            returnUrl: 'https://trade.fyers.in/api-login/redirect-uri/index.html',
          },
    );

    await safeJsonFetch<{ ok?: boolean }>('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
    });
    await loadAuthStatus();
  };

  const scannedCount = useMemo(() => rows.filter((r) => r.scanned).length, [rows]);
  const strictCount = useMemo(
    () => rows.filter((r) => r.scanned && r.strictRuleMatch).length,
    [rows],
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<VolatilityCondition, { total: number; strict: number }> = {
      'Rich Volatility': { total: 0, strict: 0 },
      'Elevated Volatility': { total: 0, strict: 0 },
      Neutral: { total: 0, strict: 0 },
      'Subdued Volatility': { total: 0, strict: 0 },
      'Low Volatility': { total: 0, strict: 0 },
    };
    for (const r of rows) {
      if (r.scanned) {
        counts[r.conditionStatus].total += 1;
        if (r.strictRuleMatch) {
          counts[r.conditionStatus].strict += 1;
        }
      }
    }
    return counts;
  }, [rows]);

  const filteredAndSortedRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = rows.filter((row) => {
      if (instrumentFilter === 'EQ' && row.instrumentType !== 'EQ') {
        return false;
      }
      if (strictFilterOnly && (!row.scanned || !row.strictRuleMatch)) {
        return false;
      }
      if (conditionFilter !== 'ALL') {
        if (!row.scanned || row.conditionStatus !== conditionFilter) {
          return false;
        }
      }
      if (actionFilter !== 'ALL') {
        if (!row.scanned || row.action !== actionFilter) {
          return false;
        }
      }
      if (q) {
        return (
          row.symbol.toLowerCase().includes(q) ||
          row.companyName.toLowerCase().includes(q) ||
          (row.scanned && row.optionStrategy.toLowerCase().includes(q))
        );
      }
      return true;
    });
    return sortOptionRows(filtered, sortField, sortDirection);
  }, [
    rows,
    instrumentFilter,
    strictFilterOnly,
    searchQuery,
    conditionFilter,
    actionFilter,
    sortField,
    sortDirection,
  ]);

  const selectedStrategyRow = useMemo(() => {
    if (strategySymbol) {
      return rows.find((r) => r.symbol === strategySymbol) ?? rows[0] ?? null;
    }
    return rows.find((r) => r.scanned) ?? rows[0] ?? null;
  }, [rows, strategySymbol]);

  const openStrategyPage = useCallback((symbol: string) => {
    setStrategySymbol(symbol);
    setActiveTab('strategy');
  }, []);

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDirection(field === 'symbol' || field === 'action' ? 'asc' : 'desc');
    }
  };

  const handleExportCsv = () => {
    if (filteredAndSortedRows.length === 0) return;
    const headers = [
      'Stock Name',
      'Underlying Price',
      'Underlying Delta',
      'Change %',
      'Condition Eval status',
      'ST(14,3,3) Direction',
      'ST(14,3,3) Value',
      'ATM Implied Volatility',
      'ATM IV Delta',
      'HV (10)',
      'HV (10) Delta',
      'HV (30)',
      'HV (30) Delta',
      'Option Expiry',
      'Futures Expiry',
      'IV Rank',
      'IV Rank Delta',
      'IV Percentile',
      'IV Percentile Delta',
      'Monthly PCR',
      'Monthly PCR Delta',
      'Futures OI',
      'Futures OI Delta',
      'Futures OI Chg %',
      'Monthly Put OI',
      'Monthly Put OI Delta',
      'Monthly Put OI Chg %',
      'Monthly Call OI',
      'Monthly Call OI Delta',
      'Monthly Call OI Chg %',
      'RSI(14) Daily',
      'RSI(14) Delta',
      'ADX(14) Daily',
      'ADX(14) Delta',
      'Choppiness(14) Daily',
      'Choppiness(14) Delta',
      'Action',
      'Option Strategy',
      'Earnings Now',
      'Next Earnings Time',
    ];
    const escapeCell = (val: string | number) => {
      const s = String(val);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csvLines = [
      headers.join(','),
      ...filteredAndSortedRows.map((r) =>
        [
          r.symbol,
          r.underlyingPrice > 0 ? r.underlyingPrice.toFixed(2) : '',
          r.underlyingPriceDelta !== null ? r.underlyingPriceDelta.toFixed(2) : '',
          r.underlyingPrice > 0 ? `${r.changePct.toFixed(2)}%` : '',
          r.scanned ? r.conditionStatus : 'Awaiting Fyers Scan',
          r.st14Direction ?? '',
          r.st14Value !== null ? r.st14Value.toFixed(2) : '',
          r.scanned ? `${r.atmImpliedVolatility.toFixed(2)}%` : '',
          r.atmIvDelta !== null ? r.atmIvDelta.toFixed(2) : '',
          r.scanned ? `${r.hv10.toFixed(2)}%` : '',
          r.hv10Delta !== null ? r.hv10Delta.toFixed(2) : '',
          r.scanned ? `${r.hv30.toFixed(2)}%` : '',
          r.hv30Delta !== null ? r.hv30Delta.toFixed(2) : '',
          r.optionExpiryDate || r.nearestExpiry,
          r.futuresExpiryDate || r.nearestExpiry,
          r.scanned ? r.ivRank.toFixed(1) : '',
          r.ivRankDelta !== null ? r.ivRankDelta.toFixed(1) : '',
          r.scanned ? `${r.ivPercentile.toFixed(1)}%` : '',
          r.ivPercentileDelta !== null ? r.ivPercentileDelta.toFixed(1) : '',
          r.monthlyPcr !== null ? r.monthlyPcr.toFixed(2) : '',
          r.monthlyPcrDelta !== null ? r.monthlyPcrDelta.toFixed(2) : '',
          r.futuresOi !== null ? r.futuresOi : '',
          r.futuresOiDelta !== null ? r.futuresOiDelta : '',
          r.futuresOiChangePct !== null ? `${r.futuresOiChangePct.toFixed(2)}%` : '',
          r.monthlyPutOi !== null ? r.monthlyPutOi : '',
          r.monthlyPutOiDelta !== null ? r.monthlyPutOiDelta : '',
          r.monthlyPutOiChangePct !== null ? `${r.monthlyPutOiChangePct.toFixed(2)}%` : '',
          r.monthlyCallOi !== null ? r.monthlyCallOi : '',
          r.monthlyCallOiDelta !== null ? r.monthlyCallOiDelta : '',
          r.monthlyCallOiChangePct !== null ? `${r.monthlyCallOiChangePct.toFixed(2)}%` : '',
          r.rsi14 !== null ? r.rsi14.toFixed(1) : '',
          r.rsi14Delta !== null ? r.rsi14Delta.toFixed(1) : '',
          r.adx14 !== null ? r.adx14.toFixed(1) : '',
          r.adx14Delta !== null ? r.adx14Delta.toFixed(1) : '',
          r.chop14 !== null ? r.chop14.toFixed(1) : '',
          r.chop14Delta !== null ? r.chop14Delta.toFixed(1) : '',
          r.scanned ? r.action : '',
          r.scanned ? r.optionStrategy : '',
          r.earningsInProgress,
          r.nextEarningsDisplay,
        ]
          .map(escapeCell)
          .join(','),
      ),
    ];
    const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `option-table-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const displayReturnUrl =
    authStatus?.returnUrl || 'https://trade.fyers.in/api-login/redirect-uri/index.html';

  const handleCopyReturnUrl = async () => {
    try {
      await navigator.clipboard.writeText(displayReturnUrl);
      setCopiedReturnUrl(true);
      window.setTimeout(() => setCopiedReturnUrl(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const canConnect =
    Boolean(appId.trim() && secretId.trim()) || Boolean(authStatus?.configured);

  const primaryActionButton = () => {
    if (scanning) {
      return (
        <button
          type="button"
          onClick={stopScan}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-rose-600 text-white hover:bg-rose-700 transition-colors whitespace-nowrap shrink-0"
        >
          <Square className="h-3.5 w-3.5 fill-current" />
          <span>Stop Scan</span>
        </button>
      );
    }
    if (authStatus?.connected) {
      return (
        <button
          type="button"
          onClick={() => {
            setStrategySymbol(null);
            if (activeTab !== 'scanner') {
              setActiveTab('scanner');
            }
            startScan(true);
          }}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-700 transition-colors whitespace-nowrap shrink-0"
        >
          <Play className="h-3.5 w-3.5 fill-current" />
          <span>Scan Nifty F&amp;O</span>
        </button>
      );
    }
    return (
      <button
        type="button"
        onClick={() => {
          if (canConnect) {
            handleConnectFyers();
          } else {
            setActiveTab('setup');
          }
        }}
        disabled={connecting}
        className="px-4 py-2 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
      >
        {connecting ? 'Connecting...' : 'Login to Fyers'}
      </button>
    );
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="border-b border-slate-200 bg-white/95 sticky top-0 z-30 backdrop-blur">
        <div className="max-w-[1440px] mx-auto px-6 py-3.5 flex items-center justify-between gap-8">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('scanner');
            }}
            className="text-lg font-bold tracking-tight text-slate-950 whitespace-nowrap shrink-0"
          >
            Option Table
          </a>

          <nav className="flex items-center gap-6 overflow-x-auto text-sm font-medium">
            {(
              [
                ['scanner', 'Scanner'],
                ['strategy', 'Prediction Option Strategy'],
                ['rules', 'Condition Rules'],
                ['setup', 'Fyers Setup'],
              ] as const
            ).map(([tabId, label]) => (
              <button
                key={tabId}
                type="button"
                onClick={() => setActiveTab(tabId)}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === tabId
                    ? 'border-sky-600 text-slate-950 font-semibold'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          <div className="shrink-0">{primaryActionButton()}</div>
        </div>
      </header>

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-6 space-y-5">
        {activeTab === 'strategy' && (
          <StockStrategyPage
            row={selectedStrategyRow}
            availableRows={rows}
            isConnected={Boolean(authStatus?.connected)}
            onSelectSymbol={(sym) => setStrategySymbol(sym)}
            onBack={() => setActiveTab('scanner')}
            onConnectFyers={() => setActiveTab('setup')}
          />
        )}

        {activeTab === 'scanner' && (
          <>
            {/* Compact Fyers Connection Panel when not yet authenticated */}
            {!authStatus?.connected && (
              <section className="border border-slate-200 rounded-lg bg-white p-4 space-y-3 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="text-sm font-semibold text-slate-900">
                      Connect Fyers API v3 for Live ATM IV, HV(10), HV(30) &amp; IV Rank Scan
                    </h1>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Return URL:{' '}
                      <code className="font-mono text-sky-700 font-medium">{displayReturnUrl}</code>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyReturnUrl}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    {copiedReturnUrl ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                        <span>Copied URL</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy Return URL</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
                  <input
                    type="text"
                    aria-label="Fyers App ID"
                    value={appId}
                    onChange={(e) => setAppId(e.target.value)}
                    placeholder={authStatus?.appIdPreview || 'App ID (e.g. XXXXXXXX-100)'}
                    className="md:col-span-3 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none"
                  />
                  <input
                    type="password"
                    aria-label="Fyers Secret ID"
                    value={secretId}
                    onChange={(e) => setSecretId(e.target.value)}
                    placeholder="Secret ID"
                    className="md:col-span-3 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleConnectFyers}
                    disabled={connecting || !canConnect}
                    className="md:col-span-2 px-3 py-2 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
                  >
                    {connecting ? 'Connecting...' : 'Open Fyers Login'}
                  </button>
                  <form
                    onSubmit={async (e: FormEvent) => {
                      e.preventDefault();
                      if (!authCodeInput.trim()) return;
                      await handleExchangeCode(authCodeInput.trim());
                      setAuthCodeInput('');
                    }}
                    className="md:col-span-4 flex items-center gap-2"
                  >
                    <input
                      type="text"
                      aria-label="Paste Fyers auth_code or redirected URL"
                      value={authCodeInput}
                      onChange={(e) => setAuthCodeInput(e.target.value)}
                      placeholder="Paste auth_code or trade.fyers.in URL..."
                      className="flex-1 min-w-0 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={exchanging || !authCodeInput.trim() || !canConnect}
                      className="px-3 py-2 text-xs font-semibold rounded-md bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
                    >
                      {exchanging ? 'Verifying...' : 'Verify & Scan'}
                    </button>
                  </form>
                </div>
              </section>
            )}

            {/* Live Trading Date, Expiry Schedule & Nifty Monthly PCR Bar */}
            {marketSchedule && (
              <section
                aria-label="Trading Date and Expiry Schedule"
                className="grid grid-cols-2 lg:grid-cols-4 gap-3"
              >
                <div className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 shadow-xs">
                  <div className="text-[11px] font-medium text-slate-500">Trading Date (IST)</div>
                  <div className="flex items-baseline justify-between gap-2 mt-0.5">
                    <span className="font-mono tabular-nums text-sm font-semibold text-slate-900">
                      {marketSchedule.tradingDate}
                    </span>
                    <span
                      className={`text-[11px] font-medium ${
                        marketSchedule.isLiveMarketHours ? 'text-emerald-700' : 'text-slate-500'
                      }`}
                    >
                      {marketSchedule.sessionStatus}
                    </span>
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 shadow-xs">
                  <div className="text-[11px] font-medium text-slate-500">
                    Nifty Options · Weekly Expiry
                  </div>
                  <div className="font-mono tabular-nums text-sm font-semibold text-sky-700 mt-0.5">
                    {marketSchedule.niftyWeeklyOptionExpiry}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 shadow-xs">
                  <div className="text-[11px] font-medium text-slate-500">
                    Nifty Futures · Monthly Expiry
                  </div>
                  <div className="font-mono tabular-nums text-sm font-semibold text-slate-900 mt-0.5">
                    {marketSchedule.niftyMonthlyFuturesExpiry}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 shadow-xs">
                  <div className="text-[11px] font-medium text-slate-500">
                    Nifty Monthly PCR
                  </div>
                  {marketSchedule.niftyMonthlyPcr !== null ? (
                    <div className="flex items-baseline justify-between gap-2 mt-0.5 font-mono tabular-nums">
                      <span
                        className={`text-sm font-semibold ${
                          marketSchedule.niftyMonthlyPcr >= 1.2
                            ? 'text-emerald-700'
                            : marketSchedule.niftyMonthlyPcr <= 0.7
                              ? 'text-rose-700'
                              : 'text-slate-900'
                        }`}
                      >
                        {marketSchedule.niftyMonthlyPcr.toFixed(2)}
                      </span>
                      <span
                        className={`text-[11px] font-medium ${
                          marketSchedule.niftyMonthlyPcrDelta === null
                            ? 'text-slate-400'
                            : marketSchedule.niftyMonthlyPcrDelta > 0
                              ? 'text-emerald-700'
                              : marketSchedule.niftyMonthlyPcrDelta < 0
                                ? 'text-rose-700'
                                : 'text-slate-500'
                        }`}
                      >
                        {marketSchedule.niftyMonthlyPcrDelta !== null
                          ? `Δ ${marketSchedule.niftyMonthlyPcrDelta > 0 ? '+' : marketSchedule.niftyMonthlyPcrDelta < 0 ? '-' : ''}${Math.abs(marketSchedule.niftyMonthlyPcrDelta).toFixed(2)}`
                          : 'Δ —'}
                      </span>
                    </div>
                  ) : (
                    <div className="text-xs text-slate-400 mt-1">
                      {authStatus?.connected ? 'Awaiting Scan' : 'Connect Fyers'}
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Volatility Category Grouping Strip (Strict Condition Evaluation Regime) */}
            <section
              aria-label="Condition Evaluation Engine Categories"
              className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3"
            >
              {CONDITION_RULES.map((rule) => {
                const counts = categoryCounts[rule.conditionStatus];
                const isActive = conditionFilter === rule.conditionStatus;
                const condColor = getConditionTextClass(rule.conditionStatus);

                return (
                  <button
                    key={rule.conditionStatus}
                    type="button"
                    onClick={() =>
                      setConditionFilter((prev) =>
                        prev === rule.conditionStatus ? 'ALL' : rule.conditionStatus,
                      )
                    }
                    className={`text-left rounded-lg border px-4 py-3 transition-colors shadow-xs ${
                      isActive
                        ? 'border-sky-600 bg-sky-50'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className={`text-xs font-semibold ${condColor}`}>
                        {rule.conditionStatus}
                      </span>
                      <span className="font-mono tabular-nums text-base font-bold text-slate-900">
                        {strictFilterOnly ? counts.strict : counts.total}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-600 mt-1 truncate">
                      {rule.action} · {rule.ivHvRule}
                    </div>
                    <div className="text-[10px] font-mono text-slate-500 mt-0.5 truncate">
                      {rule.ivRankRule} · {rule.ivPercentileRule}
                      {counts.strict > 0 ? ` · ${counts.strict} strict` : ''}
                    </div>
                  </button>
                );
              })}
            </section>

            {/* Filter & Controls Toolbar */}
            <section className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search symbol or strategy..."
                    className="pl-8 pr-3 py-1.5 w-52 text-xs rounded-md border border-slate-300 bg-white text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none"
                  />
                </div>

                <select
                  aria-label="Filter by Action"
                  value={actionFilter}
                  onChange={(e) => setActionFilter(e.target.value as TradeAction | 'ALL')}
                  className="px-3 py-1.5 text-xs rounded-md border border-slate-300 bg-white text-slate-800 focus:border-sky-600 focus:outline-none"
                >
                  <option value="ALL">All Actions</option>
                  <option value="Aggressive Sell">Aggressive Sell</option>
                  <option value="Lean Sell">Lean Sell</option>
                  <option value="Wait">Wait</option>
                  <option value="Lean Long">Lean Long</option>
                  <option value="Aggressive Long">Aggressive Long</option>
                </select>

                <select
                  aria-label="Filter by Instrument"
                  value={instrumentFilter}
                  onChange={(e) => setInstrumentFilter(e.target.value as 'ALL' | 'EQ')}
                  disabled={scanning}
                  className="px-3 py-1.5 text-xs rounded-md border border-slate-300 bg-white text-slate-800 focus:border-sky-600 focus:outline-none disabled:opacity-50"
                >
                  <option value="ALL">All Nifty F&amp;O ({universe.length || rows.length})</option>
                  <option value="EQ">F&amp;O Stocks Only</option>
                </select>

                <div className="flex items-center gap-1 p-0.5 bg-slate-100 border border-slate-200 rounded-md">
                  <button
                    type="button"
                    onClick={() => setStrictFilterOnly(false)}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                      !strictFilterOnly
                        ? 'bg-sky-600 text-white font-semibold shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    All Regime ({rows.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setStrictFilterOnly(true)}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                      strictFilterOnly
                        ? 'bg-emerald-600 text-white font-semibold shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Strict Filter ({strictCount})
                  </button>
                </div>

                {conditionFilter !== 'ALL' && (
                  <button
                    type="button"
                    onClick={() => setConditionFilter('ALL')}
                    className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:text-sky-800"
                  >
                    <span>Clear {conditionFilter}</span>
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                <div className="flex items-center gap-1 p-0.5 bg-slate-100 border border-slate-200 rounded-md">
                  <button
                    type="button"
                    onClick={() => setScannerLayout('table')}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                      scannerLayout === 'table'
                        ? 'bg-white text-slate-900 font-semibold shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    All Stocks
                  </button>
                  <button
                    type="button"
                    onClick={() => setScannerLayout('grouped')}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                      scannerLayout === 'grouped'
                        ? 'bg-white text-slate-900 font-semibold shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Grouped View
                  </button>
                </div>

                <span className="font-mono tabular-nums text-slate-600">
                  {filteredAndSortedRows.length} rows · {scannedCount} scanned
                </span>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  disabled={filteredAndSortedRows.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Download CSV</span>
                </button>
              </div>
            </section>

            {/* Live Scan Progress & Error Alerts */}
            {scanning && (
              <div className="border border-slate-200 rounded-lg bg-white px-4 py-3 space-y-2 shadow-xs">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-800 font-medium">
                    Scanning Nifty F&amp;O option chains (batch size: 3, weekly Nifty options &amp; monthly futures expiry) via Fyers API v3...
                  </span>
                  <span className="font-mono tabular-nums text-slate-700">
                    {scanProgress.processed} / {scanProgress.total || universe.length}
                    {scanProgress.skipped > 0 ? ` (${scanProgress.skipped} skipped)` : ''}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-sky-600 transition-all duration-200"
                    style={{
                      width: `${
                        scanProgress.total > 0
                          ? Math.min(100, (scanProgress.processed / scanProgress.total) * 100)
                          : 5
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}

            {!scanning && scanProgress.skipped > 0 && scanProgress.lastSkipReason && (
              <div className="border border-amber-300 bg-amber-50 rounded-lg px-4 py-2.5 text-xs text-amber-900">
                {scannedCount} symbols loaded from Fyers; {scanProgress.skipped} skipped ({scanProgress.lastSkipReason}).
              </div>
            )}

            {(scanError || authError) && (
              <div
                role="alert"
                className="border border-rose-300 bg-rose-50 rounded-lg px-4 py-3 text-xs text-rose-800 flex items-center justify-between gap-4"
              >
                <span>{scanError || authError}</span>
                <button
                  type="button"
                  onClick={() => {
                    setScanError(null);
                    setAuthError(null);
                  }}
                  className="text-rose-700 font-medium hover:text-rose-950"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Main Option Table & Embedded Grouped View inside Scanner */}
            {initialLoading && rows.length === 0 ? (
              <div className="border border-slate-200 rounded-lg bg-white px-6 py-10 text-center text-xs text-slate-500 shadow-xs">
                Loading Nifty F&amp;O derivatives list &amp; live corporate earnings schedule...
              </div>
            ) : scannerLayout === 'grouped' ? (
              <div className="space-y-6">
                {CONDITION_RULES.filter(
                  (rule) => conditionFilter === 'ALL' || rule.conditionStatus === conditionFilter,
                ).map((rule) => {
                  const groupRows = sortOptionRows(
                    filteredAndSortedRows.filter(
                      (r) => r.scanned && r.conditionStatus === rule.conditionStatus,
                    ),
                    sortField,
                    sortDirection,
                  );
                  const condColor = getConditionTextClass(rule.conditionStatus);

                  return (
                    <section key={rule.conditionStatus} className="space-y-3">
                      <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-slate-200 pb-2.5">
                        <div className="flex flex-wrap items-baseline gap-3">
                          <h2 className={`text-base font-semibold ${condColor}`}>
                            {rule.conditionStatus}
                          </h2>
                          <span className="text-xs text-slate-600">
                            {rule.subtitle} · {rule.ivHvRule} · {rule.ivRankRule} ·{' '}
                            {rule.ivPercentileRule}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-baseline gap-3 text-xs text-slate-700">
                          <span>
                            Action: <strong className={condColor}>{rule.action}</strong>
                          </span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span>
                            Strategy: <strong className="text-slate-900">{rule.optionStrategy}</strong>
                          </span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="font-mono tabular-nums text-slate-500">
                            {groupRows.length} {groupRows.length === 1 ? 'stock' : 'stocks'}
                          </span>
                        </div>
                      </div>

                      {groupRows.length === 0 ? (
                        <div className="border border-slate-200 rounded-lg bg-white px-4 py-4 text-xs text-slate-500">
                          {scannedCount === 0
                            ? `No scanned stocks yet in ${rule.conditionStatus}. Connect Fyers above to populate volatility groups.`
                            : `No scanned Nifty F&O stocks currently match ${rule.conditionStatus}.`}
                        </div>
                      ) : (
                        <OptionResultTable
                          rows={groupRows}
                          sortField={sortField}
                          sortDirection={sortDirection}
                          onSort={handleSort}
                          selectedSymbol={strategySymbol}
                          onSelectRow={(row) => openStrategyPage(row.symbol)}
                        />
                      )}
                    </section>
                  );
                })}
              </div>
            ) : (
              <OptionResultTable
                rows={filteredAndSortedRows}
                sortField={sortField}
                sortDirection={sortDirection}
                onSort={handleSort}
                selectedSymbol={strategySymbol}
                onSelectRow={(row) => openStrategyPage(row.symbol)}
              />
            )}
          </>
        )}

        {activeTab === 'rules' && <ConditionRulesView />}

        {activeTab === 'setup' && (
          <FyersSetupView
            authStatus={authStatus}
            appId={appId}
            secretId={secretId}
            onChangeAppId={setAppId}
            onChangeSecretId={setSecretId}
            connecting={connecting}
            exchanging={exchanging}
            authError={authError}
            onConnect={handleConnectFyers}
            onExchangeCode={handleExchangeCode}
            onDisconnect={handleDisconnectFyers}
            universe={universe}
            universeLoading={universeLoading}
            universeError={universeError}
            onRefreshUniverse={() => loadUniverse(true)}
          />
        )}
      </main>
    </div>
  );
}
