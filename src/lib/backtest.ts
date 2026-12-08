import { computeAllIndicators } from './indicators.ts';
import { analyzeSmc, buildHtfContextFromSmc, htfFor } from './smc.ts';
import type {
  BacktestMetrics,
  BacktestTradeRecord,
  BootstrapInterval,
  Candle,
  EquityCurvePoint,
  HtfContext,
  HtfFilterMode,
  HtfVariantResult,
  IndicatorSeries,
  MultiSymbolValidationResult,
  PerSymbolValidationSummary,
  SingleBacktestResult,
  SmcAnalysis,
  SweepSettingResult,
  Timeframe,
} from '../types/trading.ts';

const ROUND_TRIP_COST_RATIO = 0.0008; // 0.06% taker fees + 0.02% slippage
const RISK_PER_TRADE = 0.01; // 1% account risk per trade for equity curve compounding
const LIMIT_ORDER_TTL_BARS = 12;
const MAX_HOLD_BARS = 60;

export const BACKTEST_ASSUMPTIONS: string[] = [
  'Signals evaluated strictly on closed candles; SMC mode places a limit order at setup.entryPrice valid for 12 bars (canceled if a candle closes beyond stop loss before fill).',
  'HTF filter aligns each LTF bar strictly with HTF candles closed at or before that bar close (zero lookahead).',
  'Limit order fills only when a subsequent candle trades through setup.entryPrice; each zone (setup.zoneTime) is traded at most once.',
  'Conservative fill handling: on the entry candle only the stop loss is checked; on subsequent bars stop loss is evaluated before take-profit targets.',
  'Position scaling: 40% closed at TP1 (stop moves to breakeven), 30% at TP2, 30% at TP3; remaining size exits at market close after 60 bars.',
  '0.08% round-trip friction (0.06% fees + 0.02% slippage) deducted in R-multiples; max 1 open position per symbol at 1% risk per trade.',
];

export function getIntervalMs(interval: Timeframe): number {
  switch (interval) {
    case '5m':
      return 5 * 60_000;
    case '15m':
      return 15 * 60_000;
    case '1h':
      return 60 * 60_000;
    case '4h':
      return 4 * 60 * 60_000;
    case '1d':
      return 24 * 60 * 60_000;
  }
}

export interface StrategyConfig {
  minConfluence: number;
  atrStopMult: number;
  rrTarget: number;
  htfFilter?: HtfFilterMode;
}

export const DEFAULT_SMC_CONFIG: StrategyConfig = {
  minConfluence: 4,
  atrStopMult: 1.4,
  rrTarget: 2.2,
  htfFilter: 'off',
};

function sliceIndicators(ind: IndicatorSeries, start: number, end: number): IndicatorSeries {
  return {
    ema20: ind.ema20.slice(start, end),
    ema50: ind.ema50.slice(start, end),
    rsi14: ind.rsi14.slice(start, end),
    macdLine: ind.macdLine.slice(start, end),
    macdSignal: ind.macdSignal.slice(start, end),
    macdHistogram: ind.macdHistogram.slice(start, end),
    atr14: ind.atr14.slice(start, end),
  };
}

interface OpenTradeState {
  side: 'LONG' | 'SHORT';
  entryTime: number;
  entryPrice: number;
  initialStopLoss: number;
  currentStop: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  riskDistance: number;
  remainingSize: number;
  realizedGrossR: number;
  tp1Hit: boolean;
  tp2Hit: boolean;
  barsHeld: number;
  confluenceScore: number;
}

interface PendingLimitOrder {
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  riskDistance: number;
  confluenceScore: number;
  barsRemaining: number;
}

interface PendingMarketOrder {
  side: 'LONG' | 'SHORT';
  riskDistance: number;
  tp1Mult: number;
  tp2Mult: number;
  tp3Mult: number;
  confluenceScore: number;
}

function settleTrade(params: {
  trade: OpenTradeState;
  exitTime: number;
  exitPrice: number;
  outcome: BacktestTradeRecord['outcome'];
  symbol: string;
  equity: number;
}): { record: BacktestTradeRecord; nextEquity: number } {
  const { trade, exitTime, exitPrice, outcome, symbol, equity } = params;
  const feeR = (trade.entryPrice * ROUND_TRIP_COST_RATIO) / trade.riskDistance;
  const netR = trade.realizedGrossR - feeR;
  const returnPct = netR * RISK_PER_TRADE * 100;
  const nextEquity = Math.max(100, equity * (1 + netR * RISK_PER_TRADE));

  return {
    record: {
      entryTime: trade.entryTime,
      exitTime,
      symbol,
      side: trade.side,
      entryPrice: trade.entryPrice,
      stopLoss: trade.initialStopLoss,
      takeProfit: trade.takeProfit2,
      exitPrice,
      outcome,
      rMultiple: Number(netR.toFixed(3)),
      returnPercent: Number(returnPct.toFixed(3)),
      confluenceScore: trade.confluenceScore,
    },
    nextEquity,
  };
}

