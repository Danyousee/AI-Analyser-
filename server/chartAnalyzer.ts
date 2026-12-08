import { GoogleGenAI, Type } from '@google/genai';
import {
  dropStillFormingCandle,
  getMarketKlines,
  resolvePairSymbol,
} from './marketData.ts';
import type {
  AxisCalibration,
  Candle,
  ChartAnalysisResult,
  MarketKlinesResponse,
  Timeframe,
  TradeBias,
} from '../src/types/trading.ts';

const VALID_TIMEFRAMES = new Set<Timeframe>(['5m', '15m', '1h', '4h', '1d']);

export function normalizeTimeframe(tf?: string): Timeframe {
  const lower = (tf || '15m').toLowerCase() as Timeframe;
  return VALID_TIMEFRAMES.has(lower) ? lower : '15m';
}

export function computeOverlayYFromCalibration(
  levelPrice: number,
  calibration: AxisCalibration | null | undefined
): number | null {
  if (!calibration || !Number.isFinite(levelPrice) || levelPrice <= 0) return null;
  const { topAnchorPrice, topAnchorYPercent, bottomAnchorPrice, bottomAnchorYPercent } =
    calibration;

  if (
    !Number.isFinite(topAnchorPrice) ||
    !Number.isFinite(bottomAnchorPrice) ||
    !Number.isFinite(topAnchorYPercent) ||
    !Number.isFinite(bottomAnchorYPercent)
  ) {
    return null;
  }

  if (topAnchorPrice <= bottomAnchorPrice || bottomAnchorYPercent <= topAnchorYPercent) {
    return null;
  }
  if (
    topAnchorYPercent < 0 ||
    topAnchorYPercent > 100 ||
    bottomAnchorYPercent < 0 ||
    bottomAnchorYPercent > 100
  ) {
    return null;
  }

  const priceSpan = topAnchorPrice - bottomAnchorPrice;
  const ySpan = bottomAnchorYPercent - topAnchorYPercent;
  const yPercent = topAnchorYPercent + ((topAnchorPrice - levelPrice) / priceSpan) * ySpan;

  if (!Number.isFinite(yPercent) || yPercent < 0 || yPercent > 100) {
    return null;
  }

  return Number(yPercent.toFixed(2));
}

export function validateAndNormalizeSetup(raw: {
  bias: TradeBias;
  entryPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  allowedRange?: { minLow: number; maxHigh: number; atr: number } | null;
}): {
  bias: TradeBias;
  entryPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  riskRewardRatio: string;
  validationNote: string | null;
} {
  let {
    bias,
    entryPrice,
    entryZoneLow,
    entryZoneHigh,
    stopLoss,
    takeProfit1,
    takeProfit2,
    takeProfit3,
  } = raw;

  if (bias === 'NEUTRAL') {
    return {
      bias: 'NEUTRAL',
      entryPrice: 0,
      entryZoneLow: 0,
      entryZoneHigh: 0,
      stopLoss: 0,
      takeProfit1: 0,
      takeProfit2: 0,
      takeProfit3: 0,
      riskRewardRatio: '—',
      validationNote: null,
    };
  }

  const pricesValid =
    Number.isFinite(entryPrice) &&
    entryPrice > 0 &&
    Number.isFinite(stopLoss) &&
    stopLoss > 0 &&
    Number.isFinite(takeProfit1) &&
    takeProfit1 > 0 &&
    Number.isFinite(takeProfit2) &&
    takeProfit2 > 0 &&
    Number.isFinite(takeProfit3) &&
    takeProfit3 > 0;

  if (!pricesValid) {
    return {
      bias: 'NEUTRAL',
      entryPrice: 0,
      entryZoneLow: 0,
      entryZoneHigh: 0,
      stopLoss: 0,
      takeProfit1: 0,
      takeProfit2: 0,
      takeProfit3: 0,
      riskRewardRatio: '—',
      validationNote: 'Setup downgraded to NEUTRAL because returned price levels were incomplete.',
    };
  }

  const zLo = Number.isFinite(entryZoneLow) && entryZoneLow > 0 ? entryZoneLow : entryPrice;
  const zHi = Number.isFinite(entryZoneHigh) && entryZoneHigh > 0 ? entryZoneHigh : entryPrice;
  entryZoneLow = Math.min(zLo, zHi);
  entryZoneHigh = Math.max(zLo, zHi);

  let validationNote: string | null = null;

  if (bias === 'LONG') {
    const validLong =
      stopLoss < entryPrice &&
      entryPrice < takeProfit1 &&
      takeProfit1 <= takeProfit2 &&
      takeProfit2 <= takeProfit3;
    if (!validLong) {
      bias = 'NEUTRAL';
      validationNote =
        'Setup downgraded to NEUTRAL: returned LONG levels violated SL < Entry < TP1 <= TP2 <= TP3 ordering.';
    }
  } else if (bias === 'SHORT') {
    const validShort =
      stopLoss > entryPrice &&
      entryPrice > takeProfit1 &&
      takeProfit1 >= takeProfit2 &&
      takeProfit2 >= takeProfit3;
    if (!validShort) {
      bias = 'NEUTRAL';
      validationNote =
        'Setup downgraded to NEUTRAL: returned SHORT levels violated SL > Entry > TP1 >= TP2 >= TP3 ordering.';
    }
  }

  // Range plausibility check on live-data path: every level must lie inside supplied candle range +/- 3 ATR
  if ((bias === 'LONG' || bias === 'SHORT') && raw.allowedRange) {
    const margin = Math.max(0, raw.allowedRange.atr * 3);
    const minBound = Math.max(0, raw.allowedRange.minLow - margin);
    const maxBound = raw.allowedRange.maxHigh + margin;
    const levelsToCheck = [entryPrice, stopLoss, takeProfit1, takeProfit2, takeProfit3];
    const outOfRange = levelsToCheck.some((lvl) => lvl < minBound || lvl > maxBound);
    if (outOfRange) {
      bias = 'NEUTRAL';
      validationNote = `Setup downgraded to NEUTRAL: one or more returned levels fell outside supplied candle price range [${minBound.toFixed(4)}, ${maxBound.toFixed(4)}] (candle range ± 3 ATR).`;
    }
  }

  let riskRewardRatio = '—';
  if (bias === 'LONG' || bias === 'SHORT') {
    const risk = Math.abs(entryPrice - stopLoss);
    const reward = Math.abs(takeProfit2 - entryPrice);
    if (risk > 0 && reward > 0) {
      riskRewardRatio = `1:${(reward / risk).toFixed(2)}`;
    }
  } else {
    entryPrice = 0;
    entryZoneLow = 0;
    entryZoneHigh = 0;
    stopLoss = 0;
    takeProfit1 = 0;
    takeProfit2 = 0;
    takeProfit3 = 0;
  }

  return {
    bias,
    entryPrice,
    entryZoneLow,
    entryZoneHigh,
    stopLoss,
    takeProfit1,
    takeProfit2,
    takeProfit3,
    riskRewardRatio,
    validationNote,
  };
}

