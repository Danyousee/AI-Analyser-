import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import { formatCandleTime, formatPrice } from '../lib/format.ts';
import type { AccuracyGroupMetrics, AccuracySummaryResponse } from '../types/trading.ts';

interface AccuracyPanelProps {
  refreshTrigger?: number;
}

function GroupMetricsTable({
  title,
  groups,
}: {
  title: string;
  groups: AccuracyGroupMetrics[];
}) {
  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
      <div className="px-3.5 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-[11px] font-semibold text-slate-700 dark:text-slate-300">
        {title}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
              <th className="py-2 px-3">Segment</th>
              <th className="py-2 px-2.5 text-right">n (Filled)</th>
              <th className="py-2 px-2.5 text-right">Open / Exp</th>
              <th className="py-2 px-2.5 text-right">Hit Rate</th>
              <th className="py-2 px-3 text-right">Avg R</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
            {groups.map((g) => (
              <tr key={g.key} className="h-9 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                <td className="px-3 font-medium text-slate-900 dark:text-slate-100">
                  <div className="flex items-center gap-1.5">
                    <span>{g.label}</span>
                    {g.lowSample && (
                      <span
                        title="Low sample size (n < 30 resolved filled trades)"
                        className="text-[10px] font-mono text-amber-600 dark:text-amber-400"
                      >
                        (n&lt;30)
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  {g.resolvedFilled}
                </td>
                <td className="px-2.5 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {g.open} / {g.expired}
                </td>
                <td className="px-2.5 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                  {g.resolvedFilled > 0 ? `${g.hitRatePercent.toFixed(1)}%` : '—'}
                </td>
                <td
                  className={`px-3 text-right font-mono tabular-nums font-semibold ${
                    g.resolvedFilled === 0
                      ? 'text-slate-400 dark:text-slate-500'
                      : g.avgR >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {g.resolvedFilled > 0
                    ? `${g.avgR >= 0 ? '+' : ''}${g.avgR.toFixed(3)}R`
                    : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export const AccuracyPanel: React.FC<AccuracyPanelProps> = ({ refreshTrigger = 0 }) => {
  const [summary, setSummary] = useState<AccuracySummaryResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/accuracy');
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Failed to load accuracy metrics.');
      setSummary(body as AccuracySummaryResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load accuracy log.');
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshOutcomes = async () => {
    setRefreshing(true);
    setError(null);
    try {
      const res = await fetch('/api/accuracy/refresh', { method: 'POST' });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Outcome evaluation failed.');
      setSummary(body as AccuracySummaryResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to refresh outcomes.');
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadSummary();
  }, [loadSummary, refreshTrigger]);

  const isLowSample = !summary || summary.resolvedFilledCount < 30;

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Accuracy Log (Live Forward Verification)
            </h3>
            {summary && (
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {summary.totalLogged} logged · {summary.resolvedFilledCount} filled · {summary.openCount} open
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Tracks generated chart setups against subsequent closed candles (12-bar limit TTL, SL-first, 40/30/30 BE after TP1, 60-bar exit)
          </p>
        </div>

        <button
          type="button"
          disabled={refreshing || loading}
          onClick={refreshOutcomes}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          {refreshing ? 'Checking Candles...' : 'Refresh Outcomes'}
        </button>
      </div>

      {error && (
        <div className="m-4 border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 rounded-md px-3.5 py-2.5 text-xs">
          {error}
        </div>
      )}

      {summary && (
        <div className="p-5 space-y-4">
          {isLowSample && (
            <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Low-sample warning (n = {summary.resolvedFilledCount} &lt; 30 resolved filled setups): forward hit rates and average R are statistically unstable until at least 30 filled trades resolve.
              </span>
            </div>
          )}

          {!isLowSample && (
            <div className="flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                Overall resolved forward performance (n = {summary.resolvedFilledCount}): {summary.overallHitRatePercent.toFixed(1)}% hit rate, avg {summary.overallAvgR >= 0 ? '+' : ''}{summary.overallAvgR.toFixed(3)}R.
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <GroupMetricsTable title="Accuracy by Confidence Level" groups={summary.byConfidence} />
            <GroupMetricsTable title="Accuracy by Analysis Source" groups={summary.bySource} />
          </div>

          {summary.recentLogs.length > 0 && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
              <div className="px-3.5 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                Recent Server-Logged Analyses ({summary.recentLogs.length} latest)
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      <th className="py-2 px-3">Time</th>
                      <th className="py-2 px-2.5">Symbol</th>
                      <th className="py-2 px-2.5">Source</th>
                      <th className="py-2 px-2.5">Conf</th>
                      <th className="py-2 px-2.5">Bias</th>
                      <th className="py-2 px-2.5 text-right">Entry</th>
                      <th className="py-2 px-2.5 text-right">Stop</th>
                      <th className="py-2 px-2.5">Outcome</th>
                      <th className="py-2 px-3 text-right">Net R</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {summary.recentLogs.slice(0, 12).map((row) => (
                      <tr key={row.id} className="h-9 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {formatCandleTime(row.time, row.interval)}
                        </td>
                        <td className="px-2.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {row.symbol} · {row.interval}
                        </td>
                        <td className="px-2.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {row.source}
                        </td>
                        <td className="px-2.5 text-slate-700 dark:text-slate-300">
                          {row.confidence}
                        </td>
                        <td
                          className={`px-2.5 font-semibold ${
                            row.bias === 'LONG'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : row.bias === 'SHORT'
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-500'
                          }`}
                        >
                          {row.bias}
                        </td>
                        <td className="px-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {row.entry > 0 ? formatPrice(row.entry) : '—'}
                        </td>
                        <td className="px-2.5 text-right font-mono tabular-nums text-rose-600 dark:text-rose-400">
                          {row.stop > 0 ? formatPrice(row.stop) : '—'}
                        </td>
                        <td className="px-2.5 font-mono uppercase text-[11px] text-slate-700 dark:text-slate-300">
                          {row.outcome}
                        </td>
                        <td
                          className={`px-3 text-right font-mono tabular-nums font-semibold ${
                            row.rMultiple === null
                              ? 'text-slate-400 dark:text-slate-500'
                              : row.rMultiple >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {row.rMultiple !== null
                            ? `${row.rMultiple >= 0 ? '+' : ''}${row.rMultiple.toFixed(2)}R`
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