export function simulateStrategy(params: {
  symbol: string;
  candles: Candle[];
  indicators: IndicatorSeries;
  startIndex: number;
  endIndex: number;
  mode: 'smc' | 'no-zone' | 'indicator';
  config: StrategyConfig;
  interval?: Timeframe;
  htfCandles?: Candle[];
  htfIndicators?: IndicatorSeries;
  htfInterval?: Timeframe;
}): {
  trades: BacktestTradeRecord[];
  equitySeries: Array<{ time: number; equity: number }>;
} {
  const {
    symbol,
    candles,
    indicators,
    startIndex,
    endIndex,
    mode,
    config,
    interval = '15m',
    htfCandles,
    htfIndicators,
    htfInterval = htfFor(interval),
  } = params;
  const trades: BacktestTradeRecord[] = [];
  const equitySeries: Array<{ time: number; equity: number }> = [];

  let equity = 10000;
  let openTrade: OpenTradeState | null = null;
  let pendingLimit: PendingLimitOrder | null = null;
  let pendingMarket: PendingMarketOrder | null = null;
  const tradedZoneKeys = new Set<string>();

  const safeStart = Math.max(60, startIndex);
  const safeEnd = Math.min(candles.length - 1, endIndex);

  const activeHtfMode: HtfFilterMode = config.htfFilter ?? 'off';
  const useHtf =
    activeHtfMode !== 'off' &&
    htfInterval !== interval &&
    Array.isArray(htfCandles) &&
    htfCandles.length >= 20;
  const resolvedHtfInd = useHtf
    ? htfIndicators ?? computeAllIndicators(htfCandles!)
    : null;
  const ltfMs = getIntervalMs(interval);
  const htfMs = getIntervalMs(htfInterval);
  let htfClosedCount = 0;
  let cachedHtfPtr = -1;
  let cachedHtfSmc: SmcAnalysis | null = null;
  let cachedHtfAtr: number | null = null;

  for (let i = safeStart; i <= safeEnd; i++) {
    const bar = candles[i];

    // Advance closed HTF cursor strictly causally (only HTF bars closed by bar close time)
    if (useHtf && htfCandles) {
      const ltfCloseMs = bar.time + ltfMs;
      while (
        htfClosedCount < htfCandles.length &&
        htfCandles[htfClosedCount].time + htfMs <= ltfCloseMs
      ) {
        htfClosedCount++;
      }
    }

    // 1A. Manage existing open trade (non-fill bar)
    if (openTrade) {
      openTrade.barsHeld++;
      let closedExitPrice: number | null = null;
      let outcome: BacktestTradeRecord['outcome'] = 'SL';

      if (openTrade.side === 'LONG') {
        // Conservative: check currentStop FIRST before any TP
        if (bar.low <= openTrade.currentStop) {
          openTrade.realizedGrossR +=
            openTrade.remainingSize *
            ((openTrade.currentStop - openTrade.entryPrice) / openTrade.riskDistance);
          openTrade.remainingSize = 0;
          closedExitPrice = openTrade.currentStop;
          outcome = openTrade.tp1Hit
            ? openTrade.currentStop === openTrade.entryPrice
              ? 'BE'
              : 'TP'
            : 'SL';
        } else {
          if (!openTrade.tp1Hit && bar.high >= openTrade.takeProfit1) {
            openTrade.realizedGrossR +=
              0.4 * ((openTrade.takeProfit1 - openTrade.entryPrice) / openTrade.riskDistance);
            openTrade.remainingSize = Math.max(0, openTrade.remainingSize - 0.4);
            openTrade.tp1Hit = true;
            openTrade.currentStop = openTrade.entryPrice; // Move SL to breakeven
          }
          if (
            openTrade.tp1Hit &&
            !openTrade.tp2Hit &&
            openTrade.remainingSize > 0 &&
            bar.high >= openTrade.takeProfit2 &&
            bar.low > openTrade.currentStop
          ) {
            openTrade.realizedGrossR +=
              0.3 * ((openTrade.takeProfit2 - openTrade.entryPrice) / openTrade.riskDistance);
            openTrade.remainingSize = Math.max(0, openTrade.remainingSize - 0.3);
            openTrade.tp2Hit = true;
          }
          if (
            openTrade.tp2Hit &&
            openTrade.remainingSize > 1e-6 &&
            bar.high >= openTrade.takeProfit3 &&
            bar.low > openTrade.currentStop
          ) {
            openTrade.realizedGrossR +=
              openTrade.remainingSize *
              ((openTrade.takeProfit3 - openTrade.entryPrice) / openTrade.riskDistance);
            openTrade.remainingSize = 0;
            closedExitPrice = openTrade.takeProfit3;
            outcome = 'TP';
          }
        }
      } else {
        // SHORT
        if (bar.high >= openTrade.currentStop) {
          openTrade.realizedGrossR +=
            openTrade.remainingSize *
            ((openTrade.entryPrice - openTrade.currentStop) / openTrade.riskDistance);
          openTrade.remainingSize = 0;
          closedExitPrice = openTrade.currentStop;
          outcome = openTrade.tp1Hit
            ? openTrade.currentStop === openTrade.entryPrice
              ? 'BE'
              : 'TP'
            : 'SL';
        } else {
          if (!openTrade.tp1Hit && bar.low <= openTrade.takeProfit1) {
            openTrade.realizedGrossR +=
              0.4 * ((openTrade.entryPrice - openTrade.takeProfit1) / openTrade.riskDistance);
            openTrade.remainingSize = Math.max(0, openTrade.remainingSize - 0.4);
            openTrade.tp1Hit = true;
            openTrade.currentStop = openTrade.entryPrice;
          }
          if (
            openTrade.tp1Hit &&
            !openTrade.tp2Hit &&
            openTrade.remainingSize > 0 &&
            bar.low <= openTrade.takeProfit2 &&
            bar.high < openTrade.currentStop
          ) {
            openTrade.realizedGrossR +=
              0.3 * ((openTrade.entryPrice - openTrade.takeProfit2) / openTrade.riskDistance);
            openTrade.remainingSize = Math.max(0, openTrade.remainingSize - 0.3);
            openTrade.tp2Hit = true;
          }
          if (
            openTrade.tp2Hit &&
            openTrade.remainingSize > 1e-6 &&
            bar.low <= openTrade.takeProfit3 &&
            bar.high < openTrade.currentStop
          ) {
            openTrade.realizedGrossR +=
              openTrade.remainingSize *
              ((openTrade.entryPrice - openTrade.takeProfit3) / openTrade.riskDistance);
            openTrade.remainingSize = 0;
            closedExitPrice = openTrade.takeProfit3;
            outcome = 'TP';
          }
        }
      }

      // Time exit after 60 bars, or end of window
      if (openTrade.remainingSize > 1e-6 && (openTrade.barsHeld >= MAX_HOLD_BARS || i === safeEnd)) {
        const diff =
          openTrade.side === 'LONG'
            ? bar.close - openTrade.entryPrice
            : openTrade.entryPrice - bar.close;
        openTrade.realizedGrossR += openTrade.remainingSize * (diff / openTrade.riskDistance);
        openTrade.remainingSize = 0;
        closedExitPrice = bar.close;
        outcome = openTrade.barsHeld >= MAX_HOLD_BARS ? 'TIME' : 'EOD';
      }

      if (openTrade.remainingSize <= 1e-6 && closedExitPrice !== null) {
        const settled = settleTrade({
          trade: openTrade,
          exitTime: bar.time,
          exitPrice: closedExitPrice,
          outcome,
          symbol,
          equity,
        });
        equity = settled.nextEquity;
        trades.push(settled.record);
        openTrade = null;
      }
    } else if (pendingLimit) {
      // 1B. Evaluate pending SMC limit order on current bar
      const tradesThroughEntry =
        bar.low <= pendingLimit.entryPrice && bar.high >= pendingLimit.entryPrice;

      if (tradesThroughEntry) {
        openTrade = {
          side: pendingLimit.side,
          entryTime: bar.time,
          entryPrice: pendingLimit.entryPrice,
          initialStopLoss: pendingLimit.stopLoss,
          currentStop: pendingLimit.stopLoss,
          takeProfit1: pendingLimit.takeProfit1,
          takeProfit2: pendingLimit.takeProfit2,
          takeProfit3: pendingLimit.takeProfit3,
          riskDistance: pendingLimit.riskDistance,
          remainingSize: 1.0,
          realizedGrossR: 0,
          tp1Hit: false,
          tp2Hit: false,
          barsHeld: 0,
          confluenceScore: pendingLimit.confluenceScore,
        };
        pendingLimit = null;

        // Conservative: on the fill candle, check ONLY the stop loss
        const fillStopHit =
          openTrade.side === 'LONG'
            ? bar.low <= openTrade.initialStopLoss
            : bar.high >= openTrade.initialStopLoss;

        if (fillStopHit) {
          openTrade.realizedGrossR = -1.0;
          openTrade.remainingSize = 0;
          const settled = settleTrade({
            trade: openTrade,
            exitTime: bar.time,
            exitPrice: openTrade.initialStopLoss,
            outcome: 'SL',
            symbol,
            equity,
          });
          equity = settled.nextEquity;
          trades.push(settled.record);
          openTrade = null;
        } else if (i === safeEnd) {
          const diff =
            openTrade.side === 'LONG'
              ? bar.close - openTrade.entryPrice
              : openTrade.entryPrice - bar.close;
          openTrade.realizedGrossR = diff / openTrade.riskDistance;
          openTrade.remainingSize = 0;
          const settled = settleTrade({
            trade: openTrade,
            exitTime: bar.time,
            exitPrice: bar.close,
            outcome: 'EOD',
            symbol,
            equity,
          });
          equity = settled.nextEquity;
          trades.push(settled.record);
          openTrade = null;
        }
      } else {
        // Order did not fill: cancel if candle closed beyond SL, or expire after 12 bars
        const closedBeyondStop =
          pendingLimit.side === 'LONG'
            ? bar.close < pendingLimit.stopLoss
            : bar.close > pendingLimit.stopLoss;
        pendingLimit.barsRemaining--;
        if (closedBeyondStop || pendingLimit.barsRemaining <= 0) {
          pendingLimit = null;
        }
      }
    } else if (pendingMarket) {
      // 1C. Execute pending next-open market order (no-zone / indicator baselines)
      const entry = bar.open;
      const dist = pendingMarket.riskDistance;
      const stopLoss =
        pendingMarket.side === 'LONG' ? entry - dist : entry + dist;
      const tp1 =
        pendingMarket.side === 'LONG'
          ? entry + dist * pendingMarket.tp1Mult
          : Math.max(entry * 0.0001, entry - dist * pendingMarket.tp1Mult);
      const tp2 =
        pendingMarket.side === 'LONG'
          ? entry + dist * pendingMarket.tp2Mult
          : Math.max(entry * 0.0001, entry - dist * pendingMarket.tp2Mult);
      const tp3 =
        pendingMarket.side === 'LONG'
          ? entry + dist * pendingMarket.tp3Mult
          : Math.max(entry * 0.0001, entry - dist * pendingMarket.tp3Mult);

      openTrade = {
        side: pendingMarket.side,
        entryTime: bar.time,
        entryPrice: entry,
        initialStopLoss: stopLoss,
        currentStop: stopLoss,
        takeProfit1: tp1,
        takeProfit2: tp2,
        takeProfit3: tp3,
        riskDistance: dist,
        remainingSize: 1.0,
        realizedGrossR: 0,
        tp1Hit: false,
        tp2Hit: false,
        barsHeld: 0,
        confluenceScore: pendingMarket.confluenceScore,
      };
      pendingMarket = null;

      // Conservative: on fill candle, check ONLY stop
      const fillStopHit =
        openTrade.side === 'LONG'
          ? bar.low <= openTrade.initialStopLoss
          : bar.high >= openTrade.initialStopLoss;

      if (fillStopHit) {
        openTrade.realizedGrossR = -1.0;
        openTrade.remainingSize = 0;
        const settled = settleTrade({
          trade: openTrade,
          exitTime: bar.time,
          exitPrice: openTrade.initialStopLoss,
          outcome: 'SL',
          symbol,
          equity,
        });
        equity = settled.nextEquity;
        trades.push(settled.record);
        openTrade = null;
      } else if (i === safeEnd) {
        const diff =
          openTrade.side === 'LONG'
            ? bar.close - openTrade.entryPrice
            : openTrade.entryPrice - bar.close;
        openTrade.realizedGrossR = diff / openTrade.riskDistance;
        openTrade.remainingSize = 0;
        const settled = settleTrade({
          trade: openTrade,
          exitTime: bar.time,
          exitPrice: bar.close,
          outcome: 'EOD',
          symbol,
          equity,
        });
        equity = settled.nextEquity;
        trades.push(settled.record);
        openTrade = null;
      }
    }

    equitySeries.push({ time: bar.time, equity: Number(equity.toFixed(2)) });

    // 2. If completely flat with no active pending order and next bar exists, evaluate closed bar i
    if (!openTrade && !pendingLimit && !pendingMarket && i < safeEnd) {
      const atr = indicators.atr14[i] ?? bar.close * 0.012;
      if (!atr || atr <= 0) continue;

      if (mode === 'smc' || mode === 'no-zone') {
        let activeHtfContext: HtfContext | null = null;
        if (useHtf && htfCandles && resolvedHtfInd) {
          if (htfClosedCount >= 20) {
            if (cachedHtfPtr !== htfClosedCount) {
              const htfWinStart = Math.max(0, htfClosedCount - 120);
              const htfWinCandles = htfCandles.slice(htfWinStart, htfClosedCount);
              const htfWinInd = sliceIndicators(resolvedHtfInd, htfWinStart, htfClosedCount);
              cachedHtfSmc = analyzeSmc(htfWinCandles, htfWinInd, { useClosedOnly: false });
              cachedHtfAtr =
                htfWinInd.atr14[htfWinCandles.length - 1] ??
                htfWinCandles[htfWinCandles.length - 1].close * 0.015;
              cachedHtfPtr = htfClosedCount;
            }
            if (cachedHtfSmc) {
              activeHtfContext = buildHtfContextFromSmc(
                cachedHtfSmc,
                cachedHtfAtr,
                bar.close,
                htfInterval
              );
            }
          } else {
            activeHtfContext = {
              timeframe: htfInterval,
              trend: 'range',
              premiumDiscountPosition: null,
              positionPercent: null,
              lastStructureEvent: null,
              nearestFreshDemandBelow: null,
              nearestFreshSupplyAbove: null,
              atr14: null,
            };
          }
        }

        const winStart = Math.max(0, i - 110);
        const windowCandles = candles.slice(winStart, i + 1);
        const windowInd = sliceIndicators(indicators, winStart, i + 1);
        const smc = analyzeSmc(windowCandles, windowInd, {
          useClosedOnly: false, // i is completed; order activates starting bar i+1
          minConfluence: config.minConfluence,
          atrStopMult: config.atrStopMult,
          rrTarget: config.rrTarget,
          htfFilter: activeHtfMode,
          htfContext: activeHtfContext,
          ltfInterval: interval,
        });

        const { setup } = smc;
        if (
          (setup.bias === 'LONG' || setup.bias === 'SHORT') &&
          setup.zoneTime !== null &&
          setup.entryPrice > 0 &&
          setup.stopLoss > 0
        ) {
          const zoneKey = `${setup.bias}_${setup.zoneTime}`;
          if (tradedZoneKeys.has(zoneKey)) {
            continue;
          }

          const riskDist = Math.abs(setup.entryPrice - setup.stopLoss);
          if (riskDist <= 0) continue;

          tradedZoneKeys.add(zoneKey);

          if (mode === 'smc') {
            pendingLimit = {
              side: setup.bias,
              entryPrice: setup.entryPrice,
              stopLoss: setup.stopLoss,
              takeProfit1: setup.takeProfit1,
              takeProfit2: setup.takeProfit2,
              takeProfit3: setup.takeProfit3,
              riskDistance: riskDist,
              confluenceScore: setup.confluenceScore,
              barsRemaining: LIMIT_ORDER_TTL_BARS,
            };
          } else {
            // Same-direction, no-zone baseline: same bias, entry at next open, same risk distance & R multiples
            const tp1Mult = Math.abs(setup.takeProfit1 - setup.entryPrice) / riskDist;
            const tp2Mult = Math.abs(setup.takeProfit2 - setup.entryPrice) / riskDist;
            const tp3Mult = Math.abs(setup.takeProfit3 - setup.entryPrice) / riskDist;
            pendingMarket = {
              side: setup.bias,
              riskDistance: riskDist,
              tp1Mult,
              tp2Mult,
              tp3Mult,
              confluenceScore: setup.confluenceScore,
            };
          }
        }
      } else {
        // Indicator baseline: EMA20/EMA50 + RSI(14) + MACD crossover
        const ema20 = indicators.ema20[i];
        const ema50 = indicators.ema50[i];
        const rsi = indicators.rsi14[i];
        const hist = indicators.macdHistogram[i];
        const prevHist = i > 0 ? indicators.macdHistogram[i - 1] : null;

        if (
          ema20 !== null &&
          ema50 !== null &&
          rsi !== null &&
          hist !== null &&
          prevHist !== null
        ) {
          let side: 'LONG' | 'SHORT' | null = null;
          if (ema20 > ema50 && rsi > 48 && rsi < 70 && prevHist <= 0 && hist > 0) {
            side = 'LONG';
          } else if (ema20 < ema50 && rsi < 52 && rsi > 30 && prevHist >= 0 && hist < 0) {
            side = 'SHORT';
          }

          if (side) {
            const riskDist = Math.max(atr * config.atrStopMult, bar.close * 0.0025);
            pendingMarket = {
              side,
              riskDistance: riskDist,
              tp1Mult: 1.4,
              tp2Mult: config.rrTarget,
              tp3Mult: config.rrTarget * 1.6,
              confluenceScore: 0,
            };
          }
        }
      }
    }
  }

  return { trades, equitySeries };
}

