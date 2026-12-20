import { evaluateVolatilityCondition } from './conditionEngine.ts';
import { computeDailyTechnicals, type OhlcCandle } from './technicals.ts';
import {
  buildStockStrategyResponse,
  type ExpiryStrikeBook,
  type LiveChainQuoteEntry,
} from './strategyBuilder.ts';
import type {
  EarningsStatus,
  FnoUniverseSymbol,
  MarketScheduleInfo,
  OptionTableRow,
  StockStrategyResponse,
} from '../src/types/optionTable.ts';

const FYERS_BASE_URL = 'https://api-t1.fyers.in';
const NSE_FO_CSV_URL = 'https://public.fyers.in/sym_details/NSE_FO.csv';
const NSE_CM_CSV_URL = 'https://public.fyers.in/sym_details/NSE_CM.csv';
const UNIVERSE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const FYERS_MAX_BATCH_SIZE = 3;

const INDEX_QUOTE_MAP: Record<string, { quoteSymbol: string; companyName: string }> = {
  NIFTY: { quoteSymbol: 'NSE:NIFTY50-INDEX', companyName: 'NIFTY 50 INDEX' },
  BANKNIFTY: { quoteSymbol: 'NSE:NIFTYBANK-INDEX', companyName: 'NIFTY BANK INDEX' },
  FINNIFTY: { quoteSymbol: 'NSE:FINNIFTY-INDEX', companyName: 'NIFTY FIN SERVICE INDEX' },
  MIDCPNIFTY: { quoteSymbol: 'NSE:MIDCPNIFTY-INDEX', companyName: 'NIFTY MIDCAP SELECT INDEX' },
  NIFTYNXT50: { quoteSymbol: 'NSE:NIFTYNXT50-INDEX', companyName: 'NIFTY NEXT 50 INDEX' },
};

const SKIP_UNDERLYINGS = new Set(['INDIAVIX', 'NIFTYIT', 'SENSEX', 'BANKEX']);

interface CachedUniverse {
  items: FnoUniverseSymbol[];
  optionLadders: Map<string, ExpiryStrikeBook[]>;
  fetchedAt: number;
}

const globalCache = globalThis as typeof globalThis & {
  __fyersUniverseCache?: CachedUniverse;
};

export class FyersAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FyersAuthError';
  }
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export async function getNiftyFnoUniverse(forceRefresh = false): Promise<FnoUniverseSymbol[]> {
  const cached = globalCache.__fyersUniverseCache;
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < UNIVERSE_CACHE_TTL_MS) {
    return cached.items;
  }

  const [foResponse, cmResponse] = await Promise.all([
    fetch(NSE_FO_CSV_URL, { headers: { 'User-Agent': 'OptionTable/1.0' } }),
    fetch(NSE_CM_CSV_URL, { headers: { 'User-Agent': 'OptionTable/1.0' } }).catch(() => null),
  ]);

  if (!foResponse.ok) {
    throw new Error(`Failed to fetch Fyers NSE F&O symbol master (${foResponse.status})`);
  }

  const cmMap = new Map<string, { quoteSymbol: string; companyName: string }>();
  if (cmResponse && cmResponse.ok) {
    const cmText = await cmResponse.text();
    for (const rawLine of cmText.split(/\r?\n/)) {
      if (!rawLine) continue;
      const cols = parseCsvLine(rawLine);
      const ticker = cols[9];
      const underlying = cols[13];
      const details = cols[1];
      if (underlying && ticker && ticker.endsWith('-EQ')) {
        if (!cmMap.has(underlying)) {
          cmMap.set(underlying, {
            quoteSymbol: ticker,
            companyName: details || underlying,
          });
        }
      }
    }
  }

  const foText = await foResponse.text();
  const bySymbol = new Map<string, FnoUniverseSymbol>();
  const nowSec = Math.floor(Date.now() / 1000) - 43200; // allow current expiry day until close
  const nextFuturesExpiryBySymbol = new Map<string, number>();
  const nextFuturesTickerBySymbol = new Map<string, string>();
  const nextOptionExpiryBySymbol = new Map<string, number>();
  const rawLadders = new Map<
    string,
    Map<string, { expiryEpoch: number; expiryDate: string; strikeSet: Set<number>; tickers: Map<string, string> }>
  >();

  for (const rawLine of foText.split(/\r?\n/)) {
    if (!rawLine) continue;
    const cols = parseCsvLine(rawLine);
    const underlying = cols[13];
    const ticker = cols[9] || '';
    const optionType = cols[16];
    const strikeRaw = Number(cols[15] || -1);
    const expiryRaw = Number(cols[8] || 0);
    const lotSizeRaw = Number(cols[3] || 0);

    if (!underlying || SKIP_UNDERLYINGS.has(underlying)) continue;
    // Ensure contract is an F&O derivative (CE, PE, or XX futures)
    if (optionType !== 'CE' && optionType !== 'PE' && optionType !== 'XX') continue;

    if (
      (optionType === 'XX' || ticker.endsWith('FUT')) &&
      Number.isFinite(expiryRaw) &&
      expiryRaw >= nowSec
    ) {
      const existingExpiry = nextFuturesExpiryBySymbol.get(underlying);
      if (existingExpiry === undefined || expiryRaw < existingExpiry) {
        nextFuturesExpiryBySymbol.set(underlying, expiryRaw);
        if (ticker) {
          nextFuturesTickerBySymbol.set(underlying, ticker);
        }
      }
    }

    if (
      (optionType === 'CE' || optionType === 'PE') &&
      Number.isFinite(strikeRaw) &&
      strikeRaw > 0 &&
      Number.isFinite(expiryRaw) &&
      expiryRaw >= nowSec &&
      ticker
    ) {
      const existingOptExpiry = nextOptionExpiryBySymbol.get(underlying);
      if (existingOptExpiry === undefined || expiryRaw < existingOptExpiry) {
        nextOptionExpiryBySymbol.set(underlying, expiryRaw);
      }
      const expiryDate = formatIstDate(expiryRaw);
      let symMap = rawLadders.get(underlying);
      if (!symMap) {
        symMap = new Map();
        rawLadders.set(underlying, symMap);
      }
      let book = symMap.get(expiryDate);
      if (!book) {
        book = {
          expiryEpoch: expiryRaw,
          expiryDate,
          strikeSet: new Set<number>(),
          tickers: new Map<string, string>(),
        };
        symMap.set(expiryDate, book);
      }
      book.strikeSet.add(strikeRaw);
      book.tickers.set(`${strikeRaw}_${optionType}`, ticker);
    }

    if (bySymbol.has(underlying)) continue;

    const indexMeta = INDEX_QUOTE_MAP[underlying];
    if (indexMeta) {
      bySymbol.set(underlying, {
        symbol: underlying,
        quoteSymbol: indexMeta.quoteSymbol,
        companyName: indexMeta.companyName,
        lotSize: Number.isFinite(lotSizeRaw) && lotSizeRaw > 0 ? lotSizeRaw : 1,
        instrumentType: 'INDEX',
        nextOptionExpiryEpoch: null,
        nextOptionExpiryDate: 'Current',
        nextFuturesExpiryEpoch: null,
        nextFuturesExpiryDate: 'Current',
        nextFuturesTicker: null,
      });
      continue;
    }

    const cmMeta = cmMap.get(underlying);
    bySymbol.set(underlying, {
      symbol: underlying,
      quoteSymbol: cmMeta?.quoteSymbol || `NSE:${underlying}-EQ`,
      companyName: cmMeta?.companyName || underlying,
      lotSize: Number.isFinite(lotSizeRaw) && lotSizeRaw > 0 ? lotSizeRaw : 1,
      instrumentType: 'EQ',
      nextOptionExpiryEpoch: null,
      nextOptionExpiryDate: 'Current',
      nextFuturesExpiryEpoch: null,
      nextFuturesExpiryDate: 'Current',
      nextFuturesTicker: null,
    });
  }

  for (const [symbol, item] of bySymbol.entries()) {
    const futExpiryEpoch = nextFuturesExpiryBySymbol.get(symbol) ?? null;
    if (futExpiryEpoch !== null) {
      item.nextFuturesExpiryEpoch = futExpiryEpoch;
      item.nextFuturesExpiryDate = formatIstDate(futExpiryEpoch);
    }
    const futTicker = nextFuturesTickerBySymbol.get(symbol) ?? null;
    if (futTicker) {
      item.nextFuturesTicker = futTicker;
    }
    const optExpiryEpoch = nextOptionExpiryBySymbol.get(symbol) ?? futExpiryEpoch;
    if (optExpiryEpoch !== null) {
      item.nextOptionExpiryEpoch = optExpiryEpoch;
      item.nextOptionExpiryDate = formatIstDate(optExpiryEpoch);
    }
  }

  const optionLadders = new Map<string, ExpiryStrikeBook[]>();
  for (const [symbol, expMap] of rawLadders.entries()) {
    const books: ExpiryStrikeBook[] = Array.from(expMap.values())
      .map((entry) => ({
        expiryEpoch: entry.expiryEpoch,
        expiryDate: entry.expiryDate,
        strikes: Array.from(entry.strikeSet).sort((a, b) => a - b),
        tickers: entry.tickers,
      }))
      .sort((a, b) => a.expiryEpoch - b.expiryEpoch);
    optionLadders.set(symbol, books);
  }

  const items = Array.from(bySymbol.values()).sort((a, b) => {
    if (a.instrumentType !== b.instrumentType) {
      return a.instrumentType === 'INDEX' ? -1 : 1;
    }
    return a.symbol.localeCompare(b.symbol);
  });

  if (items.length === 0) {
    throw new Error('Parsed zero F&O symbols from Fyers NSE_FO.csv');
  }

  globalCache.__fyersUniverseCache = {
    items,
    optionLadders,
    fetchedAt: Date.now(),
  };

  return items;
}