export function formatLiveDataPromptContext(
  market: MarketKlinesResponse,
  closedCandles: Candle[]
): {
  promptBlock: string;
  lastClosedClose: number;
  atr14: number;
  minLow: number;
  maxHigh: number;
} {
  const last120 = closedCandles.slice(-120);
  const lastIdx = closedCandles.length - 1;
  const lastClosed = closedCandles[lastIdx];
  const lastClosedClose = lastClosed.close;

  const ema20 = market.indicators.ema20[lastIdx];
  const ema50 = market.indicators.ema50[lastIdx];
  const rsi14 = market.indicators.rsi14[lastIdx];
  const macdLine = market.indicators.macdLine[lastIdx];
  const macdSignal = market.indicators.macdSignal[lastIdx];
  const macdHist = market.indicators.macdHistogram[lastIdx];
  const atr14 = market.indicators.atr14[lastIdx] ?? market.signal.atr14 ?? lastClosedClose * 0.015;

  const minLow = Math.min(...last120.map((c) => c.low));
  const maxHigh = Math.max(...last120.map((c) => c.high));

  const candleRows = last120
    .map(
      (c) =>
        `${c.time},${c.open},${c.high},${c.low},${c.close},${Number(c.volume.toFixed(2))}`
    )
    .join('\n');

  const { smc, htfContext } = market;
  const freshObs = smc.orderBlocks
    .filter((o) => o.status === 'fresh' || o.status === 'in-zone')
    .slice(-5);
  const openFvgs = smc.fvgs
    .filter((f) => f.status === 'fresh' || f.status === 'in-zone')
    .slice(-5);
  const unsweptLiq = smc.liquidityPools.filter((p) => !p.swept).slice(-5);

  const obText =
    freshObs.length > 0
      ? freshObs
          .map((o) => `${o.direction.toUpperCase()} OB (${o.status}) [${o.low}-${o.high}]`)
          .join(', ')
      : 'None fresh/in-zone';
  const fvgText =
    openFvgs.length > 0
      ? openFvgs
          .map((f) => `${f.direction.toUpperCase()} FVG (${f.status}) [${f.bottom}-${f.top}]`)
          .join(', ')
      : 'None open';
  const liqText =
    unsweptLiq.length > 0
      ? unsweptLiq
          .map((p) => `${p.type} @ ${p.price} (${p.touches} touches)`)
          .join(', ')
      : 'None unswept';
  const sweepText =
    smc.sweeps.length > 0
      ? smc.sweeps
          .slice(-3)
          .map((s) => `${s.direction.toUpperCase()} sweep @ ${s.levelPrice}`)
          .join(', ')
      : 'None recent';
  const pdText = smc.premiumDiscount
    ? `${smc.premiumDiscount.zone} (${smc.premiumDiscount.positionPercent}%, range=[${smc.premiumDiscount.rangeLow}, ${smc.premiumDiscount.rangeHigh}], eq=${smc.premiumDiscount.equilibrium})`
    : 'N/A';

  const htfBlock = htfContext
    ? [
        `HIGHER-TIMEFRAME CONTEXT (${htfContext.timeframe}):`,
        `- HTF Trend: ${htfContext.trend}`,
        `- HTF Dealing Range Position: ${htfContext.premiumDiscountPosition ?? 'N/A'}${htfContext.positionPercent !== null ? ` (${htfContext.positionPercent}%)` : ''}`,
        `- HTF Last Structure Event: ${htfContext.lastStructureEvent ? `${htfContext.lastStructureEvent.direction} ${htfContext.lastStructureEvent.type} @ ${htfContext.lastStructureEvent.price}` : 'None'}`,
        `- Nearest Fresh HTF Demand Below: ${htfContext.nearestFreshDemandBelow ? `[${htfContext.nearestFreshDemandBelow.low}-${htfContext.nearestFreshDemandBelow.high}]` : 'None'}`,
        `- Nearest Fresh HTF Supply Above: ${htfContext.nearestFreshSupplyAbove ? `[${htfContext.nearestFreshSupplyAbove.low}-${htfContext.nearestFreshSupplyAbove.high}]` : 'None'}`,
      ].join('\n')
    : 'HIGHER-TIMEFRAME CONTEXT: N/A (1d base)';

  const promptBlock = [
    `PRIMARY MARKET DATA (${market.source} · ${market.symbol} · ${market.interval}):`,
    `Last Closed Candle Close: ${lastClosedClose} | Mark/Last Price: ${market.markPrice} | Range (120 closed bars): [${minLow}, ${maxHigh}]`,
    `Indicators on last closed candle: EMA20=${ema20 !== null ? ema20.toFixed(6) : 'N/A'}, EMA50=${ema50 !== null ? ema50.toFixed(6) : 'N/A'}, RSI14=${rsi14 !== null ? rsi14.toFixed(2) : 'N/A'}, MACD_Line=${macdLine !== null ? macdLine.toFixed(6) : 'N/A'}, MACD_Signal=${macdSignal !== null ? macdSignal.toFixed(6) : 'N/A'}, MACD_Hist=${macdHist !== null ? macdHist.toFixed(6) : 'N/A'}, ATR14=${atr14.toFixed(6)}`,
    '',
    `SMC ANALYSIS (${market.symbol} ${market.interval}):`,
    `- Structure Bias: ${smc.structureBias}${smc.lastStructureEvent ? ` | Last Event: ${smc.lastStructureEvent.direction} ${smc.lastStructureEvent.type} @ ${smc.lastStructureEvent.price}` : ''}`,
    `- Premium/Discount: ${pdText}`,
    `- Fresh / In-Zone Order Blocks: ${obText}`,
    `- Open FVGs: ${fvgText}`,
    `- Unswept Liquidity Pools (EQH/EQL): ${liqText}`,
    `- Recent Liquidity Sweeps: ${sweepText}`,
    `- Rule-Based SMC Setup: bias=${smc.setup.bias}, score=${smc.setup.confluenceScore}/10, entry=${smc.setup.entryPrice}, SL=${smc.setup.stopLoss}, TP1=${smc.setup.takeProfit1}, TP2=${smc.setup.takeProfit2}, TP3=${smc.setup.takeProfit3}, R:R=${smc.setup.riskRewardRatio} (${smc.setup.summary})`,
    '',
    htfBlock,
    '',
    `LAST ${last120.length} CLOSED CANDLES (time,o,h,l,c,v):`,
    'time,o,h,l,c,v',
    candleRows,
  ].join('\n');

  return { promptBlock, lastClosedClose, atr14, minLow, maxHigh };
}

