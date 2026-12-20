import type {
  ConditionEvaluationResult,
  ConditionRuleDefinition,
  OptionStrategy,
  TradeAction,
  VolatilityCondition,
} from '../src/types/optionTable.ts';

export const CONDITION_RULES: ConditionRuleDefinition[] = [
  {
    conditionStatus: 'Rich Volatility',
    subtitle: 'Inflated Premiums',
    ivHvRule: 'IV / HV(10) > 1.4',
    ivRankRule: 'IV Rank > 60',
    ivPercentileRule: 'IVP > 60',
    action: 'Aggressive Sell',
    optionStrategy: 'Iron Condor with wide wings Or Iron Fly',
    tone: 'crimson',
  },
  {
    conditionStatus: 'Elevated Volatility',
    subtitle: 'Little Less aggressive selling',
    ivHvRule: 'IV / HV(10) 1.2 - 1.4',
    ivRankRule: 'IV Rank 50 - 60',
    ivPercentileRule: 'IVP 50 - 60',
    action: 'Lean Sell',
    optionStrategy: 'Iron Condor with tight wings Or Credit Spreads',
    tone: 'amber',
  },
  {
    conditionStatus: 'Neutral',
    subtitle: 'Wait',
    ivHvRule: 'IV / HV(10) 1.0 - 1.2',
    ivRankRule: 'IV Rank 30 - 50',
    ivPercentileRule: 'IVP 30 - 50',
    action: 'Wait',
    optionStrategy: 'Vertical Debit spread or Stand Aside',
    tone: 'slate',
  },
  {
    conditionStatus: 'Subdued Volatility',
    subtitle: 'Moderate discount',
    ivHvRule: 'IV / HV(10) 0.9 - 1.1',
    ivRankRule: 'IV Rank 20 - 40',
    ivPercentileRule: 'IVP 20 - 40',
    action: 'Lean Long',
    optionStrategy: 'Long Strangle or Pre Event',
    tone: 'sky',
  },
  {
    conditionStatus: 'Low Volatility',
    subtitle: 'Compressed premiums',
    ivHvRule: 'IV / HV(10) < 1.0',
    ivRankRule: 'IV Rank < 30',
    ivPercentileRule: 'IVP < 25',
    action: 'Aggressive Long',
    optionStrategy: 'Long Straddle or Long Calendar',
    tone: 'emerald',
  },
];

const STRATEGY_BY_CONDITION: Record<
  VolatilityCondition,
  { subtitle: string; action: TradeAction; optionStrategy: OptionStrategy }
> = {
  'Rich Volatility': {
    subtitle: 'Inflated Premiums',
    action: 'Aggressive Sell',
    optionStrategy: 'Iron Condor with wide wings Or Iron Fly',
  },
  'Elevated Volatility': {
    subtitle: 'Little Less aggressive selling',
    action: 'Lean Sell',
    optionStrategy: 'Iron Condor with tight wings Or Credit Spreads',
  },
  Neutral: {
    subtitle: 'Wait',
    action: 'Wait',
    optionStrategy: 'Vertical Debit spread or Stand Aside',
  },
  'Subdued Volatility': {
    subtitle: 'Moderate discount',
    action: 'Lean Long',
    optionStrategy: 'Long Strangle or Pre Event',
  },
  'Low Volatility': {
    subtitle: 'Compressed premiums',
    action: 'Aggressive Long',
    optionStrategy: 'Long Straddle or Long Calendar',
  },
};

function matchesRich(ratio: number, ivRank: number, ivP: number): boolean {
  return ratio > 1.4 && ivRank > 60 && ivP > 60;
}

function matchesElevated(ratio: number, ivRank: number, ivP: number): boolean {
  return (
    ratio >= 1.2 &&
    ratio <= 1.4 &&
    ivRank >= 50 &&
    ivRank <= 60 &&
    ivP >= 50 &&
    ivP <= 60
  );
}

function matchesNeutral(ratio: number, ivRank: number, ivP: number): boolean {
  return (
    ratio >= 1.0 &&
    ratio <= 1.2 &&
    ivRank >= 30 &&
    ivRank <= 50 &&
    ivP >= 30 &&
    ivP <= 50
  );
}

function matchesSubdued(ratio: number, ivRank: number, ivP: number): boolean {
  return (
    ratio >= 0.9 &&
    ratio <= 1.1 &&
    ivRank >= 20 &&
    ivRank <= 40 &&
    ivP >= 20 &&
    ivP <= 40
  );
}

function matchesLow(ratio: number, ivRank: number, ivP: number): boolean {
  return ratio < 1.0 && ivRank < 30 && ivP < 25;
}

function distanceToRange(val: number, min: number, max: number): number {
  if (val < min) return min - val;
  if (val > max) return val - max;
  return 0;
}