export function computeBacktestMetrics(trades: BacktestTradeRecord[]): BacktestMetrics {
  if (trades.length === 0) {
    return {
      trades: 0,
      wins: 0,
      losses: 0,
      winRatePercent: 0,
      avgWinR: 0,
      avgLossR: 0,
      breakevenWinRatePercent: 0,
      profitFactor: 0,
      expectancyR: 0,
      totalReturnPercent: 0,
      maxDrawdownPercent: 0,
    };
  }

  let wins = 0;
  let losses = 0;
  let grossWinR = 0;
  let grossLossR = 0;
  let sumR = 0;

  let equity = 10000;
  let peak = equity;
  let maxDd = 0;

  for (const t of trades) {
    sumR += t.rMultiple;
    if (t.rMultiple > 0) {
      wins++;
      grossWinR += t.rMultiple;
    } else {
      losses++;
      grossLossR += Math.abs(t.rMultiple);
    }
    equity = Math.max(100, equity * (1 + t.rMultiple * RISK_PER_TRADE));
    if (equity > peak) peak = equity;
    const dd = ((peak - equity) / peak) * 100;
    if (dd > maxDd) maxDd = dd;
  }

  const avgWinR = wins > 0 ? grossWinR / wins : 0;
  const avgLossR = losses > 0 ? grossLossR / losses : 0;
  const breakevenWinRatePercent =
    avgWinR + avgLossR > 0 ? (avgLossR / (avgWinR + avgLossR)) * 100 : 0;

  const profitFactor =
    grossLossR > 0 ? grossWinR / grossLossR : grossWinR > 0 ? 99 : 0;

  return {
    trades: trades.length,
    wins,
    losses,
    winRatePercent: Number(((wins / trades.length) * 100).toFixed(1)),
    avgWinR: Number(avgWinR.toFixed(3)),
    avgLossR: Number(avgLossR.toFixed(3)),
    breakevenWinRatePercent: Number(breakevenWinRatePercent.toFixed(1)),
    profitFactor: Number(profitFactor.toFixed(2)),
    expectancyR: Number((sumR / trades.length).toFixed(3)),
    totalReturnPercent: Number((((equity - 10000) / 10000) * 100).toFixed(2)),
    maxDrawdownPercent: Number(maxDd.toFixed(2)),
  };
}

