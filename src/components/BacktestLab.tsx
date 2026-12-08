import React, { useMemo, useState } from 'react';
import { AlertTriangle, BarChart3, CheckSquare, Play, Square } from 'lucide-react';
import { formatCandleTime, formatPrice } from '../lib/format.ts';
import type {
  BacktestMetrics,
  HtfFilterMode,
  MultiSymbolValidationResult,
  SingleBacktestResult,
  Timeframe,
} from '../types/trading.ts';

interface BacktestLabProps {
  defaultSymbol: string;
  defaultTimeframe: Timeframe;
}

type LabTab = 'single' | 'multi';

const AVAILABLE_SYMBOLS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'AVAXUSDT',
  'DOGEUSDT',
  'LINKUSDT',
  'SUIUSDT',
  'ARBUSDT',
];

function formatMetricsSummary(m: BacktestMetrics) {
  return {
    trades: String(m.trades),
    winRate: `${m.winRatePercent.toFixed(1)}%`,
    breakevenWr: `${m.breakevenWinRatePercent.toFixed(1)}%`,
    winRateWithBe: `${m.winRatePercent.toFixed(1)}% (BE ${m.breakevenWinRatePercent.toFixed(1)}%)`,
    avgPayoff: `+${m.avgWinR.toFixed(2)}R / -${m.avgLossR.toFixed(2)}R`,
    profitFactor: m.profitFactor >= 99 ? '99+' : m.profitFactor.toFixed(2),
    expectancyR: `${m.expectancyR >= 0 ? '+' : ''}${m.expectancyR.toFixed(3)}R`,
    totalReturn: `${m.totalReturnPercent >= 0 ? '+' : ''}${m.totalReturnPercent.toFixed(2)}%`,
    maxDrawdown: `-${m.maxDrawdownPercent.toFixed(2)}%`,
  };
}

function TripleMetricRow({
  label,
  smcVal,
  noZoneVal,
  indicatorVal,
}: {
  label: string;
  smcVal: string;
  noZoneVal: string;
  indicatorVal: string;
}) {
  return (
    <tr className="h-9 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
      <td className="px-3 text-xs text-slate-600 dark:text-slate-300">{label}</td>
      <td className="px-2.5 text-right text-xs font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
        {smcVal}
      </td>
      <td className="px-2.5 text-right text-xs font-mono tabular-nums text-amber-600 dark:text-amber-400">
        {noZoneVal}
      </td>
      <td className="px-3 text-right text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
        {indicatorVal}
      </td>
    </tr>
  );
}

