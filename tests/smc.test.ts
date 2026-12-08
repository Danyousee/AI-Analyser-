import assert from 'node:assert/strict';
import { computeAllIndicators } from '../src/lib/indicators.ts';
import { analyzeSmc, htfContext, htfFor } from '../src/lib/smc.ts';
import {
  DEFAULT_SMC_CONFIG,
  runMultiSymbolValidation,
  simulateStrategy,
} from '../src/lib/backtest.ts';
import type { Candle } from '../src/types/trading.ts';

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

function normalSample(rng: () => number): number {
  const u1 = Math.max(1e-9, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function generateRandomWalkCandles(seed: number, count: number, startPrice = 50000): Candle[] {
  const rng = makeRng(seed);
  const candles: Candle[] = [];
  let price = startPrice;
  const barMs = 15 * 60_000;
  const baseTime = Date.UTC(2026, 0, 1, 0, 0, 0);

  for (let i = 0; i < count; i++) {
    const ret = normalSample(rng) * 0.0065;
    const open = price;
    const close = Math.max(1, open * Math.exp(ret));
    const spread = Math.max(Math.abs(close - open), open * (0.002 + rng() * 0.006));
    const high = Math.max(open, close) + spread * rng() * 0.8;
    const low = Math.max(0.5, Math.min(open, close) - spread * rng() * 0.8);
    candles.push({
      time: baseTime + i * barMs,
      open,
      high,
      low,
      close,
      volume: 500 + rng() * 2000,
    });
    price = close;
  }

  return candles;
}

// --- Test 1: Zero lookahead (appending future candles never changes earlier closed trades) ---
{
  const fullCandles = generateRandomWalkCandles(101, 450, 42000);
  const prefixLen = 280;
  const prefixCandles = fullCandles.slice(0, prefixLen);
  const cutoffTime = prefixCandles[prefixLen - 1].time;

  const prefixInd = computeAllIndicators(prefixCandles);
  const fullInd = computeAllIndicators(fullCandles);

  const prefixRun = simulateStrategy({
    symbol: 'TESTUSDT',
    candles: prefixCandles,
    indicators: prefixInd,
    startIndex: 60,
    endIndex: prefixCandles.length - 1,
    mode: 'smc',
    config: { minConfluence: 3, atrStopMult: 1.4, rrTarget: 2.2 },
  });

  const fullRun = simulateStrategy({
    symbol: 'TESTUSDT',
    candles: fullCandles,
    indicators: fullInd,
    startIndex: 60,
    endIndex: fullCandles.length - 1,
    mode: 'smc',
    config: { minConfluence: 3, atrStopMult: 1.4, rrTarget: 2.2 },
  });

  const prefixClosed = prefixRun.trades.filter((t) => t.exitTime < cutoffTime);
  const fullClosedBeforeCutoff = fullRun.trades.filter((t) => t.exitTime < cutoffTime);

  assert.deepEqual(
    prefixClosed,
    fullClosedBeforeCutoff,
    'Appending future candles must never alter earlier closed trades'
  );
  console.log(`PASS Test 1: No lookahead verified (${prefixClosed.length} closed trades identical)`);
}

// --- Test 2: 32 synthetic random-walk series must NOT show a validated positive OOS edge ---
{
  const datasets = [];
  for (let s = 0; s < 32; s++) {
    datasets.push({
      symbol: `SYN${String(s + 1).padStart(2, '0')}USDT`,
      source: 'SyntheticRW',
      candles: generateRandomWalkCandles(1000 + s * 37, 900, 100 + s * 50),
    });
  }

  const validation = runMultiSymbolValidation({
    datasets,
    interval: '15m',
    inSampleRatio: 0.7,
    runSweep: false,
    config: { minConfluence: 3, atrStopMult: 1.4, rrTarget: 2.2 },
  });

  assert.ok(
    validation.pooledOutOfSampleSmc.trades >= 30,
    `Expected >= 30 OOS trades across 32 random walks, got ${validation.pooledOutOfSampleSmc.trades}`
  );
  assert.ok(
    validation.bootstrap.ciLowR <= 0,
    `Expected random-walk OOS 95% bootstrap CI lower bound <= 0, got ${validation.bootstrap.ciLowR}R (mean ${validation.pooledOutOfSampleSmc.expectancyR}R)`
  );
  assert.notEqual(
    validation.verdict.status,
    'Validated Edge',
    'Random-walk series must not produce Validated Edge'
  );
  console.log(
    `PASS Test 2: 32 random-walk series OOS (${validation.pooledOutOfSampleSmc.trades} trades, mean ${validation.pooledOutOfSampleSmc.expectancyR}R, 95% CI [${validation.bootstrap.ciLowR}R, ${validation.bootstrap.ciHighR}R], verdict: ${validation.verdict.status})`
  );
}

// --- Test 3: Level ordering for LONG & SHORT + equal-level pivots/clustering/zone statuses ---
{
  let longChecked = 0;
  let shortChecked = 0;

  for (let seed = 500; seed < 510; seed++) {
    const candles = generateRandomWalkCandles(seed, 220, 30000);
    const ind = computeAllIndicators(candles);

    for (let end = 80; end <= candles.length; end += 5) {
      const subCandles = candles.slice(0, end);
      const subInd = {
        ema20: ind.ema20.slice(0, end),
        ema50: ind.ema50.slice(0, end),
        rsi14: ind.rsi14.slice(0, end),
        macdLine: ind.macdLine.slice(0, end),
        macdSignal: ind.macdSignal.slice(0, end),
        macdHistogram: ind.macdHistogram.slice(0, end),
        atr14: ind.atr14.slice(0, end),
      };
      const smc = analyzeSmc(subCandles, subInd, {
        ...DEFAULT_SMC_CONFIG,
        minConfluence: 3,
      });

      for (const ob of smc.orderBlocks) {
        assert.ok(
          ob.status === 'fresh' || ob.status === 'in-zone' || ob.status === 'tested',
          `Unexpected OB status returned: ${ob.status}`
        );
      }

      if (smc.setup.bias === 'LONG') {
        longChecked++;
        assert.ok(smc.setup.zoneTime !== null, 'LONG setup must set zoneTime');
        assert.ok(
          smc.setup.stopLoss > 0 &&
            smc.setup.stopLoss < smc.setup.entryPrice &&
            smc.setup.entryPrice < smc.setup.takeProfit1 &&
            smc.setup.takeProfit1 <= smc.setup.takeProfit2 &&
            smc.setup.takeProfit2 <= smc.setup.takeProfit3,
          `Invalid LONG level order: SL=${smc.setup.stopLoss}, E=${smc.setup.entryPrice}, TP1=${smc.setup.takeProfit1}, TP2=${smc.setup.takeProfit2}, TP3=${smc.setup.takeProfit3}`
        );
      } else if (smc.setup.bias === 'SHORT') {
        shortChecked++;
        assert.ok(smc.setup.zoneTime !== null, 'SHORT setup must set zoneTime');
        assert.ok(
          smc.setup.stopLoss > smc.setup.entryPrice &&
            smc.setup.entryPrice > smc.setup.takeProfit1 &&
            smc.setup.takeProfit1 >= smc.setup.takeProfit2 &&
            smc.setup.takeProfit2 >= smc.setup.takeProfit3 &&
            smc.setup.takeProfit3 > 0,
          `Invalid SHORT level order: SL=${smc.setup.stopLoss}, E=${smc.setup.entryPrice}, TP1=${smc.setup.takeProfit1}, TP2=${smc.setup.takeProfit2}, TP3=${smc.setup.takeProfit3}`
        );
      }
    }
  }

  // Verify equal-high triple-top swing pivot + greedy clustering real touch count (3)
  const eqCandles: Candle[] = [];
  const t0 = Date.UTC(2026, 1, 1);
  for (let i = 0; i < 60; i++) {
    let high = 100;
    let low = 96;
    let close = 98;
    // Create 3 exact flat double/triple peaks at 105 with indices 10..11, 22..23, 34..35
    if (i === 10 || i === 11 || i === 22 || i === 23 || i === 34 || i === 35) {
      high = 105;
      close = 103;
    } else if (i === 9 || i === 12 || i === 21 || i === 24 || i === 33 || i === 36) {
      high = 102;
    }
    eqCandles.push({
      time: t0 + i * 900_000,
      open: 98,
      high,
      low,
      close,
      volume: 1000,
    });
  }
  const eqSmc = analyzeSmc(eqCandles, computeAllIndicators(eqCandles), { useClosedOnly: false });
  const eqh105 = eqSmc.liquidityPools.find((p) => p.type === 'EQH' && Math.abs(p.price - 105) < 0.01);
  assert.ok(eqh105, 'Equal highs must produce a swing pivot and EQH cluster');
  assert.equal(eqh105.touches, 3, `Expected 3 real touches for triple equal top, got ${eqh105.touches}`);

  assert.ok(longChecked > 0 && shortChecked > 0, `Expected both LONG (${longChecked}) and SHORT (${shortChecked}) setups`);
  console.log(
    `PASS Test 3: Level ordering (${longChecked} LONG, ${shortChecked} SHORT) & equal-high 3-touch clustering verified`
  );
}

// --- Test 4: HTF mapping, htfContext, zero lookahead under HTF filters, and 3-variant validation ---
{
  assert.equal(htfFor('5m'), '1h');
  assert.equal(htfFor('15m'), '4h');
  assert.equal(htfFor('1h'), '1d');
  assert.equal(htfFor('4h'), '1d');
  assert.equal(htfFor('1d'), '1d');

  // Build 15m LTF candles and aggregate 4h HTF candles (16 x 15m per 4h bar)
  const fullLtf = generateRandomWalkCandles(777, 1600, 60000);
  const aggregateTo4h = (ltf: Candle[]): Candle[] => {
    const out: Candle[] = [];
    for (let i = 0; i + 15 < ltf.length; i += 16) {
      const slice = ltf.slice(i, i + 16);
      out.push({
        time: slice[0].time,
        open: slice[0].open,
        high: Math.max(...slice.map((c) => c.high)),
        low: Math.min(...slice.map((c) => c.low)),
        close: slice[slice.length - 1].close,
        volume: slice.reduce((acc, c) => acc + c.volume, 0),
      });
    }
    return out;
  };

  const fullHtf = aggregateTo4h(fullLtf);
  const prefixLtfLen = 1040; // multiple of 16 -> exact boundary at 65 HTF bars
  const prefixLtf = fullLtf.slice(0, prefixLtfLen);
  const cutoffTime = prefixLtf[prefixLtf.length - 1].time;
  const htfMs = 4 * 60 * 60_000;
  const ltfMs = 15 * 60_000;
  const prefixHtf = fullHtf.filter((c) => c.time + htfMs <= cutoffTime + ltfMs);

  const prefixLtfInd = computeAllIndicators(prefixLtf);
  const fullLtfInd = computeAllIndicators(fullLtf);
  const prefixHtfInd = computeAllIndicators(prefixHtf);
  const fullHtfInd = computeAllIndicators(fullHtf);

  for (const mode of ['trend', 'trend+location'] as const) {
    const pRun = simulateStrategy({
      symbol: 'HTFTESTUSDT',
      candles: prefixLtf,
      indicators: prefixLtfInd,
      startIndex: 60,
      endIndex: prefixLtf.length - 1,
      mode: 'smc',
      interval: '15m',
      htfCandles: prefixHtf,
      htfIndicators: prefixHtfInd,
      htfInterval: '4h',
      config: { minConfluence: 3, atrStopMult: 1.4, rrTarget: 2.2, htfFilter: mode },
    });

    const fRun = simulateStrategy({
      symbol: 'HTFTESTUSDT',
      candles: fullLtf,
      indicators: fullLtfInd,
      startIndex: 60,
      endIndex: fullLtf.length - 1,
      mode: 'smc',
      interval: '15m',
      htfCandles: fullHtf,
      htfIndicators: fullHtfInd,
      htfInterval: '4h',
      config: { minConfluence: 3, atrStopMult: 1.4, rrTarget: 2.2, htfFilter: mode },
    });

    const pClosed = pRun.trades.filter((t) => t.exitTime < cutoffTime);
    const fClosedBeforeCutoff = fRun.trades.filter((t) => t.exitTime < cutoffTime);
    assert.deepEqual(
      pClosed,
      fClosedBeforeCutoff,
      `Appending future LTF/HTF candles must not alter earlier closed trades (htfFilter=${mode})`
    );
  }

  const ctx = htfContext(fullHtf, undefined, { useClosedOnly: true, timeframe: '4h' });
  assert.equal(ctx.timeframe, '4h');
  assert.ok(ctx.trend === 'bullish' || ctx.trend === 'bearish' || ctx.trend === 'range');

  // Verify 3-variant comparison & multiple-testing warning on multi-symbol validation
  const htfDatasets = Array.from({ length: 4 }, (_, idx) => {
    const ltf = generateRandomWalkCandles(8100 + idx * 19, 1280, 2000 + idx * 500);
    return {
      symbol: `HTF${idx + 1}USDT`,
      source: 'SyntheticRW',
      candles: ltf,
      htfCandles: aggregateTo4h(ltf),
    };
  });

  const mv = runMultiSymbolValidation({
    datasets: htfDatasets,
    interval: '15m',
    inSampleRatio: 0.7,
    runSweep: false,
    config: { minConfluence: 3, atrStopMult: 1.4, rrTarget: 2.2 },
  });

  assert.equal(mv.htfVariants.length, 3, 'Expected 3 HTF filter variants (off, trend, trend+location)');
  assert.deepEqual(
    mv.htfVariants.map((v) => v.mode),
    ['off', 'trend', 'trend+location']
  );
  assert.ok(
    (mv.htfSelectionWarning ?? '').toLowerCase().includes('multiple'),
    'Expected multiple-testing caution message in htfSelectionWarning'
  );
  console.log('PASS Test 4: HTF zero-lookahead (trend & trend+location) and 3-variant OOS comparison verified');
}
