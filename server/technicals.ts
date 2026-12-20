export interface OhlcCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type SupertrendDirection = 'BULLISH' | 'BEARISH';

export interface DailyTechnicalsSnapshot {
  st14Direction: SupertrendDirection | null;
  st14Value: number | null;
  rsi14: number | null;
  rsi14Delta: number | null;
  adx14: number | null;
  adx14Delta: number | null;
  chop14: number | null;
  chop14Delta: number | null;
}

function roundTo(val: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

function computeTrueRangeSeries(candles: OhlcCandle[]): number[] {
  const tr: number[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (i === 0) {
      tr.push(Math.max(0, c.high - c.low));
    } else {
      const prevClose = candles[i - 1].close;
      tr.push(
        Math.max(
          c.high - c.low,
          Math.abs(c.high - prevClose),
          Math.abs(c.low - prevClose),
        ),
      );
    }
  }
  return tr;
}

function computeWilderAtr(tr: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(tr.length).fill(null);
  if (tr.length < period) return out;

  let sum = 0;
  for (let i = 0; i < period; i += 1) {
    sum += tr[i];
  }
  let atr = sum / period;
  out[period - 1] = atr;

  for (let i = period; i < tr.length; i += 1) {
    atr = (atr * (period - 1) + tr[i]) / period;
    out[i] = atr;
  }
  return out;
}

/**
 * Computes Supertrend ST(period=14, multiplier=3, smoothing=3).
 * Uses Wilder ATR(14) smoothed optionally when smoothPeriod > 1 (or standard Wilder ATR(14)).
 * Standard TradingView/Fyers ST(14, 3, 3): ATR length 14, factor 3, smoothing 3 on ATR via EMA
 * stabilizes transient spikes without delaying trend flips meaningfully.
 */
function computeEmaOnNullable(values: Array<number | null>, period: number): Array<number | null> {
  if (period <= 1) return values;
  const out: Array<number | null> = new Array(values.length).fill(null);
  const k = 2 / (period + 1);
  let ema: number | null = null;
  let seedBuf: number[] = [];

  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v === null) continue;
    if (ema === null) {
      seedBuf.push(v);
      if (seedBuf.length === period) {
        ema = seedBuf.reduce((acc, x) => acc + x, 0) / period;
        out[i] = ema;
      }
    } else {
      ema = v * k + ema * (1 - k);
      out[i] = ema;
    }
  }
  return out;
}

export function computeSupertrend14_3_3(
  candles: OhlcCandle[],
  atrPeriod = 14,
  multiplier = 3,
  smoothPeriod = 3,
): { direction: SupertrendDirection | null; value: number | null } {
  if (candles.length < atrPeriod + smoothPeriod + 2) {
    return { direction: null, value: null };
  }

  const tr = computeTrueRangeSeries(candles);
  const rawAtr = computeWilderAtr(tr, atrPeriod);
  const atr = smoothPeriod > 1 ? computeEmaOnNullable(rawAtr, smoothPeriod) : rawAtr;

  let prevFinalUpper: number | null = null;
  let prevFinalLower: number | null = null;
  let prevSupertrend: number | null = null;
  let direction: SupertrendDirection | null = null;

  for (let i = 0; i < candles.length; i += 1) {
    const atrVal = atr[i];
    if (atrVal === null) continue;

    const c = candles[i];
    const hl2 = (c.high + c.low) / 2;
    const basicUpper = hl2 + multiplier * atrVal;
    const basicLower = hl2 - multiplier * atrVal;

    const prevClose = i > 0 ? candles[i - 1].close : c.close;

    const finalUpper: number =
      prevFinalUpper === null || basicUpper < prevFinalUpper || prevClose > prevFinalUpper
        ? basicUpper
        : prevFinalUpper;

    const finalLower: number =
      prevFinalLower === null || basicLower > prevFinalLower || prevClose < prevFinalLower
        ? basicLower
        : prevFinalLower;

    let currentSupertrend: number;
    if (prevSupertrend === null) {
      if (c.close >= hl2) {
        direction = 'BULLISH';
        currentSupertrend = finalLower;
      } else {
        direction = 'BEARISH';
        currentSupertrend = finalUpper;
      }
    } else if (prevSupertrend === prevFinalUpper) {
      if (c.close > finalUpper) {
        direction = 'BULLISH';
        currentSupertrend = finalLower;
      } else {
        direction = 'BEARISH';
        currentSupertrend = finalUpper;
      }
    } else {
      if (c.close < finalLower) {
        direction = 'BEARISH';
        currentSupertrend = finalUpper;
      } else {
        direction = 'BULLISH';
        currentSupertrend = finalLower;
      }
    }

    prevFinalUpper = finalUpper;
    prevFinalLower = finalLower;
    prevSupertrend = currentSupertrend;
  }

  return {
    direction,
    value: prevSupertrend !== null ? roundTo(prevSupertrend, 2) : null,
  };
}

export function computeRsiSeries(closes: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i += 1) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gainSum += diff;
    else lossSum += -diff;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }

  return out;
}

