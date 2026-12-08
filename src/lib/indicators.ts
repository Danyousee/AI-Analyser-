import type { Candle, IndicatorSeries, LiveSignalSummary, TradeBias } from '../types/trading.ts';

export function computeEMA(values: number[], period: number): (number | null)[] {
  const result: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period || period <= 0) return result;

  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += values[i];
  }
  let prevEma = sum / period;
  result[period - 1] = prevEma;

  const multiplier = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    prevEma = (values[i] - prevEma) * multiplier + prevEma;
    result[i] = prevEma;
  }

  return result;
}

export function computeRSI(closes: number[], period = 14): (number | null)[] {
  const result: (number | null)[] = new Array(closes.length).fill(null);
  if (closes.length <= period) return result;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  result[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;

    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;

    if (avgLoss === 0) {
      result[i] = 100;
    } else {
      const rs = avgGain / avgLoss;
      result[i] = 100 - 100 / (1 + rs);
    }
  }

  return result;
}

export function computeMACD(
  closes: number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9
): {
  macdLine: (number | null)[];
  macdSignal: (number | null)[];
  macdHistogram: (number | null)[];
} {
  const fastEma = computeEMA(closes, fastPeriod);
  const slowEma = computeEMA(closes, slowPeriod);

  const macdLine: (number | null)[] = closes.map((_, i) => {
    const f = fastEma[i];
    const s = slowEma[i];
    return f !== null && s !== null ? f - s : null;
  });

  const validMacdValues: number[] = [];
  const validIndices: number[] = [];
  macdLine.forEach((v, idx) => {
    if (v !== null) {
      validMacdValues.push(v);
      validIndices.push(idx);
    }
  });

  const macdSignal: (number | null)[] = new Array(closes.length).fill(null);
  const macdHistogram: (number | null)[] = new Array(closes.length).fill(null);

  if (validMacdValues.length >= signalPeriod) {
    const signalValues = computeEMA(validMacdValues, signalPeriod);
    signalValues.forEach((sigVal, j) => {
      const originalIndex = validIndices[j];
      if (sigVal !== null) {
        macdSignal[originalIndex] = sigVal;
        const macdVal = macdLine[originalIndex];
        if (macdVal !== null) {
          macdHistogram[originalIndex] = macdVal - sigVal;
        }
      }
    });
  }

  return { macdLine, macdSignal, macdHistogram };
}

export function computeATR(candles: Candle[], period = 14): (number | null)[] {
  const result: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length <= period) return result;

  const trueRanges: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const curr = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prevClose),
      Math.abs(curr.low - prevClose)
    );
    trueRanges.push(tr);
  }

  let atrSum = 0;
  for (let i = 1; i <= period; i++) {
    atrSum += trueRanges[i];
  }
  let prevAtr = atrSum / period;
  result[period] = prevAtr;

  for (let i = period + 1; i < candles.length; i++) {
    prevAtr = (prevAtr * (period - 1) + trueRanges[i]) / period;
    result[i] = prevAtr;
  }

  return result;
}

export function computeAllIndicators(candles: Candle[]): IndicatorSeries {
  const closes = candles.map((c) => c.close);
  const ema20 = computeEMA(closes, 20);
  const ema50 = computeEMA(closes, 50);
  const rsi14 = computeRSI(closes, 14);
  const { macdLine, macdSignal, macdHistogram } = computeMACD(closes, 12, 26, 9);
  const atr14 = computeATR(candles, 14);

  return {
    ema20,
    ema50,
    rsi14,
    macdLine,
    macdSignal,
    macdHistogram,
    atr14,
  };
}

function roundPrice(price: number, reference: number): number {
  if (!Number.isFinite(price)) return 0;
  if (reference >= 100) return Number(price.toFixed(2));
  if (reference >= 1) return Number(price.toFixed(4));
  if (reference >= 0.01) return Number(price.toFixed(5));
  return Number(price.toFixed(7));
}

export function classifyRsiState(
  rsi: number | null,
  prevRsi: number | null
): { state: string; scoreDelta: number } {
  if (rsi === null || !Number.isFinite(rsi)) {
    return { state: 'Neutral', scoreDelta: 0 };
  }

  if (rsi < 30) {
    return { state: 'Oversold (<30)', scoreDelta: 2 };
  }
  if (rsi < 45) {
    if (prevRsi !== null && rsi > prevRsi) {
      return { state: 'Bullish Recovery', scoreDelta: 1 };
    }
    return { state: 'Bearish Momentum', scoreDelta: -1 };
  }
  if (rsi < 50) {
    return { state: 'Bearish Bias (45–50)', scoreDelta: -0.5 };
  }
  if (rsi <= 68) {
    if (prevRsi !== null && rsi < prevRsi && rsi > 55) {
      return { state: 'Bearish Pullback', scoreDelta: -0.5 };
    }
    return { state: 'Bullish Momentum', scoreDelta: 1 };
  }
  if (rsi <= 70) {
    if (prevRsi !== null && rsi < prevRsi) {
      return { state: 'Bearish Pullback', scoreDelta: -1 };
    }
    return { state: 'Overbought Watch (68–70)', scoreDelta: -0.5 };
  }
  return { state: 'Overbought (>70)', scoreDelta: -2 };
}