function findNearestRegime(
  ratio: number,
  ivRank: number,
  ivP: number,
): VolatilityCondition {
  const candidates: Array<{
    status: VolatilityCondition;
    ratioMin: number;
    ratioMax: number;
    rankMin: number;
    rankMax: number;
    ivpMin: number;
    ivpMax: number;
  }> = [
    {
      status: 'Rich Volatility',
      ratioMin: 1.41,
      ratioMax: 5.0,
      rankMin: 60.1,
      rankMax: 100,
      ivpMin: 60.1,
      ivpMax: 100,
    },
    {
      status: 'Elevated Volatility',
      ratioMin: 1.2,
      ratioMax: 1.4,
      rankMin: 50,
      rankMax: 60,
      ivpMin: 50,
      ivpMax: 60,
    },
    {
      status: 'Neutral',
      ratioMin: 1.0,
      ratioMax: 1.2,
      rankMin: 30,
      rankMax: 50,
      ivpMin: 30,
      ivpMax: 50,
    },
    {
      status: 'Subdued Volatility',
      ratioMin: 0.9,
      ratioMax: 1.1,
      rankMin: 20,
      rankMax: 40,
      ivpMin: 20,
      ivpMax: 40,
    },
    {
      status: 'Low Volatility',
      ratioMin: 0,
      ratioMax: 0.99,
      rankMin: 0,
      rankMax: 29.9,
      ivpMin: 0,
      ivpMax: 24.9,
    },
  ];

  let bestStatus: VolatilityCondition = 'Neutral';
  let bestScore = Infinity;

  for (const c of candidates) {
    const ratioDist = distanceToRange(ratio, c.ratioMin, c.ratioMax) / 0.2;
    const rankDist = distanceToRange(ivRank, c.rankMin, c.rankMax) / 15;
    const ivpDist = distanceToRange(ivP, c.ivpMin, c.ivpMax) / 15;
    const totalScore = ratioDist * 1.4 + rankDist + ivpDist;
    if (totalScore < bestScore) {
      bestScore = totalScore;
      bestStatus = c.status;
    }
  }

  return bestStatus;
}

export function evaluateVolatilityCondition(params: {
  atmImpliedVolatility: number;
  hv10: number;
  ivRank: number;
  ivPercentile: number;
}): ConditionEvaluationResult {
  const { atmImpliedVolatility, hv10, ivRank, ivPercentile } = params;
  const safeHv10 = hv10 > 0.01 ? hv10 : 0.01;
  const ivHvRatio = Number((atmImpliedVolatility / safeHv10).toFixed(2));
  const roundedRank = Number(ivRank.toFixed(1));
  const roundedIvp = Number(ivPercentile.toFixed(1));

  if (matchesRich(ivHvRatio, roundedRank, roundedIvp)) {
    return buildResult(
      'Rich Volatility',
      ivHvRatio,
      true,
      `Strict Match: IV/HV(10) ${ivHvRatio.toFixed(2)} (> 1.4), IVR ${roundedRank} (> 60), IVP ${roundedIvp}% (> 60)`,
    );
  }

  if (matchesElevated(ivHvRatio, roundedRank, roundedIvp)) {
    return buildResult(
      'Elevated Volatility',
      ivHvRatio,
      true,
      `Strict Match: IV/HV(10) ${ivHvRatio.toFixed(2)} (1.2-1.4), IVR ${roundedRank} (50-60), IVP ${roundedIvp}% (50-60)`,
    );
  }

  // Resolve overlap cleanly between Low (<1.0, <30, <25) and Subdued (0.9-1.1, 20-40, 20-40)
  if (matchesLow(ivHvRatio, roundedRank, roundedIvp) && (!matchesSubdued(ivHvRatio, roundedRank, roundedIvp) || ivHvRatio < 0.9 || roundedIvp < 20)) {
    return buildResult(
      'Low Volatility',
      ivHvRatio,
      true,
      `Strict Match: IV/HV(10) ${ivHvRatio.toFixed(2)} (< 1.0), IVR ${roundedRank} (< 30), IVP ${roundedIvp}% (< 25)`,
    );
  }

  // Resolve overlap between Subdued (0.9-1.1, 20-40, 20-40) and Neutral (1.0-1.2, 30-50, 30-50)
  if (matchesSubdued(ivHvRatio, roundedRank, roundedIvp) && (!matchesNeutral(ivHvRatio, roundedRank, roundedIvp) || (ivHvRatio <= 1.05 && roundedRank <= 38 && roundedIvp <= 38))) {
    return buildResult(
      'Subdued Volatility',
      ivHvRatio,
      true,
      `Strict Match: IV/HV(10) ${ivHvRatio.toFixed(2)} (0.9-1.1), IVR ${roundedRank} (20-40), IVP ${roundedIvp}% (20-40)`,
    );
  }

  if (matchesNeutral(ivHvRatio, roundedRank, roundedIvp)) {
    return buildResult(
      'Neutral',
      ivHvRatio,
      true,
      `Strict Match: IV/HV(10) ${ivHvRatio.toFixed(2)} (1.0-1.2), IVR ${roundedRank} (30-50), IVP ${roundedIvp}% (30-50)`,
    );
  }

  if (matchesLow(ivHvRatio, roundedRank, roundedIvp)) {
    return buildResult(
      'Low Volatility',
      ivHvRatio,
      true,
      `Strict Match: IV/HV(10) ${ivHvRatio.toFixed(2)} (< 1.0), IVR ${roundedRank} (< 30), IVP ${roundedIvp}% (< 25)`,
    );
  }

  const nearest = findNearestRegime(ivHvRatio, roundedRank, roundedIvp);
  return buildResult(
    nearest,
    ivHvRatio,
    false,
    `Nearest Regime (Strict filter not met: IV/HV(10) ${ivHvRatio.toFixed(2)}, IVR ${roundedRank}, IVP ${roundedIvp}%)`,
  );
}

function buildResult(
  conditionStatus: VolatilityCondition,
  ivHvRatio: number,
  strictRuleMatch: boolean,
  matchReason: string,
): ConditionEvaluationResult {
  const meta = STRATEGY_BY_CONDITION[conditionStatus];
  return {
    conditionStatus,
    conditionSubtitle: meta.subtitle,
    action: meta.action,
    optionStrategy: meta.optionStrategy,
    ivHvRatio,
    strictRuleMatch,
    matchReason,
  };
}