const visualIdentifySchema = {
  type: Type.OBJECT,
  properties: {
    detectedSymbol: {
      type: Type.STRING,
      description: 'Crypto pair/ticker visible in chart header or watermark (e.g. BTCUSDT, ETHUSDT, SOLUSDT, or UNKNOWN).',
    },
    detectedTimeframe: {
      type: Type.STRING,
      description: 'Chart timeframe visible on chart header (5m, 15m, 1h, 4h, 1d) or 15m.',
    },
    screenshotObservedPrice: {
      type: Type.NUMBER,
      description: 'Last price highlighted on the chart image right axis (0 if unreadable).',
    },
  },
  required: ['detectedSymbol', 'detectedTimeframe', 'screenshotObservedPrice'],
};

const analysisResponseSchema = {
  type: Type.OBJECT,
  properties: {
    detectedSymbol: {
      type: Type.STRING,
      description: 'Trading symbol (use resolved live pair symbol when live data is provided; otherwise read from chart).',
    },
    detectedTimeframe: {
      type: Type.STRING,
      description: 'Chart timeframe (5m, 15m, 1h, 4h, 1d).',
    },
    priceAxisReadable: {
      type: Type.BOOLEAN,
      description: 'True if the screenshot price scale ticks are visible and legible; false if cropped/missing/unreadable.',
    },
    screenshotObservedSymbol: {
      type: Type.STRING,
      description: 'Symbol text visually read from the screenshot header/watermark (UNKNOWN if unreadable).',
    },
    screenshotObservedTimeframe: {
      type: Type.STRING,
      description: 'Timeframe text visually read from the screenshot (UNKNOWN if unreadable).',
    },
    screenshotObservedPrice: {
      type: Type.NUMBER,
      description: 'Latest candle close or price tag visually observed in the screenshot image (0 if unreadable).',
    },
    confidenceLevel: {
      type: Type.STRING,
      description: 'High, Medium, or Low.',
    },
    chartWarnings: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Actionable warnings about setup quality, missing context, or conflicts.',
    },
    chartCrossCheck: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'List any visible disagreements between the uploaded screenshot and the supplied live market data (symbol/timeframe mismatch, stale price, indicator disagreement, or drawn levels mismatch). Empty array if consistent.',
    },
    currentPrice: {
      type: Type.NUMBER,
      description: 'When live data is provided, MUST equal the exact last closed candle close from the supplied candle rows. Only estimate from image when no live data exists.',
    },
    bias: {
      type: Type.STRING,
      description: 'LONG, SHORT, or NEUTRAL.',
    },
    orderType: {
      type: Type.STRING,
      description: 'Limit, Market, or Breakout Stop.',
    },
    entryPrice: {
      type: Type.NUMBER,
      description: 'Primary entry price chosen strictly from supplied candle/SMC levels when live data exists (0 if NEUTRAL or axis unreadable on screenshot-only).',
    },
    entryZoneLow: {
      type: Type.NUMBER,
      description: 'Lower bound of entry zone.',
    },
    entryZoneHigh: {
      type: Type.NUMBER,
      description: 'Upper bound of entry zone.',
    },
    stopLoss: {
      type: Type.NUMBER,
      description: 'Structural invalidation SL price chosen from supplied candle/SMC data when live data exists.',
    },
    takeProfit1: {
      type: Type.NUMBER,
      description: 'First conservative TP target.',
    },
    takeProfit2: {
      type: Type.NUMBER,
      description: 'Second primary TP target.',
    },
    takeProfit3: {
      type: Type.NUMBER,
      description: 'Third extended TP target.',
    },
    rsiAssessment: {
      type: Type.STRING,
      description: 'Assessment of RSI(14) momentum and divergence.',
    },
    macdAssessment: {
      type: Type.STRING,
      description: 'Assessment of MACD(12,26,9) crossovers and histogram.',
    },
    marketStructure: {
      type: Type.STRING,
      description: 'Analysis of BOS/CHoCH, Order Blocks, FVGs, sweeps, and HTF alignment.',
    },
    keySupportLevels: {
      type: Type.ARRAY,
      items: { type: Type.NUMBER },
      description: '2 to 4 support levels.',
    },
    keyResistanceLevels: {
      type: Type.ARRAY,
      items: { type: Type.NUMBER },
      description: '2 to 4 resistance levels.',
    },
    invalidationReason: {
      type: Type.STRING,
      description: 'Condition that invalidates this setup.',
    },
    executionNotes: {
      type: Type.STRING,
      description: 'Perpetual execution guidance.',
    },
    axisCalibration: {
      type: Type.OBJECT,
      description: 'Two price ticks from the screenshot Y-axis (top and bottom anchors) when visible.',
      properties: {
        topAnchorPrice: { type: Type.NUMBER },
        topAnchorYPercent: { type: Type.NUMBER },
        bottomAnchorPrice: { type: Type.NUMBER },
        bottomAnchorYPercent: { type: Type.NUMBER },
      },
      required: ['topAnchorPrice', 'topAnchorYPercent', 'bottomAnchorPrice', 'bottomAnchorYPercent'],
    },
  },
  required: [
    'detectedSymbol',
    'detectedTimeframe',
    'priceAxisReadable',
    'screenshotObservedSymbol',
    'screenshotObservedTimeframe',
    'screenshotObservedPrice',
    'confidenceLevel',
    'chartWarnings',
    'chartCrossCheck',
    'currentPrice',
    'bias',
    'orderType',
    'entryPrice',
    'entryZoneLow',
    'entryZoneHigh',
    'stopLoss',
    'takeProfit1',
    'takeProfit2',
    'takeProfit3',
    'rsiAssessment',
    'macdAssessment',
    'marketStructure',
    'keySupportLevels',
    'keyResistanceLevels',
    'invalidationReason',
    'executionNotes',
    'axisCalibration',
  ],
};