function buildAuthHeader(appId: string, accessToken: string): string {
  return `${appId}:${accessToken}`;
}

async function fyersGetJson<T>(
  pathWithQuery: string,
  appId: string,
  accessToken: string,
  attempt = 0,
): Promise<T> {
  const response = await fetch(`${FYERS_BASE_URL}${pathWithQuery}`, {
    method: 'GET',
    headers: {
      Authorization: buildAuthHeader(appId, accessToken),
      Accept: 'application/json',
    },
  });

  if ((response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504) && attempt < 3) {
    await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    return fyersGetJson<T>(pathWithQuery, appId, accessToken, attempt + 1);
  }

  const text = await response.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    const snippet = text.trim().slice(0, 80);
    throw new Error(
      `Fyers API returned HTTP ${response.status}${snippet ? ` (${snippet})` : ''}. Please retry in a moment.`,
    );
  }

  const record = json as { code?: number; s?: string; message?: string };
  if ((record.code === -429 || record.code === 429) && attempt < 3) {
    await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    return fyersGetJson<T>(pathWithQuery, appId, accessToken, attempt + 1);
  }

  if (
    response.status === 401 ||
    record.code === -401 ||
    record.code === -15 ||
    record.code === -16 ||
    record.code === -17
  ) {
    throw new FyersAuthError(
      record.message || 'Fyers access token expired or invalid. Please reconnect Fyers.',
    );
  }

  return json as T;
}

export async function fetchFyersProfileName(
  appId: string,
  accessToken: string,
): Promise<string | undefined> {
  try {
    const res = await fyersGetJson<{
      s?: string;
      data?: { name?: string; fy_id?: string };
    }>('/api/v3/profile', appId, accessToken);
    if (res.s === 'ok' && res.data) {
      return res.data.name || res.data.fy_id;
    }
  } catch {
    // Non-fatal profile check
  }
  return undefined;
}

interface QuoteItem {
  n?: string;
  v?: {
    lp?: number;
    ch?: number;
    chp?: number;
    prev_close_price?: number;
  };
}

export interface FyersQuoteEntry {
  lp: number;
  chp: number;
  prevClose?: number;
}

export async function fetchQuotesMap(
  appId: string,
  accessToken: string,
  quoteSymbols: string[],
): Promise<Map<string, FyersQuoteEntry>> {
  const out = new Map<string, FyersQuoteEntry>();
  const chunkSize = FYERS_MAX_BATCH_SIZE;

  for (let i = 0; i < quoteSymbols.length; i += chunkSize) {
    const chunk = quoteSymbols.slice(i, i + chunkSize);
    const query = encodeURIComponent(chunk.join(','));
    const data = await fyersGetJson<{ s?: string; d?: QuoteItem[] }>(
      `/data/quotes?symbols=${query}`,
      appId,
      accessToken,
    );
    if (data.s === 'ok' && Array.isArray(data.d)) {
      for (const item of data.d) {
        if (item.n && item.v && typeof item.v.lp === 'number') {
          const prevClose =
            typeof item.v.prev_close_price === 'number' && item.v.prev_close_price > 0
              ? item.v.prev_close_price
              : typeof item.v.ch === 'number' && Number.isFinite(item.v.ch)
                ? item.v.lp - item.v.ch
                : undefined;
          out.set(item.n, {
            lp: item.v.lp,
            chp: typeof item.v.chp === 'number' ? item.v.chp : 0,
            prevClose,
          });
        }
      }
    }
    if (i + chunkSize < quoteSymbols.length) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  return out;
}

function formatDateIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function computeSampleStdev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
  const variance =
    values.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / (values.length - 1);
  return Math.sqrt(Math.max(0, variance));
}

function computeHvFromCloses(closes: number[], lookback: number): number {
  if (closes.length < lookback + 1) return 0;
  const slice = closes.slice(-(lookback + 1));
  const returns: number[] = [];
  for (let i = 1; i < slice.length; i += 1) {
    if (slice[i - 1] > 0 && slice[i] > 0) {
      returns.push(Math.log(slice[i] / slice[i - 1]));
    }
  }
  return computeSampleStdev(returns) * Math.sqrt(252) * 100;
}

function computeRolling20HvSeries(closes: number[]): number[] {
  const window = 20;
  if (closes.length < window + 2) return [];
  const logReturns: number[] = [];
  for (let i = 1; i < closes.length; i += 1) {
    if (closes[i - 1] > 0 && closes[i] > 0) {
      logReturns.push(Math.log(closes[i] / closes[i - 1]));
    }
  }
  const series: number[] = [];
  for (let i = window; i <= logReturns.length; i += 1) {
    const sub = logReturns.slice(i - window, i);
    const hv = computeSampleStdev(sub) * Math.sqrt(252) * 100;
    if (Number.isFinite(hv) && hv > 0) {
      series.push(hv);
    }
  }
  return series;
}

function normCdf(x: number): number {
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;

  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.sqrt(2);
  const t = 1.0 / (1.0 + p * absX);
  const y =
    1.0 -
    ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX);
  return 0.5 * (1.0 + sign * y);
}

function blackScholesPrice(
  spot: number,
  strike: number,
  t: number,
  r: number,
  sigma: number,
  optionType: 'CE' | 'PE',
): number {
  const sqrtT = Math.sqrt(t);
  const d1 = (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * t) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  if (optionType === 'CE') {
    return spot * normCdf(d1) - strike * Math.exp(-r * t) * normCdf(d2);
  }
  return strike * Math.exp(-r * t) * normCdf(-d2) - spot * normCdf(-d1);
}

function solveImpliedVolatilityPct(
  marketPrice: number,
  spot: number,
  strike: number,
  daysToExpiry: number,
  optionType: 'CE' | 'PE',
): number | null {
  if (marketPrice <= 0 || spot <= 0 || strike <= 0) return null;
  const t = Math.max(daysToExpiry, 1) / 365;
  const r = 0.068;
  const intrinsic =
    optionType === 'CE'
      ? Math.max(0, spot - strike * Math.exp(-r * t))
      : Math.max(0, strike * Math.exp(-r * t) - spot);

  if (marketPrice <= intrinsic * 0.98) return null;

  let low = 0.01;
  let high = 3.0;
  for (let iter = 0; iter < 40; iter += 1) {
    const mid = (low + high) / 2;
    const price = blackScholesPrice(spot, strike, t, r, mid, optionType);
    if (Math.abs(price - marketPrice) < 0.01) {
      return mid * 100;
    }
    if (price > marketPrice) {
      high = mid;
    } else {
      low = mid;
    }
  }
  return ((low + high) / 2) * 100;
}

interface OptionChainItem {
  strike_price?: number;
  option_type?: string;
  ltp?: number;
  prev_close_price?: number;
  oi?: number;
  oich?: number;
  prev_oi?: number;
  iv?: number;
  greeks?: { iv?: number; delta?: number };
}

interface OptionChainResponse {
  s?: string;
  data?: {
    callOi?: number;
    putOi?: number;
    expiryData?: Array<{ date?: string; expiry?: string }>;
    optionsChain?: OptionChainItem[];
  };
}

export interface FuturesOiSnapshot {
  oi: number | null;
  oiDelta: number | null;
  oiChangePct: number | null;
}

export interface MonthlyPcrSnapshot {
  pcr: number | null;
  pcrDelta: number | null;
  putOi: number | null;
  putOiDelta: number | null;
  putOiChangePct: number | null;
  callOi: number | null;
  callOiDelta: number | null;
  callOiChangePct: number | null;
}

export const EMPTY_MONTHLY_PCR: MonthlyPcrSnapshot = {
  pcr: null,
  pcrDelta: null,
  putOi: null,
  putOiDelta: null,
  putOiChangePct: null,
  callOi: null,
  callOiDelta: null,
  callOiChangePct: null,
};

