import fs from 'node:fs';
import path from 'node:path';
import { getHistoricalKlines, getIntervalMs, resolvePairSymbol } from './marketData.ts';
import type {
  AccuracyGroupMetrics,
  AccuracySummaryResponse,
  AnalysisOutcome,
  Candle,
  ChartAnalysisResult,
  LoggedAnalysisRecord,
  Timeframe,
} from '../src/types/trading.ts';

const MAX_LOG_RECORDS = 500;
const LIMIT_ORDER_TTL_BARS = 12;
const MAX_HOLD_BARS = 60;
const ROUND_TRIP_COST_RATIO = 0.0008;

export const DEFAULT_ANALYSES_FILE = path.resolve(process.cwd(), 'data', 'analyses.json');

function ensureDirectory(filePath: string) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function readAnalysesLog(filePath = DEFAULT_ANALYSES_FILE): LoggedAnalysisRecord[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LoggedAnalysisRecord[]) : [];
  } catch {
    return [];
  }
}

export function writeAnalysesLog(
  records: LoggedAnalysisRecord[],
  filePath = DEFAULT_ANALYSES_FILE
): void {
  ensureDirectory(filePath);
  const capped = records.slice(0, MAX_LOG_RECORDS);
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(capped, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function normalizeTimeframeSafe(tf: string): Timeframe {
  const lower = String(tf || '15m').toLowerCase();
  if (
    lower === '5m' ||
    lower === '15m' ||
    lower === '1h' ||
    lower === '4h' ||
    lower === '1d'
  ) {
    return lower;
  }
  return '15m';
}

export function recordAnalysisEntry(
  result: ChartAnalysisResult,
  requestedTimeframe?: string,
  filePath = DEFAULT_ANALYSES_FILE
): LoggedAnalysisRecord {
  const interval = normalizeTimeframeSafe(
    result.liveIndicatorMatch?.interval || result.detectedTimeframe || requestedTimeframe || '15m'
  );
  const resolvedSymbol =
    result.liveIndicatorMatch?.symbol ||
    resolvePairSymbol(result.detectedSymbol) ||
    result.detectedSymbol ||
    'UNKNOWN';

  const isActionable =
    result.priceAxisReadable !== false &&
    (result.bias === 'LONG' || result.bias === 'SHORT') &&
    result.entryPrice > 0 &&
    result.stopLoss > 0 &&
    result.takeProfit1 > 0;

  const entry: LoggedAnalysisRecord = {
    id: result.id,
    time: result.createdAt || Date.now(),
    symbol: resolvedSymbol,
    interval,
    bias: result.bias,
    confidence: result.confidenceLevel,
    entry: result.entryPrice,
    stop: result.stopLoss,
    targets: [result.takeProfit1, result.takeProfit2, result.takeProfit3],
    source: result.source,
    outcome: isActionable ? 'open' : 'neutral',
    rMultiple: null,
    resolvedAt: isActionable ? null : result.createdAt || Date.now(),
  };

  const current = readAnalysesLog(filePath).filter((r) => r.id !== entry.id);
  current.unshift(entry);
  writeAnalysesLog(current, filePath);
  return entry;
}

export function evaluateRecordAgainstCandles(
  record: LoggedAnalysisRecord,
  candles: Candle[]
): LoggedAnalysisRecord {
  if (record.outcome !== 'open') return record;
  if (
    (record.bias !== 'LONG' && record.bias !== 'SHORT') ||
    record.entry <= 0 ||
    record.stop <= 0 ||
    record.targets[0] <= 0
  ) {
    return { ...record, outcome: 'neutral', resolvedAt: Date.now() };
  }

  const barMs = getIntervalMs(record.interval);
  // Only evaluate closed bars that opened strictly after record.time
  const futureBars = candles
    .filter((c) => c.time > record.time)
    .sort((a, b) => a.time - b.time);

  if (futureBars.length === 0) return record;

  const isLong = record.bias === 'LONG';
  const entry = record.entry;
  const initialStop = record.stop;
  const [tp1, tp2, tp3] = record.targets;
  const riskDist = Math.abs(entry - initialStop);
  if (riskDist <= 0) {
    return { ...record, outcome: 'neutral', resolvedAt: Date.now() };
  }

  const feeR = (entry * ROUND_TRIP_COST_RATIO) / riskDist;

  let filled = false;
  let waitingBars = 0;
  let barsHeld = 0;
  let currentStop = initialStop;
  let remainingSize = 1.0;
  let realizedGrossR = 0;
  let tp1Hit = false;
  let tp2Hit = false;

  for (const bar of futureBars) {
    if (!filled) {
      const tradesThroughEntry = bar.low <= entry && bar.high >= entry;
      if (tradesThroughEntry) {
        filled = true;
        // Conservative: on the fill candle, check ONLY stop loss
        const fillStopHit = isLong ? bar.low <= initialStop : bar.high >= initialStop;
        if (fillStopHit) {
          const netR = -1.0 - feeR;
          return {
            ...record,
            outcome: 'stopped',
            rMultiple: Number(netR.toFixed(3)),
            resolvedAt: bar.time + barMs,
          };
        }
        continue;
      }

      const closedBeyondStop = isLong ? bar.close < initialStop : bar.close > initialStop;
      waitingBars++;
      if (closedBeyondStop || waitingBars >= LIMIT_ORDER_TTL_BARS) {
        return {
          ...record,
          outcome: 'expired',
          rMultiple: 0,
          resolvedAt: bar.time + barMs,
        };
      }
      continue;
    }

    // Open position management (same conservative rules as backtest.ts)
    barsHeld++;
    let resolvedOutcome: AnalysisOutcome | null = null;

    if (isLong) {
      if (bar.low <= currentStop) {
        realizedGrossR += remainingSize * ((currentStop - entry) / riskDist);
        remainingSize = 0;
        resolvedOutcome = tp2Hit ? 'tp2' : tp1Hit ? 'tp1' : 'stopped';
      } else {
        if (!tp1Hit && bar.high >= tp1) {
          realizedGrossR += 0.4 * ((tp1 - entry) / riskDist);
          remainingSize = Math.max(0, remainingSize - 0.4);
          tp1Hit = true;
          currentStop = entry;
        }
        if (tp1Hit && !tp2Hit && remainingSize > 0 && bar.high >= tp2 && bar.low > currentStop) {
          realizedGrossR += 0.3 * ((tp2 - entry) / riskDist);
          remainingSize = Math.max(0, remainingSize - 0.3);
          tp2Hit = true;
        }
        if (tp2Hit && remainingSize > 1e-6 && bar.high >= tp3 && bar.low > currentStop) {
          realizedGrossR += remainingSize * ((tp3 - entry) / riskDist);
          remainingSize = 0;
          resolvedOutcome = 'tp3';
        }
      }
    } else {
      if (bar.high >= currentStop) {
        realizedGrossR += remainingSize * ((entry - currentStop) / riskDist);
        remainingSize = 0;
        resolvedOutcome = tp2Hit ? 'tp2' : tp1Hit ? 'tp1' : 'stopped';
      } else {
        if (!tp1Hit && bar.low <= tp1) {
          realizedGrossR += 0.4 * ((entry - tp1) / riskDist);
          remainingSize = Math.max(0, remainingSize - 0.4);
          tp1Hit = true;
          currentStop = entry;
        }
        if (tp1Hit && !tp2Hit && remainingSize > 0 && bar.low <= tp2 && bar.high < currentStop) {
          realizedGrossR += 0.3 * ((entry - tp2) / riskDist);
          remainingSize = Math.max(0, remainingSize - 0.3);
          tp2Hit = true;
        }
        if (tp2Hit && remainingSize > 1e-6 && bar.low <= tp3 && bar.high < currentStop) {
          realizedGrossR += remainingSize * ((entry - tp3) / riskDist);
          remainingSize = 0;
          resolvedOutcome = 'tp3';
        }
      }
    }

    if (resolvedOutcome !== null) {
      const netR = realizedGrossR - feeR;
      return {
        ...record,
        outcome: resolvedOutcome,
        rMultiple: Number(netR.toFixed(3)),
        resolvedAt: bar.time + barMs,
      };
    }

    if (barsHeld >= MAX_HOLD_BARS && remainingSize > 1e-6) {
      const diff = isLong ? bar.close - entry : entry - bar.close;
      realizedGrossR += remainingSize * (diff / riskDist);
      remainingSize = 0;
      const netR = realizedGrossR - feeR;
      const timeoutOutcome: AnalysisOutcome = tp2Hit
        ? 'tp2'
        : tp1Hit
          ? 'tp1'
          : netR < 0
            ? 'stopped'
            : 'expired';
      return {
        ...record,
        outcome: timeoutOutcome,
        rMultiple: Number(netR.toFixed(3)),
        resolvedAt: bar.time + barMs,
      };
    }
  }

  return record;
}

let evalInFlight: Promise<LoggedAnalysisRecord[]> | null = null;

export async function evaluateOpenAnalyses(
  filePath = DEFAULT_ANALYSES_FILE
): Promise<LoggedAnalysisRecord[]> {
  if (evalInFlight) return evalInFlight;

  evalInFlight = (async () => {
    try {
      const records = readAnalysesLog(filePath);
      const openOnes = records.filter((r) => r.outcome === 'open');
      if (openOnes.length === 0) return records;

      // Group needed (symbol, interval) pairs so we fetch each feed once
      const pairKeys = new Map<string, { symbol: string; interval: Timeframe; candleCount: number }>();
      const now = Date.now();

      for (const r of openOnes) {
        const resolvedSym = resolvePairSymbol(r.symbol);
        if (!resolvedSym) continue;
        const barMs = getIntervalMs(r.interval);
        const barsSince = Math.ceil((now - r.time) / barMs) + 12;
        if (barsSince < 2) continue;
        const needed = Math.min(4000, Math.max(200, barsSince));
        const key = `${resolvedSym}:${r.interval}`;
        const existing = pairKeys.get(key);
        if (!existing || needed > existing.candleCount) {
          pairKeys.set(key, { symbol: resolvedSym, interval: r.interval, candleCount: needed });
        }
      }

      const candleMap = new Map<string, Candle[]>();
      await Promise.all(
        Array.from(pairKeys.entries()).map(async ([key, req]) => {
          try {
            const hist = await getHistoricalKlines(req.symbol, req.interval, req.candleCount);
            candleMap.set(key, hist.candles);
          } catch {
            // Skip unknown or temporarily unreachable symbols quietly
          }
        })
      );

      let changed = false;
      const updated = records.map((rec) => {
        if (rec.outcome !== 'open') return rec;
        const sym = resolvePairSymbol(rec.symbol);
        if (!sym) return rec;
        const candles = candleMap.get(`${sym}:${rec.interval}`);
        if (!candles || candles.length === 0) return rec;
        const nextRec = evaluateRecordAgainstCandles(rec, candles);
        if (nextRec.outcome !== rec.outcome) {
          changed = true;
        }
        return nextRec;
      });

      if (changed) {
        writeAnalysesLog(updated, filePath);
      }

      return updated;
    } finally {
      evalInFlight = null;
    }
  })();

  return evalInFlight;
}

function summarizeGroup(
  key: string,
  label: string,
  items: LoggedAnalysisRecord[]
): AccuracyGroupMetrics {
  const actionable = items.filter((r) => r.outcome !== 'neutral');
  const open = actionable.filter((r) => r.outcome === 'open').length;
  const expired = actionable.filter((r) => r.outcome === 'expired').length;
  const tp1 = actionable.filter((r) => r.outcome === 'tp1').length;
  const tp2 = actionable.filter((r) => r.outcome === 'tp2').length;
  const tp3 = actionable.filter((r) => r.outcome === 'tp3').length;
  const stopped = actionable.filter((r) => r.outcome === 'stopped').length;

  const filled = actionable.filter(
    (r) =>
      r.outcome === 'tp1' ||
      r.outcome === 'tp2' ||
      r.outcome === 'tp3' ||
      r.outcome === 'stopped'
  );
  const hits = filled.filter(
    (r) => r.outcome === 'tp1' || r.outcome === 'tp2' || r.outcome === 'tp3'
  ).length;
  const rValues = filled
    .map((r) => r.rMultiple)
    .filter((v): v is number => v !== null && Number.isFinite(v));

  const hitRatePercent =
    filled.length > 0 ? Number(((hits / filled.length) * 100).toFixed(1)) : 0;
  const avgR =
    rValues.length > 0
      ? Number((rValues.reduce((acc, v) => acc + v, 0) / rValues.length).toFixed(3))
      : 0;

  return {
    key,
    label,
    total: actionable.length,
    open,
    expired,
    resolvedFilled: filled.length,
    hits,
    hitRatePercent,
    avgR,
    lowSample: filled.length < 30,
    outcomes: {
      tp1,
      tp2,
      tp3,
      stopped,
      expired,
    },
  };
}

export function getAccuracySummary(
  filePath = DEFAULT_ANALYSES_FILE
): AccuracySummaryResponse {
  const records = readAnalysesLog(filePath);
  const overall = summarizeGroup('all', 'All Logged Setups', records);

  const byConfidence: AccuracyGroupMetrics[] = (['High', 'Medium', 'Low'] as const).map(
    (conf) =>
      summarizeGroup(
        conf,
        `${conf} Confidence`,
        records.filter((r) => r.confidence === conf)
      )
  );

  const bySource: AccuracyGroupMetrics[] = [
    summarizeGroup(
      'live-data',
      'Live Exchange Data',
      records.filter((r) => r.source === 'live-data')
    ),
    summarizeGroup(
      'screenshot-estimate',
      'Screenshot Estimate',
      records.filter((r) => r.source === 'screenshot-estimate')
    ),
  ];

  return {
    totalLogged: records.length,
    openCount: overall.open,
    expiredCount: overall.expired,
    resolvedFilledCount: overall.resolvedFilled,
    overallHitRatePercent: overall.hitRatePercent,
    overallAvgR: overall.avgR,
    byConfidence,
    bySource,
    recentLogs: records.slice(0, 25),
    updatedAt: Date.now(),
  };
}
