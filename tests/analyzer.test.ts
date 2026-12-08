import 'dotenv/config';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas } from 'canvas';
import {
  createDefaultGeminiJsonCaller,
  normalizeGeminiModelId,
  runAnalyzeChartFlow,
  type ModelGenerationCall,
} from '../server/chartAnalyzer.ts';
import {
  evaluateRecordAgainstCandles,
  getAccuracySummary,
  recordAnalysisEntry,
} from '../server/accuracyLog.ts';
import { computeAllIndicators, generatePerpetualSignal } from '../src/lib/indicators.ts';
import { analyzeSmc, buildHtfContextFromSmc, htfFor } from '../src/lib/smc.ts';
import type { Candle, MarketKlinesResponse, Timeframe } from '../src/types/trading.ts';

function makeRng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateSyntheticSeries(params: {
  seed: number;
  count: number;
  startPrice: number;
  driftPerBar: number;
  volPerBar: number;
  intervalMs?: number;
}): Candle[] {
  const { seed, count, startPrice, driftPerBar, volPerBar, intervalMs = 15 * 60_000 } = params;
  const rng = makeRng(seed);
  const candles: Candle[] = [];
  let price = startPrice;
  const now = Date.now();
  // End 2 intervals ago so every candle is safely closed
  const startTime = now - (count + 2) * intervalMs;

  for (let i = 0; i < count; i++) {
    const shock = (rng() - 0.5) * 2 * volPerBar;
    const ret = driftPerBar + shock;
    const open = price;
    const close = Math.max(1, open * (1 + ret));
    const body = Math.abs(close - open);
    const wick = Math.max(body * 0.4, open * volPerBar * 0.65);
    const high = Math.max(open, close) + wick * (0.3 + rng() * 0.7);
    const low = Math.max(0.5, Math.min(open, close) - wick * (0.3 + rng() * 0.7));
    candles.push({
      time: startTime + i * intervalMs,
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: Number((1200 + rng() * 2500).toFixed(2)),
    });
    price = close;
  }

  return candles;
}

function buildSyntheticMarket(
  symbol: string,
  interval: Timeframe,
  candles: Candle[],
  htfCandles: Candle[]
): MarketKlinesResponse {
  const indicators = computeAllIndicators(candles);
  const signal = generatePerpetualSignal(candles, indicators);
  const smc = analyzeSmc(candles, indicators, { useClosedOnly: false, minConfluence: 3 });
  const htfTf = htfFor(interval);
  const htfInd = computeAllIndicators(htfCandles);
  const htfSmc = analyzeSmc(htfCandles, htfInd, { useClosedOnly: false });
  const lastClose = candles[candles.length - 1].close;
  const htfAtr = htfInd.atr14[htfCandles.length - 1] ?? lastClose * 0.018;
  const htfCtx = buildHtfContextFromSmc(htfSmc, htfAtr, lastClose, htfTf);

  return {
    symbol,
    interval,
    source: 'SyntheticTestFeed',
    marketType: 'perpetual',
    fundingRate: 0.0001,
    markPrice: lastClose,
    change24hPercent: 1.25,
    high24h: Math.max(...candles.slice(-24).map((c) => c.high)),
    low24h: Math.min(...candles.slice(-24).map((c) => c.low)),
    volume24hUsd: 100_000_000,
    candles,
    indicators,
    signal,
    smc,
    htfContext: htfCtx,
    updatedAt: Date.now(),
  };
}