export interface ModelGenerationCall {
  mimeType: string;
  base64Data: string;
  prompt: string;
  systemInstruction: string;
  responseSchema: unknown;
  phase: 'identify' | 'live-data' | 'screenshot-estimate';
  market?: MarketKlinesResponse | null;
}

export interface AnalyzeChartDeps {
  fetchMarket?: (symbol: string, interval: Timeframe) => Promise<MarketKlinesResponse>;
  generateJson?: (call: ModelGenerationCall) => Promise<Record<string, unknown>>;
}

export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';

const VALID_GEMINI_MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,100}$/;

export function normalizeGeminiModelId(raw?: string): string {
  let cleaned = (raw ?? '').trim();
  // Strip matching or stray quotes/backticks/control whitespace (e.g., copied from .env files)
  cleaned = cleaned.replace(/^["'`]+|["'`]+$/g, '').trim();
  // Strip REST endpoint or resource path prefixes if provided
  cleaned = cleaned
    .replace(/^https?:\/\/[^/]+\/v\d+(?:beta)?\//i, '')
    .replace(/:generateContent$/i, '')
    .replace(/^publishers\/google\//i, '')
    .replace(/^google\//i, '');
  while (/^models\//i.test(cleaned)) {
    cleaned = cleaned.slice('models/'.length);
  }
  cleaned = cleaned.replace(/^\/+|\/+$/g, '').trim();

  if (
    !cleaned ||
    cleaned === 'MY_GEMINI_MODEL' ||
    !VALID_GEMINI_MODEL_RE.test(cleaned)
  ) {
    return DEFAULT_GEMINI_MODEL;
  }
  return cleaned;
}

export function createDefaultGeminiJsonCaller(modelId?: string) {
  const overrideRaw = modelId ?? process.env.GEMINI_MODEL;
  const resolvedModel = normalizeGeminiModelId(overrideRaw);
  return async (call: ModelGenerationCall): Promise<Record<string, unknown>> => {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error(
        'GEMINI_API_KEY is not configured. Please verify your API key in Settings > Secrets.'
      );
    }
    const ai = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const invoke = (model: string) =>
      ai.models.generateContent({
        model,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: call.mimeType,
                data: call.base64Data,
              },
            },
            { text: call.prompt },
          ],
        },
        config: {
          systemInstruction: call.systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: call.responseSchema as never,
        },
      });

    let response;
    try {
      response = await invoke(resolvedModel);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        resolvedModel !== DEFAULT_GEMINI_MODEL &&
        (msg.includes('unexpected model name format') ||
          msg.includes('NOT_FOUND') ||
          msg.includes('INVALID_ARGUMENT'))
      ) {
        response = await invoke(DEFAULT_GEMINI_MODEL);
      } else {
        throw err;
      }
    }

    const rawText = (response.text ?? '')
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    if (!rawText) {
      throw new Error('Model returned an empty analysis response.');
    }
    return JSON.parse(rawText) as Record<string, unknown>;
  };
}

