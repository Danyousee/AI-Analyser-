import { computeAllIndicators } from './indicators.ts';
import type {
  Candle,
  HtfContext,
  HtfFilterMode,
  IndicatorSeries,
  SmcAnalysis,
  SmcFairValueGap,
  SmcLiquidityPool,
  SmcOrderBlock,
  SmcPremiumDiscount,
  SmcStructureEvent,
  SmcSweep,
  SmcSwingPoint,
  SmcZoneStatus,
  Timeframe,
  TradeBias,
} from '../types/trading.ts';

function roundSmcPrice(price: number, reference: number): number {
  if (!Number.isFinite(price)) return 0;
  if (reference >= 100) return Number(price.toFixed(2));
  if (reference >= 1) return Number(price.toFixed(4));
  if (reference >= 0.01) return Number(price.toFixed(5));
  return Number(price.toFixed(7));
}

export function htfFor(interval: Timeframe): Timeframe {
  switch (interval) {
    case '5m':
      return '1h';
    case '15m':
      return '4h';
    case '1h':
      return '1d';
    case '4h':
      return '1d';
    case '1d':
      return '1d';
  }
}

export interface SmcEngineOptions {
  useClosedOnly?: boolean;
  minConfluence?: number;
  atrStopMult?: number;
  rrTarget?: number;
  htfFilter?: HtfFilterMode;
  htfContext?: HtfContext | null;
  ltfInterval?: Timeframe;
}

function clusterEqualLevels(
  swingsList: SmcSwingPoint[],
  tol: number,
  type: 'EQH' | 'EQL',
  bars: Candle[]
): SmcLiquidityPool[] {
  const pools: SmcLiquidityPool[] = [];
  const used = new Array<boolean>(swingsList.length).fill(false);

  for (let i = 0; i < swingsList.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const members: SmcSwingPoint[] = [swingsList[i]];
    let clusterMean = swingsList[i].price;

    for (let j = i + 1; j < swingsList.length; j++) {
      if (used[j]) continue;
      if (Math.abs(swingsList[j].price - clusterMean) <= tol) {
        used[j] = true;
        members.push(swingsList[j]);
        const sum = members.reduce((acc, m) => acc + m.price, 0);
        clusterMean = sum / members.length;
      }
    }

    if (members.length >= 2) {
      const lastMemberIdx = members[members.length - 1].index;
      const swept = bars
        .slice(lastMemberIdx + 1)
        .some((b) =>
          type === 'EQH'
            ? b.high > clusterMean && b.close < clusterMean
            : b.low < clusterMean && b.close > clusterMean
        );

      pools.push({
        id: `${type.toLowerCase()}_${members[0].index}_${lastMemberIdx}`,
        type,
        price: clusterMean,
        touches: members.length,
        swept,
      });
    }
  }

  return pools;
}

