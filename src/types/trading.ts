export type Timeframe = '5m' | '15m' | '1h' | '4h' | '1d';

export type TradeBias = 'LONG' | 'SHORT' | 'NEUTRAL';

export interface Candle {
  time: number; // unix ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface IndicatorSeries {
  ema20: (number | null)[];
  ema50: (number | null)[];
  rsi14: (number | null)[];
  macdLine: (number | null)[];
  macdSignal: (number | null)[];
  macdHistogram: (number | null)[];
  atr14: (number | null)[];
}

export interface LiveSignalSummary {
  bias: TradeBias;
  signalLabel: 'Strong Long' | 'Long' | 'Neutral' | 'Short' | 'Strong Short';
  rsiValue: number | null;
  rsiState: string;
  macdValue: number | null;
  macdSignalValue: number | null;
  macdHistogram: number | null;
  macdState: string;
  divergence: string;
  emaTrend: 'Bullish (EMA20 > EMA50)' | 'Bearish (EMA20 < EMA50)' | 'Flat';
  atr14: number | null;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  riskRewardRatio: string;
  rationale: string;
}

// --- Smart Money Concepts (SMC) Types ---

export interface SmcSwingPoint {
  index: number;
  time: number;
  price: number;
  type: 'high' | 'low';
}

export interface SmcStructureEvent {
  index: number;
  time: number;
  price: number;
  type: 'BOS' | 'CHoCH';
  direction: 'bullish' | 'bearish';
}

export type SmcZoneStatus = 'fresh' | 'in-zone' | 'tested' | 'invalidated';

export interface SmcOrderBlock {
  id: string;
  index: number;
  time: number;
  direction: 'bullish' | 'bearish';
  high: number;
  low: number;
  status: SmcZoneStatus;
  mitigated: boolean;
}

export interface SmcFairValueGap {
  id: string;
  index: number;
  time: number;
  direction: 'bullish' | 'bearish';
  top: number;
  bottom: number;
  status: SmcZoneStatus;
  filled: boolean;
}

export interface SmcLiquidityPool {
  id: string;
  type: 'EQH' | 'EQL';
  price: number;
  touches: number;
  swept: boolean;
}

export interface SmcSweep {
  index: number;
  time: number;
  direction: 'bullish' | 'bearish'; // bullish = swept sell-side low & reclaimed; bearish = swept buy-side high & rejected
  levelPrice: number;
  wickPrice: number;
}

export interface SmcPremiumDiscount {
  rangeHigh: number;
  rangeLow: number;
  equilibrium: number;
  zone: 'Premium' | 'Discount' | 'Equilibrium';
  positionPercent: number; // 0 = rangeLow, 100 = rangeHigh
}

export interface SmcSetup {
  bias: TradeBias;
  confluenceScore: number; // 0 to 10
  maxScore: number;
  zoneTime: number | null;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  riskRewardRatio: string;
  activeFactors: string[];
  summary: string;
}

export interface SmcAnalysis {
  structureBias: 'Bullish' | 'Bearish' | 'Ranging';
  lastStructureEvent: SmcStructureEvent | null;
  swings: SmcSwingPoint[];
  structureEvents: SmcStructureEvent[];
  orderBlocks: SmcOrderBlock[];
  fvgs: SmcFairValueGap[];
  liquidityPools: SmcLiquidityPool[];
  sweeps: SmcSweep[];
  premiumDiscount: SmcPremiumDiscount | null;
  setup: SmcSetup;
}

export type HtfFilterMode = 'off' | 'trend' | 'trend+location';

export interface HtfOrderBlockRef {
  low: number;
  high: number;
  time: number;
  status: SmcZoneStatus;
}

export interface HtfContext {
  timeframe: Timeframe;
  trend: 'bullish' | 'bearish' | 'range';
  premiumDiscountPosition: 'Premium' | 'Discount' | 'Equilibrium' | null;
  positionPercent: number | null;
  lastStructureEvent: SmcStructureEvent | null;
  nearestFreshDemandBelow: HtfOrderBlockRef | null;
  nearestFreshSupplyAbove: HtfOrderBlockRef | null;
  atr14: number | null;
}