export const BacktestLab: React.FC<BacktestLabProps> = ({
  defaultSymbol,
  defaultTimeframe,
}) => {
  const [tab, setTab] = useState<LabTab>('single');

  // Single-symbol state
  const [singleSymbol, setSingleSymbol] = useState<string>(defaultSymbol || 'BTCUSDT');
  const [singleTf, setSingleTf] = useState<Timeframe>(defaultTimeframe || '15m');
  const [singleCandles, setSingleCandles] = useState<number>(2500);
  const [minConfluence, setMinConfluence] = useState<number>(4);
  const [atrStopMult, setAtrStopMult] = useState<number>(1.4);
  const [rrTarget, setRrTarget] = useState<number>(2.2);
  const [htfFilter, setHtfFilter] = useState<HtfFilterMode>('off');
  const [singleLoading, setSingleLoading] = useState<boolean>(false);
  const [singleError, setSingleError] = useState<string | null>(null);
  const [singleResult, setSingleResult] = useState<SingleBacktestResult | null>(null);
  const [hoverCurveIdx, setHoverCurveIdx] = useState<number | null>(null);

  // Multi-symbol state
  const [selectedSymbols, setSelectedSymbols] = useState<string[]>([
    'BTCUSDT',
    'ETHUSDT',
    'SOLUSDT',
    'BNBUSDT',
  ]);
  const [multiTf, setMultiTf] = useState<Timeframe>(defaultTimeframe || '15m');
  const [candlesPerSymbol, setCandlesPerSymbol] = useState<number>(4000);
  const [inSampleRatio, setInSampleRatio] = useState<number>(0.7);
  const [runSweep, setRunSweep] = useState<boolean>(false);
  const [multiLoading, setMultiLoading] = useState<boolean>(false);
  const [multiError, setMultiError] = useState<string | null>(null);
  const [multiResult, setMultiResult] = useState<MultiSymbolValidationResult | null>(null);

  const runSingleBacktest = async () => {
    setSingleLoading(true);
    setSingleError(null);
    setHoverCurveIdx(null);
    try {
      const res = await fetch('/api/backtest/single', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: singleSymbol,
          interval: singleTf,
          candleLimit: singleCandles,
          minConfluence,
          atrStopMult,
          rrTarget,
          htfFilter,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error || 'Single-symbol backtest failed.');
      }
      setSingleResult(body as SingleBacktestResult);
    } catch (err) {
      setSingleError(err instanceof Error ? err.message : 'Backtest request failed.');
    } finally {
      setSingleLoading(false);
    }
  };

  const runMultiValidation = async () => {
    if (selectedSymbols.length === 0) {
      setMultiError('Select at least one perpetual pair to validate.');
      return;
    }
    setMultiLoading(true);
    setMultiError(null);
    try {
      const res = await fetch('/api/backtest/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbols: selectedSymbols,
          interval: multiTf,
          candlesPerSymbol,
          inSampleRatio,
          runSweep,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error || 'Multi-symbol validation failed.');
      }
      setMultiResult(body as MultiSymbolValidationResult);
    } catch (err) {
      setMultiError(err instanceof Error ? err.message : 'Validation request failed.');
    } finally {
      setMultiLoading(false);
    }
  };

  const toggleMultiSymbol = (sym: string) => {
    setSelectedSymbols((prev) => {
      if (prev.includes(sym)) {
        return prev.length > 1 ? prev.filter((s) => s !== sym) : prev;
      }
      if (prev.length >= 6) return prev;
      return [...prev, sym];
    });
  };

  // SVG Equity Curve Geometry
  const equitySvg = useMemo(() => {
    if (!singleResult || singleResult.equityCurve.length < 2) return null;
    const pts = singleResult.equityCurve;
    const width = 820;
    const height = 260;
    const padL = 64;
    const padR = 16;
    const padT = 18;
    const padB = 26;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    let minEq = 10000;
    let maxEq = 10000;
    for (const p of pts) {
      minEq = Math.min(minEq, p.smcEquity, p.noZoneEquity, p.indicatorEquity);
      maxEq = Math.max(maxEq, p.smcEquity, p.noZoneEquity, p.indicatorEquity);
    }
    const span = Math.max(200, maxEq - minEq);
    const yMin = minEq - span * 0.1;
    const yMax = maxEq + span * 0.1;
    const ySpan = yMax - yMin;

    const toX = (i: number) => padL + (i / (pts.length - 1)) * plotW;
    const toY = (v: number) => padT + ((yMax - v) / ySpan) * plotH;

    const smcPath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(p.smcEquity).toFixed(1)}`)
      .join(' ');
    const noZonePath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(p.noZoneEquity).toFixed(1)}`)
      .join(' ');
    const indicatorPath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(p.indicatorEquity).toFixed(1)}`)
      .join(' ');

    const baseline10kY = toY(10000);
    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const val = yMax - t * ySpan;
      return { y: padT + t * plotH, val };
    });

    return {
      width,
      height,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      smcPath,
      noZonePath,
      indicatorPath,
      baseline10kY,
      yTicks,
      toX,
      toY,
      pts,
    };
  }, [singleResult]);

  const activePoint =
    equitySvg && hoverCurveIdx !== null
      ? equitySvg.pts[hoverCurveIdx]
      : equitySvg
        ? equitySvg.pts[equitySvg.pts.length - 1]
        : null;

  return (
    <div className="space-y-4">
      {/* Lab Header + Segmented Mode Control */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] px-5 py-3.5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <BarChart3 className="w-4 h-4 text-blue-500 shrink-0" />
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              SMC Strategy Backtesting &amp; Statistical Validation
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Limit orders on UI SMC setups (40/30/30 scaling, BE after TP1, 60-bar exit) vs. same-direction no-zone and indicator baselines
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-md border border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setTab('single')}
            className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              tab === 'single'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Single-Symbol Walk-Forward
          </button>
          <button
            type="button"
            onClick={() => setTab('multi')}
            className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              tab === 'multi'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Multi-Symbol Validation
          </button>
        </div>
      </div>

      {tab === 'single' ? (
        <div className="space-y-4">
          {/* Single-Symbol Controls */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-4 flex flex-wrap items-end justify-between gap-4">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Perpetual Pair
                </label>
                <select
                  value={singleSymbol}
                  onChange={(e) => setSingleSymbol(e.target.value)}
                  className="px-3 py-1.5 text-xs font-mono rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                >
                  {AVAILABLE_SYMBOLS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Timeframe
                </label>
                <select
                  value={singleTf}
                  onChange={(e) => setSingleTf(e.target.value as Timeframe)}
                  className="px-3 py-1.5 text-xs font-mono rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                >
                  {(['5m', '15m', '1h', '4h', '1d'] as const).map((tf) => (
                    <option key={tf} value={tf}>
                      {tf}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  History Candles
                </label>
                <select
                  value={singleCandles}
                  onChange={(e) => setSingleCandles(Number(e.target.value))}
                  className="px-3 py-1.5 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                >
                  <option value={1000}>1,000</option>
                  <option value={2000}>2,000</option>
                  <option value={2500}>2,500</option>
                  <option value={4000}>4,000</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Min Confluence
                </label>
                <select
                  value={minConfluence}
                  onChange={(e) => setMinConfluence(Number(e.target.value))}
                  className="px-3 py-1.5 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                >
                  {[3, 4, 5, 6, 7].map((n) => (
                    <option key={n} value={n}>
                      {n} / 10
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  ATR SL Mult
                </label>
                <select
                  value={atrStopMult}
                  onChange={(e) => setAtrStopMult(Number(e.target.value))}
                  className="px-3 py-1.5 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                >
                  {[1.0, 1.2, 1.4, 1.6, 2.0].map((v) => (
                    <option key={v} value={v}>
                      {v.toFixed(1)}x
                    </option>
                  ))}
                </select>
              </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    R:R Target
                  </label>
                  <select
                    value={rrTarget}
                    onChange={(e) => setRrTarget(Number(e.target.value))}
                    className="px-3 py-1.5 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  >
                    {[1.6, 2.0, 2.2, 2.6, 3.0].map((v) => (
                      <option key={v} value={v}>
                        {v.toFixed(1)}R
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    HTF Filter
                  </label>
                  <select
                    value={htfFilter}
                    onChange={(e) => setHtfFilter(e.target.value as HtfFilterMode)}
                    className="px-3 py-1.5 text-xs font-mono rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  >
                    <option value="off">Off</option>
                    <option value="trend">Trend</option>
                    <option value="trend+location">Trend + Location</option>
                  </select>
                </div>
              </div>

              <button
                type="button"
                disabled={singleLoading}
                onClick={runSingleBacktest}
                className="px-4 py-2 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white inline-flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5" />
                {singleLoading ? 'Running Walk-Forward...' : 'Run Walk-Forward Backtest'}
              </button>
            </div>

          {singleError && (
            <div className="border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 rounded-lg px-4 py-3 text-xs">
              {singleError}
            </div>
          )}

          {singleResult ? (
            <div className="space-y-4">
              {/* Equity Curve + 3-Strategy Comparison */}
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
                <div className="xl:col-span-7 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                    <div>
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Equity Curve ($10,000 Start, 1% Risk / Trade)
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        {singleResult.symbol} · {singleResult.interval} · {singleResult.candlesLoaded.toLocaleString()} closed candles · HTF {singleResult.htfFilter} ({singleResult.source})
                      </div>
                    </div>

                    {activePoint && (
                      <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
                        <span className="text-slate-500 dark:text-slate-400">
                          {formatCandleTime(activePoint.time, singleResult.interval)}
                        </span>
                        <span className="text-blue-600 dark:text-blue-400 font-semibold">
                          SMC: ${activePoint.smcEquity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                        <span className="text-amber-600 dark:text-amber-400">
                          No-Zone: ${activePoint.noZoneEquity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                        <span className="text-slate-500 dark:text-slate-400">
                          Ind: ${activePoint.indicatorEquity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </div>
                    )}
                  </div>

                  {equitySvg ? (
                    <div className="w-full overflow-hidden">
                      <svg
                        viewBox={`0 0 ${equitySvg.width} ${equitySvg.height}`}
                        className="w-full h-auto block select-none"
                        onMouseLeave={() => setHoverCurveIdx(null)}
                        onMouseMove={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          const xRel = ((e.clientX - rect.left) / rect.width) * equitySvg.width;
                          const ratio = Math.max(
                            0,
                            Math.min(1, (xRel - equitySvg.padL) / equitySvg.plotW)
                          );
                          setHoverCurveIdx(Math.round(ratio * (equitySvg.pts.length - 1)));
                        }}
                      >
                        {equitySvg.yTicks.map((t, idx) => (
                          <g key={idx}>
                            <line
                              x1={equitySvg.padL}
                              x2={equitySvg.width - equitySvg.padR}
                              y1={t.y}
                              y2={t.y}
                              stroke="currentColor"
                              className="text-slate-200 dark:text-slate-800/80"
                              strokeDasharray="2 3"
                            />
                            <text
                              x={equitySvg.padL - 8}
                              y={t.y + 3}
                              textAnchor="end"
                              fontSize="10"
                              className="fill-slate-400 dark:fill-slate-500 font-mono"
                            >
                              ${Math.round(t.val).toLocaleString()}
                            </text>
                          </g>
                        ))}

                        <line
                          x1={equitySvg.padL}
                          x2={equitySvg.width - equitySvg.padR}
                          y1={equitySvg.baseline10kY}
                          y2={equitySvg.baseline10kY}
                          stroke="#64748B"
                          strokeOpacity={0.45}
                          strokeWidth={1}
                        />

                        {/* Indicator Baseline */}
                        <path
                          d={equitySvg.indicatorPath}
                          fill="none"
                          stroke="#94A3B8"
                          strokeWidth={1.4}
                          strokeDasharray="2 3"
                        />

                        {/* Same-Direction No-Zone Baseline */}
                        <path
                          d={equitySvg.noZonePath}
                          fill="none"
                          stroke="#F59E0B"
                          strokeWidth={1.6}
                          strokeDasharray="5 3"
                        />

                        {/* SMC Strategy Curve */}
                        <path
                          d={equitySvg.smcPath}
                          fill="none"
                          stroke="#3B82F6"
                          strokeWidth={2.2}
                        />

                        {hoverCurveIdx !== null && equitySvg.pts[hoverCurveIdx] && (
                          <g>
                            <line
                              x1={equitySvg.toX(hoverCurveIdx)}
                              x2={equitySvg.toX(hoverCurveIdx)}
                              y1={equitySvg.padT}
                              y2={equitySvg.height - equitySvg.padB}
                              stroke="#64748B"
                              strokeDasharray="3 3"
                            />
                            <circle
                              cx={equitySvg.toX(hoverCurveIdx)}
                              cy={equitySvg.toY(equitySvg.pts[hoverCurveIdx].smcEquity)}
                              r={4}
                              fill="#3B82F6"
                            />
                            <circle
                              cx={equitySvg.toX(hoverCurveIdx)}
                              cy={equitySvg.toY(equitySvg.pts[hoverCurveIdx].noZoneEquity)}
                              r={3.5}
                              fill="#F59E0B"
                            />
                            <circle
                              cx={equitySvg.toX(hoverCurveIdx)}
                              cy={equitySvg.toY(equitySvg.pts[hoverCurveIdx].indicatorEquity)}
                              r={3}
                              fill="#94A3B8"
                            />
                          </g>
                        )}
                      </svg>

                      <div className="flex flex-wrap items-center gap-5 pt-2 text-[11px] text-slate-500 dark:text-slate-400">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-3.5 h-0.5 bg-blue-500 inline-block" />
                          SMC Limit Setup
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-3.5 h-0.5 border-t border-dashed border-amber-500 inline-block" />
                          Same-Dir No-Zone (Next Open)
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-3.5 h-0.5 border-t border-dotted border-slate-400 inline-block" />
                          Indicator Baseline (EMA + RSI + MACD)
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                      Insufficient closed-bar trades to plot an equity curve under these filters.
                    </div>
                  )}
                </div>

                {/* Head-to-Head Metrics Card */}
                <div className="xl:col-span-5 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      SMC vs. Baselines
                    </h3>
                  </div>
                  {(() => {
                    const smc = formatMetricsSummary(singleResult.smcMetrics);
                    const noZ = formatMetricsSummary(singleResult.noZoneBaselineMetrics);
                    const ind = formatMetricsSummary(singleResult.indicatorBaselineMetrics);
                    return (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                              <th className="py-2 px-3">Metric</th>
                              <th className="py-2 px-2.5 text-right">SMC</th>
                              <th className="py-2 px-2.5 text-right">No-Zone</th>
                              <th className="py-2 px-3 text-right">Indicator</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                            <TripleMetricRow
                              label="Trades"
                              smcVal={smc.trades}
                              noZoneVal={noZ.trades}
                              indicatorVal={ind.trades}
                            />
                            <TripleMetricRow
                              label="Win Rate (BE)"
                              smcVal={smc.winRateWithBe}
                              noZoneVal={noZ.winRateWithBe}
                              indicatorVal={ind.winRateWithBe}
                            />
                            <TripleMetricRow
                              label="Avg Win / Loss"
                              smcVal={smc.avgPayoff}
                              noZoneVal={noZ.avgPayoff}
                              indicatorVal={ind.avgPayoff}
                            />
                            <TripleMetricRow
                              label="Profit Factor"
                              smcVal={smc.profitFactor}
                              noZoneVal={noZ.profitFactor}
                              indicatorVal={ind.profitFactor}
                            />
                            <TripleMetricRow
                              label="Expectancy"
                              smcVal={smc.expectancyR}
                              noZoneVal={noZ.expectancyR}
                              indicatorVal={ind.expectancyR}
                            />
                            <TripleMetricRow
                              label="Total Return"
                              smcVal={smc.totalReturn}
                              noZoneVal={noZ.totalReturn}
                              indicatorVal={ind.totalReturn}
                            />
                            <TripleMetricRow
                              label="Max Drawdown"
                              smcVal={smc.maxDrawdown}
                              noZoneVal={noZ.maxDrawdown}
                              indicatorVal={ind.maxDrawdown}
                            />
                          </tbody>
                        </table>
                      </div>
                    );
                  })()}
                </div>
              </div>

              {/* Assumptions List */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-4 space-y-2">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Simulation Assumptions
                </h3>
                <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-400 list-disc pl-4">
                  {singleResult.assumptions.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>

              {/* Recent Simulated Trades Table */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Recent Walk-Forward Simulated SMC Trades ({singleResult.recentTrades.length} shown)
                  </h3>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Limit @ setup.entryPrice · 40/30/30 scale · BE after TP1
                  </span>
                </div>
                {singleResult.recentTrades.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                    No SMC trades filled in this window. Try lowering Min Confluence or expanding candle depth.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          <th className="py-2 px-4">Fill Time</th>
                          <th className="py-2 px-3">Side</th>
                          <th className="py-2 px-3 text-right">Entry</th>
                          <th className="py-2 px-3 text-right">Stop Loss</th>
                          <th className="py-2 px-3 text-right">TP2</th>
                          <th className="py-2 px-3 text-right">Exit</th>
                          <th className="py-2 px-3">Outcome</th>
                          <th className="py-2 px-3 text-right">Net R</th>
                          <th className="py-2 px-4 text-right">Score</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
                        {singleResult.recentTrades.map((t, i) => (
                          <tr
                            key={`${t.entryTime}_${i}`}
                            className="h-9 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                          >
                            <td className="px-4 font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                              {formatCandleTime(t.entryTime, singleResult.interval)}
                            </td>
                            <td
                              className={`px-3 font-semibold ${
                                t.side === 'LONG'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {t.side}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                              {formatPrice(t.entryPrice)}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-rose-600 dark:text-rose-400">
                              {formatPrice(t.stopLoss)}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                              {formatPrice(t.takeProfit)}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {formatPrice(t.exitPrice)}
                            </td>
                            <td className="px-3 font-mono text-slate-600 dark:text-slate-300">
                              {t.outcome}
                            </td>
                            <td
                              className={`px-3 text-right font-mono tabular-nums font-semibold ${
                                t.rMultiple >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {t.rMultiple >= 0 ? '+' : ''}
                              {t.rMultiple.toFixed(2)}R
                            </td>
                            <td className="px-4 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {t.confluenceScore}/10
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-10 text-center space-y-2">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                Walk-Forward Single-Symbol Backtest Ready
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xl mx-auto">
                Simulates limit orders at the exact SMC setup levels shown in the terminal, comparing execution against a same-direction next-open baseline and an EMA/RSI/MACD indicator baseline.
              </p>
            </div>
          )}
        </div>
      ) : (
        /* Multi-Symbol Validation */
        <div className="space-y-4">
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-4 space-y-4">
            <div>
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-2">
                Select Perpetual Basket (1–6 symbols · {selectedSymbols.length} selected)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {AVAILABLE_SYMBOLS.map((sym) => {
                  const active = selectedSymbols.includes(sym);
                  return (
                    <button
                      key={sym}
                      type="button"
                      onClick={() => toggleMultiSymbol(sym)}
                      className={`px-2.5 py-1 text-xs font-mono rounded border transition-colors whitespace-nowrap shrink-0 ${
                        active
                          ? 'border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-400 font-semibold'
                          : 'border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {sym}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-end justify-between gap-4 pt-3 border-t border-slate-200 dark:border-slate-800">
              <div className="flex flex-wrap items-end gap-4">
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Timeframe
                  </label>
                  <select
                    value={multiTf}
                    onChange={(e) => setMultiTf(e.target.value as Timeframe)}
                    className="px-3 py-1.5 text-xs font-mono rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  >
                    {(['5m', '15m', '1h', '4h', '1d'] as const).map((tf) => (
                      <option key={tf} value={tf}>
                        {tf}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Candles / Symbol
                  </label>
                  <select
                    value={candlesPerSymbol}
                    onChange={(e) => setCandlesPerSymbol(Number(e.target.value))}
                    className="px-3 py-1.5 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  >
                    <option value={2000}>2,000</option>
                    <option value={3000}>3,000</option>
                    <option value={4000}>4,000 (max)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    IS / OOS Split
                  </label>
                  <select
                    value={inSampleRatio}
                    onChange={(e) => setInSampleRatio(Number(e.target.value))}
                    className="px-3 py-1.5 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  >
                    <option value={0.6}>60% IS / 40% OOS</option>
                    <option value={0.7}>70% IS / 30% OOS</option>
                    <option value={0.8}>80% IS / 20% OOS</option>
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => setRunSweep((v) => !v)}
                  className="inline-flex items-center gap-2 px-3 py-1.5 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  {runSweep ? (
                    <CheckSquare className="w-3.5 h-3.5 text-blue-500" />
                  ) : (
                    <Square className="w-3.5 h-3.5 text-slate-400" />
                  )}
                  Run 12-setting parameter sweep
                </button>
              </div>

              <button
                type="button"
                disabled={multiLoading}
                onClick={runMultiValidation}
                className="px-4 py-2 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white inline-flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5" />
                {multiLoading ? 'Validating Basket...' : 'Run Multi-Symbol Validation'}
              </button>
            </div>
          </div>

          {multiError && (
            <div className="border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 rounded-lg px-4 py-3 text-xs">
              {multiError}
            </div>
          )}

          {multiResult ? (
            <div className="space-y-4">
              {/* Verdict Card (Strict Gatekeeping) */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span
                      className={`text-xs font-bold uppercase tracking-wide ${
                        multiResult.verdict.status === 'Validated Edge'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : multiResult.verdict.status === 'Inconclusive'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {multiResult.verdict.status}
                    </span>
                    <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                      ·
                    </span>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {multiResult.verdict.headline}
                    </h3>
                  </div>

                  <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {multiResult.totalCandlesAnalyzed.toLocaleString()} closed candles · {multiResult.symbols.length} symbols ({Math.round(multiResult.inSampleRatio * 100)}/{Math.round((1 - multiResult.inSampleRatio) * 100)} split)
                  </span>
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {multiResult.verdict.explanation}
                </p>

                {multiResult.verdict.curveFittingWarning && (
                  <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{multiResult.verdict.curveFittingWarning}</span>
                  </div>
                )}
              </div>

              {/* In-Sample vs Out-of-Sample Side by Side */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {[
                  {
                    title: `In-Sample Cohort (${Math.round(multiResult.inSampleRatio * 100)}%)`,
                    smc: multiResult.pooledInSampleSmc,
                    noZone: multiResult.pooledInSampleNoZoneBaseline,
                  },
                  {
                    title: `Out-of-Sample Cohort (${Math.round((1 - multiResult.inSampleRatio) * 100)}%)`,
                    smc: multiResult.pooledOutOfSampleSmc,
                    noZone: multiResult.pooledOutOfSampleNoZoneBaseline,
                  },
                ].map((panel) => {
                  const smcFmt = formatMetricsSummary(panel.smc);
                  const noZFmt = formatMetricsSummary(panel.noZone);
                  const beatsBe = panel.smc.winRatePercent > panel.smc.breakevenWinRatePercent;
                  return (
                    <div
                      key={panel.title}
                      className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] overflow-hidden"
                    >
                      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {panel.title}
                        </h3>
                        <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          SMC vs. Same-Dir No-Zone
                        </span>
                      </div>
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            <th className="py-2 px-4">Metric</th>
                            <th className="py-2 px-3 text-right">SMC Limit</th>
                            <th className="py-2 px-4 text-right">Same-Dir No-Zone</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                          <tr className="h-9">
                            <td className="px-4 text-slate-600 dark:text-slate-300">Trades</td>
                            <td className="px-3 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                              {smcFmt.trades}
                            </td>
                            <td className="px-4 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {noZFmt.trades}
                            </td>
                          </tr>
                          <tr className="h-9">
                            <td className="px-4 text-slate-600 dark:text-slate-300">Win Rate vs. Breakeven WR</td>
                            <td
                              className={`px-3 text-right font-mono tabular-nums font-semibold ${
                                beatsBe
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {smcFmt.winRate} / {smcFmt.breakevenWr}
                            </td>
                            <td className="px-4 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {noZFmt.winRate} / {noZFmt.breakevenWr}
                            </td>
                          </tr>
                          <tr className="h-9">
                            <td className="px-4 text-slate-600 dark:text-slate-300">Expectancy (R)</td>
                            <td
                              className={`px-3 text-right font-mono tabular-nums font-semibold ${
                                panel.smc.expectancyR >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {smcFmt.expectancyR}
                            </td>
                            <td className="px-4 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {noZFmt.expectancyR}
                            </td>
                          </tr>
                          <tr className="h-9">
                            <td className="px-4 text-slate-600 dark:text-slate-300">Profit Factor</td>
                            <td className="px-3 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                              {smcFmt.profitFactor}
                            </td>
                            <td className="px-4 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {noZFmt.profitFactor}
                            </td>
                          </tr>
                          <tr className="h-9">
                            <td className="px-4 text-slate-600 dark:text-slate-300">Total Return / Max DD</td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                              {smcFmt.totalReturn} / {smcFmt.maxDrawdown}
                            </td>
                            <td className="px-4 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {noZFmt.totalReturn} / {noZFmt.maxDrawdown}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  );
                })}
              </div>

              {/* Pooled Out-of-Sample Baselines (including Indicator Baseline row) */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Out-of-Sample Strategy vs. Baselines
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        <th className="py-2 px-4">Strategy</th>
                        <th className="py-2 px-3 text-right">Trades</th>
                        <th className="py-2 px-3 text-right">Win Rate</th>
                        <th className="py-2 px-3 text-right">Breakeven WR</th>
                        <th className="py-2 px-3 text-right">Profit Factor</th>
                        <th className="py-2 px-3 text-right">Expectancy (R)</th>
                        <th className="py-2 px-3 text-right">Total Return</th>
                        <th className="py-2 px-4 text-right">Max DD</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
                      {[
                        {
                          label: 'SMC Limit Setup (Out-of-Sample)',
                          m: multiResult.pooledOutOfSampleSmc,
                        },
                        {
                          label: 'Same-Direction, No-Zone Baseline (OOS)',
                          m: multiResult.pooledOutOfSampleNoZoneBaseline,
                        },
                        {
                          label: 'Indicator Baseline — EMA/RSI/MACD (OOS)',
                          m: multiResult.pooledOutOfSampleIndicatorBaseline,
                        },
                      ].map((row) => {
                        const fmt = formatMetricsSummary(row.m);
                        return (
                          <tr key={row.label} className="h-9 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                            <td className="px-4 font-medium text-slate-900 dark:text-slate-100">
                              {row.label}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {fmt.trades}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {fmt.winRate}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {fmt.breakevenWr}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                              {fmt.profitFactor}
                            </td>
                            <td
                              className={`px-3 text-right font-mono tabular-nums font-semibold ${
                                row.m.expectancyR >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {fmt.expectancyR}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {fmt.totalReturn}
                            </td>
                            <td className="px-4 text-right font-mono tabular-nums text-rose-600 dark:text-rose-400">
                              {fmt.maxDrawdown}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Statistical Intervals & Breadth */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-4 space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
                    <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Out-of-Sample Block-Bootstrap (95% CI)
                    </h4>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      {multiResult.bootstrap.iterations}× {multiResult.bootstrap.blockCount} {multiResult.bootstrap.blockScheme} blocks
                    </span>
                  </div>
                  <div className="space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500 dark:text-slate-400">Observed OOS Mean Expectancy</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {multiResult.bootstrap.meanExpectancyR >= 0 ? '+' : ''}
                        {multiResult.bootstrap.meanExpectancyR.toFixed(3)}R
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500 dark:text-slate-400">Mean R 95% Interval</span>
                      <span
                        className={`font-mono tabular-nums font-semibold ${
                          multiResult.bootstrap.ciLowR > 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        [{multiResult.bootstrap.ciLowR.toFixed(3)}R, {multiResult.bootstrap.ciHighR.toFixed(3)}R]
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500 dark:text-slate-400">Profit Factor 95% Interval</span>
                      <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        [{multiResult.bootstrap.profitFactorLow.toFixed(2)}, {multiResult.bootstrap.profitFactorHigh.toFixed(2)}]
                      </span>
                    </div>
                  </div>
                </div>

                <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-4 space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
                    <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Out-of-Sample Breadth &amp; Breakeven Payoff
                    </h4>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      Min 100 OOS trades for edge claim
                    </span>
                  </div>
                  <div className="space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500 dark:text-slate-400">Profitable Symbols Out of Sample</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {multiResult.profitableSymbolsCount} / {multiResult.totalSymbolsCount} ({multiResult.profitableSymbolsPercent.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500 dark:text-slate-400">Actual Win Rate vs. Breakeven WR</span>
                      <span
                        className={`font-mono tabular-nums font-semibold ${
                          multiResult.pooledOutOfSampleSmc.winRatePercent >
                          multiResult.pooledOutOfSampleSmc.breakevenWinRatePercent
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {multiResult.pooledOutOfSampleSmc.winRatePercent.toFixed(1)}% vs. {multiResult.pooledOutOfSampleSmc.breakevenWinRatePercent.toFixed(1)}%
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500 dark:text-slate-400">Actual Average Win / Loss Payoff</span>
                      <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        +{multiResult.pooledOutOfSampleSmc.avgWinR.toFixed(2)}R / -{multiResult.pooledOutOfSampleSmc.avgLossR.toFixed(2)}R
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Per-Symbol Breakdown */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Per-Symbol Out-of-Sample Breakdown
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        <th className="py-2 px-4">Symbol</th>
                        <th className="py-2 px-3">Feed</th>
                        <th className="py-2 px-3 text-right">IS SMC Exp</th>
                        <th className="py-2 px-3 text-right">OOS Trades</th>
                        <th className="py-2 px-3 text-right">OOS WR (BE)</th>
                        <th className="py-2 px-3 text-right">OOS SMC Exp</th>
                        <th className="py-2 px-3 text-right">No-Zone Exp</th>
                        <th className="py-2 px-4 text-right">Indicator Exp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
                      {multiResult.perSymbol.map((row) => (
                        <tr key={row.symbol} className="h-9 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="px-4 font-mono font-semibold text-slate-900 dark:text-slate-100">
                            {row.symbol}
                          </td>
                          <td className="px-3 text-slate-500 dark:text-slate-400">{row.source}</td>
                          <td className="px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {row.inSampleSmc.expectancyR >= 0 ? '+' : ''}
                            {row.inSampleSmc.expectancyR.toFixed(3)}R ({row.inSampleSmc.trades})
                          </td>
                          <td className="px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {row.outOfSampleSmc.trades}
                          </td>
                          <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {row.outOfSampleSmc.winRatePercent.toFixed(1)}% ({row.outOfSampleSmc.breakevenWinRatePercent.toFixed(1)}%)
                          </td>
                          <td
                            className={`px-3 text-right font-mono tabular-nums font-semibold ${
                              row.outOfSampleSmc.expectancyR >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {row.outOfSampleSmc.expectancyR >= 0 ? '+' : ''}
                            {row.outOfSampleSmc.expectancyR.toFixed(3)}R
                          </td>
                          <td className="px-3 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400">
                            {row.outOfSampleNoZoneBaseline.expectancyR >= 0 ? '+' : ''}
                            {row.outOfSampleNoZoneBaseline.expectancyR.toFixed(3)}R
                          </td>
                          <td className="px-4 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {row.outOfSampleIndicatorBaseline.expectancyR >= 0 ? '+' : ''}
                            {row.outOfSampleIndicatorBaseline.expectancyR.toFixed(3)}R
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Higher-Timeframe Filter 3-Variant OOS Comparison (Part B) */}
              {multiResult.htfVariants && multiResult.htfVariants.length > 0 && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Higher-Timeframe Filter Variants (Same Symbols &amp; {Math.round(multiResult.inSampleRatio * 100)}/{Math.round((1 - multiResult.inSampleRatio) * 100)} Split)
                    </h3>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      Out-of-Sample Comparison · Strict Edge Rules Applied Per Variant
                    </span>
                  </div>

                  {multiResult.htfSelectionWarning && (
                    <div className="mx-4 mt-3 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{multiResult.htfSelectionWarning}</span>
                    </div>
                  )}

                  <div className="overflow-x-auto mt-2">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          <th className="py-2 px-4">HTF Variant</th>
                          <th className="py-2 px-3 text-right">OOS Trades</th>
                          <th className="py-2 px-3 text-right">Expectancy (R)</th>
                          <th className="py-2 px-3 text-right">95% Bootstrap CI</th>
                          <th className="py-2 px-3 text-right">Profit Factor</th>
                          <th className="py-2 px-3 text-right">Max DD</th>
                          <th className="py-2 px-3 text-right">Beats Off</th>
                          <th className="py-2 px-4 text-right">Verdict</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
                        {multiResult.htfVariants.map((v) => (
                          <tr key={v.mode} className="h-9 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                            <td className="px-4 font-medium text-slate-900 dark:text-slate-100">
                              {v.label}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {v.oosMetrics.trades}
                            </td>
                            <td
                              className={`px-3 text-right font-mono tabular-nums font-semibold ${
                                v.oosMetrics.expectancyR >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {v.oosMetrics.expectancyR >= 0 ? '+' : ''}
                              {v.oosMetrics.expectancyR.toFixed(3)}R
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              [{v.bootstrap.ciLowR.toFixed(3)}R, {v.bootstrap.ciHighR.toFixed(3)}R]
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                              {v.oosMetrics.profitFactor >= 99 ? '99+' : v.oosMetrics.profitFactor.toFixed(2)}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-rose-600 dark:text-rose-400">
                              -{v.oosMetrics.maxDrawdownPercent.toFixed(2)}%
                            </td>
                            <td className="px-3 text-right font-mono text-[11px]">
                              {v.mode === 'off' ? (
                                <span className="text-slate-400">Baseline</span>
                              ) : v.beatsOff ? (
                                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Yes</span>
                              ) : (
                                <span className="text-slate-500 dark:text-slate-400">No</span>
                              )}
                            </td>
                            <td
                              className={`px-4 text-right font-semibold ${
                                v.verdictStatus === 'Validated Edge'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : v.verdictStatus === 'Inconclusive'
                                    ? 'text-amber-600 dark:text-amber-400'
                                    : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {v.verdictStatus}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Optional 12-Setting Parameter Sweep */}
              {multiResult.sweepResults && multiResult.sweepResults.length > 0 && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      12-Setting Parameter Sweep (Sorted by In-Sample Expectancy)
                    </h3>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Confluence [4,5,6] × ATR SL [1.2, 1.6] × R:R [2.0, 2.6]
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          <th className="py-2 px-4">Min Confluence</th>
                          <th className="py-2 px-3 text-right">ATR SL Mult</th>
                          <th className="py-2 px-3 text-right">R:R Target</th>
                          <th className="py-2 px-3 text-right">IS Trades</th>
                          <th className="py-2 px-3 text-right">IS PF</th>
                          <th className="py-2 px-3 text-right">IS Exp</th>
                          <th className="py-2 px-3 text-right">OOS Trades</th>
                          <th className="py-2 px-3 text-right">OOS PF</th>
                          <th className="py-2 px-4 text-right">OOS Exp</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
                        {multiResult.sweepResults.map((row, idx) => (
                          <tr
                            key={`${row.minConfluence}_${row.atrStopMult}_${row.rrTarget}`}
                            className={`h-9 hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                              idx === 0 ? 'bg-blue-500/5' : ''
                            }`}
                          >
                            <td className="px-4 font-mono text-slate-900 dark:text-slate-100">
                              {row.minConfluence}/10
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {row.atrStopMult.toFixed(1)}x
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {row.rrTarget.toFixed(1)}R
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {row.inSampleTrades}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {row.inSampleProfitFactor >= 99 ? '99+' : row.inSampleProfitFactor.toFixed(2)}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {row.inSampleExpectancyR >= 0 ? '+' : ''}
                              {row.inSampleExpectancyR.toFixed(3)}R
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {row.outOfSampleTrades}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100 font-semibold">
                              {row.outOfSampleProfitFactor >= 99 ? '99+' : row.outOfSampleProfitFactor.toFixed(2)}
                            </td>
                            <td
                              className={`px-4 text-right font-mono tabular-nums font-semibold ${
                                row.outOfSampleExpectancyR >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {row.outOfSampleExpectancyR >= 0 ? '+' : ''}
                              {row.outOfSampleExpectancyR.toFixed(3)}R
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Explicit Backtest Assumptions */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-4 space-y-2">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Validation &amp; Execution Assumptions
                </h3>
                <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-400 list-disc pl-4">
                  {multiResult.assumptions.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                  <li>
                    Verdict gatekeeping: &quot;Validated Edge&quot; requires &ge;100 OOS trades, a positive 95% (symbol, ISO week) block-bootstrap lower bound, and beating the same-direction no-zone baseline. Fewer than 30 trades is always &quot;Inconclusive&quot;.
                  </li>
                </ul>
              </div>
            </div>
          ) : (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-10 text-center space-y-2">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                Multi-Symbol Statistical Validation Ready
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xl mx-auto">
                Splits up to 4,000 closed candles per pair chronologically into In-Sample and Out-of-Sample cohorts, evaluates the SMC limit setup against same-direction no-zone and indicator baselines, and computes 2,000-resample (symbol, ISO week) block-bootstrap intervals.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