export function analyzeSmc(
  candles: Candle[],
  indicators: IndicatorSeries,
  options: SmcEngineOptions = {}
): SmcAnalysis {
  const {
    useClosedOnly = true,
    minConfluence = 4,
    atrStopMult = 1.4,
    rrTarget = 2.2,
    htfFilter = 'off',
    htfContext: htf = null,
    ltfInterval,
  } = options;

  const endCount =
    useClosedOnly && candles.length > 30 ? candles.length - 1 : candles.length;
  const bars = candles.slice(0, endCount);
  const lastIdx = bars.length - 1;

  if (bars.length < 20) {
    return {
      structureBias: 'Ranging',
      lastStructureEvent: null,
      swings: [],
      structureEvents: [],
      orderBlocks: [],
      fvgs: [],
      liquidityPools: [],
      sweeps: [],
      premiumDiscount: null,
      setup: {
        bias: 'NEUTRAL',
        confluenceScore: 0,
        maxScore: 10,
        zoneTime: null,
        entryPrice: 0,
        stopLoss: 0,
        takeProfit1: 0,
        takeProfit2: 0,
        takeProfit3: 0,
        riskRewardRatio: '—',
        activeFactors: [],
        summary: 'Insufficient closed candles for SMC structure detection.',
      },
    };
  }

  const lastBar = bars[lastIdx];
  const price = lastBar.close;
  const atr = indicators.atr14[lastIdx] ?? price * 0.012;

  // 1. Swing Highs & Lows: strict comparison on the left, non-strict on the right
  // so equal highs/lows still produce a valid swing pivot.
  const swings: SmcSwingPoint[] = [];
  const L = 3;
  const R = 3;
  for (let i = L; i < bars.length - R; i++) {
    const h = bars[i].high;
    const l = bars[i].low;
    let isHigh = true;
    let isLow = true;

    for (let j = i - L; j < i; j++) {
      if (bars[j].high >= h) isHigh = false;
      if (bars[j].low <= l) isLow = false;
      if (!isHigh && !isLow) break;
    }

    if (isHigh || isLow) {
      for (let j = i + 1; j <= i + R; j++) {
        if (bars[j].high > h) isHigh = false;
        if (bars[j].low < l) isLow = false;
        if (!isHigh && !isLow) break;
      }
    }

    if (isHigh) {
      swings.push({ index: i, time: bars[i].time, price: h, type: 'high' });
    }
    if (isLow) {
      swings.push({ index: i, time: bars[i].time, price: l, type: 'low' });
    }
  }

  // 2. BOS & CHoCH Market Structure Detection
  const structureEvents: SmcStructureEvent[] = [];
  let structureBias: 'Bullish' | 'Bearish' | 'Ranging' = 'Ranging';

  let activeSwingHigh: SmcSwingPoint | null = null;
  let activeSwingLow: SmcSwingPoint | null = null;
  let swingCursor = 0;

  for (let i = 0; i < bars.length; i++) {
    while (swingCursor < swings.length && swings[swingCursor].index + R <= i) {
      const sw = swings[swingCursor];
      if (sw.type === 'high') activeSwingHigh = sw;
      else activeSwingLow = sw;
      swingCursor++;
    }

    const close = bars[i].close;
    if (activeSwingHigh && close > activeSwingHigh.price) {
      const type: 'BOS' | 'CHoCH' = structureBias === 'Bearish' ? 'CHoCH' : 'BOS';
      structureBias = 'Bullish';
      structureEvents.push({
        index: i,
        time: bars[i].time,
        price: activeSwingHigh.price,
        type,
        direction: 'bullish',
      });
      activeSwingHigh = null;
    } else if (activeSwingLow && close < activeSwingLow.price) {
      const type: 'BOS' | 'CHoCH' = structureBias === 'Bullish' ? 'CHoCH' : 'BOS';
      structureBias = 'Bearish';
      structureEvents.push({
        index: i,
        time: bars[i].time,
        price: activeSwingLow.price,
        type,
        direction: 'bearish',
      });
      activeSwingLow = null;
    }
  }

  // 3. Fair Value Gaps (FVGs) with status: fresh, in-zone, tested, invalidated
  const rawFvgs: SmcFairValueGap[] = [];
  for (let i = 2; i < bars.length; i++) {
    const c0 = bars[i - 2];
    const c2 = bars[i];
    const minGap = atr * 0.15;

    if (c2.low > c0.high + minGap) {
      const top = c2.low;
      const bottom = c0.high;
      let status: SmcZoneStatus = 'fresh';
      let everTested = false;
      let inZoneNow = false;

      for (let k = i + 1; k < bars.length; k++) {
        if (bars[k].low <= bottom) {
          status = 'invalidated';
          break;
        }
        const overlaps = bars[k].low <= top && bars[k].high >= bottom;
        if (k === lastIdx && overlaps) {
          inZoneNow = true;
        } else if (overlaps) {
          everTested = true;
        }
      }

      if (status !== 'invalidated') {
        status = inZoneNow ? 'in-zone' : everTested ? 'tested' : 'fresh';
      }

      rawFvgs.push({
        id: `fvg_bull_${i}`,
        index: i - 1,
        time: bars[i - 1].time,
        direction: 'bullish',
        top,
        bottom,
        status,
        filled: status === 'invalidated',
      });
    } else if (c2.high < c0.low - minGap) {
      const top = c0.low;
      const bottom = c2.high;
      let status: SmcZoneStatus = 'fresh';
      let everTested = false;
      let inZoneNow = false;

      for (let k = i + 1; k < bars.length; k++) {
        if (bars[k].high >= top) {
          status = 'invalidated';
          break;
        }
        const overlaps = bars[k].high >= bottom && bars[k].low <= top;
        if (k === lastIdx && overlaps) {
          inZoneNow = true;
        } else if (overlaps) {
          everTested = true;
        }
      }

      if (status !== 'invalidated') {
        status = inZoneNow ? 'in-zone' : everTested ? 'tested' : 'fresh';
      }

      rawFvgs.push({
        id: `fvg_bear_${i}`,
        index: i - 1,
        time: bars[i - 1].time,
        direction: 'bearish',
        top,
        bottom,
        status,
        filled: status === 'invalidated',
      });
    }
  }
  const fvgs = rawFvgs.filter((f) => f.status !== 'invalidated').slice(-8);

  // 4. Order Blocks with status: fresh, in-zone, tested, invalidated
  const rawObs: SmcOrderBlock[] = [];
  for (let i = 1; i < bars.length - 2; i++) {
    const obCandle = bars[i];
    const impulse1 = bars[i + 1];
    const impulse2 = bars[i + 2];

    const bullMove = impulse1.close > impulse1.open && impulse2.close - obCandle.low > atr * 1.3;
    const bearMove = impulse1.close < impulse1.open && obCandle.high - impulse2.close > atr * 1.3;

    if (obCandle.close < obCandle.open && bullMove) {
      let status: SmcZoneStatus = 'fresh';
      let everTested = false;
      let inZoneNow = false;

      for (let k = i + 3; k < bars.length; k++) {
        if (bars[k].close < obCandle.low) {
          status = 'invalidated';
          break;
        }
        const overlaps = bars[k].low <= obCandle.high && bars[k].high >= obCandle.low;
        if (k === lastIdx && overlaps) {
          inZoneNow = true;
        } else if (overlaps) {
          everTested = true;
        }
      }

      if (status !== 'invalidated') {
        status = inZoneNow ? 'in-zone' : everTested ? 'tested' : 'fresh';
      }

      rawObs.push({
        id: `ob_bull_${i}`,
        index: i,
        time: obCandle.time,
        direction: 'bullish',
        high: obCandle.high,
        low: obCandle.low,
        status,
        mitigated: status === 'invalidated',
      });
    } else if (obCandle.close > obCandle.open && bearMove) {
      let status: SmcZoneStatus = 'fresh';
      let everTested = false;
      let inZoneNow = false;

      for (let k = i + 3; k < bars.length; k++) {
        if (bars[k].close > obCandle.high) {
          status = 'invalidated';
          break;
        }
        const overlaps = bars[k].high >= obCandle.low && bars[k].low <= obCandle.high;
        if (k === lastIdx && overlaps) {
          inZoneNow = true;
        } else if (overlaps) {
          everTested = true;
        }
      }

      if (status !== 'invalidated') {
        status = inZoneNow ? 'in-zone' : everTested ? 'tested' : 'fresh';
      }

      rawObs.push({
        id: `ob_bear_${i}`,
        index: i,
        time: obCandle.time,
        direction: 'bearish',
        high: obCandle.high,
        low: obCandle.low,
        status,
        mitigated: status === 'invalidated',
      });
    }
  }
  const orderBlocks = rawObs.filter((ob) => ob.status !== 'invalidated').slice(-8);

  // 5. Equal-Level Liquidity Pools (greedy clustering within 0.25 ATR, real touch count)
  const tol = atr > 0 ? atr * 0.25 : price * 0.001;
  const highSwingsAll = swings.filter((s) => s.type === 'high');
  const lowSwingsAll = swings.filter((s) => s.type === 'low');
  const highSwings = highSwingsAll.slice(-18);
  const lowSwings = lowSwingsAll.slice(-18);

  const liquidityPools: SmcLiquidityPool[] = [
    ...clusterEqualLevels(highSwings, tol, 'EQH', bars),
    ...clusterEqualLevels(lowSwings, tol, 'EQL', bars),
  ];

  // Recent Liquidity Sweeps (wick beyond swing level with rejection close)
  const sweeps: SmcSweep[] = [];
  const lookbackStart = Math.max(10, bars.length - 25);
  for (let i = lookbackStart; i < bars.length; i++) {
    const b = bars[i];
    const priorHighs = highSwings.filter((s) => s.index + R < i);
    const priorLows = lowSwings.filter((s) => s.index + R < i);

    const sweptHigh = priorHighs.find((s) => b.high > s.price && b.close < s.price);
    if (sweptHigh) {
      sweeps.push({
        index: i,
        time: b.time,
        direction: 'bearish',
        levelPrice: sweptHigh.price,
        wickPrice: b.high,
      });
    }

    const sweptLow = priorLows.find((s) => b.low < s.price && b.close > s.price);
    if (sweptLow) {
      sweeps.push({
        index: i,
        time: b.time,
        direction: 'bullish',
        levelPrice: sweptLow.price,
        wickPrice: b.low,
      });
    }
  }

  // 6. Premium / Discount Dealing Range
  let premiumDiscount: SmcPremiumDiscount | null = null;
  if (highSwings.length > 0 && lowSwings.length > 0) {
    const recentRangeBars = bars.slice(-Math.min(60, bars.length));
    const rangeHigh = Math.max(...recentRangeBars.map((b) => b.high));
    const rangeLow = Math.min(...recentRangeBars.map((b) => b.low));
    const span = rangeHigh - rangeLow;
    if (span > 0) {
      const equilibrium = (rangeHigh + rangeLow) / 2;
      const positionPercent = Math.max(
        0,
        Math.min(100, ((price - rangeLow) / span) * 100)
      );
      const zone: SmcPremiumDiscount['zone'] =
        positionPercent > 52 ? 'Premium' : positionPercent < 48 ? 'Discount' : 'Equilibrium';
      premiumDiscount = {
        rangeHigh: roundSmcPrice(rangeHigh, price),
        rangeLow: roundSmcPrice(rangeLow, price),
        equilibrium: roundSmcPrice(equilibrium, price),
        zone,
        positionPercent: Number(positionPercent.toFixed(1)),
      };
    }
  }

  // 7. Confluence-Scored SMC Setup (ONLY 'fresh' or 'in-zone' OBs and FVGs add confluence)
  const lastStructureEvent =
    structureEvents.length > 0 ? structureEvents[structureEvents.length - 1] : null;

  let bullScore = 0;
  let bearScore = 0;
  const bullFactors: string[] = [];
  const bearFactors: string[] = [];

  if (structureBias === 'Bullish') {
    bullScore += 2;
    bullFactors.push('Bullish Market Structure (BOS/CHoCH)');
  } else if (structureBias === 'Bearish') {
    bearScore += 2;
    bearFactors.push('Bearish Market Structure (BOS/CHoCH)');
  }

  if (lastStructureEvent && lastIdx - lastStructureEvent.index <= 15) {
    if (lastStructureEvent.direction === 'bullish') {
      bullScore += 1;
      bullFactors.push(`Recent Bullish ${lastStructureEvent.type}`);
    } else {
      bearScore += 1;
      bearFactors.push(`Recent Bearish ${lastStructureEvent.type}`);
    }
  }

  if (premiumDiscount) {
    if (premiumDiscount.zone === 'Discount') {
      bullScore += 1.5;
      bullFactors.push(`Price in Discount (${premiumDiscount.positionPercent}%)`);
    } else if (premiumDiscount.zone === 'Premium') {
      bearScore += 1.5;
      bearFactors.push(`Price in Premium (${premiumDiscount.positionPercent}%)`);
    }
  }

  const actionableObs = orderBlocks.filter(
    (ob) => ob.status === 'fresh' || ob.status === 'in-zone'
  );
  const actionableFvgs = fvgs.filter(
    (f) => f.status === 'fresh' || f.status === 'in-zone'
  );

  const nearBullOb = actionableObs
    .filter((ob) => ob.direction === 'bullish' && ob.low <= price)
    .sort((a, b) => b.high - a.high)[0];
  if (
    nearBullOb &&
    price - nearBullOb.high <= atr * 1.8 &&
    lastBar.low <= nearBullOb.high + atr * 0.6
  ) {
    bullScore += 2;
    bullFactors.push(
      `Bullish OB (${nearBullOb.status}) ${roundSmcPrice(nearBullOb.low, price)}–${roundSmcPrice(nearBullOb.high, price)}`
    );
  }

  const nearBearOb = actionableObs
    .filter((ob) => ob.direction === 'bearish' && ob.high >= price)
    .sort((a, b) => a.low - b.low)[0];
  if (
    nearBearOb &&
    nearBearOb.low - price <= atr * 1.8 &&
    lastBar.high >= nearBearOb.low - atr * 0.6
  ) {
    bearScore += 2;
    bearFactors.push(
      `Bearish OB (${nearBearOb.status}) ${roundSmcPrice(nearBearOb.low, price)}–${roundSmcPrice(nearBearOb.high, price)}`
    );
  }

  const nearBullFvg = actionableFvgs
    .filter(
      (f) =>
        f.direction === 'bullish' &&
        price >= f.bottom - atr * 0.4 &&
        price <= f.top + atr * 1.5
    )
    .slice(-1)[0];
  if (nearBullFvg) {
    bullScore += 1.5;
    bullFactors.push(
      `Bullish FVG (${nearBullFvg.status}) ${roundSmcPrice(nearBullFvg.bottom, price)}–${roundSmcPrice(nearBullFvg.top, price)}`
    );
  }

  const nearBearFvg = actionableFvgs
    .filter(
      (f) =>
        f.direction === 'bearish' &&
        price <= f.top + atr * 0.4 &&
        price >= f.bottom - atr * 1.5
    )
    .slice(-1)[0];
  if (nearBearFvg) {
    bearScore += 1.5;
    bearFactors.push(
      `Bearish FVG (${nearBearFvg.status}) ${roundSmcPrice(nearBearFvg.bottom, price)}–${roundSmcPrice(nearBearFvg.top, price)}`
    );
  }

  const recentBullSweep = sweeps.find(
    (s) => s.direction === 'bullish' && lastIdx - s.index <= 8
  );
  if (recentBullSweep) {
    bullScore += 2;
    bullFactors.push(
      `Sell-Side Liquidity Sweep @ ${roundSmcPrice(recentBullSweep.levelPrice, price)}`
    );
  }

  const recentBearSweep = sweeps.find(
    (s) => s.direction === 'bearish' && lastIdx - s.index <= 8
  );
  if (recentBearSweep) {
    bearScore += 2;
    bearFactors.push(
      `Buy-Side Liquidity Sweep @ ${roundSmcPrice(recentBearSweep.levelPrice, price)}`
    );
  }

  const rsi = indicators.rsi14[lastIdx];
  const hist = indicators.macdHistogram[lastIdx];
  const prevHist = lastIdx > 0 ? indicators.macdHistogram[lastIdx - 1] : null;
  if (rsi !== null && rsi < 48 && hist !== null && prevHist !== null && hist > prevHist) {
    bullScore += 1;
    bullFactors.push(`RSI (${rsi.toFixed(1)}) + Rising MACD Momentum`);
  } else if (rsi !== null && rsi > 52 && hist !== null && prevHist !== null && hist < prevHist) {
    bearScore += 1;
    bearFactors.push(`RSI (${rsi.toFixed(1)}) + Falling MACD Momentum`);
  }

  let setupBias: TradeBias = 'NEUTRAL';
  let confluenceScore = Math.max(bullScore, bearScore);
  let activeFactors: string[] = [];

  if (bullScore >= minConfluence && bullScore >= bearScore + 1) {
    setupBias = 'LONG';
    confluenceScore = Math.min(10, Number(bullScore.toFixed(1)));
    activeFactors = bullFactors;
  } else if (bearScore >= minConfluence && bearScore >= bullScore + 1) {
    setupBias = 'SHORT';
    confluenceScore = Math.min(10, Number(bearScore.toFixed(1)));
    activeFactors = bearFactors;
  } else {
    confluenceScore = Math.min(10, Number(Math.max(bullScore, bearScore).toFixed(1)));
    activeFactors = bullScore >= bearScore ? bullFactors : bearFactors;
  }

  let zoneTime: number | null = null;
  let entryPrice = 0;
  let stopLoss = 0;
  let takeProfit1 = 0;
  let takeProfit2 = 0;
  let takeProfit3 = 0;
  let riskRewardRatio = '—';

  if (setupBias === 'LONG') {
    zoneTime =
      nearBullOb?.time ??
      nearBullFvg?.time ??
      recentBullSweep?.time ??
      (lastStructureEvent?.direction === 'bullish' ? lastStructureEvent.time : null) ??
      lastBar.time;

    const rawEntry = nearBullOb
      ? Math.min(price, (nearBullOb.high + nearBullOb.low) / 2 + atr * 0.25)
      : nearBullFvg
        ? Math.min(price, nearBullFvg.top)
        : price;
    const obFloor = nearBullOb
      ? nearBullOb.low - atr * 0.25
      : rawEntry - atr * atrStopMult;
    const rawStopCandidate = Math.min(obFloor, rawEntry - atr * atrStopMult);
    const minRisk = Math.max(atr * 0.6, rawEntry * 0.002);
    const risk = Math.min(rawEntry * 0.45, Math.max(rawEntry - rawStopCandidate, minRisk));
    const rawStop = rawEntry - risk;

    entryPrice = roundSmcPrice(rawEntry, price);
    stopLoss = roundSmcPrice(rawStop, price);
    takeProfit1 = roundSmcPrice(rawEntry + risk * 1.4, price);
    takeProfit2 = roundSmcPrice(rawEntry + risk * rrTarget, price);
    takeProfit3 = roundSmcPrice(rawEntry + risk * (rrTarget * 1.6), price);

    if (
      !(
        stopLoss > 0 &&
        stopLoss < entryPrice &&
        entryPrice < takeProfit1 &&
        takeProfit1 <= takeProfit2 &&
        takeProfit2 <= takeProfit3
      )
    ) {
      setupBias = 'NEUTRAL';
      zoneTime = null;
      entryPrice = 0;
      stopLoss = 0;
      takeProfit1 = 0;
      takeProfit2 = 0;
      takeProfit3 = 0;
    } else {
      riskRewardRatio = `1:${((takeProfit2 - entryPrice) / (entryPrice - stopLoss)).toFixed(2)}`;
    }
  } else if (setupBias === 'SHORT') {
    zoneTime =
      nearBearOb?.time ??
      nearBearFvg?.time ??
      recentBearSweep?.time ??
      (lastStructureEvent?.direction === 'bearish' ? lastStructureEvent.time : null) ??
      lastBar.time;

    const rawEntry = nearBearOb
      ? Math.max(price, (nearBearOb.high + nearBearOb.low) / 2 - atr * 0.25)
      : nearBearFvg
        ? Math.max(price, nearBearFvg.bottom)
        : price;
    const obCeil = nearBearOb
      ? nearBearOb.high + atr * 0.25
      : rawEntry + atr * atrStopMult;
    const rawStopCandidate = Math.max(obCeil, rawEntry + atr * atrStopMult);
    const minRisk = Math.max(atr * 0.6, rawEntry * 0.002);
    const maxSafeRisk = (rawEntry * 0.85) / (rrTarget * 1.6);
    const risk = Math.min(maxSafeRisk, Math.max(rawStopCandidate - rawEntry, minRisk));
    const rawStop = rawEntry + risk;

    entryPrice = roundSmcPrice(rawEntry, price);
    stopLoss = roundSmcPrice(rawStop, price);
    takeProfit1 = roundSmcPrice(rawEntry - risk * 1.4, price);
    takeProfit2 = roundSmcPrice(rawEntry - risk * rrTarget, price);
    takeProfit3 = roundSmcPrice(rawEntry - risk * (rrTarget * 1.6), price);

    if (
      !(
        stopLoss > entryPrice &&
        entryPrice > takeProfit1 &&
        takeProfit1 >= takeProfit2 &&
        takeProfit2 >= takeProfit3 &&
        takeProfit3 > 0
      )
    ) {
      setupBias = 'NEUTRAL';
      zoneTime = null;
      entryPrice = 0;
      stopLoss = 0;
      takeProfit1 = 0;
      takeProfit2 = 0;
      takeProfit3 = 0;
    } else {
      riskRewardRatio = `1:${((entryPrice - takeProfit2) / (stopLoss - entryPrice)).toFixed(2)}`;
    }
  }

  let htfFilterReason: string | null = null;
  const shouldApplyHtfFilter =
    htfFilter !== 'off' &&
    htf !== null &&
    (ltfInterval === undefined || ltfInterval !== htf.timeframe);

  if (shouldApplyHtfFilter && htf && (setupBias === 'LONG' || setupBias === 'SHORT')) {
    const check = evaluateHtfAlignment(setupBias, price, htf, htfFilter);
    if (!check.allowed) {
      setupBias = 'NEUTRAL';
      zoneTime = null;
      entryPrice = 0;
      stopLoss = 0;
      takeProfit1 = 0;
      takeProfit2 = 0;
      takeProfit3 = 0;
      riskRewardRatio = '—';
      htfFilterReason = check.reason;
    }
  }

  const summary =
    htfFilterReason
      ? htfFilterReason
      : setupBias === 'NEUTRAL'
        ? `Structure is ${structureBias}; highest confluence (${confluenceScore}/10) is below the ${minConfluence}/10 entry threshold.`
        : `${setupBias} SMC setup (${confluenceScore}/10 confluence) aligned with ${activeFactors.slice(0, 2).join(' & ')}.`;

  return {
    structureBias,
    lastStructureEvent,
    swings: swings.slice(-16),
    structureEvents: structureEvents.slice(-8),
    orderBlocks,
    fvgs,
    liquidityPools: liquidityPools.slice(-6),
    sweeps: sweeps.slice(-6),
    premiumDiscount,
    setup: {
      bias: setupBias,
      confluenceScore,
      maxScore: 10,
      zoneTime,
      entryPrice,
      stopLoss,
      takeProfit1,
      takeProfit2,
      takeProfit3,
      riskRewardRatio,
      activeFactors,
      summary,
    },
  };
}

