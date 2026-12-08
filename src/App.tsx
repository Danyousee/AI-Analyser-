import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Moon,
  RefreshCw,
  Sun,
  Trash2,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { AccuracyPanel } from './components/AccuracyPanel.tsx';
import { BacktestLab } from './components/BacktestLab.tsx';
import { ChartUploadAnalyzer } from './components/ChartUploadAnalyzer.tsx';
import { LivePerpChart } from './components/LivePerpChart.tsx';
import { PositionCalculator, type CalculatorPreset } from './components/PositionCalculator.tsx';
import { WatchlistSidebar } from './components/WatchlistSidebar.tsx';
import { formatCompactUsd, formatPercent, formatPrice } from './lib/format.ts';
import type {
  ChartAnalysisResult,
  MarketKlinesResponse,
  SavedAnalysisEntry,
  Timeframe,
  WatchlistTicker,
} from './types/trading.ts';

type WorkspaceMode = 'analyzer' | 'terminal' | 'backtest';

const STORAGE_KEY = 'perpsight_saved_analyses_v1';

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [mode, setMode] = useState<WorkspaceMode>('analyzer');

  // Market terminal state
  const [activeSymbol, setActiveSymbol] = useState<string>('BTCUSDT');
  const [timeframe, setTimeframe] = useState<Timeframe>('15m');
  const [scannerTimeframe, setScannerTimeframe] = useState<Timeframe>('15m');
  const [marketData, setMarketData] = useState<MarketKlinesResponse | null>(null);
  const [marketLoading, setMarketLoading] = useState<boolean>(false);
  const [marketError, setMarketError] = useState<string | null>(null);

  const [watchlist, setWatchlist] = useState<WatchlistTicker[]>([]);
  const [watchlistLoading, setWatchlistLoading] = useState<boolean>(false);

  // Chart upload analyzer state
  const [uploadedImage, setUploadedImage] = useState<string | null>(null);
  const [uploadedMimeType, setUploadedMimeType] = useState<string>('image/png');
  const [symbolHint, setSymbolHint] = useState<string>('BTCUSDT');
  const [timeframeHint, setTimeframeHint] = useState<Timeframe>('15m');
  const [analysis, setAnalysis] = useState<ChartAnalysisResult | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  // Calculator preset
  const [calcPreset, setCalcPreset] = useState<CalculatorPreset | null>(null);

  // Saved history (levels only — never store base64 screenshots in localStorage)
  const [history, setHistory] = useState<SavedAnalysisEntry[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as Array<SavedAnalysisEntry | { analysis?: ChartAnalysisResult }>;
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map((entry) => ('analysis' in entry && entry.analysis ? entry.analysis : (entry as ChartAnalysisResult)))
        .filter((item): item is ChartAnalysisResult => Boolean(item && item.id && item.detectedSymbol))
        .slice(0, 25);
    } catch {
      return [];
    }
  });
  const [historyFilter, setHistoryFilter] = useState('');
  const [accuracyRefreshCount, setAccuracyRefreshCount] = useState(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const calcSectionRef = useRef<HTMLElement | null>(null);
  const historySectionRef = useRef<HTMLElement | null>(null);
  const accuracySectionRef = useRef<HTMLElement | null>(null);

  // Sync dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  // Persist analysis levels cleanly in localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(history.slice(0, 25)));
    } catch {
      // Ignore storage quota errors
    }
  }, [history]);

  const fetchMarketKlines = useCallback(async (sym: string, tf: Timeframe, silent = false) => {
    if (!silent) setMarketLoading(true);
    setMarketError(null);
    try {
      const res = await fetch(
        `/api/market/klines?symbol=${encodeURIComponent(sym)}&interval=${encodeURIComponent(tf)}`
      );
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error || 'Failed to load market candles.');
      }
      setMarketData(body as MarketKlinesResponse);
    } catch (err) {
      setMarketError(err instanceof Error ? err.message : 'Unable to reach market feed.');
    } finally {
      if (!silent) setMarketLoading(false);
    }
  }, []);

  const fetchWatchlist = useCallback(async (tf: Timeframe) => {
    setWatchlistLoading(true);
    try {
      const res = await fetch(`/api/market/tickers?interval=${encodeURIComponent(tf)}`);
      if (!res.ok) return;
      const body = (await res.json()) as { tickers?: WatchlistTicker[] };
      if (Array.isArray(body.tickers)) {
        setWatchlist(body.tickers);
      }
    } finally {
      setWatchlistLoading(false);
    }
  }, []);

  // Load initial data + poll real-time perpetual candles every 10s
  useEffect(() => {
    fetchMarketKlines(activeSymbol, timeframe);
    const id = setInterval(() => {
      fetchMarketKlines(activeSymbol, timeframe, true);
    }, 10000);
    return () => clearInterval(id);
  }, [activeSymbol, timeframe, fetchMarketKlines]);

  // Poll watchlist RSI & MACD scanner every 20s
  useEffect(() => {
    fetchWatchlist(scannerTimeframe);
    const id = setInterval(() => {
      fetchWatchlist(scannerTimeframe);
    }, 20000);
    return () => clearInterval(id);
  }, [scannerTimeframe, fetchWatchlist]);

  // Seed calculator preset from directional live signal when none set yet
  useEffect(() => {
    if (marketData && !calcPreset && !analysis && marketData.signal.bias !== 'NEUTRAL') {
      setCalcPreset({
        symbol: `${marketData.symbol} (${marketData.interval} Live)`,
        bias: marketData.signal.bias,
        entryPrice: marketData.signal.entryPrice,
        stopLoss: marketData.signal.stopLoss,
        takeProfit1: marketData.signal.takeProfit1,
        takeProfit2: marketData.signal.takeProfit2,
        takeProfit3: marketData.signal.takeProfit3,
      });
    }
  }, [marketData, calcPreset, analysis]);

  const runChartAnalysis = async (params: {
    imageDataUrl: string;
    mimeType: string;
    symbol: string;
    tf: Timeframe;
    biasPreference: 'Auto' | 'Long Bias' | 'Short Bias';
    syncLiveIndicators: boolean;
  }) => {
    setIsAnalyzing(true);
    setAnalysisError(null);
    try {
      const res = await fetch('/api/analyze-chart', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: params.imageDataUrl,
          mimeType: params.mimeType,
          symbolHint: params.symbol,
          timeframeHint: params.tf,
          biasPreference: params.biasPreference,
          syncLiveIndicators: params.syncLiveIndicators,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error || 'Chart analysis failed.');
      }
      const result = body as ChartAnalysisResult;
      setAnalysis(result);

      if (result.bias !== 'NEUTRAL') {
        setCalcPreset({
          symbol: `${result.detectedSymbol} (${result.detectedTimeframe})`,
          bias: result.bias,
          entryPrice: result.entryPrice,
          stopLoss: result.stopLoss,
          takeProfit1: result.takeProfit1,
          takeProfit2: result.takeProfit2,
          takeProfit3: result.takeProfit3,
        });
      }

      setHistory((prev) => [result, ...prev].slice(0, 25));
      setAccuracyRefreshCount((c) => c + 1);
    } catch (err) {
      setAnalysisError(err instanceof Error ? err.message : 'Unable to analyze chart.');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleSelectWatchlistSymbol = (sym: string) => {
    setActiveSymbol(sym);
    setSymbolHint(sym);
  };

  const handleSnapshotToAnalyzer = (pngDataUrl: string) => {
    setUploadedImage(pngDataUrl);
    setUploadedMimeType('image/png');
    setSymbolHint(activeSymbol);
    setTimeframeHint(timeframe);
    setMode('analyzer');
    runChartAnalysis({
      imageDataUrl: pngDataUrl,
      mimeType: 'image/png',
      symbol: activeSymbol,
      tf: timeframe,
      biasPreference: 'Auto',
      syncLiveIndicators: true,
    });
  };

  const handleHeaderUploadClick = () => {
    setMode('analyzer');
    setTimeout(() => {
      fileInputRef.current?.click();
    }, 40);
  };

  const scrollToSection = (ref: React.RefObject<HTMLElement | null>) => {
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const filteredHistory = history.filter((item) => {
    const q = historyFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      (item.detectedSymbol || '').toLowerCase().includes(q) ||
      (item.bias || '').toLowerCase().includes(q) ||
      (item.detectedTimeframe || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      {/* Top Bar Contract: 3 exact zones separated by gap-8 */}
      <header className="h-14 px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E131E] flex items-center justify-between gap-8 shrink-0">
        {/* Zone 1: Single-line Brand Wordmark */}
        <a
          href="#top"
          className="text-lg font-bold font-display tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
        >
          PerpSight
        </a>

        {/* Zone 2: 5 concise single-line nav links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300">
          <button
            type="button"
            onClick={() => setMode('analyzer')}
            className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 ${
              mode === 'analyzer' ? 'text-slate-900 dark:text-white underline underline-offset-8 decoration-blue-500 decoration-2' : ''
            }`}
          >
            Chart Analyzer
          </button>
          <button
            type="button"
            onClick={() => setMode('terminal')}
            className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 ${
              mode === 'terminal' ? 'text-slate-900 dark:text-white underline underline-offset-8 decoration-blue-500 decoration-2' : ''
            }`}
          >
            Live Terminal
          </button>
          <button
            type="button"
            onClick={() => setMode('backtest')}
            className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 ${
              mode === 'backtest' ? 'text-slate-900 dark:text-white underline underline-offset-8 decoration-blue-500 decoration-2' : ''
            }`}
          >
            Backtest Lab
          </button>
          <button
            type="button"
            onClick={() => scrollToSection(calcSectionRef)}
            className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            Position Calc
          </button>
          <button
            type="button"
            onClick={() => scrollToSection(historySectionRef)}
            className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            History
          </button>
          <button
            type="button"
            onClick={() => scrollToSection(accuracySectionRef)}
            className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            Accuracy
          </button>
        </nav>

        {/* Zone 3: 1 primary action */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={handleHeaderUploadClick}
            className="px-4 py-2 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-500 text-white transition-colors whitespace-nowrap shrink-0"
          >
            Upload Chart
          </button>
        </div>
      </header>

      {/* Main Workspace Split: Watchlist Sidebar + Main Content */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0">
        <WatchlistSidebar
          tickers={watchlist}
          activeSymbol={activeSymbol}
          scannerTimeframe={scannerTimeframe}
          isLoading={watchlistLoading}
          onSelectSymbol={(sym) => {
            handleSelectWatchlistSymbol(sym);
            setMode('terminal');
          }}
          onScannerTimeframeChange={setScannerTimeframe}
          onRefresh={() => fetchWatchlist(scannerTimeframe)}
        />

        <main className="flex-1 min-w-0 p-4 sm:p-6 space-y-6 overflow-y-auto">
          {/* Workspace Toolbar (Mode tabs, Active Pair/TF, Theme toggle) */}
          <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-3">
              {/* Mode Switch */}
              <div className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-900 rounded-md border border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setMode('analyzer')}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'analyzer'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Chart Upload Analyzer
                </button>
                <button
                  type="button"
                  onClick={() => setMode('terminal')}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'terminal'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Live Perpetual Terminal
                </button>
                <button
                  type="button"
                  onClick={() => setMode('backtest')}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'backtest'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Backtest Lab
                </button>
              </div>

              {/* Active Pair & Timeframe Controls */}
              <div className="flex items-center gap-2 text-xs">
                <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                  {activeSymbol}
                </span>
                <span className="text-slate-400" aria-hidden="true">
                  /
                </span>
                <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-slate-900 rounded-md border border-slate-200 dark:border-slate-800">
                  {(['5m', '15m', '1h', '4h', '1d'] as const).map((tf) => (
                    <button
                      key={tf}
                      type="button"
                      onClick={() => {
                        setTimeframe(tf);
                        setTimeframeHint(tf);
                      }}
                      className={`px-2 py-1 text-xs font-mono rounded transition-colors whitespace-nowrap shrink-0 ${
                        timeframe === tf
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-semibold shadow-xs'
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {tf}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {marketData && (
                <div className="hidden sm:flex items-center gap-2 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mr-2">
                  <span>{marketData.source}</span>
                  <span aria-hidden="true">·</span>
                  <span>RSI {marketData.signal.rsiValue?.toFixed(1) ?? '—'}</span>
                  <span aria-hidden="true">·</span>
                  <span
                    className={
                      marketData.signal.bias === 'LONG'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : marketData.signal.bias === 'SHORT'
                          ? 'text-rose-600 dark:text-rose-400'
                          : ''
                    }
                  >
                    {marketData.signal.signalLabel}
                  </span>
                </div>
              )}

              <button
                type="button"
                onClick={() => fetchMarketKlines(activeSymbol, timeframe)}
                aria-label="Refresh live market data"
                className="p-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111622] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${marketLoading ? 'animate-spin' : ''}`} />
              </button>

              <button
                type="button"
                onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
                aria-label="Toggle color theme"
                className="p-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111622] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {/* Primary Focal Section: Either Chart Upload Analyzer OR Live Perpetual Terminal */}
          {mode === 'analyzer' ? (
            <ChartUploadAnalyzer
              uploadedImage={uploadedImage}
              uploadedMimeType={uploadedMimeType}
              symbolHint={symbolHint}
              timeframeHint={timeframeHint}
              analysis={analysis}
              isAnalyzing={isAnalyzing}
              error={analysisError}
              fileInputRef={fileInputRef}
              onFileSelected={(dataUrl, mime) => {
                setUploadedImage(dataUrl);
                setUploadedMimeType(mime);
                setAnalysisError(null);
              }}
              onSymbolHintChange={setSymbolHint}
              onTimeframeHintChange={setTimeframeHint}
              onRunAnalysis={({ biasPreference, syncLiveIndicators }) => {
                if (!uploadedImage) return;
                runChartAnalysis({
                  imageDataUrl: uploadedImage,
                  mimeType: uploadedMimeType,
                  symbol: symbolHint,
                  tf: timeframeHint,
                  biasPreference,
                  syncLiveIndicators,
                });
              }}
              onUseLevelsInCalc={(res) => {
                setCalcPreset({
                  symbol: `${res.detectedSymbol} (${res.detectedTimeframe})`,
                  bias: res.bias,
                  entryPrice: res.entryPrice,
                  stopLoss: res.stopLoss,
                  takeProfit1: res.takeProfit1,
                  takeProfit2: res.takeProfit2,
                  takeProfit3: res.takeProfit3,
                });
                scrollToSection(calcSectionRef);
              }}
            />
          ) : mode === 'backtest' ? (
            <BacktestLab defaultSymbol={activeSymbol} defaultTimeframe={timeframe} />
          ) : (
            <div className="space-y-4">
              {/* Live Market Telemetry Header Strip */}
              {marketError && (
                <div className="border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 rounded-lg px-4 py-3 text-xs">
                  {marketError}
                </div>
              )}

              {marketData ? (
                <>
                  <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] px-4 py-3 flex flex-wrap items-center justify-between gap-6">
                    <div className="flex flex-wrap items-center gap-6">
                      <div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {marketData.marketType === 'spot' ? 'Last Spot Price' : 'Mark Price'}
                        </div>
                        <div className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                          ${formatPrice(marketData.markPrice)}
                        </div>
                      </div>

                      <div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">24h Change</div>
                        <div
                          className={`text-sm font-semibold font-mono tabular-nums ${
                            marketData.change24hPercent === null
                              ? 'text-slate-400 dark:text-slate-500'
                              : marketData.change24hPercent >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {formatPercent(marketData.change24hPercent)}
                        </div>
                      </div>

                      <div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">Funding Rate</div>
                        <div className="text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100">
                          {marketData.fundingRate !== null
                            ? `${(marketData.fundingRate * 100).toFixed(4)}%`
                            : '—'}
                        </div>
                      </div>

                      <div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">24h High / Low</div>
                        <div className="text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {formatPrice(marketData.high24h)} / {formatPrice(marketData.low24h)}
                        </div>
                      </div>

                      <div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">24h Volume</div>
                        <div className="text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {formatCompactUsd(marketData.volume24hUsd)}
                        </div>
                      </div>
                    </div>

                    <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                      Feed: {marketData.source}
                    </div>
                  </div>

                  {/* Live Chart + Real-Time Signal Side Panel */}
                  <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
                    <div className="xl:col-span-8">
                      <LivePerpChart
                        data={marketData}
                        onSendSnapshotToAnalyzer={handleSnapshotToAnalyzer}
                        isAnalyzingSnapshot={isAnalyzing}
                      />
                    </div>

                    {/* Real-Time RSI + MACD Perpetual Signal Card */}
                    <div className="xl:col-span-4 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-5 space-y-4">
                      <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
                        <div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                            {marketData.symbol} · {marketData.interval} Live Signal
                          </div>
                          <div className="flex items-center gap-2 mt-1">
                            {marketData.signal.bias === 'LONG' ? (
                              <TrendingUp className="w-5 h-5 text-emerald-500" />
                            ) : marketData.signal.bias === 'SHORT' ? (
                              <TrendingDown className="w-5 h-5 text-rose-500" />
                            ) : null}
                            <h3
                              className={`text-lg font-bold ${
                                marketData.signal.bias === 'LONG'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : marketData.signal.bias === 'SHORT'
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {marketData.signal.signalLabel}
                            </h3>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={marketData.signal.bias === 'NEUTRAL'}
                          title={
                            marketData.signal.bias === 'NEUTRAL'
                              ? 'Position sizing is disabled for NEUTRAL signals'
                              : 'Load Entry, SL, and TP levels into the Position Calculator'
                          }
                          onClick={() => {
                            if (marketData.signal.bias === 'NEUTRAL') return;
                            setCalcPreset({
                              symbol: `${marketData.symbol} (${marketData.interval} Live)`,
                              bias: marketData.signal.bias,
                              entryPrice: marketData.signal.entryPrice,
                              stopLoss: marketData.signal.stopLoss,
                              takeProfit1: marketData.signal.takeProfit1,
                              takeProfit2: marketData.signal.takeProfit2,
                              takeProfit3: marketData.signal.takeProfit3,
                            });
                            scrollToSection(calcSectionRef);
                          }}
                          className="px-3 py-1.5 text-xs font-medium rounded bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                        >
                          Size Position
                        </button>
                      </div>

                      {/* Real-time Price Targets */}
                      <div className="grid grid-cols-2 gap-x-4 gap-y-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Entry Level</div>
                          <div className="text-base font-semibold font-mono tabular-nums text-blue-600 dark:text-blue-400">
                            {marketData.signal.bias === 'NEUTRAL'
                              ? '—'
                              : formatPrice(marketData.signal.entryPrice)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Stop Loss</div>
                          <div className="text-base font-semibold font-mono tabular-nums text-rose-600 dark:text-rose-400">
                            {marketData.signal.bias === 'NEUTRAL' || marketData.signal.stopLoss <= 0
                              ? '—'
                              : formatPrice(marketData.signal.stopLoss)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Take Profit 1</div>
                          <div className="text-sm font-semibold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                            {marketData.signal.bias === 'NEUTRAL' || marketData.signal.takeProfit1 <= 0
                              ? '—'
                              : formatPrice(marketData.signal.takeProfit1)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Take Profit 2</div>
                          <div className="text-sm font-semibold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                            {marketData.signal.bias === 'NEUTRAL' || marketData.signal.takeProfit2 <= 0
                              ? '—'
                              : formatPrice(marketData.signal.takeProfit2)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Take Profit 3</div>
                          <div className="text-sm font-semibold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                            {marketData.signal.bias === 'NEUTRAL' || marketData.signal.takeProfit3 <= 0
                              ? '—'
                              : formatPrice(marketData.signal.takeProfit3)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">R:R (to TP2)</div>
                          <div className="text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            {marketData.signal.riskRewardRatio}
                          </div>
                        </div>
                      </div>

                      {/* Real-time Indicator Metrics */}
                      <div className="space-y-2.5 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500 dark:text-slate-400">RSI (14)</span>
                          <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            {marketData.signal.rsiValue?.toFixed(2) ?? '—'} · {marketData.signal.rsiState}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500 dark:text-slate-400">MACD (12,26,9)</span>
                          <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            {marketData.signal.macdState}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500 dark:text-slate-400">Histogram</span>
                          <span
                            className={`font-mono tabular-nums ${
                              (marketData.signal.macdHistogram ?? 0) >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {marketData.signal.macdHistogram !== null
                              ? marketData.signal.macdHistogram.toFixed(4)
                              : '—'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500 dark:text-slate-400">EMA Trend</span>
                          <span className="font-mono text-slate-900 dark:text-slate-100">
                            {marketData.signal.emaTrend}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500 dark:text-slate-400">ATR (14)</span>
                          <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            {formatPrice(marketData.signal.atr14)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500 dark:text-slate-400">RSI Divergence</span>
                          <span className="font-mono text-slate-900 dark:text-slate-100">
                            {marketData.signal.divergence}
                          </span>
                        </div>
                      </div>

                      <p className="pt-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                        {marketData.signal.rationale}
                      </p>
                    </div>
                  </div>

                  {/* Smart Money Concepts (SMC) Strategy Panel */}
                  <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-slate-200 dark:border-slate-800">
                      <div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                          {marketData.symbol} · {marketData.interval} Smart Money Concepts (Closed Candles)
                        </div>
                        <div className="flex flex-wrap items-center gap-3 mt-1">
                          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            SMC Structure &amp; Confluence Setup
                          </h3>
                          <span
                            className={`text-xs font-semibold ${
                              marketData.smc.setup.bias === 'LONG'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : marketData.smc.setup.bias === 'SHORT'
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {marketData.smc.setup.bias} · Score {marketData.smc.setup.confluenceScore}/
                            {marketData.smc.setup.maxScore}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={marketData.smc.setup.bias === 'NEUTRAL'}
                        title={
                          marketData.smc.setup.bias === 'NEUTRAL'
                            ? 'Position sizing is disabled when SMC setup is NEUTRAL'
                            : 'Load SMC Entry, SL, and TP levels into the Position Calculator'
                        }
                        onClick={() => {
                          if (marketData.smc.setup.bias === 'NEUTRAL') return;
                          setCalcPreset({
                            symbol: `${marketData.symbol} (${marketData.interval} SMC)`,
                            bias: marketData.smc.setup.bias,
                            entryPrice: marketData.smc.setup.entryPrice,
                            stopLoss: marketData.smc.setup.stopLoss,
                            takeProfit1: marketData.smc.setup.takeProfit1,
                            takeProfit2: marketData.smc.setup.takeProfit2,
                            takeProfit3: marketData.smc.setup.takeProfit3,
                          });
                          scrollToSection(calcSectionRef);
                        }}
                        className="px-3.5 py-2 text-xs font-medium rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                      >
                        Size Position
                      </button>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                      {/* Left: Market Structure, Zones, and Liquidity Readout */}
                      <div className="lg:col-span-5 grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Structure Bias</div>
                          <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                            {marketData.smc.structureBias}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Last Event</div>
                          <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                            {marketData.smc.lastStructureEvent
                              ? `${marketData.smc.lastStructureEvent.type} (${marketData.smc.lastStructureEvent.direction})`
                              : 'None'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Dealing Range Zone</div>
                          <div className="font-mono text-slate-900 dark:text-slate-100">
                            {marketData.smc.premiumDiscount
                              ? `${marketData.smc.premiumDiscount.zone} (${marketData.smc.premiumDiscount.positionPercent.toFixed(0)}%)`
                              : '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Equilibrium (50%)</div>
                          <div className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            {marketData.smc.premiumDiscount
                              ? formatPrice(marketData.smc.premiumDiscount.equilibrium)
                              : '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Active Order Blocks</div>
                          <div className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            {marketData.smc.orderBlocks.filter((ob) => !ob.mitigated).length} unmitigated
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Unfilled FVGs</div>
                          <div className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            {marketData.smc.fvgs.filter((f) => !f.filled).length} open
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Liquidity Pools</div>
                          <div className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            {marketData.smc.liquidityPools.filter((p) => !p.swept).length} EQH/EQL
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Recent Sweeps</div>
                          <div className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            {marketData.smc.sweeps.length} detected
                          </div>
                        </div>
                      </div>

                      {/* Right: SMC Confluence Setup Levels + Factors */}
                      <div className="lg:col-span-7 space-y-3 lg:border-l lg:border-slate-200 dark:lg:border-slate-800 lg:pl-5">
                        <div className="grid grid-cols-3 sm:grid-cols-6 gap-3">
                          <div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">Entry</div>
                            <div className="text-xs font-mono tabular-nums font-semibold text-blue-600 dark:text-blue-400">
                              {marketData.smc.setup.bias === 'NEUTRAL'
                                ? '—'
                                : formatPrice(marketData.smc.setup.entryPrice)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">Stop Loss</div>
                            <div className="text-xs font-mono tabular-nums font-semibold text-rose-600 dark:text-rose-400">
                              {marketData.smc.setup.bias === 'NEUTRAL'
                                ? '—'
                                : formatPrice(marketData.smc.setup.stopLoss)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">TP1</div>
                            <div className="text-xs font-mono tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                              {marketData.smc.setup.bias === 'NEUTRAL'
                                ? '—'
                                : formatPrice(marketData.smc.setup.takeProfit1)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">TP2</div>
                            <div className="text-xs font-mono tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                              {marketData.smc.setup.bias === 'NEUTRAL'
                                ? '—'
                                : formatPrice(marketData.smc.setup.takeProfit2)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">TP3</div>
                            <div className="text-xs font-mono tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                              {marketData.smc.setup.bias === 'NEUTRAL'
                                ? '—'
                                : formatPrice(marketData.smc.setup.takeProfit3)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">R:R</div>
                            <div className="text-xs font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                              {marketData.smc.setup.riskRewardRatio}
                            </div>
                          </div>
                        </div>

                        {marketData.smc.setup.activeFactors.length > 0 && (
                          <div className="text-xs text-slate-700 dark:text-slate-300">
                            <span className="text-slate-500 dark:text-slate-400 mr-1.5">Active Confluence:</span>
                            {marketData.smc.setup.activeFactors.join(' · ')}
                          </div>
                        )}

                        <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                          {marketData.smc.setup.summary}
                        </p>

                        {/* Higher-Timeframe Context & Conflict Warning (Part B) */}
                        {marketData.htfContext && (
                          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="font-semibold text-slate-900 dark:text-slate-100">
                                Higher-Timeframe Context ({marketData.htfContext.timeframe})
                              </span>
                              <span
                                className={`font-mono font-semibold uppercase ${
                                  marketData.htfContext.trend === 'bullish'
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : marketData.htfContext.trend === 'bearish'
                                      ? 'text-rose-600 dark:text-rose-400'
                                      : 'text-slate-500 dark:text-slate-400'
                                }`}
                              >
                                {marketData.htfContext.trend}
                                {marketData.htfContext.premiumDiscountPosition
                                  ? ` · ${marketData.htfContext.premiumDiscountPosition} (${marketData.htfContext.positionPercent?.toFixed(0) ?? '—'}%)`
                                  : ''}
                              </span>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-slate-600 dark:text-slate-300 font-mono">
                              <div>
                                <span className="text-slate-400">HTF Struct: </span>
                                {marketData.htfContext.lastStructureEvent
                                  ? `${marketData.htfContext.lastStructureEvent.direction} ${marketData.htfContext.lastStructureEvent.type}`
                                  : 'None'}
                              </div>
                              <div>
                                <span className="text-slate-400">Demand Below: </span>
                                {marketData.htfContext.nearestFreshDemandBelow
                                  ? `${formatPrice(marketData.htfContext.nearestFreshDemandBelow.low)}–${formatPrice(marketData.htfContext.nearestFreshDemandBelow.high)}`
                                  : 'None'}
                              </div>
                              <div>
                                <span className="text-slate-400">Supply Above: </span>
                                {marketData.htfContext.nearestFreshSupplyAbove
                                  ? `${formatPrice(marketData.htfContext.nearestFreshSupplyAbove.low)}–${formatPrice(marketData.htfContext.nearestFreshSupplyAbove.high)}`
                                  : 'None'}
                              </div>
                            </div>

                            {(() => {
                              const htf = marketData.htfContext!;
                              const smcBias = marketData.smc.setup.bias;
                              const sigBias = marketData.signal.bias;
                              const smcFights =
                                htf.timeframe !== marketData.interval &&
                                htf.trend !== 'range' &&
                                ((smcBias === 'LONG' && htf.trend === 'bearish') ||
                                  (smcBias === 'SHORT' && htf.trend === 'bullish'));
                              const sigFights =
                                htf.timeframe !== marketData.interval &&
                                htf.trend !== 'range' &&
                                ((sigBias === 'LONG' && htf.trend === 'bearish') ||
                                  (sigBias === 'SHORT' && htf.trend === 'bullish'));
                              if (!smcFights && !sigFights) return null;
                              const conflicting = smcFights ? `SMC ${smcBias}` : `Live signal ${sigBias}`;
                              return (
                                <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                                  <span>
                                    Counter-HTF warning: {conflicting} on {marketData.interval} fights the {htf.timeframe} {htf.trend} HTF trend.
                                  </span>
                                </div>
                              );
                            })()}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </>
              ) : (
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-8 animate-pulse space-y-4">
                  <div className="h-6 bg-slate-200 dark:bg-slate-800 rounded w-1/3" />
                  <div className="h-[420px] bg-slate-100 dark:bg-slate-900 rounded" />
                </div>
              )}
            </div>
          )}

          {/* Perpetual Position Calculator Section */}
          <section ref={calcSectionRef}>
            <PositionCalculator preset={calcPreset} />
          </section>

          {/* Saved Chart Analyses Data Table */}
          <section
            ref={historySectionRef}
            className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] overflow-hidden"
          >
            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Analyzed Chart History
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Saved entry, stop loss, and take profit setups from uploaded charts
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={historyFilter}
                  onChange={(e) => setHistoryFilter(e.target.value)}
                  placeholder="Filter symbol or bias..."
                  className="px-3 py-1.5 text-xs rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                {history.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setHistory([])}
                    className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    Clear All
                  </button>
                )}
              </div>
            </div>

            {filteredHistory.length === 0 ? (
              <div className="p-8 text-center">
                <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
                  {history.length === 0
                    ? 'No analyzed charts saved yet. Upload a token chart screenshot to log your first Entry, SL, and TP setup.'
                    : 'No saved analyses match your current filter.'}
                </p>
                {history.length === 0 && (
                  <button
                    type="button"
                    onClick={handleHeaderUploadClick}
                    className="px-3.5 py-2 text-xs font-medium rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900"
                  >
                    Upload First Chart
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 px-4">Pair</th>
                      <th className="py-2.5 px-3">TF</th>
                      <th className="py-2.5 px-3">Direction</th>
                      <th className="py-2.5 px-3 text-right">Entry</th>
                      <th className="py-2.5 px-3 text-right">Stop Loss</th>
                      <th className="py-2.5 px-3 text-right">TP2</th>
                      <th className="py-2.5 px-3 text-right">R:R</th>
                      <th className="py-2.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
                    {filteredHistory.map((a) => (
                      <tr
                        key={a.id}
                        className="h-10 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="px-4 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {a.detectedSymbol}
                        </td>
                        <td className="px-3 font-mono text-slate-500 dark:text-slate-400">
                          {a.detectedTimeframe}
                        </td>
                        <td
                          className={`px-3 font-semibold ${
                            a.bias === 'LONG'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : a.bias === 'SHORT'
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-500'
                          }`}
                        >
                          {a.bias}
                        </td>
                        <td className="px-3 text-right font-mono tabular-nums text-blue-600 dark:text-blue-400">
                          {a.entryPrice > 0 ? formatPrice(a.entryPrice) : '—'}
                        </td>
                        <td className="px-3 text-right font-mono tabular-nums text-rose-600 dark:text-rose-400">
                          {a.stopLoss > 0 ? formatPrice(a.stopLoss) : '—'}
                        </td>
                        <td className="px-3 text-right font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                          {a.takeProfit2 > 0 ? formatPrice(a.takeProfit2) : '—'}
                        </td>
                        <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {a.riskRewardRatio}
                        </td>
                        <td className="px-4 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setAnalysis(a);
                                setMode('analyzer');
                                window.scrollTo({ top: 0, behavior: 'smooth' });
                              }}
                              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
                            >
                              Load
                            </button>
                            <button
                              type="button"
                              aria-label="Remove saved analysis"
                              onClick={() =>
                                setHistory((prev) => prev.filter((x) => x.id !== a.id))
                              }
                              className="text-slate-400 hover:text-rose-500 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Accuracy Log Section (Part C) */}
          <section ref={accuracySectionRef}>
            <AccuracyPanel refreshTrigger={accuracyRefreshCount} />
          </section>
        </main>
      </div>
    </div>
  );
}
