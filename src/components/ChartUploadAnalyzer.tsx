import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Eye,
  EyeOff,
  ImagePlus,
  RefreshCw,
  SlidersHorizontal,
  TrendingDown,
  TrendingUp,
  Upload,
} from 'lucide-react';
import { formatPercent, formatPrice } from '../lib/format.ts';
import type { ChartAnalysisResult, Timeframe } from '../types/trading.ts';

interface ChartUploadAnalyzerProps {
  uploadedImage: string | null;
  uploadedMimeType: string;
  symbolHint: string;
  timeframeHint: Timeframe;
  analysis: ChartAnalysisResult | null;
  isAnalyzing: boolean;
  error: string | null;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onFileSelected: (dataUrl: string, mimeType: string) => void;
  onSymbolHintChange: (symbol: string) => void;
  onTimeframeHintChange: (tf: Timeframe) => void;
  onRunAnalysis: (options: {
    biasPreference: 'Auto' | 'Long Bias' | 'Short Bias';
    syncLiveIndicators: boolean;
  }) => void;
  onUseLevelsInCalc: (analysis: ChartAnalysisResult) => void;
}

export const ChartUploadAnalyzer: React.FC<ChartUploadAnalyzerProps> = ({
  uploadedImage,
  symbolHint,
  timeframeHint,
  analysis,
  isAnalyzing,
  error,
  fileInputRef,
  onFileSelected,
  onSymbolHintChange,
  onTimeframeHintChange,
  onRunAnalysis,
  onUseLevelsInCalc,
}) => {
  const [isDragging, setIsDragging] = useState(false);
  const [biasPreference, setBiasPreference] = useState<'Auto' | 'Long Bias' | 'Short Bias'>('Auto');
  const [syncLiveIndicators, setSyncLiveIndicators] = useState(true);
  const [showOverlay, setShowOverlay] = useState(true);
  const [copied, setCopied] = useState(false);
  const dropzoneRef = useRef<HTMLDivElement | null>(null);

  const downscaleImageIfNeeded = (file: File) => {
    const allowed = ['image/png', 'image/jpeg', 'image/webp'];
    if (!allowed.includes(file.type)) {
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const MAX_DIM = 1600;
      const MAX_RAW_BYTES = 1_500_000;
      const needsResize = img.naturalWidth > MAX_DIM || img.naturalHeight > MAX_DIM || file.size > MAX_RAW_BYTES;

      if (!needsResize) {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            onFileSelected(reader.result, file.type);
          }
        };
        reader.readAsDataURL(file);
        return;
      }

      const scale = Math.min(1, MAX_DIM / Math.max(img.naturalWidth, img.naturalHeight));
      const targetW = Math.max(1, Math.round(img.naturalWidth * scale));
      const targetH = Math.max(1, Math.round(img.naturalHeight * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.drawImage(img, 0, 0, targetW, targetH);
      // Use WebP (or PNG fallback) to keep crisp chart text well below the 4 MB server limit
      const outputMime = file.type === 'image/png' ? 'image/webp' : file.type;
      const dataUrl = canvas.toDataURL(outputMime, 0.88);
      const actualMime = dataUrl.startsWith('data:image/webp') ? 'image/webp' : outputMime;
      onFileSelected(dataUrl, actualMime);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
    };
    img.src = objectUrl;
  };

  const readFile = (file: File) => {
    downscaleImageIfNeeded(file);
  };

  const readFileRef = useRef<(file: File) => void>(() => {});
  readFileRef.current = downscaleImageIfNeeded;

  // Support Ctrl+V image paste anywhere in the analyzer view
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          const blob = items[i].getAsFile();
          if (blob) readFileRef.current(blob);
          break;
        }
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, []);

  const handleCopyPlan = async () => {
    if (!analysis) return;
    const text = [
      `${analysis.detectedSymbol} (${analysis.detectedTimeframe}) — ${analysis.bias} PERP SETUP`,
      `Order Type: ${analysis.orderType}`,
      `Entry: ${formatPrice(analysis.entryPrice)} (Zone: ${formatPrice(analysis.entryZoneLow)} - ${formatPrice(analysis.entryZoneHigh)})`,
      `Stop Loss: ${formatPrice(analysis.stopLoss)}`,
      `TP1: ${formatPrice(analysis.takeProfit1)}`,
      `TP2: ${formatPrice(analysis.takeProfit2)}`,
      `TP3: ${formatPrice(analysis.takeProfit3)}`,
      `R:R: ${analysis.riskRewardRatio}`,
      `RSI: ${analysis.rsiAssessment}`,
      `MACD: ${analysis.macdAssessment}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API may be restricted inside sandboxed iframes
    }
  };

  const calcMovePct = (target: number, entry: number, bias: ChartAnalysisResult['bias']) => {
    if (!entry || !target) return null;
    const raw = ((target - entry) / entry) * 100;
    return bias === 'SHORT' ? -raw : raw;
  };

  const overlayLines =
    analysis && analysis.bias !== 'NEUTRAL' && analysis.overlayYPercent
      ? [
          {
            key: 'tp3',
            label: 'TP3',
            price: analysis.takeProfit3,
            y: analysis.overlayYPercent.tp3 ?? null,
            color: '#059669',
          },
          {
            key: 'tp2',
            label: 'TP2',
            price: analysis.takeProfit2,
            y: analysis.overlayYPercent.tp2 ?? null,
            color: '#10B981',
          },
          {
            key: 'tp1',
            label: 'TP1',
            price: analysis.takeProfit1,
            y: analysis.overlayYPercent.tp1 ?? null,
            color: '#34D399',
          },
          {
            key: 'entry',
            label: 'ENTRY',
            price: analysis.entryPrice,
            y: analysis.overlayYPercent.entry ?? null,
            color: '#3B82F6',
          },
          {
            key: 'sl',
            label: 'SL',
            price: analysis.stopLoss,
            y: analysis.overlayYPercent.stopLoss ?? null,
            color: '#EF4444',
          },
        ].filter((l): l is { key: string; label: string; price: number; y: number; color: string } => l.y !== null)
      : [];

  return (
    <div className="space-y-4">
      {/* Configuration Strip */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 flex-1 min-w-[280px]">
            <div>
              <label
                htmlFor="symbol-hint"
                className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5"
              >
                Token / Perp Pair (Optional)
              </label>
              <input
                id="symbol-hint"
                type="text"
                value={symbolHint}
                onChange={(e) => onSymbolHintChange(e.target.value.toUpperCase())}
                placeholder="Auto or e.g. BTCUSDT"
                className="w-full px-3 py-2 text-xs font-mono rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label
                htmlFor="tf-hint"
                className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5"
              >
                Chart Timeframe
              </label>
              <select
                id="tf-hint"
                value={timeframeHint}
                onChange={(e) => onTimeframeHintChange(e.target.value as Timeframe)}
                className="w-full px-3 py-2 text-xs font-mono rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="5m">5m</option>
                <option value="15m">15m</option>
                <option value="1h">1h</option>
                <option value="4h">4h</option>
                <option value="1d">1D</option>
              </select>
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                Directional Preference
              </span>
              <div className="flex items-center p-0.5 bg-slate-100 dark:bg-slate-900 rounded-md border border-slate-200 dark:border-slate-800">
                {(['Auto', 'Long Bias', 'Short Bias'] as const).map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setBiasPreference(opt)}
                    className={`flex-1 px-2 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                      biasPreference === opt
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {opt === 'Long Bias' ? 'Long' : opt === 'Short Bias' ? 'Short' : 'Auto'}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                Real-Time Signal Sync
              </span>
              <button
                type="button"
                onClick={() => setSyncLiveIndicators((s) => !s)}
                className={`w-full flex items-center justify-between px-3 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                  syncLiveIndicators
                    ? 'bg-blue-500/10 border-blue-500/40 text-blue-600 dark:text-blue-400'
                    : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                }`}
              >
                <span>Live RSI & MACD</span>
                <span className="font-mono">{syncLiveIndicators ? 'ON' : 'OFF'}</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              {uploadedImage ? 'Replace Image' : 'Browse File'}
            </button>

            <button
              type="button"
              disabled={!uploadedImage || isAnalyzing}
              onClick={() => onRunAnalysis({ biasPreference, syncLiveIndicators })}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white transition-colors whitespace-nowrap shrink-0"
            >
              {isAnalyzing ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  Analyzing Chart...
                </>
              ) : (
                <>
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  Analyze Chart Levels
                </>
              )}
            </button>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) readFile(file);
            e.target.value = '';
          }}
        />
      </div>

      {error && (
        <div className="border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 rounded-lg px-4 py-3 text-xs">
          {error}
        </div>
      )}

      {/* Main Split: Chart Preview + Perpetual Trade Plan */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Left 7 Cols: Uploaded Chart Canvas with Drag-and-Drop Replacement & Overlay Levels */}
        <div
          ref={dropzoneRef}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              setIsDragging(false);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const file = e.dataTransfer.files?.[0];
            if (file) readFile(file);
          }}
          className={`xl:col-span-7 border rounded-lg bg-white dark:bg-[#111622] overflow-hidden relative transition-colors ${
            isDragging
              ? 'border-blue-500 ring-2 ring-blue-500/30'
              : 'border-slate-200 dark:border-slate-800'
          }`}
        >
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <span className="font-medium text-slate-900 dark:text-slate-100">Chart Viewport</span>
              <span aria-hidden="true">·</span>
              <span>Drag & drop anywhere to upload/replace, or paste (Ctrl+V)</span>
            </div>
            {uploadedImage && analysis && (
              <button
                type="button"
                onClick={() => setShowOverlay((s) => !s)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                {showOverlay ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                {showOverlay ? 'Hide Price Lines' : 'Show Price Lines'}
              </button>
            )}
          </div>

          {!uploadedImage ? (
            <div
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
              }}
              className={`m-4 min-h-[400px] border-2 border-dashed rounded-lg flex flex-col items-center justify-center p-8 text-center cursor-pointer transition-colors ${
                isDragging
                  ? 'border-blue-500 bg-blue-500/5'
                  : 'border-slate-300 dark:border-slate-700 hover:border-blue-500/60 hover:bg-slate-50 dark:hover:bg-slate-900/50'
              }`}
            >
              <div className="w-12 h-12 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-500 dark:text-slate-300 mb-4">
                <ImagePlus className="w-6 h-6" />
              </div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-1.5">
                Upload a Crypto Token Chart
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md leading-relaxed mb-4">
                Drop a PNG, JPG, or WebP candlestick screenshot from TradingView, Binance, Bybit, or
                Dexscreener. PerpSight reads the price axis, candlestick structure, and overlays real-time
                RSI, MACD, and SMC signals to generate Entry, Stop Loss, and Take Profit levels.
              </p>
              <span className="px-4 py-2 text-xs font-medium rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900">
                Select Chart Image
              </span>
            </div>
          ) : (
            <div className="relative bg-slate-950 flex items-center justify-center min-h-[380px]">
              <div className="relative inline-block max-w-full">
                <img
                  src={uploadedImage}
                  alt="Uploaded crypto token chart"
                  referrerPolicy="no-referrer"
                  className="max-w-full h-auto max-h-[540px] block"
                />

                {showOverlay &&
                  overlayLines.map((line) => (
                    <div
                      key={line.key}
                      style={{ top: `${line.y}%`, borderColor: line.color }}
                      className="absolute inset-x-0 border-t border-dashed pointer-events-none flex justify-end pr-2"
                    >
                      <span
                        style={{ backgroundColor: line.color }}
                        className="-translate-y-1/2 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-white rounded-xs shadow-xs tabular-nums"
                      >
                        {line.label} {formatPrice(line.price)}
                      </span>
                    </div>
                  ))}
              </div>

              {isDragging && (
                <div className="absolute inset-0 bg-blue-600/20 backdrop-blur-[1px] border-2 border-dashed border-blue-400 flex items-center justify-center pointer-events-none">
                  <span className="px-4 py-2 rounded-md bg-slate-900/90 text-white text-xs font-semibold">
                    Drop new chart image to replace
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right 5 Cols: Structured Perpetual Trade Plan */}
        <div className="xl:col-span-5 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-5">
          {isAnalyzing ? (
            <div className="space-y-4 animate-pulse">
              <div className="h-6 bg-slate-200 dark:bg-slate-800 rounded w-1/2" />
              <div className="h-4 bg-slate-200 dark:bg-slate-800 rounded w-3/4" />
              <div className="grid grid-cols-2 gap-3 pt-2">
                <div className="h-20 bg-slate-100 dark:bg-slate-900 rounded" />
                <div className="h-20 bg-slate-100 dark:bg-slate-900 rounded" />
                <div className="h-20 bg-slate-100 dark:bg-slate-900 rounded" />
                <div className="h-20 bg-slate-100 dark:bg-slate-900 rounded" />
              </div>
              <div className="h-24 bg-slate-100 dark:bg-slate-900 rounded" />
            </div>
          ) : !analysis ? (
            <div className="min-h-[380px] flex flex-col items-center justify-center text-center px-4">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-2">
                Perpetual Trade Plan
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm leading-relaxed">
                {uploadedImage
                  ? 'Chart ready. Click "Analyze Chart Levels" above to extract Entry, Stop Loss, Take Profit targets, and RSI/MACD confluence.'
                  : 'Upload a token chart screenshot or switch to the Live Perpetual Terminal to generate Entry, Stop Loss, and Take Profit levels.'}
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Plan Header */}
              <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mb-1">
                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {analysis.detectedSymbol}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{analysis.detectedTimeframe}</span>
                    <span aria-hidden="true">·</span>
                    <span>{analysis.orderType} Order</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">R:R {analysis.riskRewardRatio}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        analysis.confidenceLevel === 'High'
                          ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                          : analysis.confidenceLevel === 'Low'
                            ? 'text-rose-600 dark:text-rose-400 font-medium'
                            : 'text-amber-600 dark:text-amber-400 font-medium'
                      }
                    >
                      Confidence: {analysis.confidenceLevel || 'Medium'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[11px] font-medium border ${
                        analysis.source === 'screenshot-estimate'
                          ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                          : 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                      }`}
                    >
                      {analysis.source === 'screenshot-estimate'
                        ? 'Estimated from image'
                        : 'Live data'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {analysis.bias === 'LONG' ? (
                      <TrendingUp className="w-5 h-5 text-emerald-500" />
                    ) : analysis.bias === 'SHORT' ? (
                      <TrendingDown className="w-5 h-5 text-rose-500" />
                    ) : null}
                    <h3
                      className={`text-xl font-bold tracking-tight ${
                        analysis.bias === 'LONG'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : analysis.bias === 'SHORT'
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      {!analysis.priceAxisReadable && analysis.source === 'screenshot-estimate'
                        ? 'Levels Refused (Unreadable Axis)'
                        : analysis.bias === 'LONG'
                          ? 'Long Perpetual Setup'
                          : analysis.bias === 'SHORT'
                            ? 'Short Perpetual Setup'
                            : 'Neutral / Wait for Trigger'}
                    </h3>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={!analysis.priceAxisReadable || analysis.bias === 'NEUTRAL'}
                    onClick={handleCopyPlan}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                  <button
                    type="button"
                    disabled={!analysis.priceAxisReadable || analysis.bias === 'NEUTRAL'}
                    title={
                      !analysis.priceAxisReadable || analysis.bias === 'NEUTRAL'
                        ? 'Position sizing is disabled for NEUTRAL or unreadable setups'
                        : 'Load Entry, SL, and TP levels into the Position Calculator'
                    }
                    onClick={() => onUseLevelsInCalc(analysis)}
                    className="px-2.5 py-1.5 text-xs font-medium rounded bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                  >
                    Size Position
                  </button>
                </div>
              </div>

              {/* Warnings & Screenshot Cross-Check Panel */}
              {((analysis.warnings && analysis.warnings.length > 0) ||
                (analysis.chartCrossCheck && analysis.chartCrossCheck.length > 0) ||
                analysis.validationNote) && (
                <div className="border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300 rounded-md px-3.5 py-2.5 space-y-1.5 text-xs">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>Verification Warnings &amp; Screenshot Cross-Check</span>
                  </div>
                  <ul className="space-y-1 pl-5 list-disc">
                    {analysis.validationNote && <li>{analysis.validationNote}</li>}
                    {analysis.chartCrossCheck?.map((item, idx) => (
                      <li key={`cc_${idx}`}>Cross-check: {item}</li>
                    ))}
                    {analysis.warnings?.map((w, idx) => (
                      <li key={`w_${idx}`}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Price Levels Grid (Single-Elevation, Clean Dividers) */}
              <div className="grid grid-cols-2 gap-x-6 gap-y-4 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mb-0.5">Optimal Entry</div>
                  <div className="text-lg font-semibold font-mono tabular-nums text-blue-600 dark:text-blue-400">
                    {analysis.priceAxisReadable && analysis.entryPrice > 0
                      ? formatPrice(analysis.entryPrice)
                      : '—'}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {analysis.priceAxisReadable && analysis.entryZoneLow > 0
                      ? `Zone ${formatPrice(analysis.entryZoneLow)} – ${formatPrice(analysis.entryZoneHigh)}`
                      : '—'}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mb-0.5">Stop Loss (SL)</div>
                  <div className="text-lg font-semibold font-mono tabular-nums text-rose-600 dark:text-rose-400">
                    {analysis.priceAxisReadable && analysis.stopLoss > 0
                      ? formatPrice(analysis.stopLoss)
                      : '—'}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-rose-600/80 dark:text-rose-400/80">
                    {analysis.priceAxisReadable && analysis.stopLoss > 0 && analysis.entryPrice > 0
                      ? `${formatPercent(-((Math.abs(analysis.entryPrice - analysis.stopLoss) / analysis.entryPrice) * 100))} risk`
                      : '—'}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mb-0.5">Take Profit 1</div>
                  <div className="text-base font-semibold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                    {analysis.priceAxisReadable && analysis.takeProfit1 > 0
                      ? formatPrice(analysis.takeProfit1)
                      : '—'}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-emerald-600/80 dark:text-emerald-400/80">
                    {analysis.priceAxisReadable && analysis.takeProfit1 > 0
                      ? formatPercent(calcMovePct(analysis.takeProfit1, analysis.entryPrice, analysis.bias))
                      : '—'}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mb-0.5">Take Profit 2 (Primary)</div>
                  <div className="text-base font-semibold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                    {analysis.priceAxisReadable && analysis.takeProfit2 > 0
                      ? formatPrice(analysis.takeProfit2)
                      : '—'}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-emerald-600/80 dark:text-emerald-400/80">
                    {analysis.priceAxisReadable && analysis.takeProfit2 > 0
                      ? formatPercent(calcMovePct(analysis.takeProfit2, analysis.entryPrice, analysis.bias))
                      : '—'}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mb-0.5">Take Profit 3 (Runner)</div>
                  <div className="text-base font-semibold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                    {analysis.priceAxisReadable && analysis.takeProfit3 > 0
                      ? formatPrice(analysis.takeProfit3)
                      : '—'}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-emerald-600/80 dark:text-emerald-400/80">
                    {analysis.priceAxisReadable && analysis.takeProfit3 > 0
                      ? formatPercent(calcMovePct(analysis.takeProfit3, analysis.entryPrice, analysis.bias))
                      : '—'}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mb-0.5">Reference Price</div>
                  <div className="text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {analysis.priceAxisReadable && analysis.currentPrice > 0
                      ? formatPrice(analysis.currentPrice)
                      : '—'}
                  </div>
                  {analysis.liveIndicatorMatch && (
                    <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      Live {formatPrice(analysis.liveIndicatorMatch.livePrice)}
                    </div>
                  )}
                </div>
              </div>

              {/* Technical Indicator Integration Details */}
              <div className="space-y-3 text-xs leading-relaxed">
                {analysis.liveIndicatorMatch && (
                  <div className="pb-3 border-b border-slate-200 dark:border-slate-800">
                    <div className="font-medium text-slate-900 dark:text-slate-100 mb-1">
                      Live Perpetual Signal Sync ({analysis.liveIndicatorMatch.symbol} ·{' '}
                      {analysis.liveIndicatorMatch.interval})
                    </div>
                    <div className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      RSI(14): {analysis.liveIndicatorMatch.rsi14?.toFixed(2) ?? '—'} · MACD:{' '}
                      {analysis.liveIndicatorMatch.macdState}
                      {analysis.liveIndicatorMatch.smcBias
                        ? ` · SMC: ${analysis.liveIndicatorMatch.smcBias}${analysis.liveIndicatorMatch.smcZone ? ` (${analysis.liveIndicatorMatch.smcZone})` : ''}`
                        : ''}
                    </div>
                  </div>
                )}

                <div>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">RSI(14) Read: </span>
                  <span className="text-slate-600 dark:text-slate-300">{analysis.rsiAssessment}</span>
                </div>

                <div>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">MACD(12,26,9) Read: </span>
                  <span className="text-slate-600 dark:text-slate-300">{analysis.macdAssessment}</span>
                </div>

                <div>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">Chart Structure: </span>
                  <span className="text-slate-600 dark:text-slate-300">{analysis.marketStructure}</span>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                      Key Support Levels
                    </div>
                    <div className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                      {(analysis.keySupportLevels ?? []).map((s) => formatPrice(s)).join(' · ') || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                      Key Resistance Levels
                    </div>
                    <div className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                      {(analysis.keyResistanceLevels ?? []).map((r) => formatPrice(r)).join(' · ') || '—'}
                    </div>
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <strong className="text-slate-800 dark:text-slate-200">Invalidation:</strong>{' '}
                  {analysis.invalidationReason}
                </div>
                <div className="text-slate-500 dark:text-slate-400">
                  <strong className="text-slate-800 dark:text-slate-200">Execution:</strong>{' '}
                  {analysis.executionNotes}
                </div>

                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
                  Verify all price levels independently on your exchange before placing orders — technical analysis only, not financial advice.
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