export interface MarketKlinesResponse {
  symbol: string;
  interval: Timeframe;
  source: string;
  marketType: 'perpetual' | 'spot';
  fundingRate: number | null;
  markPrice: number;
  change24hPercent: number | null;
  high24h: number | null;
  low24h: number | null;
  volume24hUsd: number | null;
  candles: Candle[];
  indicators: IndicatorSeries;
  signal: LiveSignalSummary;
  smc: SmcAnalysis;
  htfContext: HtfContext | null;
  updatedAt: number;
}

export interface WatchlistTicker {
  symbol: string;
  baseAsset: string;
  markPrice: number;
  change24hPercent: number | null;
  fundingRate: number | null;
  volume24hUsd: number | null;
  rsi14: number | null;
  macdHistogram: number | null;
  signalLabel: 'Strong Long' | 'Long' | 'Neutral' | 'Short' | 'Strong Short';
  bias: TradeBias;
}

export interface AxisCalibration {
  topAnchorPrice: number;
  topAnchorYPercent: number;
  bottomAnchorPrice: number;
  bottomAnchorYPercent: number;
}

export interface ChartAnalysisResult {
  id: string;
  createdAt: number;
  source: 'live-data' | 'screenshot-estimate';
  detectedSymbol: string;
  detectedTimeframe: string;
  currentPrice: number;
  priceAxisReadable: boolean;
  confidenceLevel: 'High' | 'Medium' | 'Low';
  warnings: string[];
  chartCrossCheck?: string[];
  bias: TradeBias;
  orderType: 'Limit' | 'Market' | 'Breakout Stop';
  entryPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  riskRewardRatio: string;
  rsiAssessment: string;
  macdAssessment: string;
  marketStructure: string;
  keySupportLevels: number[];
  keyResistanceLevels: number[];
  invalidationReason: string;
  executionNotes: string;
  validationNote?: string | null;
  axisCalibration?: AxisCalibration | null;
  overlayYPercent: {
    entry: number | null;
    stopLoss: number | null;
    tp1: number | null;
    tp2: number | null;
    tp3: number | null;
  };
  liveIndicatorMatch?: {
    symbol: string;
    interval: string;
    rsi14: number | null;
    macdHistogram: number | null;
    macdState: string;
    livePrice: number;
    smcBias?: string;
    smcZone?: string;
    htfTrend?: string;
    htfTimeframe?: string;
  } | null;
}

export type SavedAnalysisEntry = ChartAnalysisResult;

// --- Backtesting & Validation Types ---

export interface BacktestMetrics {
  trades: number;
  wins: number;
  losses: number;
  winRatePercent: number;
  avgWinR: number;
  avgLossR: number;
  breakevenWinRatePercent: number;
  profitFactor: number;
  expectancyR: number;
  totalReturnPercent: number;
  maxDrawdownPercent: number;
}

export interface BacktestTradeRecord {
  entryTime: number;
  exitTime: number;
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  exitPrice: number;
  outcome: 'TP' | 'SL' | 'BE' | 'TIME' | 'EOD';
  rMultiple: number;
  returnPercent: number;
  confluenceScore: number;
}

export interface EquityCurvePoint {
  time: number;
  smcEquity: number;
  noZoneEquity: number;
  indicatorEquity: number;
}

export interface SingleBacktestResult {
  symbol: string;
  interval: Timeframe;
  source: string;
  candlesLoaded: number;
  htfFilter: HtfFilterMode;
  smcMetrics: BacktestMetrics;
  noZoneBaselineMetrics: BacktestMetrics;
  indicatorBaselineMetrics: BacktestMetrics;
  equityCurve: EquityCurvePoint[];
  recentTrades: BacktestTradeRecord[];
  assumptions: string[];
}