export function runSingleWalkForwardBacktest(params: {
  symbol: string;
  interval: Timeframe;
  source: string;
  candles: Candle[];
  htfCandles?: Candle[];
  htfInterval?: Timeframe;
  config?: StrategyConfig;
}): SingleBacktestResult {
  const {
    symbol,
    interval,
    source,
    candles,
    htfCandles,
    htfInterval = htfFor(interval),
    config = DEFAULT_SMC_CONFIG,
  } = params;
  const activeHtfMode: HtfFilterMode = config.htfFilter ?? 'off';
  const resolvedConfig: StrategyConfig = { ...config, htfFilter: activeHtfMode };
  const indicators = computeAllIndicators(candles);
  const htfIndicators =
    activeHtfMode !== 'off' && htfCandles && htfCandles.length >= 20
      ? computeAllIndicators(htfCandles)
      : undefined;

  const smcSim = simulateStrategy({
    symbol,
    candles,
    indicators,
    startIndex: 60,
    endIndex: candles.length - 1,
    mode: 'smc',
    config: resolvedConfig,
    interval,
    htfCandles,
    htfIndicators,
    htfInterval,
  });

  const noZoneSim = simulateStrategy({
    symbol,
    candles,
    indicators,
    startIndex: 60,
    endIndex: candles.length - 1,
    mode: 'no-zone',
    config: resolvedConfig,
    interval,
    htfCandles,
    htfIndicators,
    htfInterval,
  });

  const indicatorSim = simulateStrategy({
    symbol,
    candles,
    indicators,
    startIndex: 60,
    endIndex: candles.length - 1,
    mode: 'indicator',
    config: resolvedConfig,
    interval,
  });

  const len = smcSim.equitySeries.length;
  const stride = Math.max(1, Math.floor(len / 160));
  const equityCurve: EquityCurvePoint[] = [];
  for (let i = 0; i < len; i += stride) {
    equityCurve.push({
      time: smcSim.equitySeries[i].time,
      smcEquity: smcSim.equitySeries[i].equity,
      noZoneEquity: noZoneSim.equitySeries[i]?.equity ?? 10000,
      indicatorEquity: indicatorSim.equitySeries[i]?.equity ?? 10000,
    });
  }
  if (
    len > 0 &&
    equityCurve[equityCurve.length - 1]?.time !== smcSim.equitySeries[len - 1].time
  ) {
    equityCurve.push({
      time: smcSim.equitySeries[len - 1].time,
      smcEquity: smcSim.equitySeries[len - 1].equity,
      noZoneEquity: noZoneSim.equitySeries[len - 1]?.equity ?? 10000,
      indicatorEquity: indicatorSim.equitySeries[len - 1]?.equity ?? 10000,
    });
  }

  return {
    symbol,
    interval,
    source,
    candlesLoaded: candles.length,
    htfFilter: activeHtfMode,
    smcMetrics: computeBacktestMetrics(smcSim.trades),
    noZoneBaselineMetrics: computeBacktestMetrics(noZoneSim.trades),
    indicatorBaselineMetrics: computeBacktestMetrics(indicatorSim.trades),
    equityCurve,
    recentTrades: [...smcSim.trades].reverse().slice(0, 40),
    assumptions: BACKTEST_ASSUMPTIONS,
  };
}