export function evaluateHtfAlignment(
  bias: 'LONG' | 'SHORT',
  refPrice: number,
  htf: HtfContext,
  mode: HtfFilterMode
): { allowed: boolean; reason: string | null } {
  if (mode === 'off') {
    return { allowed: true, reason: null };
  }

  if (htf.trend === 'range') {
    return {
      allowed: false,
      reason: `Filtered by HTF (${htf.timeframe}): HTF trend is ranging; skipping ${bias} setup.`,
    };
  }

  if (bias === 'LONG' && htf.trend !== 'bullish') {
    return {
      allowed: false,
      reason: `Filtered by HTF (${htf.timeframe}): ${bias} setup conflicts with ${htf.trend} HTF trend.`,
    };
  }

  if (bias === 'SHORT' && htf.trend !== 'bearish') {
    return {
      allowed: false,
      reason: `Filtered by HTF (${htf.timeframe}): ${bias} setup conflicts with ${htf.trend} HTF trend.`,
    };
  }

  if (mode === 'trend+location') {
    const htfAtr = htf.atr14 ?? refPrice * 0.015;
    if (bias === 'LONG') {
      const inDiscount = htf.premiumDiscountPosition === 'Discount';
      const ob = htf.nearestFreshDemandBelow;
      const atDemand =
        ob !== null &&
        refPrice >= ob.low - htfAtr * 0.3 &&
        refPrice <= ob.high + Math.max(htfAtr * 0.4, ob.high - ob.low);
      if (!inDiscount && !atDemand) {
        return {
          allowed: false,
          reason: `Filtered by HTF (${htf.timeframe}) location: LONG not in HTF Discount (${htf.positionPercent ?? '?'}%) or fresh HTF Demand OB.`,
        };
      }
    } else {
      const inPremium = htf.premiumDiscountPosition === 'Premium';
      const ob = htf.nearestFreshSupplyAbove;
      const atSupply =
        ob !== null &&
        refPrice <= ob.high + htfAtr * 0.3 &&
        refPrice >= ob.low - Math.max(htfAtr * 0.4, ob.high - ob.low);
      if (!inPremium && !atSupply) {
        return {
          allowed: false,
          reason: `Filtered by HTF (${htf.timeframe}) location: SHORT not in HTF Premium (${htf.positionPercent ?? '?'}%) or fresh HTF Supply OB.`,
        };
      }
    }
  }

  return { allowed: true, reason: null };
}