export async function fetchFuturesOiMap(
  appId: string,
  accessToken: string,
  items: FnoUniverseSymbol[],
): Promise<Map<string, FuturesOiSnapshot>> {
  const out = new Map<string, FuturesOiSnapshot>();
  const batch = items.filter((item) => item.nextFuturesTicker).slice(0, FYERS_MAX_BATCH_SIZE);
  if (batch.length === 0) return out;

  await Promise.all(
    batch.map(async (item) => {
      const ticker = item.nextFuturesTicker!;
      try {
        const resp = await fyersGetJson<{
          s?: string;
          d?: Record<
            string,
            {
              oi?: number;
              pdoi?: number;
              oich?: number;
              oipercent?: number;
            }
          >;
        }>(
          `/data/depth?symbol=${encodeURIComponent(ticker)}&ohlcv_flag=1`,
          appId,
          accessToken,
        );
        const entry = resp?.d?.[ticker];
        if (!entry) return;

        const oi =
          typeof entry.oi === 'number' && Number.isFinite(entry.oi) && entry.oi >= 0
            ? Math.round(entry.oi)
            : null;
        const pdoi =
          typeof entry.pdoi === 'number' && Number.isFinite(entry.pdoi) && entry.pdoi > 0
            ? entry.pdoi
            : null;
        const explicitOich =
          typeof entry.oich === 'number' && Number.isFinite(entry.oich) ? entry.oich : null;

        let oiDelta: number | null = null;
        if (explicitOich !== null) {
          oiDelta = Math.round(explicitOich);
        } else if (oi !== null && pdoi !== null) {
          oiDelta = Math.round(oi - pdoi);
        }

        let oiChangePct: number | null = null;
        if (typeof entry.oipercent === 'number' && Number.isFinite(entry.oipercent)) {
          oiChangePct = Number(entry.oipercent.toFixed(2));
        } else if (oiDelta !== null && pdoi !== null && pdoi > 0) {
          oiChangePct = Number(((oiDelta / pdoi) * 100).toFixed(2));
        }

        out.set(item.symbol, { oi, oiDelta, oiChangePct });
      } catch (err) {
        if (err instanceof FyersAuthError) throw err;
        // Skip futures OI gracefully if depth endpoint fails for a single symbol
      }
    }),
  );

  return out;
}

export function computePcrFromOptionChain(
  chainData: OptionChainResponse | null | undefined,
): MonthlyPcrSnapshot {
  const items = chainData?.data?.optionsChain ?? [];
  let sumCallOi = 0;
  let sumPutOi = 0;
  let sumPrevCallOi = 0;
  let sumPrevPutOi = 0;
  let sumCallOiDelta = 0;
  let sumPutOiDelta = 0;
  let hasPrevCallData = false;
  let hasPrevPutData = false;
  let hasCallDelta = false;
  let hasPutDelta = false;

  for (const opt of items) {
    if (opt.option_type !== 'CE' && opt.option_type !== 'PE') continue;
    const oi = typeof opt.oi === 'number' && Number.isFinite(opt.oi) && opt.oi >= 0 ? opt.oi : 0;
    const hasExplicitPrev =
      typeof opt.prev_oi === 'number' && Number.isFinite(opt.prev_oi) && opt.prev_oi >= 0;
    const hasOich = typeof opt.oich === 'number' && Number.isFinite(opt.oich);
    const prevOi = hasExplicitPrev
      ? opt.prev_oi!
      : hasOich
        ? Math.max(0, oi - opt.oich!)
        : null;
    const deltaOi = hasOich
      ? opt.oich!
      : hasExplicitPrev
        ? oi - opt.prev_oi!
        : null;

    if (opt.option_type === 'CE') {
      sumCallOi += oi;
      if (prevOi !== null) {
        sumPrevCallOi += prevOi;
        hasPrevCallData = true;
      }
      if (deltaOi !== null) {
        sumCallOiDelta += deltaOi;
        hasCallDelta = true;
      }
    } else {
      sumPutOi += oi;
      if (prevOi !== null) {
        sumPrevPutOi += prevOi;
        hasPrevPutData = true;
      }
      if (deltaOi !== null) {
        sumPutOiDelta += deltaOi;
        hasPutDelta = true;
      }
    }
  }

  const totalCallOi =
    typeof chainData?.data?.callOi === 'number' && chainData.data.callOi > 0
      ? chainData.data.callOi
      : sumCallOi;
  const totalPutOi =
    typeof chainData?.data?.putOi === 'number' && chainData.data.putOi > 0
      ? chainData.data.putOi
      : sumPutOi;

  const callOi = totalCallOi > 0 ? Math.round(totalCallOi) : null;
  const putOi = totalPutOi > 0 ? Math.round(totalPutOi) : null;
  const callOiDelta = hasCallDelta ? Math.round(sumCallOiDelta) : null;
  const putOiDelta = hasPutDelta ? Math.round(sumPutOiDelta) : null;
  const callOiChangePct =
    callOiDelta !== null && hasPrevCallData && sumPrevCallOi > 0
      ? Number(((callOiDelta / sumPrevCallOi) * 100).toFixed(2))
      : null;
  const putOiChangePct =
    putOiDelta !== null && hasPrevPutData && sumPrevPutOi > 0
      ? Number(((putOiDelta / sumPrevPutOi) * 100).toFixed(2))
      : null;

  if (totalCallOi <= 0 || totalPutOi <= 0) {
    return {
      pcr: null,
      pcrDelta: null,
      putOi,
      putOiDelta,
      putOiChangePct,
      callOi,
      callOiDelta,
      callOiChangePct,
    };
  }

  const pcr = totalPutOi / totalCallOi;
  const roundedPcr = Number(pcr.toFixed(2));

  let pcrDelta: number | null = null;
  if (hasPrevCallData && hasPrevPutData && sumPrevCallOi > 0 && sumPrevPutOi > 0) {
    const prevPcr = sumPrevPutOi / sumPrevCallOi;
    if (Number.isFinite(prevPcr) && prevPcr > 0) {
      pcrDelta = Number((pcr - prevPcr).toFixed(2));
    }
  }

  return {
    pcr: roundedPcr,
    pcrDelta,
    putOi,
    putOiDelta,
    putOiChangePct,
    callOi,
    callOiDelta,
    callOiChangePct,
  };
}

export function getMarketScheduleInfo(
  universe: FnoUniverseSymbol[],
  niftyPcr?: MonthlyPcrSnapshot | null,
): MarketScheduleInfo {
  const now = new Date();
  const nowSec = Math.floor(now.getTime() / 1000);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const weekday = parts.find((p) => p.type === 'weekday')?.value || '';
  const hourRaw = Number(parts.find((p) => p.type === 'hour')?.value || '0');
  const hour = hourRaw === 24 ? 0 : hourRaw;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value || '0');
  const totalMinutes = hour * 60 + minute;

  const isWeekend = weekday === 'Sat' || weekday === 'Sun';
  const isLiveMarketHours = !isWeekend && totalMinutes >= 9 * 60 + 15 && totalMinutes <= 15 * 60 + 30;

  let sessionStatus: MarketScheduleInfo['sessionStatus'];
  let tradingDateSec = nowSec;
  if (isLiveMarketHours) {
    sessionStatus = 'Live Market';
    tradingDateSec = nowSec;
  } else if (isWeekend) {
    sessionStatus = 'Weekend';
    tradingDateSec = nowSec - (weekday === 'Sat' ? 86400 : 2 * 86400);
  } else if (totalMinutes < 9 * 60 + 15) {
    sessionStatus = 'Pre-Market';
    tradingDateSec = nowSec;
  } else {
    sessionStatus = 'Post-Market';
    tradingDateSec = nowSec;
  }

  const niftyItem = universe.find((u) => u.symbol === 'NIFTY');
  return {
    tradingDate: formatIstDate(tradingDateSec),
    isLiveMarketHours,
    sessionStatus,
    niftyWeeklyOptionExpiry: niftyItem?.nextOptionExpiryDate || 'Current',
    niftyWeeklyOptionExpiryEpoch: niftyItem?.nextOptionExpiryEpoch ?? null,
    niftyMonthlyFuturesExpiry: niftyItem?.nextFuturesExpiryDate || 'Current',
    niftyMonthlyFuturesExpiryEpoch: niftyItem?.nextFuturesExpiryEpoch ?? null,
    niftyMonthlyPcr: niftyPcr?.pcr ?? null,
    niftyMonthlyPcrDelta: niftyPcr?.pcrDelta ?? null,
  };
}

let cachedNiftyMonthlyPcr: { snapshot: MonthlyPcrSnapshot; fetchedAt: number } | null = null;

export async function fetchNiftyMonthlyPcr(
  appId: string,
  accessToken: string,
  forceRefresh = false,
): Promise<MonthlyPcrSnapshot> {
  if (
    !forceRefresh &&
    cachedNiftyMonthlyPcr &&
    Date.now() - cachedNiftyMonthlyPcr.fetchedAt < 60_000
  ) {
    return cachedNiftyMonthlyPcr.snapshot;
  }

  const universe = await getNiftyFnoUniverse();
  const nifty = universe.find((u) => u.symbol === 'NIFTY');
  if (!nifty) {
    return EMPTY_MONTHLY_PCR;
  }

  const tsParam = nifty.nextFuturesExpiryEpoch
    ? `&timestamp=${encodeURIComponent(String(nifty.nextFuturesExpiryEpoch))}`
    : '';
  const chainResp = await fyersGetJson<OptionChainResponse>(
    `/data/options-chain-v3?symbol=${encodeURIComponent(nifty.quoteSymbol)}&strikecount=20&greeks=1${tsParam}`,
    appId,
    accessToken,
  );
  const snapshot = computePcrFromOptionChain(chainResp);
  cachedNiftyMonthlyPcr = { snapshot, fetchedAt: Date.now() };
  return snapshot;
}