// Deterministic seeded PRNG for reproducible bootstrap intervals
function mulberry32(seed: number) {
  let a = seed;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function getIsoWeekKey(timestampMs: number): string {
  const d = new Date(timestampMs);
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function runSymbolWeekBlockBootstrap(
  trades: BacktestTradeRecord[],
  iterations = 2000
): BootstrapInterval {
  if (trades.length === 0) {
    return {
      meanExpectancyR: 0,
      ciLowR: 0,
      ciHighR: 0,
      profitFactorLow: 0,
      profitFactorHigh: 0,
      iterations,
      blockCount: 0,
      blockScheme: '(symbol, ISO week)',
    };
  }

  const blockMap = new Map<string, number[]>();
  for (const t of trades) {
    const key = `${t.symbol}:${getIsoWeekKey(t.entryTime)}`;
    const list = blockMap.get(key);
    if (list) list.push(t.rMultiple);
    else blockMap.set(key, [t.rMultiple]);
  }

  const sortedKeys = Array.from(blockMap.keys()).sort();
  const blocks = sortedKeys.map((k) => blockMap.get(k)!);
  const blockCount = blocks.length;
  const rand = mulberry32(2026 + trades.length * 17 + blockCount);

  const bootMeans: number[] = [];
  const bootPfs: number[] = [];

  for (let b = 0; b < iterations; b++) {
    let sum = 0;
    let winSum = 0;
    let lossSum = 0;
    let count = 0;

    for (let k = 0; k < blockCount; k++) {
      const chosenBlock = blocks[Math.floor(rand() * blockCount)];
      for (let j = 0; j < chosenBlock.length; j++) {
        const val = chosenBlock[j];
        sum += val;
        if (val > 0) winSum += val;
        else lossSum += Math.abs(val);
        count++;
      }
    }

    bootMeans.push(count > 0 ? sum / count : 0);
    const pf = lossSum > 0 ? winSum / lossSum : winSum > 0 ? 10 : 0;
    bootPfs.push(pf);
  }

  bootMeans.sort((a, b) => a - b);
  bootPfs.sort((a, b) => a - b);

  const loIdx = Math.floor(iterations * 0.025);
  const hiIdx = Math.min(iterations - 1, Math.floor(iterations * 0.975));
  const rawMean = trades.reduce((acc, t) => acc + t.rMultiple, 0) / trades.length;

  return {
    meanExpectancyR: Number(rawMean.toFixed(3)),
    ciLowR: Number(bootMeans[loIdx].toFixed(3)),
    ciHighR: Number(bootMeans[hiIdx].toFixed(3)),
    profitFactorLow: Number(bootPfs[loIdx].toFixed(2)),
    profitFactorHigh: Number(bootPfs[hiIdx].toFixed(2)),
    iterations,
    blockCount,
    blockScheme: '(symbol, ISO week)',
  };
}

function classifyVerdictStatus(
  oosMetrics: BacktestMetrics,
  bootstrap: BootstrapInterval,
  beatsNoZone: boolean
): 'Validated Edge' | 'Inconclusive' | 'No Statistical Edge' {
  if (oosMetrics.trades < 30) return 'Inconclusive';
  if (
    oosMetrics.trades >= 100 &&
    oosMetrics.expectancyR > 0 &&
    bootstrap.ciLowR > 0 &&
    beatsNoZone
  ) {
    return 'Validated Edge';
  }
  if (oosMetrics.expectancyR > 0) return 'Inconclusive';
  return 'No Statistical Edge';
}

export function runMultiSymbolValidation(params: {
  datasets: Array<{
    symbol: string;
    source: string;
    candles: Candle[];
    htfCandles?: Candle[];
  }>;
  interval: Timeframe;
  inSampleRatio?: number;
  runSweep?: boolean;
  config?: StrategyConfig;
}): MultiSymbolValidationResult {
  const {
    datasets,
    interval,
    inSampleRatio = 0.7,
    runSweep = false,
    config = DEFAULT_SMC_CONFIG,
  } = params;

  const htfInterval = htfFor(interval);

  const prepared = datasets.map((d) => {
    const splitIdx = Math.max(
      120,
      Math.min(d.candles.length - 80, Math.floor(d.candles.length * inSampleRatio))
    );
    return {
      ...d,
      splitIdx,
      indicators: computeAllIndicators(d.candles),
      htfIndicators:
        d.htfCandles && d.htfCandles.length >= 20
          ? computeAllIndicators(d.htfCandles)
          : undefined,
    };
  });

  const evalSplit = (cfg: StrategyConfig) => {
    const pooledIsTrades: BacktestTradeRecord[] = [];
    const pooledOosTrades: BacktestTradeRecord[] = [];
    const pooledIsNoZone: BacktestTradeRecord[] = [];
    const pooledOosNoZone: BacktestTradeRecord[] = [];
    const pooledOosIndicator: BacktestTradeRecord[] = [];
    const perSymbol: PerSymbolValidationSummary[] = [];

    for (const ds of prepared) {
      const isSmc = simulateStrategy({
        symbol: ds.symbol,
        candles: ds.candles,
        indicators: ds.indicators,
        startIndex: 60,
        endIndex: ds.splitIdx - 1,
        mode: 'smc',
        config: cfg,
        interval,
        htfCandles: ds.htfCandles,
        htfIndicators: ds.htfIndicators,
        htfInterval,
      });
      const oosSmc = simulateStrategy({
        symbol: ds.symbol,
        candles: ds.candles,
        indicators: ds.indicators,
        startIndex: ds.splitIdx,
        endIndex: ds.candles.length - 1,
        mode: 'smc',
        config: cfg,
        interval,
        htfCandles: ds.htfCandles,
        htfIndicators: ds.htfIndicators,
        htfInterval,
      });
      const isNoZone = simulateStrategy({
        symbol: ds.symbol,
        candles: ds.candles,
        indicators: ds.indicators,
        startIndex: 60,
        endIndex: ds.splitIdx - 1,
        mode: 'no-zone',
        config: cfg,
        interval,
        htfCandles: ds.htfCandles,
        htfIndicators: ds.htfIndicators,
        htfInterval,
      });
      const oosNoZone = simulateStrategy({
        symbol: ds.symbol,
        candles: ds.candles,
        indicators: ds.indicators,
        startIndex: ds.splitIdx,
        endIndex: ds.candles.length - 1,
        mode: 'no-zone',
        config: cfg,
        interval,
        htfCandles: ds.htfCandles,
        htfIndicators: ds.htfIndicators,
        htfInterval,
      });
      const oosIndicator = simulateStrategy({
        symbol: ds.symbol,
        candles: ds.candles,
        indicators: ds.indicators,
        startIndex: ds.splitIdx,
        endIndex: ds.candles.length - 1,
        mode: 'indicator',
        config: cfg,
        interval,
      });

      pooledIsTrades.push(...isSmc.trades);
      pooledOosTrades.push(...oosSmc.trades);
      pooledIsNoZone.push(...isNoZone.trades);
      pooledOosNoZone.push(...oosNoZone.trades);
      pooledOosIndicator.push(...oosIndicator.trades);

      perSymbol.push({
        symbol: ds.symbol,
        source: ds.source,
        candlesLoaded: ds.candles.length,
        inSampleSmc: computeBacktestMetrics(isSmc.trades),
        outOfSampleSmc: computeBacktestMetrics(oosSmc.trades),
        outOfSampleNoZoneBaseline: computeBacktestMetrics(oosNoZone.trades),
        outOfSampleIndicatorBaseline: computeBacktestMetrics(oosIndicator.trades),
      });
    }

    return {
      perSymbol,
      pooledIsTrades,
      pooledOosTrades,
      pooledIsNoZone,
      pooledOosNoZone,
      pooledOosIndicator,
    };
  };

  let sweepResults: SweepSettingResult[] | null = null;
  let curveFittingWarning: string | null = null;

  if (runSweep) {
    const grid: StrategyConfig[] = [];
    for (const minConfluence of [4, 5, 6]) {
      for (const atrStopMult of [1.2, 1.6]) {
        for (const rrTarget of [2.0, 2.6]) {
          grid.push({ minConfluence, atrStopMult, rrTarget, htfFilter: config.htfFilter ?? 'off' });
        }
      }
    }

    const rows: SweepSettingResult[] = [];
    for (const g of grid) {
      const res = evalSplit(g);
      const isM = computeBacktestMetrics(res.pooledIsTrades);
      const oosM = computeBacktestMetrics(res.pooledOosTrades);
      rows.push({
        minConfluence: g.minConfluence,
        atrStopMult: g.atrStopMult,
        rrTarget: g.rrTarget,
        inSampleExpectancyR: isM.expectancyR,
        inSampleProfitFactor: isM.profitFactor,
        inSampleTrades: isM.trades,
        outOfSampleExpectancyR: oosM.expectancyR,
        outOfSampleProfitFactor: oosM.profitFactor,
        outOfSampleTrades: oosM.trades,
      });
    }

    rows.sort((a, b) => b.inSampleExpectancyR - a.inSampleExpectancyR);
    sweepResults = rows;

    const bestInSample = rows[0];
    if (bestInSample) {
      const decayR = bestInSample.inSampleExpectancyR - bestInSample.outOfSampleExpectancyR;
      if (decayR > 0.15 || bestInSample.outOfSampleExpectancyR < -0.15) {
        curveFittingWarning = `Curve-fitted sweep warning: the top in-sample setting (Confluence ${bestInSample.minConfluence}, ATR ${bestInSample.atrStopMult}x, R:R ${bestInSample.rrTarget}) dropped ${decayR.toFixed(3)}R from IS (${bestInSample.inSampleExpectancyR}R) to OOS (${bestInSample.outOfSampleExpectancyR}R).`;
      }
    }
  }

  // Run all three HTF filter variants ('off', 'trend', 'trend+location') on identical splits
  const offEval = evalSplit({ ...config, htfFilter: 'off' });
  const offOosMetrics = computeBacktestMetrics(offEval.pooledOosTrades);
  const offNoZoneMetrics = computeBacktestMetrics(offEval.pooledOosNoZone);
  const offBootstrap = runSymbolWeekBlockBootstrap(offEval.pooledOosTrades, 2000);
  const offBeatsNoZone = offOosMetrics.expectancyR > offNoZoneMetrics.expectancyR;

  const htfVariants: HtfVariantResult[] = [
    {
      mode: 'off',
      label: 'Off (No HTF Filter)',
      oosMetrics: offOosMetrics,
      noZoneMetrics: offNoZoneMetrics,
      bootstrap: offBootstrap,
      beatsNoZone: offBeatsNoZone,
      beatsOff: false,
      verdictStatus: classifyVerdictStatus(offOosMetrics, offBootstrap, offBeatsNoZone),
    },
  ];

  const variantSpecs: Array<{ mode: 'trend' | 'trend+location'; label: string }> = [
    { mode: 'trend', label: `HTF Trend (${htfInterval})` },
    { mode: 'trend+location', label: `HTF Trend + Location (${htfInterval})` },
  ];

  const hasAnyHtfData = prepared.some((ds) => ds.htfCandles && ds.htfCandles.length >= 20);
  if (hasAnyHtfData && htfInterval !== interval) {
    for (const spec of variantSpecs) {
      const vEval = evalSplit({ ...config, htfFilter: spec.mode });
      const vOos = computeBacktestMetrics(vEval.pooledOosTrades);
      const vNoZone = computeBacktestMetrics(vEval.pooledOosNoZone);
      const vBoot = runSymbolWeekBlockBootstrap(vEval.pooledOosTrades, 2000);
      const vBeatsNoZone = vOos.expectancyR > vNoZone.expectancyR;
      const vBeatsOff =
        vOos.trades > 0 && vOos.expectancyR > offOosMetrics.expectancyR;

      htfVariants.push({
        mode: spec.mode,
        label: spec.label,
        oosMetrics: vOos,
        noZoneMetrics: vNoZone,
        bootstrap: vBoot,
        beatsNoZone: vBeatsNoZone,
        beatsOff: vBeatsOff,
        verdictStatus: classifyVerdictStatus(vOos, vBoot, vBeatsNoZone),
      });
    }
  } else {
    // 1d->1d (no higher timeframe) or HTF dataset not provided: mirror metrics neutrally
    for (const spec of variantSpecs) {
      htfVariants.push({
        mode: spec.mode,
        label: htfInterval === interval ? `${spec.label} (N/A on 1d)` : spec.label,
        oosMetrics: offOosMetrics,
        noZoneMetrics: offNoZoneMetrics,
        bootstrap: offBootstrap,
        beatsNoZone: offBeatsNoZone,
        beatsOff: false,
        verdictStatus: classifyVerdictStatus(offOosMetrics, offBootstrap, offBeatsNoZone),
      });
    }
  }

  const htfSelectionWarning =
    'Multiple-testing caution: comparing 3 HTF filter variants (off, trend, trend+location) on the same out-of-sample split and picking the top performer is itself an in-sample selection step that inflates apparent expectancy. Confirm any winning variant on unseen forward trades.';

  // Base fixed-config verdict uses the baseline ('off' unless explicitly specified)
  const finalEval =
    (config.htfFilter ?? 'off') === 'off' ? offEval : evalSplit(config);
  const pooledInSampleSmc = computeBacktestMetrics(finalEval.pooledIsTrades);
  const pooledOutOfSampleSmc =
    (config.htfFilter ?? 'off') === 'off'
      ? offOosMetrics
      : computeBacktestMetrics(finalEval.pooledOosTrades);
  const pooledInSampleNoZoneBaseline = computeBacktestMetrics(finalEval.pooledIsNoZone);
  const pooledOutOfSampleNoZoneBaseline =
    (config.htfFilter ?? 'off') === 'off'
      ? offNoZoneMetrics
      : computeBacktestMetrics(finalEval.pooledOosNoZone);
  const pooledOutOfSampleIndicatorBaseline = computeBacktestMetrics(finalEval.pooledOosIndicator);

  const bootstrap =
    (config.htfFilter ?? 'off') === 'off'
      ? offBootstrap
      : runSymbolWeekBlockBootstrap(finalEval.pooledOosTrades, 2000);

  const totalSymbolsCount = finalEval.perSymbol.length;
  const profitableSymbolsCount = finalEval.perSymbol.filter(
    (s) => s.outOfSampleSmc.trades > 0 && s.outOfSampleSmc.expectancyR > 0
  ).length;
  const profitableSymbolsPercent =
    totalSymbolsCount > 0
      ? Number(((profitableSymbolsCount / totalSymbolsCount) * 100).toFixed(1))
      : 0;

  let status: MultiSymbolValidationResult['verdict']['status'] = 'No Statistical Edge';
  let headline = 'No statistical edge detected out of sample';
  let explanation = '';

  const beatsNoZone =
    pooledOutOfSampleSmc.expectancyR > pooledOutOfSampleNoZoneBaseline.expectancyR;

  if (pooledOutOfSampleSmc.trades < 30) {
    status = 'Inconclusive';
    headline = `Inconclusive: only ${pooledOutOfSampleSmc.trades} out-of-sample trades (minimum 30 required)`;
    explanation = `Fewer than 30 out-of-sample trades triggered (${pooledOutOfSampleSmc.trades} trades across ${bootstrap.blockCount} symbol-week blocks), so no reliable conclusion can be drawn. Lower the timeframe or add more pairs.`;
  } else if (
    pooledOutOfSampleSmc.trades >= 100 &&
    pooledOutOfSampleSmc.expectancyR > 0 &&
    bootstrap.ciLowR > 0 &&
    beatsNoZone
  ) {
    status = 'Validated Edge';
    headline = `Validated out-of-sample edge (+${pooledOutOfSampleSmc.expectancyR}R across ${pooledOutOfSampleSmc.trades} trades)`;
    explanation = `Across ${pooledOutOfSampleSmc.trades} out-of-sample trades (${bootstrap.blockCount} symbol-ISO-week blocks), SMC delivered a 95% block-bootstrap mean CI of [${bootstrap.ciLowR}R, ${bootstrap.ciHighR}R] with win rate ${pooledOutOfSampleSmc.winRatePercent}% vs. ${pooledOutOfSampleSmc.breakevenWinRatePercent}% breakeven, beating the same-direction no-zone baseline (${pooledOutOfSampleNoZoneBaseline.expectancyR}R). Profitable on ${profitableSymbolsCount}/${totalSymbolsCount} symbols.`;
  } else if (pooledOutOfSampleSmc.expectancyR > 0) {
    status = 'Inconclusive';
    const failedReasons: string[] = [];
    if (pooledOutOfSampleSmc.trades < 100) {
      failedReasons.push(`only ${pooledOutOfSampleSmc.trades} OOS trades (<100 required)`);
    }
    if (bootstrap.ciLowR <= 0) {
      failedReasons.push(`95% bootstrap CI lower bound is ${bootstrap.ciLowR}R (<= 0)`);
    }
    if (!beatsNoZone) {
      failedReasons.push(
        `did not beat same-direction no-zone baseline (${pooledOutOfSampleNoZoneBaseline.expectancyR}R)`
      );
    }
    headline = `Inconclusive: +${pooledOutOfSampleSmc.expectancyR}R OOS did not meet full validation rules`;
    explanation = `Although raw OOS expectancy was +${pooledOutOfSampleSmc.expectancyR}R (win rate ${pooledOutOfSampleSmc.winRatePercent}% vs. ${pooledOutOfSampleSmc.breakevenWinRatePercent}% breakeven, ${profitableSymbolsCount}/${totalSymbolsCount} symbols profitable), edge is unconfirmed because: ${failedReasons.join('; ')}.`;
  } else {
    status = 'No Statistical Edge';
    headline = `No statistical edge (${pooledOutOfSampleSmc.expectancyR}R OOS across ${pooledOutOfSampleSmc.trades} trades)`;
    explanation = `Out-of-sample expectancy was ${pooledOutOfSampleSmc.expectancyR}R (95% bootstrap CI [${bootstrap.ciLowR}R, ${bootstrap.ciHighR}R], win rate ${pooledOutOfSampleSmc.winRatePercent}% vs. ${pooledOutOfSampleSmc.breakevenWinRatePercent}% breakeven) compared to ${pooledOutOfSampleNoZoneBaseline.expectancyR}R for same-direction no-zone and ${pooledOutOfSampleIndicatorBaseline.expectancyR}R for the indicator baseline. Profitable on ${profitableSymbolsCount}/${totalSymbolsCount} symbols.`;
  }

  return {
    symbols: datasets.map((d) => d.symbol),
    interval,
    inSampleRatio,
    totalCandlesAnalyzed: datasets.reduce((acc, d) => acc + d.candles.length, 0),
    perSymbol: finalEval.perSymbol,
    pooledInSampleSmc,
    pooledOutOfSampleSmc,
    pooledInSampleNoZoneBaseline,
    pooledOutOfSampleNoZoneBaseline,
    pooledOutOfSampleIndicatorBaseline,
    bootstrap,
    profitableSymbolsCount,
    totalSymbolsCount,
    profitableSymbolsPercent,
    sweepResults,
    htfVariants,
    htfSelectionWarning,
    assumptions: BACKTEST_ASSUMPTIONS,
    verdict: {
      status,
      headline,
      explanation,
      curveFittingWarning,
    },
  };
}