export interface BootstrapInterval {
  meanExpectancyR: number;
  ciLowR: number;
  ciHighR: number;
  profitFactorLow: number;
  profitFactorHigh: number;
  iterations: number;
  blockCount: number;
  blockScheme: string;
}

export interface SweepSettingResult {
  minConfluence: number;
  atrStopMult: number;
  rrTarget: number;
  inSampleExpectancyR: number;
  inSampleProfitFactor: number;
  inSampleTrades: number;
  outOfSampleExpectancyR: number;
  outOfSampleProfitFactor: number;
  outOfSampleTrades: number;
}

export interface PerSymbolValidationSummary {
  symbol: string;
  source: string;
  candlesLoaded: number;
  inSampleSmc: BacktestMetrics;
  outOfSampleSmc: BacktestMetrics;
  outOfSampleNoZoneBaseline: BacktestMetrics;
  outOfSampleIndicatorBaseline: BacktestMetrics;
}

export interface HtfVariantResult {
  mode: HtfFilterMode;
  label: string;
  oosMetrics: BacktestMetrics;
  noZoneMetrics: BacktestMetrics;
  bootstrap: BootstrapInterval;
  beatsNoZone: boolean;
  beatsOff: boolean;
  verdictStatus: 'Validated Edge' | 'Inconclusive' | 'No Statistical Edge';
}

export interface MultiSymbolValidationResult {
  symbols: string[];
  interval: Timeframe;
  inSampleRatio: number;
  totalCandlesAnalyzed: number;
  perSymbol: PerSymbolValidationSummary[];
  pooledInSampleSmc: BacktestMetrics;
  pooledOutOfSampleSmc: BacktestMetrics;
  pooledInSampleNoZoneBaseline: BacktestMetrics;
  pooledOutOfSampleNoZoneBaseline: BacktestMetrics;
  pooledOutOfSampleIndicatorBaseline: BacktestMetrics;
  bootstrap: BootstrapInterval;
  profitableSymbolsCount: number;
  totalSymbolsCount: number;
  profitableSymbolsPercent: number;
  sweepResults: SweepSettingResult[] | null;
  htfVariants: HtfVariantResult[];
  htfSelectionWarning: string | null;
  assumptions: string[];
  verdict: {
    status: 'Validated Edge' | 'Inconclusive' | 'No Statistical Edge';
    headline: string;
    explanation: string;
    curveFittingWarning: string | null;
  };
}

// --- Accuracy Log Types (Part C) ---

export type AnalysisOutcome =
  | 'open'
  | 'expired'
  | 'stopped'
  | 'tp1'
  | 'tp2'
  | 'tp3'
  | 'neutral';

export interface LoggedAnalysisRecord {
  id: string;
  time: number;
  symbol: string;
  interval: Timeframe;
  bias: TradeBias;
  confidence: 'High' | 'Medium' | 'Low';
  entry: number;
  stop: number;
  targets: [number, number, number];
  source: 'live-data' | 'screenshot-estimate';
  outcome: AnalysisOutcome;
  rMultiple: number | null;
  resolvedAt: number | null;
}

export interface AccuracyGroupMetrics {
  key: string;
  label: string;
  total: number;
  open: number;
  expired: number;
  resolvedFilled: number;
  hits: number;
  hitRatePercent: number;
  avgR: number;
  lowSample: boolean; // n < 30
  outcomes: {
    tp1: number;
    tp2: number;
    tp3: number;
    stopped: number;
    expired: number;
  };
}

export interface AccuracySummaryResponse {
  totalLogged: number;
  openCount: number;
  expiredCount: number;
  resolvedFilledCount: number;
  overallHitRatePercent: number;
  overallAvgR: number;
  byConfidence: AccuracyGroupMetrics[];
  bySource: AccuracyGroupMetrics[];
  recentLogs: LoggedAnalysisRecord[];
  updatedAt: number;
}