function parseDaysToExpiry(expiryDateStr?: string): number {
  if (!expiryDateStr) return 15;
  // Fyers format can be DD-MM-YYYY or YYYY-MM-DD or epoch seconds
  if (/^\d{10}$/.test(expiryDateStr)) {
    const diffMs = Number(expiryDateStr) * 1000 - Date.now();
    return Math.max(1, Math.ceil(diffMs / 86400000));
  }
  const ddmmyyyy = expiryDateStr.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  const iso = ddmmyyyy
    ? `${ddmmyyyy[3]}-${ddmmyyyy[2]}-${ddmmyyyy[1]}`
    : expiryDateStr;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return 15;
  return Math.max(1, Math.ceil((parsed - Date.now()) / 86400000));
}

function normalizeIvValue(rawIv: number | undefined): number | null {
  if (typeof rawIv !== 'number' || !Number.isFinite(rawIv) || rawIv <= 0) {
    return null;
  }
  // If Fyers returns decimal (e.g. 0.24), convert to percentage 24.0
  return rawIv < 2.0 ? rawIv * 100 : rawIv;
}

export interface EarningsSnapshot {
  earningsInProgress: EarningsStatus;
  nextEarningsDisplay: string;
  nextEarningsConfirmed: boolean | null;
}

function formatIstDate(epochSec: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).format(new Date(epochSec * 1000));
}

export async function fetchNseEarningsMap(
  items: FnoUniverseSymbol[],
): Promise<Map<string, EarningsSnapshot>> {
  const out = new Map<string, EarningsSnapshot>();
  const equityItems = items.filter((item) => item.instrumentType === 'EQ');
  const nowSec = Math.floor(Date.now() / 1000);
  const activeWindowSec = 3 * 86400; // +/- 3 days around earnings release

  for (const item of items) {
    if (item.instrumentType === 'INDEX') {
      out.set(item.symbol, {
        earningsInProgress: 'N/A (Index)',
        nextEarningsDisplay: 'N/A',
        nextEarningsConfirmed: null,
      });
    } else {
      out.set(item.symbol, {
        earningsInProgress: 'No',
        nextEarningsDisplay: 'TBA',
        nextEarningsConfirmed: false,
      });
    }
  }

  const chunkSize = 150;
  for (let i = 0; i < equityItems.length; i += chunkSize) {
    const chunk = equityItems.slice(i, i + chunkSize);
    const tickers = chunk.map((item) => `NSE:${item.symbol.replace(/&/g, '_')}`);
    const tickerToSymbol = new Map(
      chunk.map((item) => [`NSE:${item.symbol.replace(/&/g, '_')}`, item.symbol]),
    );

    try {
      const resp = await fetch('https://scanner.tradingview.com/india/scan', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'OptionTable/1.0',
        },
        body: JSON.stringify({
          symbols: { tickers },
          columns: [
            'name',
            'earnings_release_next_date',
            'earnings_release_date',
            'earnings_release_next_time',
          ],
        }),
      });

      if (!resp.ok) continue;
      const payload = (await resp.json()) as {
        data?: Array<{ s?: string; d?: Array<string | number | null> }>;
      };

      for (const entry of payload.data ?? []) {
        const ticker = entry.s;
        if (!ticker || !Array.isArray(entry.d)) continue;
        const symbol =
          tickerToSymbol.get(ticker) ||
          (typeof entry.d[0] === 'string' ? entry.d[0] : undefined);
        if (!symbol) continue;

        const nextDateSec = typeof entry.d[1] === 'number' ? entry.d[1] : null;
        const lastDateSec = typeof entry.d[2] === 'number' ? entry.d[2] : null;
        const nextTimeCode = typeof entry.d[3] === 'number' ? entry.d[3] : 0;

        const isCurrentLast =
          lastDateSec !== null && Math.abs(nowSec - lastDateSec) <= activeWindowSec;
        const isCurrentNext =
          nextDateSec !== null && Math.abs(nextDateSec - nowSec) <= activeWindowSec;
        const earningsInProgress: EarningsStatus =
          isCurrentLast || isCurrentNext ? 'Yes' : 'No';

        let nextEarningsDisplay = 'TBA';
        let nextEarningsConfirmed: boolean | null = false;

        if (nextDateSec !== null && nextDateSec >= nowSec - 86400) {
          const daysUntil = Math.max(0, Math.round((nextDateSec - nowSec) / 86400));
          const dateLabel = formatIstDate(nextDateSec);
          const countdown = daysUntil === 0 ? 'Today' : `${daysUntil}d`;

          // SEBI Reg 29 notices confirm exact dates within ~14 days or with confirmed release time
          if (daysUntil <= 14 || nextTimeCode > 0) {
            nextEarningsDisplay = `Announced · ${dateLabel} (${countdown})`;
            nextEarningsConfirmed = true;
          } else {
            nextEarningsDisplay = `TBA (Est. ${dateLabel} · ${countdown})`;
            nextEarningsConfirmed = false;
          }
        }

        out.set(symbol, {
          earningsInProgress,
          nextEarningsDisplay,
          nextEarningsConfirmed,
        });
      }
    } catch {
      // Non-fatal: retain TBA default if earnings feed is temporarily unreachable
    }
  }

  return out;
}

export async function fetchInitialFnoRows(): Promise<OptionTableRow[]> {
  const universe = await getNiftyFnoUniverse();
  const spotMap = new Map<string, { lp: number; chp: number }>();
  const earningsMap = new Map<string, EarningsSnapshot>();
  const nowSec = Math.floor(Date.now() / 1000);
  const activeWindowSec = 3 * 86400;

  const chunkSize = 150;
  for (let i = 0; i < universe.length; i += chunkSize) {
    const chunk = universe.slice(i, i + chunkSize);
    const tickers = chunk.map((item) => `NSE:${item.symbol.replace(/&/g, '_')}`);
    const tickerToItem = new Map(
      chunk.map((item) => [`NSE:${item.symbol.replace(/&/g, '_')}`, item]),
    );

    try {
      const resp = await fetch('https://scanner.tradingview.com/india/scan', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'OptionTable/1.0',
        },
        body: JSON.stringify({
          symbols: { tickers },
          columns: [
            'name',
            'close',
            'change',
            'earnings_release_next_date',
            'earnings_release_date',
            'earnings_release_next_time',
          ],
        }),
      });
      if (!resp.ok) continue;
      const payload = (await resp.json()) as {
        data?: Array<{ s?: string; d?: Array<string | number | null> }>;
      };

      for (const entry of payload.data ?? []) {
        const ticker = entry.s;
        if (!ticker || !Array.isArray(entry.d)) continue;
        const matchedItem = tickerToItem.get(ticker);
        const symbol = matchedItem?.symbol;
        if (!symbol) continue;

        const closeVal = typeof entry.d[1] === 'number' ? entry.d[1] : 0;
        const changeVal = typeof entry.d[2] === 'number' ? entry.d[2] : 0;
        spotMap.set(symbol, { lp: closeVal, chp: changeVal });

        if (matchedItem.instrumentType === 'INDEX') {
          earningsMap.set(symbol, {
            earningsInProgress: 'N/A (Index)',
            nextEarningsDisplay: 'N/A',
            nextEarningsConfirmed: null,
          });
          continue;
        }

        const nextDateSec = typeof entry.d[3] === 'number' ? entry.d[3] : null;
        const lastDateSec = typeof entry.d[4] === 'number' ? entry.d[4] : null;
        const nextTimeCode = typeof entry.d[5] === 'number' ? entry.d[5] : 0;

        const isCurrentLast =
          lastDateSec !== null && Math.abs(nowSec - lastDateSec) <= activeWindowSec;
        const isCurrentNext =
          nextDateSec !== null && Math.abs(nextDateSec - nowSec) <= activeWindowSec;
        const earningsInProgress: EarningsStatus =
          isCurrentLast || isCurrentNext ? 'Yes' : 'No';

        let nextEarningsDisplay = 'TBA';
        let nextEarningsConfirmed: boolean | null = false;
        if (nextDateSec !== null && nextDateSec >= nowSec - 86400) {
          const daysUntil = Math.max(0, Math.round((nextDateSec - nowSec) / 86400));
          const dateLabel = formatIstDate(nextDateSec);
          const countdown = daysUntil === 0 ? 'Today' : `${daysUntil}d`;
          if (daysUntil <= 14 || nextTimeCode > 0) {
            nextEarningsDisplay = `Announced · ${dateLabel} (${countdown})`;
            nextEarningsConfirmed = true;
          } else {
            nextEarningsDisplay = `TBA (Est. ${dateLabel} · ${countdown})`;
            nextEarningsConfirmed = false;
          }
        }
        earningsMap.set(symbol, {
          earningsInProgress,
          nextEarningsDisplay,
          nextEarningsConfirmed,
        });
      }
    } catch {
      // Non-fatal fallback
    }
  }

  return universe.map((item) => {
    const spot = spotMap.get(item.symbol);
    const earnings = earningsMap.get(item.symbol) ?? {
      earningsInProgress: item.instrumentType === 'INDEX' ? 'N/A (Index)' : 'No',
      nextEarningsDisplay: item.instrumentType === 'INDEX' ? 'N/A' : 'TBA',
      nextEarningsConfirmed: item.instrumentType === 'INDEX' ? null : false,
    };

    const spotLp = spot?.lp ?? 0;
    const spotChp = spot?.chp ?? 0;
    const prevSpotEst =
      spotLp > 0 && Math.abs(spotChp) > 0 && 1 + spotChp / 100 > 0
        ? spotLp / (1 + spotChp / 100)
        : spotLp;
    const underlyingPriceDelta =
      spotLp > 0 && prevSpotEst > 0
        ? Number((spotLp - prevSpotEst).toFixed(2))
        : null;

    return {
      scanned: false,
      symbol: item.symbol,
      quoteSymbol: item.quoteSymbol,
      companyName: item.companyName,
      lotSize: item.lotSize,
      instrumentType: item.instrumentType,
      underlyingPrice: Number(spotLp.toFixed(2)),
      underlyingPriceDelta,
      changePct: Number(spotChp.toFixed(2)),
      atmImpliedVolatility: 0,
      atmIvDelta: null,
      hv10: 0,
      hv10Delta: null,
      hv30: 0,
      hv30Delta: null,
      iv52WeekLow: 0,
      iv52WeekHigh: 0,
      ivRank: 0,
      ivRankDelta: null,
      ivPercentile: 0,
      ivPercentileDelta: null,
      st14Direction: null,
      st14Value: null,
      rsi14: null,
      rsi14Delta: null,
      adx14: null,
      adx14Delta: null,
      chop14: null,
      chop14Delta: null,
      earningsInProgress: earnings.earningsInProgress,
      nextEarningsDisplay: earnings.nextEarningsDisplay,
      nextEarningsConfirmed: earnings.nextEarningsConfirmed,
      conditionStatus: 'Neutral',
      conditionSubtitle: 'Awaiting Fyers scan',
      action: 'Wait',
      optionStrategy: 'Vertical Debit spread or Stand Aside',
      ivHvRatio: 0,
      strictRuleMatch: false,
      matchReason: 'Connect Fyers and run scan to compute ATM IV / HV(10)',
      nearestExpiry:
        item.symbol === 'NIFTY' ? item.nextOptionExpiryDate : item.nextFuturesExpiryDate,
      optionExpiryDate: item.nextOptionExpiryDate,
      futuresExpiryDate: item.nextFuturesExpiryDate,
      monthlyPcr: null,
      monthlyPcrDelta: null,
      futuresOi: null,
      futuresOiDelta: null,
      futuresOiChangePct: null,
      monthlyPutOi: null,
      monthlyPutOiDelta: null,
      monthlyPutOiChangePct: null,
      monthlyCallOi: null,
      monthlyCallOiDelta: null,
      monthlyCallOiChangePct: null,
      atmStrike: 0,
      scannedAt: '',
    };
  });
}