export function buildHtfContextFromSmc(
  smc: SmcAnalysis,
  atr: number | null,
  refPrice: number,
  timeframe: Timeframe
): HtfContext {
  const trend: HtfContext['trend'] =
    smc.structureBias === 'Bullish'
      ? 'bullish'
      : smc.structureBias === 'Bearish'
        ? 'bearish'
        : 'range';

  let premiumDiscountPosition = smc.premiumDiscount?.zone ?? null;
  let positionPercent = smc.premiumDiscount?.positionPercent ?? null;

  if (smc.premiumDiscount && refPrice > 0) {
    const { rangeHigh, rangeLow } = smc.premiumDiscount;
    const span = rangeHigh - rangeLow;
    if (span > 0) {
      const pct = Math.max(0, Math.min(100, ((refPrice - rangeLow) / span) * 100));
      positionPercent = Number(pct.toFixed(1));
      premiumDiscountPosition =
        pct > 52 ? 'Premium' : pct < 48 ? 'Discount' : 'Equilibrium';
    }
  }

  const freshBullObs = smc.orderBlocks
    .filter(
      (ob) =>
        ob.direction === 'bullish' &&
        (ob.status === 'fresh' || ob.status === 'in-zone') &&
        ob.low <= refPrice
    )
    .sort((a, b) => b.high - a.high);

  const freshBearObs = smc.orderBlocks
    .filter(
      (ob) =>
        ob.direction === 'bearish' &&
        (ob.status === 'fresh' || ob.status === 'in-zone') &&
        ob.high >= refPrice
    )
    .sort((a, b) => a.low - b.low);

  const nearestDemand = freshBullObs[0]
    ? {
        low: roundSmcPrice(freshBullObs[0].low, refPrice),
        high: roundSmcPrice(freshBullObs[0].high, refPrice),
        time: freshBullObs[0].time,
        status: freshBullObs[0].status,
      }
    : null;

  const nearestSupply = freshBearObs[0]
    ? {
        low: roundSmcPrice(freshBearObs[0].low, refPrice),
        high: roundSmcPrice(freshBearObs[0].high, refPrice),
        time: freshBearObs[0].time,
        status: freshBearObs[0].status,
      }
    : null;

  return {
    timeframe,
    trend,
    premiumDiscountPosition,
    positionPercent,
    lastStructureEvent: smc.lastStructureEvent,
    nearestFreshDemandBelow: nearestDemand,
    nearestFreshSupplyAbove: nearestSupply,
    atr14: atr ? roundSmcPrice(atr, refPrice) : null,
  };
}

