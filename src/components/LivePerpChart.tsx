import React, { useMemo, useRef, useState } from 'react';
import { Camera, Eye, EyeOff } from 'lucide-react';
import { formatCandleTime, formatPrice } from '../lib/format.ts';
import type { MarketKlinesResponse } from '../types/trading.ts';

interface LivePerpChartProps {
  data: MarketKlinesResponse;
  onSendSnapshotToAnalyzer: (pngBase64: string) => void;
  isAnalyzingSnapshot?: boolean;
}

export const LivePerpChart: React.FC<LivePerpChartProps> = ({
  data,
  onSendSnapshotToAnalyzer,
  isAnalyzingSnapshot = false,
}) => {
  const [visibleCount, setVisibleCount] = useState<60 | 120 | 180>(120);
  const [showLevels, setShowLevels] = useState(true);
  const [showSmc, setShowSmc] = useState(true);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const sliceStart = Math.max(0, data.candles.length - visibleCount);
  const candles = useMemo(() => data.candles.slice(sliceStart), [data.candles, sliceStart]);
  const ema20 = useMemo(() => data.indicators.ema20.slice(sliceStart), [data.indicators.ema20, sliceStart]);
  const ema50 = useMemo(() => data.indicators.ema50.slice(sliceStart), [data.indicators.ema50, sliceStart]);
  const rsi14 = useMemo(() => data.indicators.rsi14.slice(sliceStart), [data.indicators.rsi14, sliceStart]);
  const macdLine = useMemo(
    () => data.indicators.macdLine.slice(sliceStart),
    [data.indicators.macdLine, sliceStart]
  );
  const macdSignal = useMemo(
    () => data.indicators.macdSignal.slice(sliceStart),
    [data.indicators.macdSignal, sliceStart]
  );
  const macdHist = useMemo(
    () => data.indicators.macdHistogram.slice(sliceStart),
    [data.indicators.macdHistogram, sliceStart]
  );

  // SVG Layout dimensions (fixed viewBox for crisp scaling)
  const W = 980;
  const PAD_LEFT = 14;
  const PAD_RIGHT = 82;
  const PLOT_W = W - PAD_LEFT - PAD_RIGHT;

  const PRICE_TOP = 16;
  const PRICE_H = 270;
  const RSI_TOP = 304;
  const RSI_H = 96;
  const MACD_TOP = 418;
  const MACD_H = 104;
  const TOTAL_H = 544;

  const activeIdx = hoverIdx !== null && hoverIdx >= 0 && hoverIdx < candles.length ? hoverIdx : candles.length - 1;
  const activeCandle = candles[activeIdx];
  const activeRsi = rsi14[activeIdx];
  const activeMacd = macdLine[activeIdx];
  const activeSig = macdSignal[activeIdx];
  const activeHist = macdHist[activeIdx];

  const stepX = candles.length > 0 ? PLOT_W / candles.length : 10;
  const candleW = Math.max(2, Math.min(9, stepX * 0.64));

  // Price bounds (include EMA & Signal Levels when showLevels is on)
  const { minPrice, maxPrice, maxVol } = useMemo(() => {
    if (candles.length === 0) return { minPrice: 0, maxPrice: 1, maxVol: 1 };
    let lo = Infinity;
    let hi = -Infinity;
    let mVol = 0;

    for (let i = 0; i < candles.length; i++) {
      if (candles[i].low < lo) lo = candles[i].low;
      if (candles[i].high > hi) hi = candles[i].high;
      if (candles[i].volume > mVol) mVol = candles[i].volume;
      const e20 = ema20[i];
      const e50 = ema50[i];
      if (e20 !== null) {
        lo = Math.min(lo, e20);
        hi = Math.max(hi, e20);
      }
      if (e50 !== null) {
        lo = Math.min(lo, e50);
        hi = Math.max(hi, e50);
      }
    }

    if (showLevels) {
      const levels = [
        data.signal.entryPrice,
        data.signal.stopLoss,
        data.signal.takeProfit1,
        data.signal.takeProfit2,
      ].filter((v) => Number.isFinite(v) && v > 0);
      for (const lv of levels) {
        lo = Math.min(lo, lv);
        hi = Math.max(hi, lv);
      }
    }

    const pad = (hi - lo) * 0.08 || hi * 0.01;
    return {
      minPrice: lo - pad,
      maxPrice: hi + pad,
      maxVol: mVol || 1,
    };
  }, [candles, ema20, ema50, showLevels, data.signal]);

  const priceToY = (p: number) => {
    const span = maxPrice - minPrice || 1;
    return PRICE_TOP + ((maxPrice - p) / span) * PRICE_H;
  };

  const rsiToY = (r: number) => {
    const clamped = Math.max(0, Math.min(100, r));
    return RSI_TOP + ((100 - clamped) / 100) * RSI_H;
  };

  const { macdMin, macdMax } = useMemo(() => {
    let lo = -0.0001;
    let hi = 0.0001;
    for (let i = 0; i < candles.length; i++) {
      const m = macdLine[i];
      const s = macdSignal[i];
      const h = macdHist[i];
      if (m !== null) {
        lo = Math.min(lo, m);
        hi = Math.max(hi, m);
      }
      if (s !== null) {
        lo = Math.min(lo, s);
        hi = Math.max(hi, s);
      }
      if (h !== null) {
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
      }
    }
    const maxAbs = Math.max(Math.abs(lo), Math.abs(hi)) * 1.15;
    return { macdMin: -maxAbs, macdMax: maxAbs };
  }, [candles.length, macdLine, macdSignal, macdHist]);

  const macdToY = (v: number) => {
    const span = macdMax - macdMin || 1;
    return MACD_TOP + ((macdMax - v) / span) * MACD_H;
  };

  const buildPolylinePath = (series: (number | null)[], yFn: (val: number) => number) => {
    let d = '';
    for (let i = 0; i < series.length; i++) {
      const val = series[i];
      if (val === null) continue;
      const x = PAD_LEFT + i * stepX + stepX / 2;
      const y = yFn(val);
      d += d === '' ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    return d;
  };

  const ema20Path = useMemo(() => buildPolylinePath(ema20, priceToY), [ema20, minPrice, maxPrice, stepX]);
  const ema50Path = useMemo(() => buildPolylinePath(ema50, priceToY), [ema50, minPrice, maxPrice, stepX]);
  const rsiPath = useMemo(() => buildPolylinePath(rsi14, rsiToY), [rsi14, stepX]);
  const macdPath = useMemo(() => buildPolylinePath(macdLine, macdToY), [macdLine, macdMin, macdMax, stepX]);
  const macdSignalPath = useMemo(
    () => buildPolylinePath(macdSignal, macdToY),
    [macdSignal, macdMin, macdMax, stepX]
  );

  const priceTicks = useMemo(() => {
    const count = 5;
    const ticks: number[] = [];
    for (let i = 0; i < count; i++) {
      ticks.push(minPrice + ((maxPrice - minPrice) * i) / (count - 1));
    }
    return ticks;
  }, [minPrice, maxPrice]);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current || candles.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const idx = Math.floor((relX - PAD_LEFT) / stepX);
    if (idx >= 0 && idx < candles.length) {
      setHoverIdx(idx);
    }
  };

  const handleCaptureSnapshot = () => {
    if (!svgRef.current) return;
    const svgEl = svgRef.current;
    const serializer = new XMLSerializer();
    const svgString = serializer.serializeToString(svgEl);
    const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);

    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = W * 1.5;
        canvas.height = TOTAL_H * 1.5;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const isDark = document.documentElement.classList.contains('dark');
        ctx.fillStyle = isDark ? '#0B0F17' : '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/png');
        onSendSnapshotToAnalyzer(dataUrl);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  const signalLevels =
    data.signal.bias === 'NEUTRAL'
      ? []
      : [
          { label: 'TP2', price: data.signal.takeProfit2, color: '#10B981', dash: '4 3' },
          { label: 'TP1', price: data.signal.takeProfit1, color: '#34D399', dash: '4 3' },
          { label: 'ENTRY', price: data.signal.entryPrice, color: '#3B82F6', dash: '' },
          { label: 'SL', price: data.signal.stopLoss, color: '#EF4444', dash: '4 3' },
        ];

  const macdZeroY = macdToY(0);

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] overflow-hidden">
      {/* Chart Readout & Controls Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          {activeCandle && (
            <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">
              <span className="text-slate-500 dark:text-slate-400">
                {formatCandleTime(activeCandle.time, data.interval)}
              </span>
              <span>
                O <strong className="text-slate-900 dark:text-slate-100">{formatPrice(activeCandle.open)}</strong>
              </span>
              <span>
                H <strong className="text-emerald-600 dark:text-emerald-400">{formatPrice(activeCandle.high)}</strong>
              </span>
              <span>
                L <strong className="text-rose-600 dark:text-rose-400">{formatPrice(activeCandle.low)}</strong>
              </span>
              <span>
                C <strong className="text-slate-900 dark:text-slate-100">{formatPrice(activeCandle.close)}</strong>
              </span>
              <span className="hidden sm:inline text-amber-600 dark:text-amber-400">
                EMA20 {formatPrice(ema20[activeIdx])}
              </span>
              <span className="hidden sm:inline text-sky-600 dark:text-sky-400">
                EMA50 {formatPrice(ema50[activeIdx])}
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-slate-900 rounded-md border border-slate-200 dark:border-slate-800">
            {([60, 120, 180] as const).map((cnt) => (
              <button
                key={cnt}
                type="button"
                onClick={() => setVisibleCount(cnt)}
                className={`px-2 py-1 text-xs font-mono rounded transition-colors whitespace-nowrap shrink-0 ${
                  visibleCount === cnt
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-medium shadow-xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {cnt}B
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowSmc((s) => !s)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              showSmc
                ? 'border-blue-500/40 bg-blue-500/10 text-blue-600 dark:text-blue-400'
                : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70'
            }`}
          >
            {showSmc ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            SMC Zones
          </button>

          <button
            type="button"
            onClick={() => setShowLevels((s) => !s)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors whitespace-nowrap shrink-0"
          >
            {showLevels ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            Signal Lines
          </button>

          <button
            type="button"
            onClick={handleCaptureSnapshot}
            disabled={isAnalyzingSnapshot}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white transition-colors whitespace-nowrap shrink-0"
          >
            <Camera className="w-3.5 h-3.5" />
            {isAnalyzingSnapshot ? 'Analyzing...' : 'Analyze Live Chart'}
          </button>
        </div>
      </div>

      {/* Multi-pane SVG Canvas */}
      <div className="relative w-full select-none bg-white dark:bg-[#0D121C]">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${TOTAL_H}`}
          className="w-full h-auto block cursor-crosshair"
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverIdx(null)}
        >
          {/* Price Grid Lines */}
          {priceTicks.map((tick, idx) => {
            const y = priceToY(tick);
            return (
              <g key={idx}>
                <line
                  x1={PAD_LEFT}
                  x2={W - PAD_RIGHT}
                  y1={y}
                  y2={y}
                  stroke="currentColor"
                  className="text-slate-200/70 dark:text-slate-800/80"
                  strokeWidth={1}
                />
                <text
                  x={W - PAD_RIGHT + 8}
                  y={y + 3}
                  fontSize={10}
                  fontFamily="JetBrains Mono, monospace"
                  className="fill-slate-500 dark:fill-slate-400"
                >
                  {formatPrice(tick)}
                </text>
              </g>
            );
          })}

          {/* Volume Bars at bottom of price pane */}
          {candles.map((c, i) => {
            const x = PAD_LEFT + i * stepX + (stepX - candleW) / 2;
            const volH = (c.volume / maxVol) * (PRICE_H * 0.18);
            const y = PRICE_TOP + PRICE_H - volH;
            const isUp = c.close >= c.open;
            return (
              <rect
                key={`v_${c.time}`}
                x={x}
                y={y}
                width={candleW}
                height={Math.max(1, volH)}
                fill={isUp ? 'rgba(16, 185, 129, 0.18)' : 'rgba(239, 68, 68, 0.18)'}
              />
            );
          })}

          {/* SMC Zones, Liquidity Pools, and Structure Lines */}
          {showSmc && data.smc && (
            <g>
              {/* Premium / Discount 50% Equilibrium */}
              {data.smc.premiumDiscount &&
                priceToY(data.smc.premiumDiscount.equilibrium) >= PRICE_TOP &&
                priceToY(data.smc.premiumDiscount.equilibrium) <= PRICE_TOP + PRICE_H && (
                  <g>
                    <line
                      x1={PAD_LEFT}
                      x2={W - PAD_RIGHT}
                      y1={priceToY(data.smc.premiumDiscount.equilibrium)}
                      y2={priceToY(data.smc.premiumDiscount.equilibrium)}
                      stroke="#94A3B8"
                      strokeOpacity={0.45}
                      strokeDasharray="2 4"
                      strokeWidth={1}
                    />
                    <text
                      x={PAD_LEFT + 4}
                      y={priceToY(data.smc.premiumDiscount.equilibrium) - 3}
                      fontSize={8.5}
                      fontFamily="JetBrains Mono, monospace"
                      fill="#94A3B8"
                    >
                      EQ 50% ({data.smc.premiumDiscount.zone})
                    </text>
                  </g>
                )}

              {/* Order Blocks (fresh, in-zone, tested) */}
              {data.smc.orderBlocks.map((ob) => {
                const topY = Math.max(PRICE_TOP, priceToY(ob.high));
                const botY = Math.min(PRICE_TOP + PRICE_H, priceToY(ob.low));
                if (botY <= topY) return null;
                const localIdx = candles.findIndex((c) => c.time >= ob.time);
                const startX = localIdx >= 0 ? PAD_LEFT + localIdx * stepX : PAD_LEFT;
                const width = Math.max(12, W - PAD_RIGHT - startX);
                const isBull = ob.direction === 'bullish';
                const isTested = ob.status === 'tested';
                return (
                  <g key={ob.id} opacity={isTested ? 0.35 : 1}>
                    <rect
                      x={startX}
                      y={topY}
                      width={width}
                      height={Math.max(2, botY - topY)}
                      fill={isBull ? 'rgba(16, 185, 129, 0.12)' : 'rgba(244, 63, 94, 0.12)'}
                      stroke={isBull ? 'rgba(16, 185, 129, 0.5)' : 'rgba(244, 63, 94, 0.5)'}
                      strokeDasharray={isTested ? '3 3' : undefined}
                      strokeWidth={0.75}
                    />
                    <text
                      x={startX + 4}
                      y={topY + 9}
                      fontSize={8}
                      fontFamily="JetBrains Mono, monospace"
                      fill={isBull ? '#10B981' : '#F43F5E'}
                    >
                      {isBull ? 'Bull OB' : 'Bear OB'}
                      {ob.status === 'tested' ? ' (tested)' : ob.status === 'in-zone' ? ' (in-zone)' : ''}
                    </text>
                  </g>
                );
              })}

              {/* Fair Value Gaps (fresh, in-zone, tested) */}
              {data.smc.fvgs.map((fvg) => {
                const topY = Math.max(PRICE_TOP, priceToY(fvg.top));
                const botY = Math.min(PRICE_TOP + PRICE_H, priceToY(fvg.bottom));
                if (botY <= topY) return null;
                const localIdx = candles.findIndex((c) => c.time >= fvg.time);
                const startX = localIdx >= 0 ? PAD_LEFT + localIdx * stepX : PAD_LEFT;
                const width = Math.max(12, W - PAD_RIGHT - startX);
                const isBull = fvg.direction === 'bullish';
                const isTested = fvg.status === 'tested';
                return (
                  <g key={fvg.id} opacity={isTested ? 0.35 : 1}>
                    <rect
                      x={startX}
                      y={topY}
                      width={width}
                      height={Math.max(2, botY - topY)}
                      fill={isBull ? 'rgba(56, 189, 248, 0.11)' : 'rgba(245, 158, 11, 0.11)'}
                      stroke={isBull ? 'rgba(56, 189, 248, 0.4)' : 'rgba(245, 158, 11, 0.4)'}
                      strokeDasharray="2 2"
                      strokeWidth={0.75}
                    />
                    <text
                      x={W - PAD_RIGHT - 64}
                      y={topY + 9}
                      fontSize={8}
                      fontFamily="JetBrains Mono, monospace"
                      fill={isBull ? '#38BDF8' : '#F59E0B'}
                    >
                      FVG{fvg.status === 'tested' ? ' (tested)' : fvg.status === 'in-zone' ? ' (active)' : ''}
                    </text>
                  </g>
                );
              })}

              {/* Equal-Level Liquidity Pools (EQH / EQL) */}
              {data.smc.liquidityPools.slice(-4).map((lp) => {
                const y = priceToY(lp.price);
                if (y < PRICE_TOP || y > PRICE_TOP + PRICE_H) return null;
                return (
                  <g key={lp.id}>
                    <line
                      x1={PAD_LEFT + PLOT_W * 0.45}
                      x2={W - PAD_RIGHT}
                      y1={y}
                      y2={y}
                      stroke="#EAB308"
                      strokeOpacity={lp.swept ? 0.3 : 0.7}
                      strokeDasharray="4 2"
                      strokeWidth={1}
                    />
                    <text
                      x={PAD_LEFT + PLOT_W * 0.45 + 3}
                      y={y - 3}
                      fontSize={8}
                      fontFamily="JetBrains Mono, monospace"
                      fill="#EAB308"
                    >
                      {lp.type}{lp.swept ? ' (Swept)' : ''}
                    </text>
                  </g>
                );
              })}

              {/* BOS / CHoCH Structure Lines */}
              {data.smc.structureEvents.slice(-5).map((ev, idx) => {
                const y = priceToY(ev.price);
                if (y < PRICE_TOP || y > PRICE_TOP + PRICE_H) return null;
                const localIdx = candles.findIndex((c) => c.time >= ev.time);
                if (localIdx < 0) return null;
                const x1 = Math.max(PAD_LEFT, PAD_LEFT + (localIdx - 8) * stepX);
                const x2 = Math.min(W - PAD_RIGHT, PAD_LEFT + (localIdx + 4) * stepX);
                const color = ev.direction === 'bullish' ? '#10B981' : '#F43F5E';
                return (
                  <g key={`struct_${ev.time}_${idx}`}>
                    <line x1={x1} x2={x2} y1={y} y2={y} stroke={color} strokeWidth={1.1} />
                    <text
                      x={x1 + 2}
                      y={ev.direction === 'bullish' ? y - 3 : y + 9}
                      fontSize={8.5}
                      fontWeight={600}
                      fontFamily="JetBrains Mono, monospace"
                      fill={color}
                    >
                      {ev.type}
                    </text>
                  </g>
                );
              })}

              {/* Liquidity Sweep Markers */}
              {data.smc.sweeps.slice(-4).map((sw, idx) => {
                const localIdx = candles.findIndex((c) => c.time === sw.time);
                if (localIdx < 0) return null;
                const cx = PAD_LEFT + localIdx * stepX + stepX / 2;
                const y = priceToY(sw.wickPrice);
                if (y < PRICE_TOP || y > PRICE_TOP + PRICE_H) return null;
                const isBull = sw.direction === 'bullish';
                return (
                  <text
                    key={`sw_${sw.time}_${idx}`}
                    x={cx}
                    y={isBull ? y + 10 : y - 5}
                    textAnchor="middle"
                    fontSize={8}
                    fontWeight={600}
                    fontFamily="JetBrains Mono, monospace"
                    fill={isBull ? '#10B981' : '#F43F5E'}
                  >
                    SWEEP
                  </text>
                );
              })}
            </g>
          )}

          {/* EMA 20 and EMA 50 */}
          {ema50Path && (
            <path d={ema50Path} fill="none" stroke="#38BDF8" strokeWidth={1.3} strokeOpacity={0.85} />
          )}
          {ema20Path && (
            <path d={ema20Path} fill="none" stroke="#F59E0B" strokeWidth={1.3} strokeOpacity={0.9} />
          )}

          {/* Candlesticks */}
          {candles.map((c, i) => {
            const centerX = PAD_LEFT + i * stepX + stepX / 2;
            const x = centerX - candleW / 2;
            const isUp = c.close >= c.open;
            const color = isUp ? '#10B981' : '#EF4444';
            const highY = priceToY(c.high);
            const lowY = priceToY(c.low);
            const openY = priceToY(c.open);
            const closeY = priceToY(c.close);
            const bodyTop = Math.min(openY, closeY);
            const bodyH = Math.max(1.5, Math.abs(closeY - openY));

            return (
              <g key={c.time}>
                <line x1={centerX} x2={centerX} y1={highY} y2={lowY} stroke={color} strokeWidth={1.1} />
                <rect x={x} y={bodyTop} width={candleW} height={bodyH} fill={color} rx={0.5} />
              </g>
            );
          })}

          {/* Live Signal Entry / SL / TP Lines */}
          {showLevels &&
            signalLevels.map((lv) => {
              const y = priceToY(lv.price);
              if (y < PRICE_TOP || y > PRICE_TOP + PRICE_H) return null;
              return (
                <g key={lv.label}>
                  <line
                    x1={PAD_LEFT}
                    x2={W - PAD_RIGHT}
                    y1={y}
                    y2={y}
                    stroke={lv.color}
                    strokeWidth={1.2}
                    strokeDasharray={lv.dash}
                  />
                  <rect
                    x={W - PAD_RIGHT + 2}
                    y={y - 8}
                    width={76}
                    height={16}
                    rx={3}
                    fill={lv.color}
                  />
                  <text
                    x={W - PAD_RIGHT + 6}
                    y={y + 3.5}
                    fontSize={9.5}
                    fontWeight={600}
                    fontFamily="JetBrains Mono, monospace"
                    fill="#FFFFFF"
                  >
                    {lv.label} {formatPrice(lv.price)}
                  </text>
                </g>
              );
            })}

          {/* Divider 1: RSI Pane */}
          <line
            x1={PAD_LEFT}
            x2={W - PAD_RIGHT}
            y1={RSI_TOP - 8}
            y2={RSI_TOP - 8}
            stroke="currentColor"
            className="text-slate-200 dark:text-slate-800"
            strokeWidth={1}
          />
          <text
            x={PAD_LEFT + 2}
            y={RSI_TOP + 11}
            fontSize={10}
            fontWeight={600}
            fontFamily="JetBrains Mono, monospace"
            className="fill-slate-600 dark:fill-slate-300"
          >
            RSI(14) {activeRsi !== null && activeRsi !== undefined ? activeRsi.toFixed(2) : '—'}
          </text>

          {/* RSI 70/50/30 reference zone */}
          <rect
            x={PAD_LEFT}
            y={rsiToY(70)}
            width={PLOT_W}
            height={rsiToY(30) - rsiToY(70)}
            fill="rgba(139, 92, 246, 0.05)"
          />
          {[70, 50, 30].map((level) => {
            const y = rsiToY(level);
            return (
              <g key={`rsi_${level}`}>
                <line
                  x1={PAD_LEFT}
                  x2={W - PAD_RIGHT}
                  y1={y}
                  y2={y}
                  stroke="currentColor"
                  className={
                    level === 50
                      ? 'text-slate-300/60 dark:text-slate-700/70'
                      : 'text-violet-400/50 dark:text-violet-500/40'
                  }
                  strokeDasharray="3 3"
                  strokeWidth={1}
                />
                <text
                  x={W - PAD_RIGHT + 8}
                  y={y + 3}
                  fontSize={9.5}
                  fontFamily="JetBrains Mono, monospace"
                  className="fill-slate-500 dark:fill-slate-400"
                >
                  {level}
                </text>
              </g>
            );
          })}
          {rsiPath && <path d={rsiPath} fill="none" stroke="#8B5CF6" strokeWidth={1.5} />}

          {/* Divider 2: MACD Pane */}
          <line
            x1={PAD_LEFT}
            x2={W - PAD_RIGHT}
            y1={MACD_TOP - 8}
            y2={MACD_TOP - 8}
            stroke="currentColor"
            className="text-slate-200 dark:text-slate-800"
            strokeWidth={1}
          />
          <text
            x={PAD_LEFT + 2}
            y={MACD_TOP + 11}
            fontSize={10}
            fontWeight={600}
            fontFamily="JetBrains Mono, monospace"
            className="fill-slate-600 dark:fill-slate-300"
          >
            MACD(12,26,9) {activeMacd !== null && activeMacd !== undefined ? activeMacd.toFixed(4) : '—'} · Sig{' '}
            {activeSig !== null && activeSig !== undefined ? activeSig.toFixed(4) : '—'} · Hist{' '}
            {activeHist !== null && activeHist !== undefined ? activeHist.toFixed(4) : '—'}
          </text>

          {/* MACD Zero Line */}
          <line
            x1={PAD_LEFT}
            x2={W - PAD_RIGHT}
            y1={macdZeroY}
            y2={macdZeroY}
            stroke="currentColor"
            className="text-slate-300 dark:text-slate-700"
            strokeWidth={1}
          />

          {/* MACD Histogram */}
          {macdHist.map((h, i) => {
            if (h === null) return null;
            const x = PAD_LEFT + i * stepX + (stepX - candleW) / 2;
            const valY = macdToY(h);
            const y = Math.min(valY, macdZeroY);
            const height = Math.max(1, Math.abs(valY - macdZeroY));
            const prevH = i > 0 ? macdHist[i - 1] : null;
            const isPos = h >= 0;
            const expanding = prevH !== null ? Math.abs(h) >= Math.abs(prevH) : true;
            const fill = isPos
              ? expanding
                ? 'rgba(16, 185, 129, 0.85)'
                : 'rgba(16, 185, 129, 0.4)'
              : expanding
                ? 'rgba(239, 68, 68, 0.85)'
                : 'rgba(239, 68, 68, 0.4)';
            return <rect key={`mh_${i}`} x={x} y={y} width={candleW} height={height} fill={fill} />;
          })}

          {macdPath && <path d={macdPath} fill="none" stroke="#3B82F6" strokeWidth={1.4} />}
          {macdSignalPath && <path d={macdSignalPath} fill="none" stroke="#F97316" strokeWidth={1.3} />}

          {/* Crosshair */}
          {hoverIdx !== null && hoverIdx >= 0 && hoverIdx < candles.length && (
            <line
              x1={PAD_LEFT + hoverIdx * stepX + stepX / 2}
              x2={PAD_LEFT + hoverIdx * stepX + stepX / 2}
              y1={PRICE_TOP}
              y2={MACD_TOP + MACD_H}
              stroke="currentColor"
              className="text-slate-400/70 dark:text-slate-500/70"
              strokeDasharray="3 3"
              strokeWidth={1}
            />
          )}
        </svg>
      </div>
    </div>
  );
};