export function calculateIvRank(
  currentAtmIv: number,
  iv52WeekLow: number,
  iv52WeekHigh: number,
): number {
  const range = iv52WeekHigh - iv52WeekLow;
  if (range <= 0) return 0;
  const rank = ((currentAtmIv - iv52WeekLow) / range) * 100;
  return Math.max(0, Math.min(100, rank));
}

const YAHOO_INDEX_MAP: Record<string, string> = {
  NIFTY: '^NSEI',
  BANKNIFTY: '^NSEBANK',
  FINNIFTY: '^CNXFIN',
  MIDCPNIFTY: 'NIFTY_MIDCAP_100.NS',
  NIFTYNXT50: '^NSMIDCP',
};

async function fetchYahooDailyCandles(item: FnoUniverseSymbol): Promise<OhlcCandle[]> {
  const yahooSym =
    item.instrumentType === 'INDEX'
      ? YAHOO_INDEX_MAP[item.symbol] || `${item.symbol}.NS`
      : `${item.symbol}.NS`;

  try {
    const resp = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?range=1y&interval=1d`,
      { headers: { 'User-Agent': 'Mozilla/5.0' } },
    );
    if (!resp.ok) return [];
    const json = (await resp.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              high?: Array<number | null>;
              low?: Array<number | null>;
              close?: Array<number | null>;
            }>;
          };
        }>;
      };
    };
    const result = json.chart?.result?.[0];
    const timestamps = result?.timestamp ?? [];
    const quote = result?.indicators?.quote?.[0];
    const rawOpens = quote?.open ?? [];
    const rawHighs = quote?.high ?? [];
    const rawLows = quote?.low ?? [];
    const rawCloses = quote?.close ?? [];
    const out: OhlcCandle[] = [];
    for (let i = 0; i < rawCloses.length; i += 1) {
      const c = rawCloses[i];
      if (typeof c !== 'number' || !Number.isFinite(c) || c <= 0) continue;
      const o = typeof rawOpens[i] === 'number' && rawOpens[i]! > 0 ? rawOpens[i]! : c;
      const h = typeof rawHighs[i] === 'number' && rawHighs[i]! > 0 ? rawHighs[i]! : Math.max(o, c);
      const l = typeof rawLows[i] === 'number' && rawLows[i]! > 0 ? rawLows[i]! : Math.min(o, c);
      const t = typeof timestamps[i] === 'number' ? timestamps[i]! : i;
      out.push({ time: t, open: o, high: h, low: l, close: c });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchYahooDailyCloses(item: FnoUniverseSymbol): Promise<number[]> {
  const candles = await fetchYahooDailyCandles(item);
  return candles.map((c) => c.close);
}

export async function scanSingleFnoSymbol(params: {
  item: FnoUniverseSymbol;
  spotPrice: number;
  changePct: number;
  prevClose?: number;
  earnings?: EarningsSnapshot;
  monthlyPcrOverride?: MonthlyPcrSnapshot | null;
  futuresOiOverride?: FuturesOiSnapshot | null;
  appId: string;
  accessToken: string;
}): Promise<OptionTableRow | null> {
  const {
    item,
    spotPrice,
    changePct,
    prevClose,
    earnings,
    monthlyPcrOverride,
    futuresOiOverride,
    appId,
    accessToken,
  } = params;
  const toDate = new Date();
  const fromDate = new Date(toDate.getTime() - 375 * 86400000);

  const [historyData, chainData] = await Promise.all([
    fyersGetJson<{ s?: string; candles?: number[][] }>(
      `/data/history?symbol=${encodeURIComponent(item.quoteSymbol)}&resolution=D&date_format=0&range_from=${formatDateIso(fromDate)}&range_to=${formatDateIso(toDate)}&cont_flag=1`,
      appId,
      accessToken,
    ).catch((err) => {
      if (err instanceof FyersAuthError) throw err;
      return { candles: [] as number[][] };
    }),
    fyersGetJson<OptionChainResponse>(
      `/data/options-chain-v3?symbol=${encodeURIComponent(item.quoteSymbol)}&strikecount=12&greeks=1`,
      appId,
      accessToken,
    ),
  ]);

  const rawCandles = Array.isArray(historyData.candles) ? historyData.candles : [];
  let ohlcCandles: OhlcCandle[] = rawCandles
    .slice()
    .sort((a, b) => a[0] - b[0])
    .filter((c) => c.length >= 5 && typeof c[4] === 'number' && c[4] > 0)
    .map((c) => ({
      time: c[0],
      open: typeof c[1] === 'number' && c[1] > 0 ? c[1] : c[4],
      high: typeof c[2] === 'number' && c[2] > 0 ? c[2] : c[4],
      low: typeof c[3] === 'number' && c[3] > 0 ? c[3] : c[4],
      close: c[4],
    }));

  if (ohlcCandles.length < 32) {
    const yahooCandles = await fetchYahooDailyCandles(item);
    if (yahooCandles.length > ohlcCandles.length) {
      ohlcCandles = yahooCandles;
    }
  }

  const closes = ohlcCandles.map((c) => c.close);

  let activeChainData = chainData;
  const expiryList = chainData.data?.expiryData ?? [];
  const isNiftyWeeklyOptions =
    item.symbol === 'NIFTY' &&
    item.nextOptionExpiryEpoch !== null &&
    item.nextFuturesExpiryEpoch !== null &&
    item.nextOptionExpiryEpoch < item.nextFuturesExpiryEpoch - 86400;
  const targetOptionEpoch = isNiftyWeeklyOptions
    ? item.nextOptionExpiryEpoch
    : item.nextFuturesExpiryEpoch;
  let nearestExpiry = isNiftyWeeklyOptions
    ? item.nextOptionExpiryDate
    : item.nextFuturesExpiryDate || expiryList[0]?.date || 'Current';
  let daysToExpiry = targetOptionEpoch
    ? Math.max(1, Math.ceil((targetOptionEpoch * 1000 - Date.now()) / 86400000))
    : parseDaysToExpiry(
        expiryList[0]?.expiry !== undefined
          ? String(expiryList[0].expiry)
          : expiryList[0]?.date,
      );

  if (targetOptionEpoch && expiryList.length > 0) {
    const matched = expiryList.find((exp) => {
      const expNum = Number(exp.expiry || 0);
      if (Number.isFinite(expNum) && expNum > 0) {
        return Math.abs(expNum - targetOptionEpoch) <= 86400;
      }
      return false;
    });

    const firstExpiryStr = expiryList[0]?.expiry !== undefined ? String(expiryList[0].expiry) : '';
    const matchedExpiryStr = matched?.expiry !== undefined ? String(matched.expiry) : '';

    if (matchedExpiryStr && matchedExpiryStr !== firstExpiryStr) {
      try {
        activeChainData = await fyersGetJson<OptionChainResponse>(
          `/data/options-chain-v3?symbol=${encodeURIComponent(item.quoteSymbol)}&strikecount=12&greeks=1&timestamp=${encodeURIComponent(matchedExpiryStr)}`,
          appId,
          accessToken,
        );
      } catch (err) {
        if (err instanceof FyersAuthError) throw err;
        // Retain initial chain if specific timestamp query fails
      }
      if (matched?.date) {
        nearestExpiry = matched.date;
      }
      daysToExpiry = parseDaysToExpiry(matchedExpiryStr || matched?.date);
    } else if (matched?.date) {
      nearestExpiry = matched.date;
    }
  }

  // Monthly PCR ratio & Put/Call OI delta from yesterday's close
  let monthlyPcrSnapshot: MonthlyPcrSnapshot =
    monthlyPcrOverride ??
    (isNiftyWeeklyOptions ? EMPTY_MONTHLY_PCR : computePcrFromOptionChain(activeChainData));
  if (
    isNiftyWeeklyOptions &&
    !monthlyPcrOverride &&
    item.nextFuturesExpiryEpoch
  ) {
    try {
      monthlyPcrSnapshot = await fetchNiftyMonthlyPcr(appId, accessToken);
    } catch (err) {
      if (err instanceof FyersAuthError) throw err;
    }
  }

  let futuresOiSnapshot: FuturesOiSnapshot = futuresOiOverride ?? {
    oi: null,
    oiDelta: null,
    oiChangePct: null,
  };
  if (futuresOiOverride === undefined && item.nextFuturesTicker) {
    const futMap = await fetchFuturesOiMap(appId, accessToken, [item]).catch((err) => {
      if (err instanceof FyersAuthError) throw err;
      return new Map<string, FuturesOiSnapshot>();
    });
    const matchedFut = futMap.get(item.symbol);
    if (matchedFut) {
      futuresOiSnapshot = matchedFut;
    }
  }

  const resolveChainMetrics = (
    items: OptionChainItem[],
    fallbackSpot: number,
    dte: number,
    fallbackPrevSpot?: number,
  ): {
    spot: number;
    prevSpotUsed: number;
    atmStrike: number;
    atmIvValues: number[];
    atmIvDeltaValues: number[];
    prevAtmIvValues: number[];
  } => {
    const chainUnderlying = items.find((c) => c.strike_price === -1 || c.option_type === '');
    const spot =
      fallbackSpot > 0
        ? fallbackSpot
        : typeof chainUnderlying?.ltp === 'number' && chainUnderlying.ltp > 0
          ? chainUnderlying.ltp
          : closes.length > 0
            ? closes[closes.length - 1]
            : 0;

    const prevSpotUsed =
      fallbackPrevSpot && fallbackPrevSpot > 0
        ? fallbackPrevSpot
        : closes.length >= 2
          ? closes[closes.length - 2]
          : spot;

    if (spot <= 0) {
      return {
        spot: 0,
        prevSpotUsed: 0,
        atmStrike: 0,
        atmIvValues: [],
        atmIvDeltaValues: [],
        prevAtmIvValues: [],
      };
    }

    const strikes = Array.from(
      new Set(
        items
          .map((c) => c.strike_price)
          .filter((s): s is number => typeof s === 'number' && s > 0),
      ),
    ).sort((a, b) => Math.abs(a - spot) - Math.abs(b - spot));

    let chosenStrike = strikes[0] ?? spot;
    const ivValues: number[] = [];
    const ivDeltaValues: number[] = [];
    const prevIvValues: number[] = [];

    for (const strike of strikes) {
      const optionsAtStrike = items.filter(
        (c) =>
          c.strike_price === strike &&
          (c.option_type === 'CE' || c.option_type === 'PE'),
      );

      const strikeIvs: number[] = [];
      const strikeIvDeltas: number[] = [];
      const strikePrevIvs: number[] = [];

      for (const opt of optionsAtStrike) {
        const optRecord = opt as OptionChainItem & {
          prev_close_price?: number;
          bid?: number;
          ask?: number;
        };
        const optType = opt.option_type === 'CE' || opt.option_type === 'PE' ? opt.option_type : null;
        const directIv = normalizeIvValue(opt.greeks?.iv ?? opt.iv);
        const currPrice =
          typeof optRecord.ltp === 'number' && optRecord.ltp > 0
            ? optRecord.ltp
            : typeof optRecord.bid === 'number' &&
                typeof optRecord.ask === 'number' &&
                optRecord.bid > 0 &&
                optRecord.ask > 0
              ? (optRecord.bid + optRecord.ask) / 2
              : 0;
        const prevOptPrice =
          typeof optRecord.prev_close_price === 'number' && optRecord.prev_close_price > 0
            ? optRecord.prev_close_price
            : 0;

        const solvedCurr =
          optType && currPrice > 0
            ? solveImpliedVolatilityPct(currPrice, spot, strike, dte, optType)
            : null;
        const solvedPrev =
          optType && prevOptPrice > 0 && prevSpotUsed > 0
            ? solveImpliedVolatilityPct(prevOptPrice, prevSpotUsed, strike, dte + 1, optType)
            : null;

        if (directIv !== null) {
          strikeIvs.push(directIv);
          if (
            solvedCurr !== null &&
            solvedPrev !== null &&
            solvedCurr > 1 &&
            solvedCurr < 250 &&
            solvedPrev > 1 &&
            solvedPrev < 250
          ) {
            const delta = solvedCurr - solvedPrev;
            if (Number.isFinite(delta) && Math.abs(delta) < 80) {
              strikeIvDeltas.push(delta);
              strikePrevIvs.push(Math.max(1, directIv - delta));
            }
          }
        } else {
          const refPrice = currPrice > 0 ? currPrice : prevOptPrice;
          if (refPrice > 0 && optType) {
            const solved =
              currPrice > 0 && solvedCurr !== null ? solvedCurr : solvedPrev;
            if (solved !== null && solved > 1 && solved < 250) {
              strikeIvs.push(solved);
              if (
                currPrice > 0 &&
                solvedCurr !== null &&
                solvedPrev !== null &&
                solvedPrev > 1 &&
                solvedPrev < 250
              ) {
                const delta = solvedCurr - solvedPrev;
                if (Number.isFinite(delta) && Math.abs(delta) < 80) {
                  strikeIvDeltas.push(delta);
                  strikePrevIvs.push(Math.max(1, solvedPrev));
                }
              }
            }
          }
        }
      }

      if (strikeIvs.length > 0) {
        chosenStrike = strike;
        ivValues.push(...strikeIvs);
        ivDeltaValues.push(...strikeIvDeltas);
        prevIvValues.push(...strikePrevIvs);
        break;
      }
    }

    return {
      spot,
      prevSpotUsed,
      atmStrike: chosenStrike,
      atmIvValues: ivValues,
      atmIvDeltaValues: ivDeltaValues,
      prevAtmIvValues: prevIvValues,
    };
  };

  let chainMetrics = resolveChainMetrics(
    activeChainData.data?.optionsChain ?? [],
    spotPrice,
    daysToExpiry,
    prevClose,
  );

  if (
    chainMetrics.atmIvValues.length === 0 &&
    activeChainData !== chainData &&
    (chainData.data?.optionsChain?.length ?? 0) > 0
  ) {
    const fallbackDte = parseDaysToExpiry(
      expiryList[0]?.expiry !== undefined
        ? String(expiryList[0].expiry)
        : expiryList[0]?.date,
    );
    const fallbackMetrics = resolveChainMetrics(
      chainData.data?.optionsChain ?? [],
      spotPrice,
      fallbackDte,
      prevClose,
    );
    if (fallbackMetrics.atmIvValues.length > 0) {
      chainMetrics = fallbackMetrics;
      nearestExpiry = expiryList[0]?.date || nearestExpiry;
    }
  }

  const resolvedSpot = chainMetrics.spot;
  const atmStrike = chainMetrics.atmStrike;
  const atmIvValues = chainMetrics.atmIvValues;

  if (resolvedSpot <= 0 || closes.length < 12 || atmIvValues.length === 0) {
    return null;
  }

  // Derive consistent yesterday's close spot & delta
  const resolvedPrevSpot =
    prevClose && prevClose > 0
      ? prevClose
      : closes.length >= 2 && Math.abs(resolvedSpot - closes[closes.length - 1]) / resolvedSpot > 0.0005
        ? closes[closes.length - 1]
        : closes.length >= 2
          ? closes[closes.length - 2]
          : resolvedSpot > 0 && Math.abs(changePct) > 0 && 1 + changePct / 100 > 0
            ? resolvedSpot / (1 + changePct / 100)
            : 0;

  const underlyingPriceDelta =
    resolvedSpot > 0 && resolvedPrevSpot > 0
      ? Number((resolvedSpot - resolvedPrevSpot).toFixed(2))
      : null;

  const computedChangePct =
    changePct !== 0
      ? changePct
      : resolvedPrevSpot > 0
        ? ((resolvedSpot - resolvedPrevSpot) / resolvedPrevSpot) * 100
        : 0;

  // Build aligned daily candles for technicals & previous-close comparison
  const todayIst = formatIstDate(Math.floor(Date.now() / 1000));
  const lastCandle = ohlcCandles[ohlcCandles.length - 1];
  const lastCandleIst = lastCandle ? formatIstDate(lastCandle.time) : '';
  const hasTodayBar = lastCandleIst === todayIst;

  let techCandles = ohlcCandles.slice();
  if (hasTodayBar && resolvedSpot > 0) {
    const last = techCandles[techCandles.length - 1];
    techCandles[techCandles.length - 1] = {
      ...last,
      high: Math.max(last.high, resolvedSpot),
      low: Math.min(last.low, resolvedSpot),
      close: resolvedSpot,
    };
  } else if (
    !hasTodayBar &&
    resolvedSpot > 0 &&
    lastCandle &&
    Math.abs(resolvedSpot - lastCandle.close) / lastCandle.close > 0.0002
  ) {
    techCandles.push({
      time: Math.floor(Date.now() / 1000),
      open: resolvedSpot,
      high: Math.max(resolvedSpot, lastCandle.close),
      low: Math.min(resolvedSpot, lastCandle.close),
      close: resolvedSpot,
    });
  }

  const techCloses = techCandles.map((c) => c.close);
  const prevCloses = techCloses.length >= 2 ? techCloses.slice(0, -1) : [];

  const hv10 = computeHvFromCloses(techCloses, 10);
  const hv30 = techCloses.length >= 31 ? computeHvFromCloses(techCloses, 30) : hv10;
  const prevHv10 = prevCloses.length >= 11 ? computeHvFromCloses(prevCloses, 10) : null;
  const prevHv30 = prevCloses.length >= 31 ? computeHvFromCloses(prevCloses, 30) : null;

  const hv10Delta = prevHv10 !== null ? Number((hv10 - prevHv10).toFixed(2)) : null;
  const hv30Delta =
    prevHv30 !== null && techCloses.length >= 31 ? Number((hv30 - prevHv30).toFixed(2)) : null;

  const rollingSeries = computeRolling20HvSeries(techCloses);
  const prevRollingSeries = computeRolling20HvSeries(prevCloses);

  const atmImpliedVolatility =
    atmIvValues.reduce((sum, v) => sum + v, 0) / atmIvValues.length;

  const atmIvDelta =
    chainMetrics.atmIvDeltaValues.length > 0
      ? Number(
          (
            chainMetrics.atmIvDeltaValues.reduce((sum, v) => sum + v, 0) /
            chainMetrics.atmIvDeltaValues.length
          ).toFixed(2),
        )
      : null;

  const prevAtmIv =
    chainMetrics.prevAtmIvValues.length > 0
      ? chainMetrics.prevAtmIvValues.reduce((sum, v) => sum + v, 0) /
        chainMetrics.prevAtmIvValues.length
      : atmIvDelta !== null
        ? Math.max(1, atmImpliedVolatility - atmIvDelta)
        : null;

  const distribution = rollingSeries.length >= 20 ? rollingSeries : [hv10, hv30];
  const iv52WeekLow = Math.min(...distribution, atmImpliedVolatility);
  const iv52WeekHigh = Math.max(...distribution, atmImpliedVolatility);

  const ivRank = calculateIvRank(atmImpliedVolatility, iv52WeekLow, iv52WeekHigh);
  const belowCount = distribution.filter((v) => v < atmImpliedVolatility).length;
  const ivPercentile = Math.max(
    0,
    Math.min(100, (belowCount / distribution.length) * 100),
  );

  let ivRankDelta: number | null = null;
  let ivPercentileDelta: number | null = null;
  if (prevAtmIv !== null && prevCloses.length >= 11) {
    const prevDist =
      prevRollingSeries.length >= 20
        ? prevRollingSeries
        : [prevHv10 ?? hv10, prevHv30 ?? hv30];
    const prevLow = Math.min(...prevDist, prevAtmIv);
    const prevHigh = Math.max(...prevDist, prevAtmIv);
    const prevIvRank = calculateIvRank(prevAtmIv, prevLow, prevHigh);
    const prevBelow = prevDist.filter((v) => v < prevAtmIv).length;
    const prevIvp = Math.max(0, Math.min(100, (prevBelow / prevDist.length) * 100));
    ivRankDelta = Number((ivRank - prevIvRank).toFixed(1));
    ivPercentileDelta = Number((ivPercentile - prevIvp).toFixed(1));
  }

  // Daily timeframe technical indicators: ST(14,3,3), RSI(14), ADX(14), Choppiness(14)
  const technicals = computeDailyTechnicals(techCandles);

  // Strict Condition Evaluation Regime across IV/HV(10), IV Rank, and IV Percentile
  const evalResult = evaluateVolatilityCondition({
    atmImpliedVolatility,
    hv10,
    ivRank,
    ivPercentile,
  });

  const resolvedEarnings: EarningsSnapshot = earnings ?? {
    earningsInProgress: item.instrumentType === 'INDEX' ? 'N/A (Index)' : 'No',
    nextEarningsDisplay: item.instrumentType === 'INDEX' ? 'N/A' : 'TBA',
    nextEarningsConfirmed: item.instrumentType === 'INDEX' ? null : false,
  };

  return {
    scanned: true,
    symbol: item.symbol,
    quoteSymbol: item.quoteSymbol,
    companyName: item.companyName,
    lotSize: item.lotSize,
    instrumentType: item.instrumentType,
    underlyingPrice: Number(resolvedSpot.toFixed(2)),
    underlyingPriceDelta,
    changePct: Number(computedChangePct.toFixed(2)),
    atmImpliedVolatility: Number(atmImpliedVolatility.toFixed(2)),
    atmIvDelta,
    hv10: Number(hv10.toFixed(2)),
    hv10Delta,
    hv30: Number(hv30.toFixed(2)),
    hv30Delta,
    iv52WeekLow: Number(iv52WeekLow.toFixed(2)),
    iv52WeekHigh: Number(iv52WeekHigh.toFixed(2)),
    ivRank: Number(ivRank.toFixed(1)),
    ivRankDelta,
    ivPercentile: Number(ivPercentile.toFixed(1)),
    ivPercentileDelta,
    st14Direction: technicals.st14Direction,
    st14Value: technicals.st14Value,
    rsi14: technicals.rsi14,
    rsi14Delta: technicals.rsi14Delta,
    adx14: technicals.adx14,
    adx14Delta: technicals.adx14Delta,
    chop14: technicals.chop14,
    chop14Delta: technicals.chop14Delta,
    earningsInProgress: resolvedEarnings.earningsInProgress,
    nextEarningsDisplay: resolvedEarnings.nextEarningsDisplay,
    nextEarningsConfirmed: resolvedEarnings.nextEarningsConfirmed,
    conditionStatus: evalResult.conditionStatus,
    conditionSubtitle: evalResult.conditionSubtitle,
    action: evalResult.action,
    optionStrategy: evalResult.optionStrategy,
    ivHvRatio: evalResult.ivHvRatio,
    strictRuleMatch: evalResult.strictRuleMatch,
    matchReason: evalResult.matchReason,
    nearestExpiry,
    optionExpiryDate: item.nextOptionExpiryDate || nearestExpiry,
    futuresExpiryDate: item.nextFuturesExpiryDate || nearestExpiry,
    monthlyPcr: monthlyPcrSnapshot.pcr,
    monthlyPcrDelta: monthlyPcrSnapshot.pcrDelta,
    futuresOi: futuresOiSnapshot.oi,
    futuresOiDelta: futuresOiSnapshot.oiDelta,
    futuresOiChangePct: futuresOiSnapshot.oiChangePct,
    monthlyPutOi: monthlyPcrSnapshot.putOi,
    monthlyPutOiDelta: monthlyPcrSnapshot.putOiDelta,
    monthlyPutOiChangePct: monthlyPcrSnapshot.putOiChangePct,
    monthlyCallOi: monthlyPcrSnapshot.callOi,
    monthlyCallOiDelta: monthlyPcrSnapshot.callOiDelta,
    monthlyCallOiChangePct: monthlyPcrSnapshot.callOiChangePct,
    atmStrike,
    scannedAt: new Date().toISOString(),
  };
}

export async function fetchStockStrategyDetails(params: {
  symbol: string;
  appId?: string;
  accessToken?: string;
  overrideAtmIv?: number;
  overrideHv10?: number;
  overrideHv30?: number;
  overrideIvRank?: number;
  overrideIvPercentile?: number;
  overrideSpot?: number;
  overrideChangePct?: number;
}): Promise<StockStrategyResponse> {
  const universe = await getNiftyFnoUniverse();
  const targetSymbol = params.symbol.trim().toUpperCase();
  const item = universe.find((u) => u.symbol === targetSymbol);
  if (!item) {
    throw new Error(`Symbol ${targetSymbol} is not in the Nifty F&O permitted derivatives list.`);
  }

  const ladders = globalCache.__fyersUniverseCache?.optionLadders.get(item.symbol) ?? [];
  const preferredOptExpiry =
    item.symbol === 'NIFTY' ? item.nextOptionExpiryDate : item.nextFuturesExpiryDate;
  const preferredOptEpoch =
    item.symbol === 'NIFTY' ? item.nextOptionExpiryEpoch : item.nextFuturesExpiryEpoch;
  const nearExpiryBook =
    ladders.find((b) => b.expiryDate === preferredOptExpiry) ||
    ladders[0] ||
    null;
  const nextMonthExpiryBook =
    ladders.find(
      (b) => nearExpiryBook && b.expiryEpoch > nearExpiryBook.expiryEpoch + 10 * 86400,
    ) ||
    (ladders.length > 1 ? ladders[ladders.length - 1] : null);

  let spotPrice = params.overrideSpot && params.overrideSpot > 0 ? params.overrideSpot : 0;
  let changePct = params.overrideChangePct ?? 0;
  let atmIv = params.overrideAtmIv && params.overrideAtmIv > 0 ? params.overrideAtmIv : 0;
  let hv10 = params.overrideHv10 && params.overrideHv10 > 0 ? params.overrideHv10 : 0;
  let hv30 = params.overrideHv30 && params.overrideHv30 > 0 ? params.overrideHv30 : 0;
  let ivRank = params.overrideIvRank ?? 0;
  let ivPercentile = params.overrideIvPercentile ?? 0;
  let dataSource: 'LIVE_FYERS' | 'NSE_BASELINE' =
    atmIv > 0 && hv10 > 0 ? 'LIVE_FYERS' : 'NSE_BASELINE';

  const liveChainMap = new Map<string, LiveChainQuoteEntry>();
  let nearestExpiryDate = nearExpiryBook?.expiryDate || preferredOptExpiry;
  let daysToExpiry = nearExpiryBook
    ? Math.max(1, Math.ceil((nearExpiryBook.expiryEpoch * 1000 - Date.now()) / 86400000))
    : preferredOptEpoch
      ? Math.max(1, Math.ceil((preferredOptEpoch * 1000 - Date.now()) / 86400000))
      : 18;

  const earningsMap = await fetchNseEarningsMap([item]).catch(
    () => new Map<string, EarningsSnapshot>(),
  );
  const earnings = earningsMap.get(item.symbol) ?? {
    earningsInProgress: item.instrumentType === 'INDEX' ? 'N/A (Index)' : 'No',
    nextEarningsDisplay: item.instrumentType === 'INDEX' ? 'N/A' : 'TBA',
    nextEarningsConfirmed: item.instrumentType === 'INDEX' ? null : false,
  };

  if (params.appId && params.accessToken) {
    try {
      const [quotesMap, liveRow, chainResp] = await Promise.all([
        fetchQuotesMap(params.appId, params.accessToken, [item.quoteSymbol]).catch(
          () => new Map<string, FyersQuoteEntry>(),
        ),
        scanSingleFnoSymbol({
          item,
          spotPrice,
          changePct,
          earnings,
          appId: params.appId,
          accessToken: params.accessToken,
        }).catch(() => null),
        fyersGetJson<OptionChainResponse>(
          `/data/options-chain-v3?symbol=${encodeURIComponent(item.quoteSymbol)}&strikecount=12&greeks=1${
            preferredOptEpoch
              ? `&timestamp=${encodeURIComponent(String(preferredOptEpoch))}`
              : ''
          }`,
          params.appId,
          params.accessToken,
        ).catch(() => null),
      ]);

      const quote = quotesMap.get(item.quoteSymbol);
      if (quote && quote.lp > 0) {
        spotPrice = quote.lp;
        changePct = quote.chp;
      }

      if (liveRow) {
        spotPrice = liveRow.underlyingPrice;
        changePct = liveRow.changePct;
        if (!params.overrideAtmIv) atmIv = liveRow.atmImpliedVolatility;
        if (!params.overrideHv10) hv10 = liveRow.hv10;
        hv30 = liveRow.hv30;
        ivRank = liveRow.ivRank;
        ivPercentile = liveRow.ivPercentile;
        nearestExpiryDate = liveRow.nearestExpiry;
        dataSource = 'LIVE_FYERS';
      }

      const chainItems = chainResp?.data?.optionsChain ?? [];
      for (const opt of chainItems) {
        if (
          typeof opt.strike_price === 'number' &&
          opt.strike_price > 0 &&
          (opt.option_type === 'CE' || opt.option_type === 'PE')
        ) {
          const optAny = opt as OptionChainItem & {
            prev_close_price?: number;
            oi?: number;
            greeks?: { iv?: number; delta?: number };
          };
          const ltp =
            typeof optAny.ltp === 'number' && optAny.ltp > 0
              ? optAny.ltp
              : typeof optAny.prev_close_price === 'number' && optAny.prev_close_price > 0
                ? optAny.prev_close_price
                : 0;
          liveChainMap.set(`${opt.strike_price}_${opt.option_type}`, {
            ltp,
            iv: normalizeIvValue(optAny.greeks?.iv ?? optAny.iv),
            delta: typeof optAny.greeks?.delta === 'number' ? optAny.greeks.delta : undefined,
            oi: typeof optAny.oi === 'number' ? optAny.oi : undefined,
          });
        }
      }
    } catch (err) {
      if (err instanceof FyersAuthError) throw err;
    }
  }

  // Fallback to TradingView spot + Yahoo daily closes when not scanned via Fyers yet
  if (spotPrice <= 0 || hv10 <= 0) {
    const [initialRows, yahooCloses] = await Promise.all([
      spotPrice <= 0 ? fetchInitialFnoRows().catch(() => []) : Promise.resolve([]),
      hv10 <= 0 ? fetchYahooDailyCloses(item).catch(() => []) : Promise.resolve([]),
    ]);

    if (spotPrice <= 0) {
      const matchedRow = initialRows.find((r) => r.symbol === item.symbol);
      if (matchedRow && matchedRow.underlyingPrice > 0) {
        spotPrice = matchedRow.underlyingPrice;
        changePct = matchedRow.changePct;
      }
    }

    if (yahooCloses.length >= 12) {
      if (spotPrice <= 0) {
        spotPrice = yahooCloses[yahooCloses.length - 1];
      }
      if (hv10 <= 0) {
        hv10 = Number(computeHvFromCloses(yahooCloses, 10).toFixed(2));
      }
      if (hv30 <= 0) {
        hv30 = Number(
          (yahooCloses.length >= 31
            ? computeHvFromCloses(yahooCloses, 30)
            : hv10
          ).toFixed(2),
        );
      }
      if (params.overrideIvRank === undefined || params.overrideIvPercentile === undefined) {
        const rolling = computeRolling20HvSeries(yahooCloses);
        const refIv = atmIv > 0 ? atmIv : Number((hv10 * 1.1).toFixed(2));
        const dist = rolling.length >= 20 ? rolling : [hv10, hv30];
        const lowIv = Math.min(...dist, refIv);
        const highIv = Math.max(...dist, refIv);
        if (params.overrideIvRank === undefined) {
          ivRank = Number(calculateIvRank(refIv, lowIv, highIv).toFixed(1));
        }
        if (params.overrideIvPercentile === undefined) {
          const below = dist.filter((v) => v < refIv).length;
          ivPercentile = Number(Math.max(0, Math.min(100, (below / dist.length) * 100)).toFixed(1));
        }
      }
    }
  }

  if (spotPrice <= 0 && nearExpiryBook && nearExpiryBook.strikes.length > 0) {
    spotPrice = nearExpiryBook.strikes[Math.floor(nearExpiryBook.strikes.length / 2)];
  }
  if (spotPrice <= 0) {
    spotPrice = 1000;
  }
  if (hv10 <= 0) hv10 = 20;
  if (hv30 <= 0) hv30 = hv10;
  if (atmIv <= 0) atmIv = Number((hv10 * 1.1).toFixed(2));
  if (params.overrideIvRank === undefined && ivRank === 0 && ivPercentile === 0) {
    ivRank = 40;
    ivPercentile = 40;
  }

  return buildStockStrategyResponse({
    universeItem: item,
    spotPrice,
    changePct,
    atmImpliedVolatility: atmIv,
    hv10,
    hv30,
    ivRank,
    ivPercentile,
    earningsInProgress: earnings.earningsInProgress,
    nextEarningsDisplay: earnings.nextEarningsDisplay,
    nearestExpiryDate,
    daysToExpiry,
    nearExpiryBook,
    nextMonthExpiryBook,
    liveChainMap: liveChainMap.size > 0 ? liveChainMap : undefined,
    dataSource,
  });
}