export function htfContext(
  htfCandles: Candle[],
  priceOverride?: number,
  options?: {
    useClosedOnly?: boolean;
    timeframe?: Timeframe;
    indicators?: IndicatorSeries;
  }
): HtfContext {
  const timeframe = options?.timeframe ?? '4h';
  const useClosedOnly = options?.useClosedOnly ?? false;
  const endCount =
    useClosedOnly && htfCandles.length > 30 ? htfCandles.length - 1 : htfCandles.length;

  if (endCount < 20) {
    return {
      timeframe,
      trend: 'range',
      premiumDiscountPosition: null,
      positionPercent: null,
      lastStructureEvent: null,
      nearestFreshDemandBelow: null,
      nearestFreshSupplyAbove: null,
      atr14: null,
    };
  }

  const indicators = options?.indicators ?? computeAllIndicators(htfCandles);
  const smc = analyzeSmc(htfCandles, indicators, { useClosedOnly });

  const lastBar = htfCandles[endCount - 1];
  const refPrice =
    priceOverride !== undefined && Number.isFinite(priceOverride) && priceOverride > 0
      ? priceOverride
      : lastBar.close;
  const atr = indicators.atr14[endCount - 1] ?? refPrice * 0.015;

  return buildHtfContextFromSmc(smc, atr, refPrice, timeframe);
}