export function generatePerpetualSignal(
  candles: Candle[],
  indicators: IndicatorSeries
): LiveSignalSummary {
  // Exclude the last still-forming candle so signals never repaint mid-bar
  const closedCount = candles.length > 30 ? candles.length - 1 : candles.length;
  const closedCandles = candles.slice(0, closedCount);
  const lastIdx = closedCandles.length - 1;
  const lastCandle = closedCandles[lastIdx];
  const price = lastCandle?.close ?? 0;

  const rsi = indicators.rsi14[lastIdx];
  const prevRsi = lastIdx > 0 ? indicators.rsi14[lastIdx - 1] : null;
  const macd = indicators.macdLine[lastIdx];
  const sig = indicators.macdSignal[lastIdx];
  const hist = indicators.macdHistogram[lastIdx];
  const prevHist = lastIdx > 0 ? indicators.macdHistogram[lastIdx - 1] : null;
  const ema20 = indicators.ema20[lastIdx];
  const ema50 = indicators.ema50[lastIdx];
  const atr = indicators.atr14[lastIdx] ?? price * 0.015;

  let score = 0;

  const rsiCheck = classifyRsiState(rsi, prevRsi);
  const rsiState = rsiCheck.state;
  score += rsiCheck.scoreDelta;

  let macdState = 'Neutral';
  if (macd !== null && sig !== null && hist !== null) {
    if (prevHist !== null && prevHist <= 0 && hist > 0) {
      macdState = 'Bullish Crossover';
      score += 2.5;
    } else if (prevHist !== null && prevHist >= 0 && hist < 0) {
      macdState = 'Bearish Crossover';
      score -= 2.5;
    } else if (hist > 0 && prevHist !== null && hist > prevHist) {
      macdState = 'Bullish Expansion';
      score += 1.5;
    } else if (hist > 0) {
      macdState = 'Bullish Weakening';
      score += 0.5;
    } else if (hist < 0 && prevHist !== null && hist < prevHist) {
      macdState = 'Bearish Expansion';
      score -= 1.5;
    } else {
      macdState = 'Bearish Weakening';
      score -= 0.5;
    }
  }

  let emaTrend: LiveSignalSummary['emaTrend'] = 'Flat';
  if (ema20 !== null && ema50 !== null) {
    if (ema20 > ema50) {
      emaTrend = 'Bullish (EMA20 > EMA50)';
      score += price > ema20 ? 1 : 0.5;
    } else if (ema20 < ema50) {
      emaTrend = 'Bearish (EMA20 < EMA50)';
      score -= price < ema20 ? 1 : 0.5;
    }
  }

  // Check closed-bar RSI divergence across recent 12 closed bars vs prior 14 closed bars
  let divergence = 'None';
  if (closedCandles.length >= 30 && rsi !== null) {
    const closedRsi = indicators.rsi14.slice(0, closedCount);
    const recentSlice = closedCandles.slice(-12);
    const priorSlice = closedCandles.slice(-26, -12);
    const recentLow = Math.min(...recentSlice.map((c) => c.low));
    const priorLow = Math.min(...priorSlice.map((c) => c.low));
    const recentHigh = Math.max(...recentSlice.map((c) => c.high));
    const priorHigh = Math.max(...priorSlice.map((c) => c.high));

    const recentRsiSlice = closedRsi.slice(-12).filter((v): v is number => v !== null);
    const priorRsiSlice = closedRsi.slice(-26, -12).filter((v): v is number => v !== null);

    if (recentRsiSlice.length && priorRsiSlice.length) {
      const minRecentRsi = Math.min(...recentRsiSlice);
      const minPriorRsi = Math.min(...priorRsiSlice);
      const maxRecentRsi = Math.max(...recentRsiSlice);
      const maxPriorRsi = Math.max(...priorRsiSlice);

      if (recentLow < priorLow && minRecentRsi > minPriorRsi + 2) {
        divergence = 'Bullish RSI Divergence';
        score += 1.5;
      } else if (recentHigh > priorHigh && maxRecentRsi < maxPriorRsi - 2) {
        divergence = 'Bearish RSI Divergence';
        score -= 1.5;
      }
    }
  }

  let bias: TradeBias = 'NEUTRAL';
  let signalLabel: LiveSignalSummary['signalLabel'] = 'Neutral';

  if (score >= 3.0) {
    bias = 'LONG';
    signalLabel = 'Strong Long';
  } else if (score >= 1.0) {
    bias = 'LONG';
    signalLabel = 'Long';
  } else if (score <= -3.0) {
    bias = 'SHORT';
    signalLabel = 'Strong Short';
  } else if (score <= -1.0) {
    bias = 'SHORT';
    signalLabel = 'Short';
  }

  // Recent closed swing levels for structural SL placement
  const lookbackCandles = closedCandles.slice(-20);
  const swingLow = Math.min(...lookbackCandles.map((c) => c.low));
  const swingHigh = Math.max(...lookbackCandles.map((c) => c.high));

  let entryPrice = price;
  let stopLoss = 0;
  let takeProfit1 = 0;
  let takeProfit2 = 0;
  let takeProfit3 = 0;
  let riskRewardRatio = '—';

  if (bias === 'LONG') {
    entryPrice =
      ema20 !== null && price > ema20 && price - ema20 < atr * 1.2 ? (price + ema20) / 2 : price;
    const structuralStop = Math.min(swingLow - atr * 0.25, entryPrice - atr * 1.5);
    const maxStop = entryPrice - atr * 2.5;
    stopLoss = Math.max(structuralStop, maxStop);
    const risk = Math.max(entryPrice - stopLoss, atr * 0.8);
    takeProfit1 = entryPrice + risk * 1.5;
    takeProfit2 = entryPrice + risk * 2.5;
    takeProfit3 = entryPrice + risk * 4.0;
    const riskDist = Math.abs(entryPrice - stopLoss);
    const tp2Dist = Math.abs(takeProfit2 - entryPrice);
    riskRewardRatio = riskDist > 0 ? `1:${(tp2Dist / riskDist).toFixed(2)}` : '—';
  } else if (bias === 'SHORT') {
    entryPrice =
      ema20 !== null && price < ema20 && ema20 - price < atr * 1.2 ? (price + ema20) / 2 : price;
    const structuralStop = Math.max(swingHigh + atr * 0.25, entryPrice + atr * 1.5);
    const maxStop = entryPrice + atr * 2.5;
    stopLoss = Math.min(structuralStop, maxStop);
    const risk = Math.max(stopLoss - entryPrice, atr * 0.8);
    takeProfit1 = entryPrice - risk * 1.5;
    takeProfit2 = entryPrice - risk * 2.5;
    takeProfit3 = entryPrice - risk * 4.0;
    const riskDist = Math.abs(entryPrice - stopLoss);
    const tp2Dist = Math.abs(takeProfit2 - entryPrice);
    riskRewardRatio = riskDist > 0 ? `1:${(tp2Dist / riskDist).toFixed(2)}` : '—';
  }

  const rsiText = rsi !== null ? `RSI(14) at ${rsi.toFixed(1)} (${rsiState})` : 'RSI(14) warming up';
  const macdText =
    hist !== null ? `MACD histogram ${hist >= 0 ? '+' : ''}${hist.toFixed(4)} (${macdState})` : 'MACD warming up';
  const divText = divergence !== 'None' ? ` · ${divergence} detected` : '';

  return {
    bias,
    signalLabel,
    rsiValue: rsi !== null ? Number(rsi.toFixed(2)) : null,
    rsiState,
    macdValue: macd !== null ? Number(macd.toFixed(6)) : null,
    macdSignalValue: sig !== null ? Number(sig.toFixed(6)) : null,
    macdHistogram: hist !== null ? Number(hist.toFixed(6)) : null,
    macdState,
    divergence,
    emaTrend,
    atr14: atr !== null ? roundPrice(atr, price) : null,
    entryPrice: roundPrice(entryPrice, price),
    stopLoss: stopLoss > 0 ? roundPrice(stopLoss, price) : 0,
    takeProfit1: takeProfit1 > 0 ? roundPrice(takeProfit1, price) : 0,
    takeProfit2: takeProfit2 > 0 ? roundPrice(takeProfit2, price) : 0,
    takeProfit3: takeProfit3 > 0 ? roundPrice(takeProfit3, price) : 0,
    riskRewardRatio,
    rationale: `${rsiText} · ${macdText} · ${emaTrend}${divText}. Computed on closed candles only with 14-period ATR and 20-bar swing structure.`,
  };
}
