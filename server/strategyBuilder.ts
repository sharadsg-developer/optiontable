import type {
  EarningsStatus,
  FnoUniverseSymbol,
  OptionStrategy,
  StockStrategyResponse,
  StrategyBlueprint,
  StrategyLeg,
  StrategyPayoffPoint,
  TradeAction,
  VolatilityCondition,
} from '../src/types/optionTable.ts';
import { evaluateVolatilityCondition } from './conditionEngine.ts';

export interface LiveChainQuoteEntry {
  ltp: number;
  iv: number | null;
  delta?: number;
  oi?: number;
}

export interface ExpiryStrikeBook {
  expiryEpoch: number;
  expiryDate: string;
  strikes: number[];
  tickers: Map<string, string>; // key: `${strike}_${CE|PE}`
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

function bsPrice(
  spot: number,
  strike: number,
  daysToExpiry: number,
  ivPct: number,
  optionType: 'CE' | 'PE',
): number {
  const t = Math.max(daysToExpiry, 1) / 365;
  const r = 0.068;
  const sigma = Math.max(ivPct, 6) / 100;
  const sqrtT = Math.sqrt(t);
  const d1 = (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * t) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const raw =
    optionType === 'CE'
      ? spot * normCdf(d1) - strike * Math.exp(-r * t) * normCdf(d2)
      : strike * Math.exp(-r * t) * normCdf(-d2) - spot * normCdf(-d1);
  return Math.max(0.05, Number(raw.toFixed(2)));
}

function bsDelta(
  spot: number,
  strike: number,
  daysToExpiry: number,
  ivPct: number,
  optionType: 'CE' | 'PE',
): number {
  const t = Math.max(daysToExpiry, 1) / 365;
  const r = 0.068;
  const sigma = Math.max(ivPct, 6) / 100;
  const d1 =
    (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * t) /
    (sigma * Math.sqrt(t));
  const raw = optionType === 'CE' ? normCdf(d1) : normCdf(d1) - 1;
  return Number(raw.toFixed(2));
}

function buildSyntheticStrikes(spot: number): number[] {
  const step =
    spot >= 20000
      ? 100
      : spot >= 5000
        ? 50
        : spot >= 1500
          ? 20
          : spot >= 500
            ? 10
            : spot >= 150
              ? 5
              : 2.5;
  const atm = Math.round(spot / step) * step;
  const out: number[] = [];
  for (let i = -15; i <= 15; i += 1) {
    const val = Number((atm + i * step).toFixed(2));
    if (val > 0) out.push(val);
  }
  return out;
}

function findClosestStrikeIndex(strikes: number[], target: number): number {
  let bestIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < strikes.length; i += 1) {
    const diff = Math.abs(strikes[i] - target);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function clampIdx(idx: number, strikes: number[]): number {
  return Math.max(0, Math.min(strikes.length - 1, idx));
}

function classifyMoneyness(
  strike: number,
  atmStrike: number,
  optionType: 'CE' | 'PE',
): 'ITM' | 'ATM' | 'OTM' {
  if (Math.abs(strike - atmStrike) < 0.001) return 'ATM';
  if (optionType === 'CE') {
    return strike < atmStrike ? 'ITM' : 'OTM';
  }
  return strike > atmStrike ? 'ITM' : 'OTM';
}

function makeLeg(params: {
  side: 'BUY' | 'SELL';
  role: string;
  optionType: 'CE' | 'PE';
  strike: number;
  atmStrike: number;
  spot: number;
  ivPct: number;
  daysToExpiry: number;
  expiryBook: ExpiryStrikeBook | null;
  fallbackExpiryDate: string;
  symbol: string;
  liveChainMap?: Map<string, LiveChainQuoteEntry>;
  useLiveChain?: boolean;
}): StrategyLeg {
  const {
    side,
    role,
    optionType,
    strike,
    atmStrike,
    spot,
    ivPct,
    daysToExpiry,
    expiryBook,
    fallbackExpiryDate,
    symbol,
    liveChainMap,
    useLiveChain = true,
  } = params;

  const key = `${strike}_${optionType}`;
  const live = useLiveChain ? liveChainMap?.get(key) : undefined;
  const legIv = live?.iv && live.iv > 0 ? Number(live.iv.toFixed(2)) : Number(ivPct.toFixed(2));
  const premium =
    live && live.ltp > 0
      ? Number(live.ltp.toFixed(2))
      : bsPrice(spot, strike, daysToExpiry, legIv, optionType);

  const delta =
    live?.delta !== undefined
      ? Number(live.delta.toFixed(2))
      : bsDelta(spot, strike, daysToExpiry, legIv, optionType);

  const contractTicker =
    expiryBook?.tickers.get(key) ||
    `NSE:${symbol}${expiryBook?.expiryDate || fallbackExpiryDate}${strike}${optionType}`.replace(
      /\s+/g,
      '',
    );

  return {
    side,
    role,
    optionType,
    strike,
    moneyness: classifyMoneyness(strike, atmStrike, optionType),
    expiryDate: expiryBook?.expiryDate || fallbackExpiryDate,
    contractTicker,
    premium,
    iv: legIv,
    delta,
    oi: live?.oi,
    priceSource: live && live.ltp > 0 ? 'LIVE_FYERS' : 'MODEL_ESTIMATE',
  };
}

function computeSingleExpiryPayoff(
  legs: StrategyLeg[],
  spot: number,
  expectedMove: number,
  lotSize: number,
  isUncappedUpside = false,
): {
  netPremiumPerUnit: number;
  netPremiumPerLot: number;
  premiumType: 'CREDIT' | 'DEBIT';
  maxProfitPerLot: number | null;
  maxLossPerLot: number | null;
  breakevens: number[];
  payoffCurve: StrategyPayoffPoint[];
} {
  // Net credit positive => user receives premium; negative => user pays debit
  const signedCashFlow = legs.reduce(
    (sum, leg) => sum + (leg.side === 'SELL' ? leg.premium : -leg.premium),
    0,
  );
  const premiumType: 'CREDIT' | 'DEBIT' = signedCashFlow >= 0 ? 'CREDIT' : 'DEBIT';
  const netPremiumPerUnit = Number(Math.abs(signedCashFlow).toFixed(2));
  const netPremiumPerLot = Number((netPremiumPerUnit * lotSize).toFixed(2));

  const legStrikes = legs.map((l) => l.strike);
  const minStrike = Math.min(...legStrikes, spot - Math.max(expectedMove * 2.2, spot * 0.1));
  const maxStrike = Math.max(...legStrikes, spot + Math.max(expectedMove * 2.2, spot * 0.1));
  const lowBound = Math.max(1, Number((minStrike * 0.96).toFixed(2)));
  const highBound = Number((maxStrike * 1.04).toFixed(2));

  const gridSet = new Set<number>([spot, ...legStrikes]);
  const steps = 60;
  for (let i = 0; i <= steps; i += 1) {
    gridSet.add(Number((lowBound + ((highBound - lowBound) * i) / steps).toFixed(2)));
  }
  const xPoints = Array.from(gridSet).sort((a, b) => a - b);

  const evalPnlAt = (s: number): number => {
    let total = 0;
    for (const leg of legs) {
      const intrinsic =
        leg.optionType === 'CE' ? Math.max(0, s - leg.strike) : Math.max(0, leg.strike - s);
      if (leg.side === 'BUY') {
        total += intrinsic - leg.premium;
      } else {
        total += leg.premium - intrinsic;
      }
    }
    return total;
  };

  const payoffCurve: StrategyPayoffPoint[] = xPoints.map((x) => {
    const unit = evalPnlAt(x);
    return {
      underlying: x,
      pnlPerUnit: Number(unit.toFixed(2)),
      pnlPerLot: Number((unit * lotSize).toFixed(0)),
    };
  });

  const breakevens: number[] = [];
  for (let i = 1; i < payoffCurve.length; i += 1) {
    const prev = payoffCurve[i - 1];
    const curr = payoffCurve[i];
    if (
      (prev.pnlPerUnit < 0 && curr.pnlPerUnit >= 0) ||
      (prev.pnlPerUnit > 0 && curr.pnlPerUnit <= 0)
    ) {
      const denom = curr.pnlPerUnit - prev.pnlPerUnit;
      const ratio = Math.abs(denom) > 1e-6 ? -prev.pnlPerUnit / denom : 0;
      const be = Number(
        (prev.underlying + ratio * (curr.underlying - prev.underlying)).toFixed(2),
      );
      if (breakevens.length === 0 || Math.abs(breakevens[breakevens.length - 1] - be) > 0.5) {
        breakevens.push(be);
      }
    }
  }

  const pnls = payoffCurve.map((p) => p.pnlPerLot);
  const maxFiniteProfit = Math.max(...pnls);
  const minFiniteLoss = Math.min(...pnls);

  return {
    netPremiumPerUnit,
    netPremiumPerLot,
    premiumType,
    maxProfitPerLot: isUncappedUpside ? null : Math.round(maxFiniteProfit),
    maxLossPerLot: Math.round(minFiniteLoss),
    breakevens,
    payoffCurve,
  };
}

function buildCalendarPayoff(
  shortNearLeg: StrategyLeg,
  longFarLeg: StrategyLeg,
  spot: number,
  expectedMove: number,
  lotSize: number,
  nearDte: number,
  farDte: number,
): {
  netPremiumPerUnit: number;
  netPremiumPerLot: number;
  premiumType: 'CREDIT' | 'DEBIT';
  maxProfitPerLot: number | null;
  maxLossPerLot: number | null;
  breakevens: number[];
  payoffCurve: StrategyPayoffPoint[];
} {
  const netDebitUnit = Number(Math.max(0.05, longFarLeg.premium - shortNearLeg.premium).toFixed(2));
  const netPremiumPerLot = Number((netDebitUnit * lotSize).toFixed(2));
  const remDte = Math.max(7, farDte - nearDte);

  const lowBound = Math.max(1, Number((spot - Math.max(expectedMove * 2.2, spot * 0.08)).toFixed(2)));
  const highBound = Number((spot + Math.max(expectedMove * 2.2, spot * 0.08)).toFixed(2));
  const xPoints: number[] = [];
  const steps = 60;
  for (let i = 0; i <= steps; i += 1) {
    xPoints.push(Number((lowBound + ((highBound - lowBound) * i) / steps).toFixed(2)));
  }

  const payoffCurve: StrategyPayoffPoint[] = xPoints.map((s) => {
    const shortIntrinsic = Math.max(0, s - shortNearLeg.strike);
    const farResidual = bsPrice(s, longFarLeg.strike, remDte, longFarLeg.iv, 'CE');
    const unit = farResidual - shortIntrinsic - netDebitUnit;
    return {
      underlying: s,
      pnlPerUnit: Number(unit.toFixed(2)),
      pnlPerLot: Number((unit * lotSize).toFixed(0)),
    };
  });

  const breakevens: number[] = [];
  for (let i = 1; i < payoffCurve.length; i += 1) {
    const prev = payoffCurve[i - 1];
    const curr = payoffCurve[i];
    if (
      (prev.pnlPerUnit < 0 && curr.pnlPerUnit >= 0) ||
      (prev.pnlPerUnit > 0 && curr.pnlPerUnit <= 0)
    ) {
      const denom = curr.pnlPerUnit - prev.pnlPerUnit;
      const ratio = Math.abs(denom) > 1e-6 ? -prev.pnlPerUnit / denom : 0;
      breakevens.push(
        Number((prev.underlying + ratio * (curr.underlying - prev.underlying)).toFixed(2)),
      );
    }
  }

  const pnls = payoffCurve.map((p) => p.pnlPerLot);
  return {
    netPremiumPerUnit: netDebitUnit,
    netPremiumPerLot,
    premiumType: 'DEBIT',
    maxProfitPerLot: Math.round(Math.max(...pnls)),
    maxLossPerLot: -Math.round(netPremiumPerLot),
    breakevens,
    payoffCurve,
  };
}

export function buildStockStrategyResponse(params: {
  universeItem: FnoUniverseSymbol;
  spotPrice: number;
  changePct: number;
  atmImpliedVolatility: number;
  hv10: number;
  hv30: number;
  ivRank: number;
  ivPercentile: number;
  earningsInProgress: EarningsStatus;
  nextEarningsDisplay: string;
  nearestExpiryDate: string;
  daysToExpiry: number;
  nearExpiryBook: ExpiryStrikeBook | null;
  nextMonthExpiryBook: ExpiryStrikeBook | null;
  liveChainMap?: Map<string, LiveChainQuoteEntry>;
  dataSource: 'LIVE_FYERS' | 'NSE_BASELINE';
}): StockStrategyResponse {
  const {
    universeItem,
    spotPrice,
    changePct,
    atmImpliedVolatility,
    hv10,
    hv30,
    ivRank,
    ivPercentile,
    earningsInProgress,
    nextEarningsDisplay,
    nearestExpiryDate,
    daysToExpiry,
    nearExpiryBook,
    nextMonthExpiryBook,
    liveChainMap,
    dataSource,
  } = params;

  const evalResult = evaluateVolatilityCondition({
    atmImpliedVolatility,
    hv10,
    ivRank,
    ivPercentile,
  });

  const strikes =
    nearExpiryBook && nearExpiryBook.strikes.length >= 9
      ? nearExpiryBook.strikes
      : buildSyntheticStrikes(spotPrice);

  const atmIdx = findClosestStrikeIndex(strikes, spotPrice);
  const atmStrike = strikes[atmIdx];
  const expectedMovePts = Number(
    (spotPrice * (Math.max(atmImpliedVolatility, 8) / 100) * Math.sqrt(Math.max(daysToExpiry, 1) / 365)).toFixed(2),
  );
  const expectedRangeLow = Number((spotPrice - expectedMovePts).toFixed(2));
  const expectedRangeHigh = Number((spotPrice + expectedMovePts).toFixed(2));

  const nextMonthExpiry = nextMonthExpiryBook?.expiryDate || 'Next Month Futures Expiry';
  const nextMonthDte = daysToExpiry + 28;

  const buildLeg = (
    side: 'BUY' | 'SELL',
    role: string,
    optionType: 'CE' | 'PE',
    strike: number,
    book: ExpiryStrikeBook | null = nearExpiryBook,
    dte = daysToExpiry,
    useLive = true,
  ) =>
    makeLeg({
      side,
      role,
      optionType,
      strike,
      atmStrike,
      spot: spotPrice,
      ivPct: atmImpliedVolatility,
      daysToExpiry: dte,
      expiryBook: book,
      fallbackExpiryDate: nearestExpiryDate,
      symbol: universeItem.symbol,
      liveChainMap,
      useLiveChain: useLive,
    });

  // Helper to resolve OTM strike indices by expected move multiplier with minimum step separation
  const pickCallSellIdx = (moveMultiplier: number, minStepsAboveAtm: number) => {
    const targetIdx = findClosestStrikeIndex(strikes, spotPrice + expectedMovePts * moveMultiplier);
    return clampIdx(Math.max(atmIdx + minStepsAboveAtm, targetIdx), strikes);
  };
  const pickPutSellIdx = (moveMultiplier: number, minStepsBelowAtm: number) => {
    const targetIdx = findClosestStrikeIndex(strikes, spotPrice - expectedMovePts * moveMultiplier);
    return clampIdx(Math.min(atmIdx - minStepsBelowAtm, targetIdx), strikes);
  };

  // --- Strategy Constructors ---
  const createIronCondor = (mode: 'WIDE' | 'TIGHT'): StrategyBlueprint => {
    const isWide = mode === 'WIDE';
    const shortPutIdx = pickPutSellIdx(isWide ? 1.0 : 0.65, isWide ? 2 : 1);
    const shortCallIdx = pickCallSellIdx(isWide ? 1.0 : 0.65, isWide ? 2 : 1);
    const wingSteps = isWide ? 3 : 1;
    const longPutIdx = clampIdx(shortPutIdx - wingSteps, strikes);
    const longCallIdx = clampIdx(shortCallIdx + wingSteps, strikes);

    const shortPutStrike = strikes[shortPutIdx];
    const longPutStrike = strikes[longPutIdx];
    const shortCallStrike = strikes[shortCallIdx];
    const longCallStrike = strikes[longCallIdx];

    const legs = [
      buildLeg('SELL', 'Short Put (Sell Strike)', 'PE', shortPutStrike),
      buildLeg('BUY', 'Long Put Hedge (Bought Wing)', 'PE', longPutStrike),
      buildLeg('SELL', 'Short Call (Sell Strike)', 'CE', shortCallStrike),
      buildLeg('BUY', 'Long Call Hedge (Bought Wing)', 'CE', longCallStrike),
    ];

    const payoff = computeSingleExpiryPayoff(
      legs,
      spotPrice,
      expectedMovePts,
      universeItem.lotSize,
    );

    return {
      id: isWide ? 'iron-condor-wide' : 'iron-condor-tight',
      name: isWide ? 'Iron Condor (Wide Wings)' : 'Iron Condor (Tight Wings)',
      categoryLabel: isWide ? 'Primary · Rich Volatility' : 'Primary · Elevated Volatility',
      bias: 'Volatility Crush / Range-Bound',
      summary: isWide
        ? `Sell OTM ${shortPutStrike} PE & ${shortCallStrike} CE outside the expected move, hedged with wide wings bought at ${longPutStrike} PE & ${longCallStrike} CE.`
        : `Sell closer OTM ${shortPutStrike} PE & ${shortCallStrike} CE for balanced theta capture, hedged with tight 1-step wings bought at ${longPutStrike} PE & ${longCallStrike} CE.`,
      sellingSummary: `Sell ${shortPutStrike} PE & Sell ${shortCallStrike} CE`,
      hedgeOrLongSummary: `Buy Hedge ${longPutStrike} PE & Buy Hedge ${longCallStrike} CE`,
      legs,
      ...payoff,
      expectedMovePts,
      expectedRangeLow,
      expectedRangeHigh,
      executionNotes: [
        `Short Strikes to Sell: ${shortPutStrike} PE (Put) and ${shortCallStrike} CE (Call).`,
        `Hedge Strikes to Buy: ${longPutStrike} PE (Lower Wing) and ${longCallStrike} CE (Upper Wing).`,
        'Enter hedge legs first (BUY) or execute as a single margin-hedged basket order to minimize margin requirement.',
      ],
    };
  };

  const createIronFly = (): StrategyBlueprint => {
    const wingSteps = 3;
    const longPutStrike = strikes[clampIdx(atmIdx - wingSteps, strikes)];
    const longCallStrike = strikes[clampIdx(atmIdx + wingSteps, strikes)];

    const legs = [
      buildLeg('SELL', 'ATM Short Put (Sell Strike)', 'PE', atmStrike),
      buildLeg('SELL', 'ATM Short Call (Sell Strike)', 'CE', atmStrike),
      buildLeg('BUY', 'OTM Put Hedge (Bought Wing)', 'PE', longPutStrike),
      buildLeg('BUY', 'OTM Call Hedge (Bought Wing)', 'CE', longCallStrike),
    ];

    const payoff = computeSingleExpiryPayoff(
      legs,
      spotPrice,
      expectedMovePts,
      universeItem.lotSize,
    );

    return {
      id: 'iron-fly',
      name: 'Iron Fly (Defined-Risk ATM Straddle Sell)',
      categoryLabel: 'Alternative · Rich Volatility',
      bias: 'Volatility Crush / Range-Bound',
      summary: `Sell ATM ${atmStrike} PE & ${atmStrike} CE to capture peak ATM implied volatility premium, capped by buying ${longPutStrike} PE & ${longCallStrike} CE hedges.`,
      sellingSummary: `Sell ATM ${atmStrike} PE & Sell ATM ${atmStrike} CE`,
      hedgeOrLongSummary: `Buy Hedge ${longPutStrike} PE & Buy Hedge ${longCallStrike} CE`,
      legs,
      ...payoff,
      expectedMovePts,
      expectedRangeLow,
      expectedRangeHigh,
      executionNotes: [
        `Short Strikes to Sell: ATM ${atmStrike} PE and ATM ${atmStrike} CE.`,
        `Hedge Strikes to Buy: ${longPutStrike} PE and ${longCallStrike} CE.`,
        'Take profits early at 25–35% of max credit if IV contracts sharply after entry.',
      ],
    };
  };

  const createBullPutCreditSpread = (): StrategyBlueprint => {
    const shortPutIdx = clampIdx(atmIdx - 1, strikes);
    const longPutIdx = clampIdx(shortPutIdx - 2, strikes);
    const shortPutStrike = strikes[shortPutIdx];
    const longPutStrike = strikes[longPutIdx];

    const legs = [
      buildLeg('SELL', 'Short Put (Sell Strike)', 'PE', shortPutStrike),
      buildLeg('BUY', 'Long Put Hedge (Bought Wing)', 'PE', longPutStrike),
    ];
    const payoff = computeSingleExpiryPayoff(legs, spotPrice, expectedMovePts, universeItem.lotSize);
    return {
      id: 'bull-put-credit',
      name: 'Bull Put Credit Spread',
      categoryLabel: 'Alternative · Elevated Volatility',
      bias: 'Bullish Directional',
      summary: `Sell OTM ${shortPutStrike} PE and buy protective ${longPutStrike} PE hedge for net credit if price stays above ${shortPutStrike}.`,
      sellingSummary: `Sell ${shortPutStrike} PE`,
      hedgeOrLongSummary: `Buy Hedge ${longPutStrike} PE`,
      legs,
      ...payoff,
      expectedMovePts,
      expectedRangeLow,
      expectedRangeHigh,
      executionNotes: [
        `Short Strike to Sell: ${shortPutStrike} PE.`,
        `Hedge Strike to Buy: ${longPutStrike} PE.`,
      ],
    };
  };

  const createBearCallCreditSpread = (): StrategyBlueprint => {
    const shortCallIdx = clampIdx(atmIdx + 1, strikes);
    const longCallIdx = clampIdx(shortCallIdx + 2, strikes);
    const shortCallStrike = strikes[shortCallIdx];
    const longCallStrike = strikes[longCallIdx];

    const legs = [
      buildLeg('SELL', 'Short Call (Sell Strike)', 'CE', shortCallStrike),
      buildLeg('BUY', 'Long Call Hedge (Bought Wing)', 'CE', longCallStrike),
    ];
    const payoff = computeSingleExpiryPayoff(legs, spotPrice, expectedMovePts, universeItem.lotSize);
    return {
      id: 'bear-call-credit',
      name: 'Bear Call Credit Spread',
      categoryLabel: 'Alternative · Elevated Volatility',
      bias: 'Bearish Directional',
      summary: `Sell OTM ${shortCallStrike} CE and buy protective ${longCallStrike} CE hedge for net credit if price stays below ${shortCallStrike}.`,
      sellingSummary: `Sell ${shortCallStrike} CE`,
      hedgeOrLongSummary: `Buy Hedge ${longCallStrike} CE`,
      legs,
      ...payoff,
      expectedMovePts,
      expectedRangeLow,
      expectedRangeHigh,
      executionNotes: [
        `Short Strike to Sell: ${shortCallStrike} CE.`,
        `Hedge Strike to Buy: ${longCallStrike} CE.`,
      ],
    };
  };

  const createLongDebitCallVerticalSpread = (label: string): StrategyBlueprint => {
    const longCallStrike = atmStrike;
    const shortOtmCallIdx = pickCallSellIdx(0.65, 2);
    const shortOtmCallStrike = strikes[shortOtmCallIdx];

    const legs = [
      buildLeg('BUY', 'Long Call Strike (ATM Bought)', 'CE', longCallStrike),
      buildLeg('SELL', 'OTM Sold Call Strike (Short Cap)', 'CE', shortOtmCallStrike),
    ];
    const payoff = computeSingleExpiryPayoff(legs, spotPrice, expectedMovePts, universeItem.lotSize);

    return {
      id: 'long-debit-call-vertical',
      name: 'Long Debit Call Vertical Spread',
      categoryLabel: label,
      bias: 'Bullish Directional',
      summary: `Buy the ATM Long Call at ${longCallStrike} CE and sell the OTM Call at ${shortOtmCallStrike} CE to lower net debit cost and cap risk.`,
      sellingSummary: `Sell OTM Call at ${shortOtmCallStrike} CE`,
      hedgeOrLongSummary: `Buy Long Call at ${longCallStrike} CE`,
      legs,
      ...payoff,
      expectedMovePts,
      expectedRangeLow,
      expectedRangeHigh,
      executionNotes: [
        `Long Call Strike (Buy): ${longCallStrike} CE (ATM).`,
        `OTM Sold Call Strike (Sell): ${shortOtmCallStrike} CE (${shortOtmCallIdx - atmIdx} steps OTM).`,
        'Max profit occurs if underlying settles at or above the OTM sold call strike at expiry.',
      ],
    };
  };

  const createLongDebitPutVerticalSpread = (): StrategyBlueprint => {
    const longPutStrike = atmStrike;
    const shortOtmPutIdx = pickPutSellIdx(0.65, 2);
    const shortOtmPutStrike = strikes[shortOtmPutIdx];

    const legs = [
      buildLeg('BUY', 'Long Put Strike (ATM Bought)', 'PE', longPutStrike),
      buildLeg('SELL', 'OTM Sold Put Strike (Short Floor)', 'PE', shortOtmPutStrike),
    ];
    const payoff = computeSingleExpiryPayoff(legs, spotPrice, expectedMovePts, universeItem.lotSize);

    return {
      id: 'long-debit-put-vertical',
      name: 'Long Debit Put Vertical Spread',
      categoryLabel: 'Alternative · Neutral (Bearish Bias)',
      bias: 'Bearish Directional',
      summary: `Buy the ATM Long Put at ${longPutStrike} PE and sell the OTM Put at ${shortOtmPutStrike} PE for defined-risk downside exposure.`,
      sellingSummary: `Sell OTM Put at ${shortOtmPutStrike} PE`,
      hedgeOrLongSummary: `Buy Long Put at ${longPutStrike} PE`,
      legs,
      ...payoff,
      expectedMovePts,
      expectedRangeLow,
      expectedRangeHigh,
      executionNotes: [
        `Long Put Strike (Buy): ${longPutStrike} PE (ATM).`,
        `OTM Sold Put Strike (Sell): ${shortOtmPutStrike} PE (${atmIdx - shortOtmPutIdx} steps OTM).`,
      ],
    };
  };

  const createLongStrangle = (): StrategyBlueprint => {
    const callIdx = clampIdx(atmIdx + 2, strikes);
    const putIdx = clampIdx(atmIdx - 2, strikes);
    const longCallStrike = strikes[callIdx];
    const longPutStrike = strikes[putIdx];

    const legs = [
      buildLeg('BUY', 'Long OTM Call (Bought Upside)', 'CE', longCallStrike),
      buildLeg('BUY', 'Long OTM Put (Bought Downside)', 'PE', longPutStrike),
    ];
    const payoff = computeSingleExpiryPayoff(
      legs,
      spotPrice,
      expectedMovePts,
      universeItem.lotSize,
      true,
    );

    return {
      id: 'long-strangle',
      name: 'Long Strangle',
      categoryLabel: 'Primary · Subdued Volatility',
      bias: 'Long Volatility / Expansion',
      summary: `Buy OTM ${longCallStrike} CE and OTM ${longPutStrike} PE while IV is discounted relative to HV(10), profiting from a breakout or IV expansion.`,
      sellingSummary: 'No Short Legs (Pure Long Option Exposure)',
      hedgeOrLongSummary: `Buy ${longPutStrike} PE & Buy ${longCallStrike} CE (OTM)`,
      legs,
      ...payoff,
      expectedMovePts,
      expectedRangeLow,
      expectedRangeHigh,
      executionNotes: [
        `Long Strikes to Buy: OTM ${longPutStrike} PE and OTM ${longCallStrike} CE.`,
        'Max loss is strictly limited to total debit paid; upside profit is uncapped beyond breakevens.',
      ],
    };
  };

  const createLongStraddle = (): StrategyBlueprint => {
    const legs = [
      buildLeg('BUY', 'Long ATM Call (Bought)', 'CE', atmStrike),
      buildLeg('BUY', 'Long ATM Put (Bought)', 'PE', atmStrike),
    ];
    const payoff = computeSingleExpiryPayoff(
      legs,
      spotPrice,
      expectedMovePts,
      universeItem.lotSize,
      true,
    );

    return {
      id: 'long-straddle',
      name: 'Long Straddle',
      categoryLabel: 'Primary · Low Volatility',
      bias: 'Long Volatility / Expansion',
      summary: `Buy ATM ${atmStrike} CE & ${atmStrike} PE at compressed volatility to capture both gamma movement and IV mean-reversion.`,
      sellingSummary: 'No Short Legs (Long ATM Straddle)',
      hedgeOrLongSummary: `Buy ATM ${atmStrike} CE & Buy ATM ${atmStrike} PE`,
      legs,
      ...payoff,
      expectedMovePts,
      expectedRangeLow,
      expectedRangeHigh,
      executionNotes: [
        `Long Strikes to Buy: ATM ${atmStrike} CE and ATM ${atmStrike} PE.`,
        'Close or roll if IV expands back above HV(10) or price breaks cleanly out of the breakeven band.',
      ],
    };
  };

  const createLongCalendar = (): StrategyBlueprint => {
    const shortNear = buildLeg(
      'SELL',
      `Near-Month Short ATM Call (${nearestExpiryDate})`,
      'CE',
      atmStrike,
      nearExpiryBook,
      daysToExpiry,
      true,
    );
    const longFar = buildLeg(
      'BUY',
      `Next-Month Long ATM Call (${nextMonthExpiry})`,
      'CE',
      atmStrike,
      nextMonthExpiryBook,
      nextMonthDte,
      false,
    );
    const payoff = buildCalendarPayoff(
      shortNear,
      longFar,
      spotPrice,
      expectedMovePts,
      universeItem.lotSize,
      daysToExpiry,
      nextMonthDte,
    );

    return {
      id: 'long-calendar',
      name: 'Long Call Calendar Spread',
      categoryLabel: 'Alternative · Low Volatility',
      bias: 'Long Volatility / Expansion',
      summary: `Sell near-month ATM ${atmStrike} CE (${nearestExpiryDate}) and buy next-month ATM ${atmStrike} CE (${nextMonthExpiry}) to benefit from positive vega and near-term theta decay.`,
      sellingSummary: `Sell ${atmStrike} CE (${nearestExpiryDate})`,
      hedgeOrLongSummary: `Buy ${atmStrike} CE (${nextMonthExpiry})`,
      legs: [shortNear, longFar],
      ...payoff,
      expectedMovePts,
      expectedRangeLow,
      expectedRangeHigh,
      executionNotes: [
        `Near Expiry Short Call: ${atmStrike} CE (${nearestExpiryDate}).`,
        `Next Expiry Long Call: ${atmStrike} CE (${nextMonthExpiry}).`,
        'Profits peak if underlying stays near ATM into near-month expiry while back-month IV rises.',
      ],
    };
  };

  let strategies: StrategyBlueprint[];
  switch (evalResult.conditionStatus) {
    case 'Rich Volatility':
      strategies = [createIronCondor('WIDE'), createIronFly()];
      break;
    case 'Elevated Volatility':
      strategies = [
        createIronCondor('TIGHT'),
        createBullPutCreditSpread(),
        createBearCallCreditSpread(),
      ];
      break;
    case 'Neutral':
      strategies = [
        createLongDebitCallVerticalSpread('Primary · Neutral (Bullish Bias)'),
        createLongDebitPutVerticalSpread(),
      ];
      break;
    case 'Subdued Volatility':
      strategies = [
        createLongStrangle(),
        createLongDebitCallVerticalSpread('Pre-Event Alternative · Subdued Volatility'),
      ];
      break;
    case 'Low Volatility':
      strategies = [createLongStraddle(), createLongCalendar()];
      break;
  }

  return {
    symbol: universeItem.symbol,
    companyName: universeItem.companyName,
    quoteSymbol: universeItem.quoteSymbol,
    lotSize: universeItem.lotSize,
    instrumentType: universeItem.instrumentType,
    spotPrice: Number(spotPrice.toFixed(2)),
    changePct: Number(changePct.toFixed(2)),
    atmStrike,
    nearestExpiry: nearestExpiryDate,
    nextMonthExpiry,
    daysToExpiry,
    atmImpliedVolatility: Number(atmImpliedVolatility.toFixed(2)),
    hv10: Number(hv10.toFixed(2)),
    hv30: Number(hv30.toFixed(2)),
    ivRank: Number(ivRank.toFixed(1)),
    ivPercentile: Number(ivPercentile.toFixed(1)),
    ivHvRatio: evalResult.ivHvRatio,
    conditionStatus: evalResult.conditionStatus as VolatilityCondition,
    action: evalResult.action as TradeAction,
    optionStrategy: evalResult.optionStrategy as OptionStrategy,
    earningsInProgress,
    nextEarningsDisplay,
    dataSource,
    strategies,
  };
}