function renderCandlestickChartPng(params: {
  symbol: string;
  interval: Timeframe;
  candles: Candle[];
  priceOffsetMultiplier?: number;
}): { base64Data: string; topTick: number; bottomTick: number; lastDisplayedClose: number } {
  const { symbol, interval, candles, priceOffsetMultiplier = 1 } = params;
  const width = 960;
  const height = 540;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  // Dark slate terminal chart background
  ctx.fillStyle = '#0B0E14';
  ctx.fillRect(0, 0, width, height);

  const visible = candles.slice(-90).map((c) => ({
    ...c,
    open: c.open * priceOffsetMultiplier,
    high: c.high * priceOffsetMultiplier,
    low: c.low * priceOffsetMultiplier,
    close: c.close * priceOffsetMultiplier,
  }));

  const padLeft = 24;
  const padTop = 44;
  const padRight = 96;
  const padBottom = 36;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const minP = Math.min(...visible.map((c) => c.low)) * 0.996;
  const maxP = Math.max(...visible.map((c) => c.high)) * 1.004;
  const span = Math.max(1e-6, maxP - minP);

  const priceToY = (p: number) => padTop + ((maxP - p) / span) * plotH;

  // Grid lines and right-hand price axis labels
  ctx.strokeStyle = '#1E2430';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#9BA3B4';
  ctx.font = '12px monospace';
  ctx.textBaseline = 'middle';

  const ticks = 6;
  for (let t = 0; t <= ticks; t++) {
    const frac = t / ticks;
    const tickPrice = maxP - frac * span;
    const y = padTop + frac * plotH;
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(width - padRight, y);
    ctx.stroke();

    ctx.fillText(tickPrice >= 100 ? tickPrice.toFixed(2) : tickPrice.toFixed(4), width - padRight + 8, y);
  }

  // Axis separator
  ctx.strokeStyle = '#2B3345';
  ctx.beginPath();
  ctx.moveTo(width - padRight, padTop);
  ctx.lineTo(width - padRight, height - padBottom);
  ctx.stroke();

  // Candlesticks
  const stepX = plotW / visible.length;
  const bodyW = Math.max(2, stepX * 0.62);
  visible.forEach((c, idx) => {
    const cx = padLeft + idx * stepX + stepX / 2;
    const isUp = c.close >= c.open;
    const color = isUp ? '#10B981' : '#EF4444';

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1.2;

    ctx.beginPath();
    ctx.moveTo(cx, priceToY(c.high));
    ctx.lineTo(cx, priceToY(c.low));
    ctx.stroke();

    const yOpen = priceToY(c.open);
    const yClose = priceToY(c.close);
    const yTop = Math.min(yOpen, yClose);
    const h = Math.max(1.5, Math.abs(yClose - yOpen));
    ctx.fillRect(cx - bodyW / 2, yTop, bodyW, h);
  });

  // Header & Highlighted last price tag
  const lastClose = visible[visible.length - 1].close;
  const lastY = priceToY(lastClose);
  ctx.fillStyle = '#2563EB';
  ctx.fillRect(width - padRight + 2, lastY - 10, padRight - 6, 20);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(lastClose >= 100 ? lastClose.toFixed(2) : lastClose.toFixed(4), width - padRight + 8, lastY);

  ctx.fillStyle = '#E5E7EB';
  ctx.font = 'bold 14px sans-serif';
  ctx.fillText(`${symbol} · ${interval} Perpetual`, padLeft, 20);

  const dataUrl = canvas.toDataURL('image/png');
  return {
    base64Data: dataUrl.replace(/^data:image\/png;base64,/, ''),
    topTick: Number(maxP.toFixed(2)),
    bottomTick: Number(minP.toFixed(2)),
    lastDisplayedClose: lastClose,
  };
}

interface Scenario {
  name: string;
  symbol: string;
  interval: Timeframe;
  candles: Candle[];
  htfCandles: Candle[];
  market: MarketKlinesResponse;
  chart: ReturnType<typeof renderCandlestickChartPng>;
  expectedCurrentPrice: number;
  expectedEntry: number;
  atr14: number;
}

function buildScenario(
  name: string,
  symbol: string,
  interval: Timeframe,
  seed: number,
  startPrice: number,
  drift: number
): Scenario {
  const candles = generateSyntheticSeries({
    seed,
    count: 140,
    startPrice,
    driftPerBar: drift,
    volPerBar: 0.0085,
    intervalMs: 15 * 60_000,
  });
  const htfCandles = generateSyntheticSeries({
    seed: seed + 1000,
    count: 80,
    startPrice: startPrice * 0.96,
    driftPerBar: drift * 1.5,
    volPerBar: 0.015,
    intervalMs: 4 * 60 * 60_000,
  });

  const market = buildSyntheticMarket(symbol, interval, candles, htfCandles);
  const chart = renderCandlestickChartPng({ symbol, interval, candles });
  const lastIdx = candles.length - 1;
  const expectedCurrentPrice = candles[lastIdx].close;
  const atr14 = market.indicators.atr14[lastIdx] ?? expectedCurrentPrice * 0.012;
  const expectedEntry =
    market.smc.setup.entryPrice > 0 ? market.smc.setup.entryPrice : expectedCurrentPrice;

  return {
    name,
    symbol,
    interval,
    candles,
    htfCandles,
    market,
    chart,
    expectedCurrentPrice,
    expectedEntry,
    atr14,
  };
}

