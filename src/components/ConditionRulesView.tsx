import { useState } from 'react';
import { CONDITION_RULES, evaluateVolatilityCondition } from '../../server/conditionEngine';
import { getConditionTextClass } from './OptionResultTable';

export function ConditionRulesView() {
  const [atmIv, setAtmIv] = useState<string>('28.5');
  const [hv10, setHv10] = useState<string>('19.0');
  const [ivRank, setIvRank] = useState<string>('72.0');
  const [ivPercentile, setIvPercentile] = useState<string>('68.0');

  const parsedIv = Number(atmIv);
  const parsedHv10 = Number(hv10);
  const parsedIvRank = Number(ivRank);
  const parsedIvPercentile = Number(ivPercentile);

  const validInputs =
    Number.isFinite(parsedIv) &&
    parsedIv > 0 &&
    Number.isFinite(parsedHv10) &&
    parsedHv10 > 0 &&
    Number.isFinite(parsedIvRank) &&
    parsedIvRank >= 0 &&
    parsedIvRank <= 100 &&
    Number.isFinite(parsedIvPercentile) &&
    parsedIvPercentile >= 0 &&
    parsedIvPercentile <= 100;

  const evalResult = validInputs
    ? evaluateVolatilityCondition({
        atmImpliedVolatility: parsedIv,
        hv10: parsedHv10,
        ivRank: parsedIvRank,
        ivPercentile: parsedIvPercentile,
      })
    : null;

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Condition Evaluation Regime Matrix (Strict Filters)
          </h2>
          <p className="text-sm text-slate-600 mt-1">
            Each scanned Nifty F&amp;O stock is evaluated against all three strict regime
            parameters: <strong className="text-slate-900">IV / HV(10)</strong>,{' '}
            <strong className="text-slate-900">IV Rank</strong>, and{' '}
            <strong className="text-slate-900">IV Percentile (IVP)</strong>.
          </p>
          <p className="text-xs font-mono text-sky-700 font-medium mt-2">
            IV Rank = ((Current ATM Implied Volatility - 52 week low IV) / (52 week high IV - 52 week low IV)) * 100
          </p>
        </div>

        <div className="border border-slate-200 rounded-lg bg-white overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700">
                  <th className="py-3 px-4">Condition Regime</th>
                  <th className="py-3 px-4">IV / HV(10)</th>
                  <th className="py-3 px-4">IV Rank</th>
                  <th className="py-3 px-4">IVP</th>
                  <th className="py-3 px-4">Action</th>
                  <th className="py-3 px-4">Option Strategy</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {CONDITION_RULES.map((rule) => {
                  const color = getConditionTextClass(rule.conditionStatus);
                  return (
                    <tr key={rule.conditionStatus} className="hover:bg-slate-50">
                      <td className="py-3 px-4">
                        <div className={`font-semibold ${color}`}>{rule.conditionStatus}</div>
                        <div className="text-xs text-slate-500">{rule.subtitle}</div>
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-800 whitespace-nowrap">
                        {rule.ivHvRule}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-800 whitespace-nowrap">
                        {rule.ivRankRule}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-800 whitespace-nowrap">
                        {rule.ivPercentileRule}
                      </td>
                      <td className={`py-3 px-4 font-semibold whitespace-nowrap ${color}`}>
                        {rule.action}
                      </td>
                      <td className="py-3 px-4 text-slate-800">{rule.optionStrategy}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="border border-slate-200 rounded-lg bg-white p-5 space-y-4 shadow-xs">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            Strict Rule Tester &amp; What-If Evaluator
          </h3>
          <p className="text-xs text-slate-600 mt-1">
            Enter ATM IV, HV(10), IV Rank, and IVP to verify whether all strict regime rules are
            satisfied or which nearest regime applies.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">ATM Implied Volatility (%)</span>
            <input
              type="number"
              step="0.1"
              min="0.1"
              value={atmIv}
              onChange={(e) => setAtmIv(e.target.value)}
              className="w-full rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Historical Volatility (10) (%)</span>
            <input
              type="number"
              step="0.1"
              min="0.1"
              value={hv10}
              onChange={(e) => setHv10(e.target.value)}
              className="w-full rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">IV Rank (0 - 100)</span>
            <input
              type="number"
              step="0.1"
              min="0"
              max="100"
              value={ivRank}
              onChange={(e) => setIvRank(e.target.value)}
              className="w-full rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">IV Percentile / IVP (0 - 100)</span>
            <input
              type="number"
              step="0.1"
              min="0"
              max="100"
              value={ivPercentile}
              onChange={(e) => setIvPercentile(e.target.value)}
              className="w-full rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
            />
          </label>
        </div>

        {evalResult ? (
          <div className="border-t border-slate-200 pt-4 grid grid-cols-1 md:grid-cols-5 gap-4 text-sm">
            <div>
              <div className="text-xs text-slate-500">IV / HV(10) Ratio</div>
              <div className="font-mono tabular-nums text-base font-semibold text-slate-900 mt-0.5">
                {evalResult.ivHvRatio.toFixed(2)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Condition Eval Status</div>
              <div
                className={`text-base font-semibold mt-0.5 ${getConditionTextClass(
                  evalResult.conditionStatus,
                )}`}
              >
                {evalResult.conditionStatus}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Strict Rule Match</div>
              <div
                className={`text-sm font-semibold mt-0.5 ${
                  evalResult.strictRuleMatch ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {evalResult.strictRuleMatch ? 'Strict Match (All 3)' : 'Nearest Regime'}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Action</div>
              <div
                className={`text-base font-semibold mt-0.5 ${getConditionTextClass(
                  evalResult.conditionStatus,
                )}`}
              >
                {evalResult.action}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Option Strategy</div>
              <div className="text-sm font-medium text-slate-900 mt-0.5">
                {evalResult.optionStrategy}
              </div>
            </div>
            <div className="md:col-span-5 text-xs text-slate-600">{evalResult.matchReason}</div>
          </div>
        ) : (
          <p className="text-xs text-rose-700">
            Enter valid values for ATM IV (&gt; 0), HV(10) (&gt; 0), IV Rank (0-100), and IVP (0-100).
          </p>
        )}
      </section>
    </div>
  );
}