export async function runAnalyzeChartFlow(
  input: {
    base64Data: string;
    mimeType: string;
    symbolHint?: string;
    timeframeHint?: string;
    biasPreference?: 'Auto' | 'Long Bias' | 'Short Bias';
    syncLiveIndicators?: boolean;
  },
  deps: AnalyzeChartDeps = {}
): Promise<ChartAnalysisResult> {
  const fetchMarket = deps.fetchMarket ?? getMarketKlines;
  const generateJson = deps.generateJson ?? createDefaultGeminiJsonCaller();

  const {
    base64Data,
    mimeType,
    symbolHint = '',
    timeframeHint = '',
    biasPreference = 'Auto',
    syncLiveIndicators = true,
  } = input;

  const requestedTf = normalizeTimeframe(timeframeHint || '15m');
  const resolvedHint = resolvePairSymbol(symbolHint);
  let liveMarket: MarketKlinesResponse | null = null;
  let identifiedFromImage: {
    detectedSymbol: string;
    detectedTimeframe: string;
    screenshotObservedPrice: number;
  } | null = null;

  // Step 1: Resolve symbol -> fetch live data upfront if hinted or detected visually
  if (syncLiveIndicators) {
    if (resolvedHint) {
      try {
        liveMarket = await fetchMarket(resolvedHint, requestedTf);
      } catch {
        liveMarket = null;
      }
    }

    if (!liveMarket) {
      try {
        const idRaw = await generateJson({
          mimeType,
          base64Data,
          phase: 'identify',
          systemInstruction:
            'Extract only the chart trading pair symbol, timeframe, and latest visible price from the image. Return strict JSON.',
          prompt: [
            'Identify the crypto symbol (e.g. BTCUSDT, ETHUSDT, SOLUSDT, or UNKNOWN if absent), timeframe (5m, 15m, 1h, 4h, 1d), and the latest visible price on the right-hand axis.',
            timeframeHint ? `Timeframe hint: ${timeframeHint}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
          responseSchema: visualIdentifySchema,
        });

        const detSym = String(idRaw.detectedSymbol || 'UNKNOWN');
        const detTf = String(idRaw.detectedTimeframe || requestedTf);
        const obsPrice = Number(idRaw.screenshotObservedPrice || 0);
        identifiedFromImage = {
          detectedSymbol: detSym,
          detectedTimeframe: detTf,
          screenshotObservedPrice: obsPrice,
        };

        const resolvedDet = resolvePairSymbol(detSym);
        if (resolvedDet) {
          const targetTf = timeframeHint ? requestedTf : normalizeTimeframe(detTf);
          liveMarket = await fetchMarket(resolvedDet, targetTf).catch(() => null);
        }
      } catch {
        liveMarket = null;
      }
    }
  }

  // Step 2A: LIVE-DATA PRIMARY PATH
  if (liveMarket && liveMarket.candles.length >= 20) {
    const closedCandles = dropStillFormingCandle(liveMarket.candles, liveMarket.interval);
    const usableClosed = closedCandles.length >= 20 ? closedCandles : liveMarket.candles;
    const formatted = formatLiveDataPromptContext(liveMarket, usableClosed);

    const prompt = [
      'You are a quantitative crypto perpetuals & Smart Money Concepts (SMC) analyst.',
      'ANALYZE THE SUPPLIED LIVE EXCHANGE DATA AS PRIMARY INPUT. Treat the attached screenshot strictly as a visual cross-check.',
      `User directional preference: ${biasPreference}`,
      '',
      formatted.promptBlock,
      '',
      'CRITICAL RULES (LIVE-DATA PRIMARY MODE):',
      `1. \`currentPrice\` MUST come directly from the supplied data (last closed candle close = ${formatted.lastClosedClose}). NEVER read currentPrice from the screenshot image.`,
      '2. `entryPrice`, `entryZoneLow`, `entryZoneHigh`, `stopLoss`, `takeProfit1`, `takeProfit2`, and `takeProfit3` MUST be chosen from exact price levels supported by the supplied 120 CLOSED candles, order blocks, FVGs, and ATR/SMC context above. NEVER read trade levels off the image Y-axis pixels.',
      '3. Respect the Higher-Timeframe (HTF) context provided above when evaluating directional confluence.',
      '4. Use the uploaded image ONLY as a visual cross-check: record `screenshotObservedSymbol`, `screenshotObservedTimeframe`, and `screenshotObservedPrice` from the pixels, and list ANY discrepancy in `chartCrossCheck` (different symbol/timeframe, stale or offset price, indicator disagreement, or drawn levels that conflict with live data). Return [] if everything matches.',
      '5. If LONG: strictly SL < Entry < TP1 <= TP2 <= TP3. If SHORT: strictly SL > Entry > TP1 >= TP2 >= TP3. If NEUTRAL, set trade levels to 0.',
      '6. Provide `axisCalibration` from the screenshot price axis if clearly visible (or zeros if axis ticks are not visible).',
    ].join('\n');

    const parsed = (await generateJson({
      mimeType,
      base64Data,
      phase: 'live-data',
      market: liveMarket,
      systemInstruction:
        'You are a quantitative crypto perpetuals analyst. Compute currentPrice, entryPrice, stopLoss, and takeProfit targets strictly from the supplied numeric candle and SMC data — never estimate prices from pixels when live data is provided. Output strict JSON.',
      prompt,
      responseSchema: analysisResponseSchema,
    })) as Record<string, unknown>;

    const warnings: string[] = Array.isArray(parsed.chartWarnings)
      ? (parsed.chartWarnings as unknown[]).filter(
          (w): w is string => typeof w === 'string' && w.trim().length > 0
        )
      : [];
    const crossCheck: string[] = Array.isArray(parsed.chartCrossCheck)
      ? (parsed.chartCrossCheck as unknown[]).filter(
          (w): w is string => typeof w === 'string' && w.trim().length > 0
        )
      : [];

    const rawConf = String(parsed.confidenceLevel || 'Medium');
    let confidenceLevel: ChartAnalysisResult['confidenceLevel'] =
      rawConf === 'High' || rawConf === 'Low' ? rawConf : 'Medium';

    const obsSymbol = String(
      parsed.screenshotObservedSymbol || identifiedFromImage?.detectedSymbol || 'UNKNOWN'
    );
    const resolvedObsSym = resolvePairSymbol(obsSymbol);
    if (resolvedHint && resolvedObsSym && resolvedHint !== resolvedObsSym) {
      const msg = `Symbol mismatch: live pair is ${liveMarket.symbol}, while screenshot displays ${obsSymbol}.`;
      if (!crossCheck.includes(msg)) crossCheck.push(msg);
      if (!warnings.includes(msg)) warnings.push(msg);
    } else if (!resolvedHint && resolvedObsSym && resolvedObsSym !== liveMarket.symbol) {
      const msg = `Symbol cross-check: screenshot reads ${obsSymbol} vs live ${liveMarket.symbol}.`;
      if (!crossCheck.includes(msg)) crossCheck.push(msg);
    }

    const obsTf = String(
      parsed.screenshotObservedTimeframe || identifiedFromImage?.detectedTimeframe || ''
    ).toLowerCase();
    if (
      obsTf &&
      obsTf !== 'unknown' &&
      VALID_TIMEFRAMES.has(obsTf as Timeframe) &&
      obsTf !== liveMarket.interval
    ) {
      const msg = `Timeframe mismatch: live data is ${liveMarket.interval}, while screenshot shows ${obsTf}.`;
      if (!crossCheck.includes(msg)) crossCheck.push(msg);
    }

    // Staleness check: |screenshotObservedPrice - liveLastClose| > max(2%, 2 * ATR%)
    const obsPriceRaw = Number(
      parsed.screenshotObservedPrice || identifiedFromImage?.screenshotObservedPrice || 0
    );
    let isStaleScreenshot = false;
    if (Number.isFinite(obsPriceRaw) && obsPriceRaw > 0 && formatted.lastClosedClose > 0) {
      const absDiff = Math.abs(obsPriceRaw - formatted.lastClosedClose);
      const pctDiff = (absDiff / formatted.lastClosedClose) * 100;
      const atrThresholdPrice = Math.max(
        0.02 * formatted.lastClosedClose,
        2 * formatted.atr14
      );
      if (absDiff > atrThresholdPrice) {
        isStaleScreenshot = true;
        confidenceLevel = 'Low';
        const staleMsg = `Screenshot may be stale: screenshot price (${obsPriceRaw}) differs by ${pctDiff.toFixed(2)}% from live closed price (${formatted.lastClosedClose}), exceeding max(2%, 2×ATR).`;
        if (!crossCheck.includes(staleMsg)) crossCheck.unshift(staleMsg);
        if (!warnings.includes(staleMsg)) warnings.unshift(staleMsg);
      }
    }

    const rawBias = String(parsed.bias || 'NEUTRAL').toUpperCase();
    const initialBias: TradeBias =
      rawBias === 'LONG' || rawBias === 'SHORT' ? rawBias : 'NEUTRAL';

    if (biasPreference === 'Long Bias' && initialBias === 'SHORT') {
      warnings.push(
        'Preference conflict: live SMC/indicator analysis favors SHORT, conflicting with your Long Bias preference.'
      );
    } else if (biasPreference === 'Short Bias' && initialBias === 'LONG') {
      warnings.push(
        'Preference conflict: live SMC/indicator analysis favors LONG, conflicting with your Short Bias preference.'
      );
    }

    if (initialBias !== 'NEUTRAL') {
      if (liveMarket.signal.bias !== 'NEUTRAL' && liveMarket.signal.bias !== initialBias) {
        warnings.push(
          `Indicator divergence note: setup is ${initialBias}, while closed-bar RSI/MACD score is ${liveMarket.signal.bias}.`
        );
      }
      if (
        liveMarket.htfContext &&
        liveMarket.htfContext.timeframe !== liveMarket.interval &&
        liveMarket.htfContext.trend !== 'range' &&
        ((initialBias === 'LONG' && liveMarket.htfContext.trend === 'bearish') ||
          (initialBias === 'SHORT' && liveMarket.htfContext.trend === 'bullish'))
      ) {
        warnings.push(
          `HTF counter-trend warning: ${initialBias} setup fights ${liveMarket.htfContext.timeframe} ${liveMarket.htfContext.trend} structure.`
        );
      }
    }

    const validated = validateAndNormalizeSetup({
      bias: initialBias,
      entryPrice: Number(parsed.entryPrice),
      entryZoneLow: Number(parsed.entryZoneLow),
      entryZoneHigh: Number(parsed.entryZoneHigh),
      stopLoss: Number(parsed.stopLoss),
      takeProfit1: Number(parsed.takeProfit1),
      takeProfit2: Number(parsed.takeProfit2),
      takeProfit3: Number(parsed.takeProfit3),
      allowedRange: {
        minLow: formatted.minLow,
        maxHigh: formatted.maxHigh,
        atr: formatted.atr14,
      },
    });

    if (validated.validationNote) {
      confidenceLevel = 'Low';
    }

    const rawOrderType = String(parsed.orderType || 'Limit');
    const normalizedOrderType =
      rawOrderType === 'Market' || rawOrderType === 'Breakout Stop'
        ? rawOrderType
        : 'Limit';

    const calibration =
      !isStaleScreenshot && parsed.axisCalibration
        ? (parsed.axisCalibration as AxisCalibration)
        : null;

    const reportedCurrentPrice = Number(parsed.currentPrice);
    const finalCurrentPrice =
      Number.isFinite(reportedCurrentPrice) && reportedCurrentPrice > 0
        ? reportedCurrentPrice
        : formatted.lastClosedClose;

    return {
      id: `anl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      createdAt: Date.now(),
      source: 'live-data',
      detectedSymbol: liveMarket.symbol,
      detectedTimeframe: liveMarket.interval,
      currentPrice: finalCurrentPrice,
      priceAxisReadable: true,
      confidenceLevel,
      warnings,
      chartCrossCheck: crossCheck,
      bias: validated.bias,
      orderType: normalizedOrderType,
      entryPrice: validated.entryPrice,
      entryZoneLow: validated.entryZoneLow,
      entryZoneHigh: validated.entryZoneHigh,
      stopLoss: validated.stopLoss,
      takeProfit1: validated.takeProfit1,
      takeProfit2: validated.takeProfit2,
      takeProfit3: validated.takeProfit3,
      riskRewardRatio: validated.riskRewardRatio,
      rsiAssessment: String(parsed.rsiAssessment || ''),
      macdAssessment: String(parsed.macdAssessment || ''),
      marketStructure: String(parsed.marketStructure || ''),
      keySupportLevels: Array.isArray(parsed.keySupportLevels)
        ? (parsed.keySupportLevels as number[])
        : [],
      keyResistanceLevels: Array.isArray(parsed.keyResistanceLevels)
        ? (parsed.keyResistanceLevels as number[])
        : [],
      invalidationReason: String(parsed.invalidationReason || ''),
      executionNotes: String(parsed.executionNotes || ''),
      validationNote: validated.validationNote,
      axisCalibration: calibration,
      overlayYPercent:
        validated.bias === 'NEUTRAL' || isStaleScreenshot
          ? { entry: null, stopLoss: null, tp1: null, tp2: null, tp3: null }
          : {
              entry: computeOverlayYFromCalibration(validated.entryPrice, calibration),
              stopLoss: computeOverlayYFromCalibration(validated.stopLoss, calibration),
              tp1: computeOverlayYFromCalibration(validated.takeProfit1, calibration),
              tp2: computeOverlayYFromCalibration(validated.takeProfit2, calibration),
              tp3: computeOverlayYFromCalibration(validated.takeProfit3, calibration),
            },
      liveIndicatorMatch: {
        symbol: liveMarket.symbol,
        interval: liveMarket.interval,
        rsi14: liveMarket.signal.rsiValue,
        macdHistogram: liveMarket.signal.macdHistogram,
        macdState: liveMarket.signal.macdState,
        livePrice: formatted.lastClosedClose,
        smcBias: liveMarket.smc.structureBias,
        smcZone: liveMarket.smc.premiumDiscount?.zone,
        htfTrend: liveMarket.htfContext?.trend,
        htfTimeframe: liveMarket.htfContext?.timeframe,
      },
    };
  }

  // Step 2B: SCREENSHOT-ESTIMATE FALLBACK PATH (no live symbol resolved or live sync disabled)
  const fallbackPrompt = [
    'You are an institutional crypto perpetuals & Smart Money Concepts (SMC) technical analyst.',
    'No live exchange candle feed was available for this token; analyze the uploaded chart screenshot visually.',
    symbolHint
      ? `User-specified token/pair hint: ${symbolHint}`
      : 'Detect the token/pair symbol from the chart header or watermark if visible (otherwise UNKNOWN).',
    timeframeHint
      ? `User-specified timeframe hint: ${timeframeHint}`
      : 'Detect the timeframe from the chart if visible (otherwise 15m).',
    `User directional preference: ${biasPreference}`,
    '',
    'INSTRUCTIONS (SCREENSHOT-ESTIMATE MODE):',
    '1. FIRST verify whether the right-hand price axis is readable (`priceAxisReadable`). If missing, cropped, blurred, or non-chart, set `priceAxisReadable: false`, `bias: "NEUTRAL"`, `confidenceLevel: "Low"`, all price levels to `0`, and explain in `chartWarnings`.',
    '2. When `priceAxisReadable` is true, read the Y-axis tick scale carefully so `currentPrice`, `entryPrice`, `stopLoss`, `takeProfit1/2/3`, and `axisCalibration` accurately match the visible ticks.',
    '3. Evaluate candlestick structure (BOS/CHoCH, Order Blocks, FVGs, Liquidity Sweeps), RSI, and MACD visually.',
    '4. If LONG: strictly SL < Entry < TP1 <= TP2 <= TP3. If SHORT: strictly SL > Entry > TP1 >= TP2 >= TP3.',
    '5. Populate `axisCalibration` with two clear horizontal Y-axis tick prices near top and bottom of the main price pane and their vertical % positions (0=top edge, 100=bottom edge).',
  ].join('\n');

  const parsed = (await generateJson({
    mimeType,
    base64Data,
    phase: 'screenshot-estimate',
    systemInstruction:
      'You are a quantitative crypto perpetuals chart analyst. Return strict JSON matching the schema. Never fabricate price levels if the price axis is unreadable.',
    prompt: fallbackPrompt,
    responseSchema: analysisResponseSchema,
  })) as Record<string, unknown>;

  const warnings: string[] = Array.isArray(parsed.chartWarnings)
    ? (parsed.chartWarnings as unknown[]).filter(
        (w): w is string => typeof w === 'string' && w.trim().length > 0
      )
    : [];
  const crossCheck: string[] = Array.isArray(parsed.chartCrossCheck)
    ? (parsed.chartCrossCheck as unknown[]).filter(
        (w): w is string => typeof w === 'string' && w.trim().length > 0
      )
    : [];

  const rawConf = String(parsed.confidenceLevel || 'Medium');
  const confidenceLevel: ChartAnalysisResult['confidenceLevel'] =
    rawConf === 'High' || rawConf === 'Low' ? rawConf : 'Medium';

  const priceAxisReadable = parsed.priceAxisReadable !== false;
  const rawOrderType = String(parsed.orderType || 'Limit');
  const normalizedOrderType =
    rawOrderType === 'Market' || rawOrderType === 'Breakout Stop'
      ? rawOrderType
      : 'Limit';

  if (!priceAxisReadable) {
    warnings.unshift(
      'Price axis is unreadable or cropped — refusing to generate Entry, Stop Loss, or Take Profit levels. Upload a screenshot with a visible right-hand price scale.'
    );
    return {
      id: `anl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      createdAt: Date.now(),
      source: 'screenshot-estimate',
      detectedSymbol: String(parsed.detectedSymbol || symbolHint || 'UNKNOWN'),
      detectedTimeframe: String(parsed.detectedTimeframe || timeframeHint || 'Unknown'),
      currentPrice: 0,
      priceAxisReadable: false,
      confidenceLevel: 'Low',
      warnings,
      chartCrossCheck: crossCheck,
      bias: 'NEUTRAL',
      orderType: normalizedOrderType,
      entryPrice: 0,
      entryZoneLow: 0,
      entryZoneHigh: 0,
      stopLoss: 0,
      takeProfit1: 0,
      takeProfit2: 0,
      takeProfit3: 0,
      riskRewardRatio: '—',
      rsiAssessment: String(parsed.rsiAssessment || 'Unable to verify against price scale.'),
      macdAssessment: String(parsed.macdAssessment || 'Unable to verify against price scale.'),
      marketStructure: String(parsed.marketStructure || 'Chart price axis unreadable.'),
      keySupportLevels: [],
      keyResistanceLevels: [],
      invalidationReason: 'Price scale unreadable; no trade levels issued.',
      executionNotes: 'Re-upload a full chart screenshot showing the right-hand price axis.',
      validationNote:
        'Level generation refused because the chart price axis could not be read reliably.',
      axisCalibration: null,
      overlayYPercent: { entry: null, stopLoss: null, tp1: null, tp2: null, tp3: null },
      liveIndicatorMatch: null,
    };
  }

  const rawBias = String(parsed.bias || 'NEUTRAL').toUpperCase();
  const initialBias: TradeBias =
    rawBias === 'LONG' || rawBias === 'SHORT' ? rawBias : 'NEUTRAL';

  if (biasPreference === 'Long Bias' && initialBias === 'SHORT') {
    warnings.push(
      'Preference conflict: chart structure favors SHORT, conflicting with your Long Bias preference.'
    );
  } else if (biasPreference === 'Short Bias' && initialBias === 'LONG') {
    warnings.push(
      'Preference conflict: chart structure favors LONG, conflicting with your Short Bias preference.'
    );
  }

  const validated = validateAndNormalizeSetup({
    bias: initialBias,
    entryPrice: Number(parsed.entryPrice),
    entryZoneLow: Number(parsed.entryZoneLow),
    entryZoneHigh: Number(parsed.entryZoneHigh),
    stopLoss: Number(parsed.stopLoss),
    takeProfit1: Number(parsed.takeProfit1),
    takeProfit2: Number(parsed.takeProfit2),
    takeProfit3: Number(parsed.takeProfit3),
  });

  const calibration = (parsed.axisCalibration as AxisCalibration | null) ?? null;

  return {
    id: `anl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
    source: 'screenshot-estimate',
    detectedSymbol: String(parsed.detectedSymbol || symbolHint || 'UNKNOWN'),
    detectedTimeframe: String(parsed.detectedTimeframe || timeframeHint || '15m'),
    currentPrice: Number(parsed.currentPrice || 0),
    priceAxisReadable: true,
    confidenceLevel: validated.validationNote ? 'Low' : confidenceLevel,
    warnings,
    chartCrossCheck: crossCheck,
    bias: validated.bias,
    orderType: normalizedOrderType,
    entryPrice: validated.entryPrice,
    entryZoneLow: validated.entryZoneLow,
    entryZoneHigh: validated.entryZoneHigh,
    stopLoss: validated.stopLoss,
    takeProfit1: validated.takeProfit1,
    takeProfit2: validated.takeProfit2,
    takeProfit3: validated.takeProfit3,
    riskRewardRatio: validated.riskRewardRatio,
    rsiAssessment: String(parsed.rsiAssessment || ''),
    macdAssessment: String(parsed.macdAssessment || ''),
    marketStructure: String(parsed.marketStructure || ''),
    keySupportLevels: Array.isArray(parsed.keySupportLevels)
      ? (parsed.keySupportLevels as number[])
      : [],
    keyResistanceLevels: Array.isArray(parsed.keyResistanceLevels)
      ? (parsed.keyResistanceLevels as number[])
      : [],
    invalidationReason: String(parsed.invalidationReason || ''),
    executionNotes: String(parsed.executionNotes || ''),
    validationNote: validated.validationNote,
    axisCalibration: calibration,
    overlayYPercent:
      validated.bias === 'NEUTRAL'
        ? { entry: null, stopLoss: null, tp1: null, tp2: null, tp3: null }
        : {
            entry: computeOverlayYFromCalibration(validated.entryPrice, calibration),
            stopLoss: computeOverlayYFromCalibration(validated.stopLoss, calibration),
            tp1: computeOverlayYFromCalibration(validated.takeProfit1, calibration),
            tp2: computeOverlayYFromCalibration(validated.takeProfit2, calibration),
            tp3: computeOverlayYFromCalibration(validated.takeProfit3, calibration),
          },
    liveIndicatorMatch: null,
  };
}