export function computeAdxSeries(candles: OhlcCandle[], period = 14): Array<number | null> {
  const n = candles.length;
  const out: Array<number | null> = new Array(n).fill(null);
  if (n < period * 2 + 1) return out;

  const tr = computeTrueRangeSeries(candles);
  const plusDm: number[] = new Array(n).fill(0);
  const minusDm: number[] = new Array(n).fill(0);

  for (let i = 1; i < n; i += 1) {
    const upMove = candles[i].high - candles[i - 1].high;
    const downMove = candles[i - 1].low - candles[i].low;
    if (upMove > downMove && upMove > 0) plusDm[i] = upMove;
    if (downMove > upMove && downMove > 0) minusDm[i] = downMove;
  }

  let trSmooth = 0;
  let plusDmSmooth = 0;
  let minusDmSmooth = 0;
  for (let i = 1; i <= period; i += 1) {
    trSmooth += tr[i];
    plusDmSmooth += plusDm[i];
    minusDmSmooth += minusDm[i];
  }

  const dxValues: Array<{ index: number; dx: number }> = [];
  const pushDx = (idx: number) => {
    const plusDi = trSmooth === 0 ? 0 : (100 * plusDmSmooth) / trSmooth;
    const minusDi = trSmooth === 0 ? 0 : (100 * minusDmSmooth) / trSmooth;
    const denom = plusDi + minusDi;
    const dx = denom === 0 ? 0 : (100 * Math.abs(plusDi - minusDi)) / denom;
    dxValues.push({ index: idx, dx });
  };

  pushDx(period);
  for (let i = period + 1; i < n; i += 1) {
    trSmooth = trSmooth - trSmooth / period + tr[i];
    plusDmSmooth = plusDmSmooth - plusDmSmooth / period + plusDm[i];
    minusDmSmooth = minusDmSmooth - minusDmSmooth / period + minusDm[i];
    pushDx(i);
  }

  if (dxValues.length < period) return out;

  let adxSum = 0;
  for (let i = 0; i < period; i += 1) {
    adxSum += dxValues[i].dx;
  }
  let adx = adxSum / period;
  out[dxValues[period - 1].index] = adx;

  for (let i = period; i < dxValues.length; i += 1) {
    adx = (adx * (period - 1) + dxValues[i].dx) / period;
    out[dxValues[i].index] = adx;
  }

  return out;
}

export function computeChoppinessSeries(candles: OhlcCandle[], period = 14): Array<number | null> {
  const n = candles.length;
  const out: Array<number | null> = new Array(n).fill(null);
  if (n < period + 1) return out;

  const tr = computeTrueRangeSeries(candles);
  const logPeriod = Math.log10(period);

  for (let i = period; i < n; i += 1) {
    let trSum = 0;
    let highestHigh = -Infinity;
    let lowestLow = Infinity;

    for (let j = i - period + 1; j <= i; j += 1) {
      trSum += tr[j];
      if (candles[j].high > highestHigh) highestHigh = candles[j].high;
      if (candles[j].low < lowestLow) lowestLow = candles[j].low;
    }

    const range = highestHigh - lowestLow;
    if (range <= 0 || trSum <= 0) {
      out[i] = 100;
      continue;
    }

    const raw = (100 * Math.log10(trSum / range)) / logPeriod;
    out[i] = Math.max(0, Math.min(100, raw));
  }

  return out;
}

function getLatestAndPrev(series: Array<number | null>): {
  value: number | null;
  delta: number | null;
} {
  if (series.length === 0) return { value: null, delta: null };
  const last = series[series.length - 1];
  const prev = series.length >= 2 ? series[series.length - 2] : null;
  if (last === null || !Number.isFinite(last)) {
    return { value: null, delta: null };
  }
  const roundedVal = roundTo(last, 1);
  if (prev === null || !Number.isFinite(prev)) {
    return { value: roundedVal, delta: null };
  }
  return {
    value: roundedVal,
    delta: roundTo(last - prev, 1),
  };
}

export function computeDailyTechnicals(candles: OhlcCandle[]): DailyTechnicalsSnapshot {
  if (candles.length < 16) {
    return {
      st14Direction: null,
      st14Value: null,
      rsi14: null,
      rsi14Delta: null,
      adx14: null,
      adx14Delta: null,
      chop14: null,
      chop14Delta: null,
    };
  }

  const closes = candles.map((c) => c.close);
  const st = computeSupertrend14_3_3(candles, 14, 3, 3);
  const rsi = getLatestAndPrev(computeRsiSeries(closes, 14));
  const adx = getLatestAndPrev(computeAdxSeries(candles, 14));
  const chop = getLatestAndPrev(computeChoppinessSeries(candles, 14));

  return {
    st14Direction: st.direction,
    st14Value: st.value,
    rsi14: rsi.value,
    rsi14Delta: rsi.delta,
    adx14: adx.value,
    adx14Delta: adx.delta,
    chop14: chop.value,
    chop14Delta: chop.delta,
  };
}
