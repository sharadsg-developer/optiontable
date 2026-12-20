export type VolatilityCondition =
  | 'Rich Volatility'
  | 'Elevated Volatility'
  | 'Neutral'
  | 'Subdued Volatility'
  | 'Low Volatility';

export type TradeAction =
  | 'Aggressive Sell'
  | 'Lean Sell'
  | 'Wait'
  | 'Lean Long'
  | 'Aggressive Long';

export type OptionStrategy =
  | 'Iron Condor with wide wings Or Iron Fly'
  | 'Iron Condor with tight wings Or Credit Spreads'
  | 'Vertical Debit spread or Stand Aside'
  | 'Long Strangle or Pre Event'
  | 'Long Straddle or Long Calendar';

export type EarningsStatus = 'Yes' | 'No' | 'N/A (Index)';

export interface ConditionEvaluationResult {
  conditionStatus: VolatilityCondition;
  conditionSubtitle: string;
  action: TradeAction;
  optionStrategy: OptionStrategy;
  ivHvRatio: number;
  strictRuleMatch: boolean;
  matchReason: string;
}

export interface OptionTableRow {
  scanned: boolean;
  symbol: string;
  quoteSymbol: string;
  companyName: string;
  lotSize: number;
  instrumentType: 'EQ' | 'INDEX';
  underlyingPrice: number;
  underlyingPriceDelta: number | null;
  changePct: number;
  atmImpliedVolatility: number;
  atmIvDelta: number | null;
  hv10: number;
  hv10Delta: number | null;
  hv30: number;
  hv30Delta: number | null;
  iv52WeekLow: number;
  iv52WeekHigh: number;
  ivRank: number;
  ivRankDelta: number | null;
  ivPercentile: number;
  ivPercentileDelta: number | null;
  st14Direction: 'BULLISH' | 'BEARISH' | null;
  st14Value: number | null;
  rsi14: number | null;
  rsi14Delta: number | null;
  adx14: number | null;
  adx14Delta: number | null;
  chop14: number | null;
  chop14Delta: number | null;
  earningsInProgress: EarningsStatus;
  nextEarningsDisplay: string;
  nextEarningsConfirmed: boolean | null;
  conditionStatus: VolatilityCondition;
  conditionSubtitle: string;
  action: TradeAction;
  optionStrategy: OptionStrategy;
  ivHvRatio: number;
  strictRuleMatch: boolean;
  matchReason: string;
  nearestExpiry: string;
  optionExpiryDate: string;
  futuresExpiryDate: string;
  monthlyPcr: number | null;
  monthlyPcrDelta: number | null;
  futuresOi: number | null;
  futuresOiDelta: number | null;
  futuresOiChangePct: number | null;
  monthlyPutOi: number | null;
  monthlyPutOiDelta: number | null;
  monthlyPutOiChangePct: number | null;
  monthlyCallOi: number | null;
  monthlyCallOiDelta: number | null;
  monthlyCallOiChangePct: number | null;
  atmStrike: number;
  scannedAt: string;
}

export interface MarketScheduleInfo {
  tradingDate: string;
  isLiveMarketHours: boolean;
  sessionStatus: 'Live Market' | 'Pre-Market' | 'Post-Market' | 'Weekend';
  niftyWeeklyOptionExpiry: string;
  niftyWeeklyOptionExpiryEpoch: number | null;
  niftyMonthlyFuturesExpiry: string;
  niftyMonthlyFuturesExpiryEpoch: number | null;
  niftyMonthlyPcr: number | null;
  niftyMonthlyPcrDelta: number | null;
}

export interface FnoUniverseSymbol {
  symbol: string;
  quoteSymbol: string;
  companyName: string;
  lotSize: number;
  instrumentType: 'EQ' | 'INDEX';
  nextOptionExpiryEpoch: number | null;
  nextOptionExpiryDate: string;
  nextFuturesExpiryEpoch: number | null;
  nextFuturesExpiryDate: string;
  nextFuturesTicker: string | null;
}

export interface AuthStatusResponse {
  configured: boolean;
  hasSessionCredentials: boolean;
  appIdPreview?: string;
  connected: boolean;
  returnUrl: string;
  userName?: string;
}

export interface ConditionRuleDefinition {
  conditionStatus: VolatilityCondition;
  subtitle: string;
  ivHvRule: string;
  ivRankRule: string;
  ivPercentileRule: string;
  action: TradeAction;
  optionStrategy: OptionStrategy;
  tone: 'crimson' | 'amber' | 'slate' | 'sky' | 'emerald';
}

export interface StrategyLeg {
  side: 'BUY' | 'SELL';
  role: string;
  optionType: 'CE' | 'PE';
  strike: number;
  moneyness: 'ITM' | 'ATM' | 'OTM';
  expiryDate: string;
  contractTicker: string;
  premium: number;
  iv: number;
  delta?: number;
  oi?: number;
  priceSource: 'LIVE_FYERS' | 'MODEL_ESTIMATE';
}

export interface StrategyPayoffPoint {
  underlying: number;
  pnlPerUnit: number;
  pnlPerLot: number;
}

export interface StrategyBlueprint {
  id: string;
  name: string;
  categoryLabel: string;
  bias: 'Volatility Crush / Range-Bound' | 'Bullish Directional' | 'Bearish Directional' | 'Long Volatility / Expansion';
  summary: string;
  sellingSummary: string;
  hedgeOrLongSummary: string;
  legs: StrategyLeg[];
  netPremiumPerUnit: number;
  netPremiumPerLot: number;
  premiumType: 'CREDIT' | 'DEBIT';
  maxProfitPerLot: number | null;
  maxLossPerLot: number | null;
  breakevens: number[];
  expectedMovePts: number;
  expectedRangeLow: number;
  expectedRangeHigh: number;
  payoffCurve: StrategyPayoffPoint[];
  executionNotes: string[];
}

export interface StockStrategyResponse {
  symbol: string;
  companyName: string;
  quoteSymbol: string;
  lotSize: number;
  instrumentType: 'EQ' | 'INDEX';
  spotPrice: number;
  changePct: number;
  atmStrike: number;
  nearestExpiry: string;
  nextMonthExpiry: string;
  daysToExpiry: number;
  atmImpliedVolatility: number;
  hv10: number;
  hv30: number;
  ivRank: number;
  ivPercentile: number;
  ivHvRatio: number;
  conditionStatus: VolatilityCondition;
  action: TradeAction;
  optionStrategy: OptionStrategy;
  earningsInProgress: EarningsStatus;
  nextEarningsDisplay: string;
  dataSource: 'LIVE_FYERS' | 'NSE_BASELINE';
  strategies: StrategyBlueprint[];
}