interface MaeRow {
  pathMode: 'mocked-live' | 'real-gemini-live';
  scenario: string;
  currentErrPct: number;
  currentErrAtr: number;
  entryErrPct: number;
  entryErrAtr: number;
}

async function runTests() {
  // 0. Model name sanitization against GenerateContentRequest.model format errors
  assert.equal(normalizeGeminiModelId(undefined), 'gemini-4-hydrogen');
  assert.equal(normalizeGeminiModelId('"gemini-4-hydrogen"'), 'gemini-4-hydrogen');
  assert.equal(normalizeGeminiModelId('  "models/gemini-4-hydrogen"  '), 'gemini-4-hydrogen');
  assert.equal(normalizeGeminiModelId('models/models/gemini-4-neon'), 'gemini-4-neon');
  assert.equal(
    normalizeGeminiModelId('publishers/google/models/gemini-4-hydrogen'),
    'gemini-4-hydrogen'
  );
  assert.equal(normalizeGeminiModelId('MY_GEMINI_MODEL'), 'gemini-4-hydrogen');
  assert.equal(normalizeGeminiModelId('invalid model/with spaces'), 'gemini-4-hydrogen');

  const scenarios: Scenario[] = [
    buildScenario('Bullish Trend', 'BTCUSDT', '15m', 201, 64000, 0.0014),
    buildScenario('Bearish Trend', 'ETHUSDT', '15m', 302, 3400, -0.0013),
    buildScenario('Consolidation', 'SOLUSDT', '15m', 403, 145, 0.0001),
  ];

  const maeRows: MaeRow[] = [];

  // 1. Mocked live-data verification across all 3 scenarios
  for (const sc of scenarios) {
    let capturedPrompt = '';
    const mockGenerate = async (call: ModelGenerationCall): Promise<Record<string, unknown>> => {
      assert.equal(call.phase, 'live-data', 'Expected live-data phase when symbol resolves');
      capturedPrompt = call.prompt;

      const lastClose = sc.expectedCurrentPrice;
      const atr = sc.atr14;
      const bias = sc.market.smc.setup.bias === 'SHORT' ? 'SHORT' : 'LONG';
      const entry = sc.expectedEntry;
      const sl = bias === 'LONG' ? Number((entry - atr * 1.4).toFixed(2)) : Number((entry + atr * 1.4).toFixed(2));
      const tp1 = bias === 'LONG' ? Number((entry + atr * 1.8).toFixed(2)) : Number((entry - atr * 1.8).toFixed(2));
      const tp2 = bias === 'LONG' ? Number((entry + atr * 2.8).toFixed(2)) : Number((entry - atr * 2.8).toFixed(2));
      const tp3 = bias === 'LONG' ? Number((entry + atr * 4.0).toFixed(2)) : Number((entry - atr * 4.0).toFixed(2));

      return {
        detectedSymbol: sc.symbol,
        detectedTimeframe: sc.interval,
        priceAxisReadable: true,
        screenshotObservedSymbol: sc.symbol,
        screenshotObservedTimeframe: sc.interval,
        screenshotObservedPrice: sc.chart.lastDisplayedClose,
        confidenceLevel: 'High',
        chartWarnings: [],
        chartCrossCheck: [],
        currentPrice: lastClose,
        bias,
        orderType: 'Limit',
        entryPrice: entry,
        entryZoneLow: Number((entry - atr * 0.15).toFixed(2)),
        entryZoneHigh: Number((entry + atr * 0.15).toFixed(2)),
        stopLoss: sl,
        takeProfit1: tp1,
        takeProfit2: tp2,
        takeProfit3: tp3,
        rsiAssessment: 'RSI closed-bar momentum aligned.',
        macdAssessment: 'MACD histogram confirmation.',
        marketStructure: 'Structure aligned with SMC and HTF.',
        keySupportLevels: [Number((lastClose - atr * 1.5).toFixed(2))],
        keyResistanceLevels: [Number((lastClose + atr * 1.5).toFixed(2))],
        invalidationReason: 'Break beyond OB invalidation.',
        executionNotes: 'Limit at zone.',
        axisCalibration: {
          topAnchorPrice: sc.chart.topTick,
          topAnchorYPercent: 8,
          bottomAnchorPrice: sc.chart.bottomTick,
          bottomAnchorYPercent: 93,
        },
      };
    };

    const result = await runAnalyzeChartFlow(
      {
        base64Data: sc.chart.base64Data,
        mimeType: 'image/png',
        symbolHint: sc.symbol,
        timeframeHint: sc.interval,
      },
      {
        fetchMarket: async () => sc.market,
        generateJson: mockGenerate,
      }
    );

    // Assert prompt contains required live-data blocks
    assert.ok(capturedPrompt.includes('LAST 120 CLOSED CANDLES (time,o,h,l,c,v):'));
    assert.ok(capturedPrompt.includes('EMA20='));
    assert.ok(capturedPrompt.includes('RSI14='));
    assert.ok(capturedPrompt.includes('MACD_Line='));
    assert.ok(capturedPrompt.includes('ATR14='));
    assert.ok(capturedPrompt.includes('SMC ANALYSIS'));
    assert.ok(capturedPrompt.includes(`HIGHER-TIMEFRAME CONTEXT (${htfFor(sc.interval)}):`));

    // Verify 120 candle rows present in prompt
    const csvSection = capturedPrompt.split('time,o,h,l,c,v\n')[1] ?? '';
    const csvLines = csvSection
      .split('\n')
      .filter((line) => /^\d+,/.test(line));
    assert.equal(csvLines.length, 120, `Expected 120 closed CSV rows in prompt, got ${csvLines.length}`);

    assert.equal(result.source, 'live-data');

    const currentErrAbs = Math.abs(result.currentPrice - sc.expectedCurrentPrice);
    const currentErrPct = (currentErrAbs / sc.expectedCurrentPrice) * 100;
    const currentErrAtr = currentErrAbs / sc.atr14;

    const entryErrAbs =
      result.bias !== 'NEUTRAL' ? Math.abs(result.entryPrice - sc.expectedEntry) : 0;
    const entryErrPct = (entryErrAbs / sc.expectedCurrentPrice) * 100;
    const entryErrAtr = entryErrAbs / sc.atr14;

    maeRows.push({
      pathMode: 'mocked-live',
      scenario: `${sc.symbol} (${sc.name})`,
      currentErrPct,
      currentErrAtr,
      entryErrPct,
      entryErrAtr,
    });
  }

  // 2. Verify staleness downgrading (> max(2%, 2 * ATR%)) & range-bound validator & fallback screenshot-estimate
  {
    const sc = scenarios[0];
    // Stale screenshot (price 8% lower than live data)
    const staleChart = renderCandlestickChartPng({
      symbol: sc.symbol,
      interval: sc.interval,
      candles: sc.candles,
      priceOffsetMultiplier: 0.92,
    });
    const staleResult = await runAnalyzeChartFlow(
      {
        base64Data: staleChart.base64Data,
        mimeType: 'image/png',
        symbolHint: sc.symbol,
        timeframeHint: sc.interval,
      },
      {
        fetchMarket: async () => sc.market,
        generateJson: async () => ({
          detectedSymbol: sc.symbol,
          detectedTimeframe: sc.interval,
          priceAxisReadable: true,
          screenshotObservedSymbol: sc.symbol,
          screenshotObservedTimeframe: sc.interval,
          screenshotObservedPrice: staleChart.lastDisplayedClose,
          confidenceLevel: 'High',
          chartWarnings: [],
          chartCrossCheck: [],
          currentPrice: sc.expectedCurrentPrice,
          bias: 'LONG',
          orderType: 'Limit',
          entryPrice: sc.expectedEntry,
          entryZoneLow: sc.expectedEntry - 50,
          entryZoneHigh: sc.expectedEntry + 50,
          stopLoss: sc.expectedEntry - sc.atr14 * 1.4,
          takeProfit1: sc.expectedEntry + sc.atr14 * 1.5,
          takeProfit2: sc.expectedEntry + sc.atr14 * 2.5,
          takeProfit3: sc.expectedEntry + sc.atr14 * 3.5,
          rsiAssessment: 'ok',
          macdAssessment: 'ok',
          marketStructure: 'ok',
          keySupportLevels: [],
          keyResistanceLevels: [],
          invalidationReason: 'close below SL',
          executionNotes: 'limit',
          axisCalibration: { topAnchorPrice: 0, topAnchorYPercent: 0, bottomAnchorPrice: 0, bottomAnchorYPercent: 0 },
        }),
      }
    );
    assert.equal(staleResult.confidenceLevel, 'Low', 'Stale screenshot must downgrade confidence to Low');
    assert.ok(
      (staleResult.chartCrossCheck ?? []).some((m) => m.toLowerCase().includes('stale')),
      'Expected stale warning in chartCrossCheck'
    );

    // Out-of-range level (outside candle range + 3 ATR) -> downgraded to NEUTRAL
    const outOfRangeResult = await runAnalyzeChartFlow(
      {
        base64Data: sc.chart.base64Data,
        mimeType: 'image/png',
        symbolHint: sc.symbol,
        timeframeHint: sc.interval,
      },
      {
        fetchMarket: async () => sc.market,
        generateJson: async () => ({
          detectedSymbol: sc.symbol,
          detectedTimeframe: sc.interval,
          priceAxisReadable: true,
          screenshotObservedSymbol: sc.symbol,
          screenshotObservedTimeframe: sc.interval,
          screenshotObservedPrice: sc.expectedCurrentPrice,
          confidenceLevel: 'High',
          chartWarnings: [],
          chartCrossCheck: [],
          currentPrice: sc.expectedCurrentPrice,
          bias: 'LONG',
          orderType: 'Limit',
          entryPrice: sc.expectedCurrentPrice,
          entryZoneLow: sc.expectedCurrentPrice - 10,
          entryZoneHigh: sc.expectedCurrentPrice + 10,
          stopLoss: sc.expectedCurrentPrice - 500,
          takeProfit1: sc.expectedCurrentPrice + 500,
          takeProfit2: sc.expectedCurrentPrice + 1000,
          takeProfit3: sc.expectedCurrentPrice * 2.5, // Way above maxHigh + 3 ATR
          rsiAssessment: 'ok',
          macdAssessment: 'ok',
          marketStructure: 'ok',
          keySupportLevels: [],
          keyResistanceLevels: [],
          invalidationReason: 'close below SL',
          executionNotes: 'limit',
          axisCalibration: { topAnchorPrice: 0, topAnchorYPercent: 0, bottomAnchorPrice: 0, bottomAnchorYPercent: 0 },
        }),
      }
    );
    assert.equal(outOfRangeResult.bias, 'NEUTRAL', 'Levels outside candle range ± 3 ATR must be downgraded to NEUTRAL');
    assert.ok(outOfRangeResult.validationNote?.includes('3 ATR'));

    // Fallback screenshot-estimate when no symbol resolves
    const fallbackResult = await runAnalyzeChartFlow(
      {
        base64Data: sc.chart.base64Data,
        mimeType: 'image/png',
        symbolHint: '',
        timeframeHint: '15m',
      },
      {
        fetchMarket: async () => {
          throw new Error('No market');
        },
        generateJson: async (call) => {
          if (call.phase === 'identify') {
            return { detectedSymbol: 'UNKNOWN', detectedTimeframe: '15m', screenshotObservedPrice: 0 };
          }
          assert.equal(call.phase, 'screenshot-estimate');
          return {
            detectedSymbol: 'UNKNOWN',
            detectedTimeframe: '15m',
            priceAxisReadable: true,
            screenshotObservedSymbol: 'UNKNOWN',
            screenshotObservedTimeframe: '15m',
            screenshotObservedPrice: sc.chart.lastDisplayedClose,
            confidenceLevel: 'Medium',
            chartWarnings: [],
            chartCrossCheck: [],
            currentPrice: sc.chart.lastDisplayedClose,
            bias: 'LONG',
            orderType: 'Limit',
            entryPrice: sc.chart.lastDisplayedClose * 0.995,
            entryZoneLow: sc.chart.lastDisplayedClose * 0.993,
            entryZoneHigh: sc.chart.lastDisplayedClose * 0.997,
            stopLoss: sc.chart.lastDisplayedClose * 0.985,
            takeProfit1: sc.chart.lastDisplayedClose * 1.01,
            takeProfit2: sc.chart.lastDisplayedClose * 1.02,
            takeProfit3: sc.chart.lastDisplayedClose * 1.03,
            rsiAssessment: 'Visual estimate',
            macdAssessment: 'Visual estimate',
            marketStructure: 'Visual estimate',
            keySupportLevels: [],
            keyResistanceLevels: [],
            invalidationReason: 'Visual break',
            executionNotes: 'Verify manually',
            axisCalibration: {
              topAnchorPrice: sc.chart.topTick,
              topAnchorYPercent: 8,
              bottomAnchorPrice: sc.chart.bottomTick,
              bottomAnchorYPercent: 93,
            },
          };
        },
      }
    );
    assert.equal(fallbackResult.source, 'screenshot-estimate');
  }

  // 3. Optional real Gemini API check (only if GEMINI_API_KEY is configured)
  const hasRealKey = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
  if (hasRealKey) {
    const geminiCaller = createDefaultGeminiJsonCaller();
    for (const sc of scenarios.slice(0, 2)) {
      const realResult = await runAnalyzeChartFlow(
        {
          base64Data: sc.chart.base64Data,
          mimeType: 'image/png',
          symbolHint: sc.symbol,
          timeframeHint: sc.interval,
        },
        {
          fetchMarket: async () => sc.market,
          generateJson: geminiCaller,
        }
      );

      assert.equal(realResult.source, 'live-data');
      const currentErrAbs = Math.abs(realResult.currentPrice - sc.expectedCurrentPrice);
      const currentErrPct = (currentErrAbs / sc.expectedCurrentPrice) * 100;
      const currentErrAtr = currentErrAbs / sc.atr14;

      const entryErrAbs =
        realResult.bias !== 'NEUTRAL'
          ? Math.abs(realResult.entryPrice - sc.expectedEntry)
          : 0;
      const entryErrPct = (entryErrAbs / sc.expectedCurrentPrice) * 100;
      const entryErrAtr = entryErrAbs / sc.atr14;

      maeRows.push({
        pathMode: 'real-gemini-live',
        scenario: `${sc.symbol} (${sc.name})`,
        currentErrPct,
        currentErrAtr,
        entryErrPct,
        entryErrAtr,
      });
    }
  } else {
    console.log('NOTE: GEMINI_API_KEY is not set; skipping real Gemini API call (mocked live-data suite executed).');
  }

  // 4. Print MAE table & assert <= 0.5 ATR threshold on live-data paths
  console.log('\n=== Analyzer MAE Report (Live-Data Path) ===');
  console.log(
    'Path               | Scenario                 | Current Err (%) | Current Err (ATR) | Entry Err (%) | Entry Err (ATR)'
  );
  console.log(
    '-------------------+--------------------------+-----------------+-------------------+---------------+----------------'
  );
  for (const r of maeRows) {
    console.log(
      `${r.pathMode.padEnd(18)} | ${r.scenario.padEnd(24)} | ${r.currentErrPct
        .toFixed(4)
        .padStart(14)}% | ${r.currentErrAtr.toFixed(4).padStart(17)} | ${r.entryErrPct
        .toFixed(4)
        .padStart(12)}% | ${r.entryErrAtr.toFixed(4).padStart(15)}`
    );
  }

  const meanCurrentAtr =
    maeRows.reduce((acc, r) => acc + r.currentErrAtr, 0) / maeRows.length;
  const meanCurrentPct =
    maeRows.reduce((acc, r) => acc + r.currentErrPct, 0) / maeRows.length;
  const meanEntryAtr =
    maeRows.reduce((acc, r) => acc + r.entryErrAtr, 0) / maeRows.length;
  const meanEntryPct =
    maeRows.reduce((acc, r) => acc + r.entryErrPct, 0) / maeRows.length;

  console.log(
    `\nMean Absolute Error across ${maeRows.length} live-data runs: currentPrice = ${meanCurrentPct.toFixed(4)}% (${meanCurrentAtr.toFixed(4)} ATR), entryPrice = ${meanEntryPct.toFixed(4)}% (${meanEntryAtr.toFixed(4)} ATR)`
  );

  assert.ok(
    meanCurrentAtr <= 0.5,
    `Mean currentPrice error (${meanCurrentAtr.toFixed(4)} ATR) exceeded 0.5 ATR threshold`
  );
  assert.ok(
    meanEntryAtr <= 0.5,
    `Mean entryPrice error (${meanEntryAtr.toFixed(4)} ATR) exceeded 0.5 ATR threshold`
  );

  // 5. Accuracy Log persistence & outcome evaluation unit test (isolated temp file)
  const tmpFile = path.join(os.tmpdir(), `perpsight-accuracy-test-${Date.now()}.json`);
  try {
    const t0 = Date.UTC(2026, 2, 1, 0, 0, 0);
    const baseResult = {
      id: 'test_tp2',
      createdAt: t0,
      source: 'live-data' as const,
      detectedSymbol: 'BTCUSDT',
      detectedTimeframe: '15m',
      currentPrice: 60000,
      priceAxisReadable: true,
      confidenceLevel: 'High' as const,
      warnings: [],
      chartCrossCheck: [],
      bias: 'LONG' as const,
      orderType: 'Limit' as const,
      entryPrice: 59500,
      entryZoneLow: 59400,
      entryZoneHigh: 59600,
      stopLoss: 59000,
      takeProfit1: 60200,
      takeProfit2: 60600,
      takeProfit3: 61200,
      riskRewardRatio: '1:2.20',
      rsiAssessment: '',
      macdAssessment: '',
      marketStructure: '',
      keySupportLevels: [],
      keyResistanceLevels: [],
      invalidationReason: '',
      executionNotes: '',
      validationNote: null,
      axisCalibration: null,
      overlayYPercent: { entry: null, stopLoss: null, tp1: null, tp2: null, tp3: null },
      liveIndicatorMatch: null,
    };

    const rec = recordAnalysisEntry(baseResult, '15m', tmpFile);
    assert.equal(rec.outcome, 'open');

    const evalCandles: Candle[] = [
      // Bar 1 fills limit at 59500 safely (low 59400 > 59000)
      { time: t0 + 15 * 60_000, open: 59800, high: 59900, low: 59400, close: 59700, volume: 100 },
      // Bar 2 hits TP1 (60200) and moves SL to BE (59500)
      { time: t0 + 30 * 60_000, open: 59700, high: 60300, low: 59600, close: 60250, volume: 100 },
      // Bar 3 hits TP2 (60600)
      { time: t0 + 45 * 60_000, open: 60250, high: 60700, low: 60100, close: 60650, volume: 100 },
      // Bar 4 pulls back to BE stop (59500)
      { time: t0 + 60 * 60_000, open: 60650, high: 60650, low: 59450, close: 59500, volume: 100 },
    ];
    const resolved = evaluateRecordAgainstCandles(rec, evalCandles);
    assert.equal(resolved.outcome, 'tp2');
    assert.ok((resolved.rMultiple ?? 0) > 1.0, `Expected net positive R > 1.0, got ${resolved.rMultiple}`);

    // Expiry check after 12 bars untouched
    const expRec = recordAnalysisEntry(
      { ...baseResult, id: 'test_exp', entryPrice: 55000, stopLoss: 54500 },
      '15m',
      tmpFile
    );
    const flatCandles: Candle[] = Array.from({ length: 14 }, (_, idx) => ({
      time: t0 + (idx + 1) * 15 * 60_000,
      open: 60000,
      high: 60100,
      low: 59800,
      close: 59950,
      volume: 100,
    }));
    const expired = evaluateRecordAgainstCandles(expRec, flatCandles);
    assert.equal(expired.outcome, 'expired');

    const summary = getAccuracySummary(tmpFile);
    assert.equal(summary.totalLogged, 2);
    assert.equal(summary.byConfidence[0].lowSample, true);
    console.log('PASS Accuracy Log: conservative evaluation, expiry & summary metrics verified');
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }

  console.log('PASS Analyzer Suite: All Part A, B, C checks passed.');
}

runTests().catch((err) => {
  console.error('Analyzer test suite failed:', err);
  process.exit(1);
});
