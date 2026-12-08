import { computeAllIndicators, generatePerpetualSignal } from '../src/lib/indicators.ts';
import { analyzeSmc, htfContext, htfFor } from '../src/lib/smc.ts';
import type {
  Candle,
  HtfContext,
  MarketKlinesResponse,
  Timeframe,
  WatchlistTicker,
} from '../src/types/trading.ts';

export const WATCHLIST_SYMBOLS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'AVAXUSDT',
  'DOGEUSDT',
  'LINKUSDT',
  'SUIUSDT',
  'ARBUSDT',
] as const;

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const klinesCache = new Map<string, CacheEntry<MarketKlinesResponse>>();
const historicalCache = new Map<string, CacheEntry<{ source: string; candles: Candle[] }>>();
let watchlistCache: CacheEntry<WatchlistTicker[]> | null = null;

export function resolvePairSymbol(rawText: string): string | null {
  if (!rawText) return null;
  let clean = rawText
    .toUpperCase()
    .replace(/\.P$/i, '')
    .replace(/PERP(ETUAL)?/gi, '')
    .replace(/SWAP/gi, '')
    .replace(/[^A-Z0-9]/g, '');

  if (!clean || clean === 'UNKNOWN' || clean.length < 2) return null;

  // Strip common quote currencies to normalize to USDT perpetual pair
  if (clean.endsWith('USDT')) return clean;
  if (clean.endsWith('USDC') || clean.endsWith('BUSD')) {
    return `${clean.slice(0, -4)}USDT`;
  }
  if (clean.endsWith('USD') && clean.length > 4) {
    return `${clean.slice(0, -3)}USDT`;
  }
  return `${clean}USDT`;
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 5500): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'PerpSight/1.0',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

function mapOkxInterval(interval: Timeframe): string {
  switch (interval) {
    case '5m':
      return '5m';
    case '15m':
      return '15m';
    case '1h':
      return '1H';
    case '4h':
      return '4H';
    case '1d':
      return '1D';
  }
}

function mapBybitInterval(interval: Timeframe): string {
  switch (interval) {
    case '5m':
      return '5';
    case '15m':
      return '15';
    case '1h':
      return '60';
    case '4h':
      return '240';
    case '1d':
      return 'D';
  }
}

function toOkxSwapInstId(symbol: string): string {
  const base = symbol.replace(/USDT$/i, '');
  return `${base}-USDT-SWAP`;
}

function mapKrakenPair(symbol: string): string {
  const base = symbol.replace(/USDT$/i, '');
  if (base === 'BTC') return 'XBTUSD';
  if (base === 'DOGE') return 'XDGUSD';
  return `${base}USD`;
}

function mapKrakenInterval(interval: Timeframe): number {
  switch (interval) {
    case '5m':
      return 5;
    case '15m':
      return 15;
    case '1h':
      return 60;
    case '4h':
      return 240;
    case '1d':
      return 1440;
  }
}

interface FeedResult {
  source: string;
  marketType: 'perpetual' | 'spot';
  candles: Candle[];
  fundingRate: number | null;
  markPrice: number;
  change24hPercent: number | null;
  high24h: number | null;
  low24h: number | null;
  volume24hUsd: number | null;
}

async function fetchBinanceKlines(
  symbol: string,
  interval: Timeframe
): Promise<FeedResult> {
  const [rawKlines, ticker24h, premium] = await Promise.all([
    fetchJsonWithTimeout<unknown[][]>(
      `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=200`
    ),
    fetchJsonWithTimeout<{
      lastPrice?: string;
      priceChangePercent?: string;
      highPrice?: string;
      lowPrice?: string;
      quoteVolume?: string;
    }>(`https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=${symbol}`).catch(() => null),
    fetchJsonWithTimeout<{
      markPrice?: string;
      lastFundingRate?: string;
    }>(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${symbol}`).catch(() => null),
  ]);

  if (!Array.isArray(rawKlines) || rawKlines.length < 30) {
    throw new Error('Insufficient Binance klines');
  }

  const candles: Candle[] = rawKlines.map((k) => ({
    time: Number(k[0]),
    open: Number(k[1]),
    high: Number(k[2]),
    low: Number(k[3]),
    close: Number(k[4]),
    volume: Number(k[5]),
  }));

  const lastClose = candles[candles.length - 1].close;

  return {
    source: 'Binance Futures',
    marketType: 'perpetual',
    candles,
    fundingRate: premium?.lastFundingRate ? Number(premium.lastFundingRate) : null,
    markPrice: premium?.markPrice
      ? Number(premium.markPrice)
      : ticker24h?.lastPrice
        ? Number(ticker24h.lastPrice)
        : lastClose,
    change24hPercent: ticker24h?.priceChangePercent ? Number(ticker24h.priceChangePercent) : null,
    high24h: ticker24h?.highPrice ? Number(ticker24h.highPrice) : null,
    low24h: ticker24h?.lowPrice ? Number(ticker24h.lowPrice) : null,
    volume24hUsd: ticker24h?.quoteVolume ? Number(ticker24h.quoteVolume) : null,
  };
}

async function fetchBybitKlines(
  symbol: string,
  interval: Timeframe
): Promise<FeedResult> {
  const bybitInt = mapBybitInterval(interval);
  const [klineResp, tickerResp] = await Promise.all([
    fetchJsonWithTimeout<{
      retCode: number;
      result?: { list?: string[][] };
    }>(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${symbol}&interval=${bybitInt}&limit=200`),
    fetchJsonWithTimeout<{
      retCode: number;
      result?: {
        list?: Array<{
          markPrice?: string;
          lastPrice?: string;
          price24hPcnt?: string;
          highPrice24h?: string;
          lowPrice24h?: string;
          turnover24h?: string;
          fundingRate?: string;
        }>;
      };
    }>(`https://api.bybit.com/v5/market/tickers?category=linear&symbol=${symbol}`).catch(() => null),
  ]);

  const rawList = klineResp.result?.list;
  if (klineResp.retCode !== 0 || !Array.isArray(rawList) || rawList.length < 30) {
    throw new Error('Insufficient Bybit klines');
  }

  // Bybit returns newest first
  const candles: Candle[] = [...rawList]
    .reverse()
    .map((k) => ({
      time: Number(k[0]),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
    }));

  const t = tickerResp?.result?.list?.[0];
  const lastClose = candles[candles.length - 1].close;

  return {
    source: 'Bybit Perpetual',
    marketType: 'perpetual',
    candles,
    fundingRate: t?.fundingRate ? Number(t.fundingRate) : null,
    markPrice: t?.markPrice ? Number(t.markPrice) : t?.lastPrice ? Number(t.lastPrice) : lastClose,
    change24hPercent: t?.price24hPcnt ? Number(t.price24hPcnt) * 100 : null,
    high24h: t?.highPrice24h ? Number(t.highPrice24h) : null,
    low24h: t?.lowPrice24h ? Number(t.lowPrice24h) : null,
    volume24hUsd: t?.turnover24h ? Number(t.turnover24h) : null,
  };
}

async function fetchOkxKlines(
  symbol: string,
  interval: Timeframe
): Promise<FeedResult> {
  const instId = toOkxSwapInstId(symbol);
  const okxBar = mapOkxInterval(interval);
  const [candleResp, tickerResp, fundingResp] = await Promise.all([
    fetchJsonWithTimeout<{ code: string; data?: string[][] }>(
      `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=${okxBar}&limit=200`
    ),
    fetchJsonWithTimeout<{
      code: string;
      data?: Array<{
        last?: string;
        open24h?: string;
        high24h?: string;
        low24h?: string;
        volCcy24h?: string;
      }>;
    }>(`https://www.okx.com/api/v5/market/ticker?instId=${instId}`).catch(() => null),
    fetchJsonWithTimeout<{
      code: string;
      data?: Array<{ fundingRate?: string }>;
    }>(`https://www.okx.com/api/v5/public/funding-rate?instId=${instId}`).catch(() => null),
  ]);

  const rawData = candleResp.data;
  if (candleResp.code !== '0' || !Array.isArray(rawData) || rawData.length < 30) {
    throw new Error('Insufficient OKX klines');
  }

  // OKX returns newest first
  const candles: Candle[] = [...rawData]
    .reverse()
    .map((k) => ({
      time: Number(k[0]),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
    }));

  const t = tickerResp?.data?.[0];
  const lastClose = candles[candles.length - 1].close;
  const open24h = t?.open24h ? Number(t.open24h) : null;
  const change24hPercent =
    open24h && open24h > 0 ? ((lastClose - open24h) / open24h) * 100 : null;

  return {
    source: 'OKX Perpetual Swap',
    marketType: 'perpetual',
    candles,
    fundingRate: fundingResp?.data?.[0]?.fundingRate
      ? Number(fundingResp.data[0].fundingRate)
      : null,
    markPrice: t?.last ? Number(t.last) : lastClose,
    change24hPercent,
    high24h: t?.high24h ? Number(t.high24h) : null,
    low24h: t?.low24h ? Number(t.low24h) : null,
    volume24hUsd: t?.volCcy24h ? Number(t.volCcy24h) * lastClose : null,
  };
}

async function fetchKrakenKlines(
  symbol: string,
  interval: Timeframe
): Promise<FeedResult> {
  const pair = mapKrakenPair(symbol);
  const krakenInt = mapKrakenInterval(interval);
  const resp = await fetchJsonWithTimeout<{
    error: string[];
    result?: Record<string, unknown[][]>;
  }>(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=${krakenInt}`);

  if (resp.error?.length || !resp.result) {
    throw new Error('Kraken OHLC error');
  }

  const pairKey = Object.keys(resp.result).find((k) => k !== 'last');
  const rawList = pairKey ? resp.result[pairKey] : undefined;
  if (!Array.isArray(rawList) || rawList.length < 30) {
    throw new Error('Insufficient Kraken OHLC');
  }

  const candles: Candle[] = rawList.slice(-200).map((k) => ({
    time: Number(k[0]) * 1000,
    open: Number(k[1]),
    high: Number(k[2]),
    low: Number(k[3]),
    close: Number(k[4]),
    volume: Number(k[6]),
  }));

  const lastClose = candles[candles.length - 1].close;

  return {
    source: 'Kraken Spot (Fallback)',
    marketType: 'spot',
    candles,
    fundingRate: null,
    markPrice: lastClose,
    change24hPercent: null,
    high24h: null,
    low24h: null,
    volume24hUsd: null,
  };
}

async function fetchFeedOnly(
  normalizedSymbol: string,
  interval: Timeframe
): Promise<FeedResult> {
  const providers = [fetchBinanceKlines, fetchBybitKlines, fetchOkxKlines, fetchKrakenKlines];
  let lastErr: unknown = null;

  for (const provider of providers) {
    try {
      return await provider(normalizedSymbol, interval);
    } catch (err) {
      lastErr = err;
    }
  }

  throw new Error(
    `Unable to fetch live market data for ${normalizedSymbol}: ${
      lastErr instanceof Error ? lastErr.message : 'Upstream feeds unavailable'
    }`
  );
}

export async function getMarketKlines(
  rawSymbol: string,
  interval: Timeframe
): Promise<MarketKlinesResponse> {
  const symbol = rawSymbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const normalizedSymbol = symbol.endsWith('USDT') ? symbol : `${symbol}USDT`;
  const cacheKey = `${normalizedSymbol}:${interval}`;

  const cached = klinesCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const htfInt = htfFor(interval);
  const [feed, htfFeed] = await Promise.all([
    fetchFeedOnly(normalizedSymbol, interval),
    htfInt !== interval
      ? fetchFeedOnly(normalizedSymbol, htfInt).catch(() => null)
      : Promise.resolve(null),
  ]);

  const indicators = computeAllIndicators(feed.candles);
  const signal = generatePerpetualSignal(feed.candles, indicators);
  const closedLtfCount = feed.candles.length > 30 ? feed.candles.length - 1 : feed.candles.length;
  const refClosePrice = feed.candles[closedLtfCount - 1]?.close ?? feed.markPrice;

  let computedHtf: HtfContext | null = null;
  if (htfInt !== interval && htfFeed && htfFeed.candles.length >= 20) {
    computedHtf = htfContext(htfFeed.candles, refClosePrice, {
      useClosedOnly: true,
      timeframe: htfInt,
    });
  } else if (htfInt === interval) {
    computedHtf = htfContext(feed.candles, refClosePrice, {
      useClosedOnly: true,
      timeframe: htfInt,
      indicators,
    });
  }

  const smc = analyzeSmc(feed.candles, indicators, {
    useClosedOnly: true,
    htfContext: computedHtf,
    ltfInterval: interval,
  });

  const response: MarketKlinesResponse = {
    symbol: normalizedSymbol,
    interval,
    source: feed.source,
    marketType: feed.marketType,
    fundingRate: feed.fundingRate,
    markPrice: feed.markPrice,
    change24hPercent: feed.change24hPercent,
    high24h: feed.high24h,
    low24h: feed.low24h,
    volume24hUsd: feed.volume24hUsd,
    candles: feed.candles,
    indicators,
    signal,
    smc,
    htfContext: computedHtf,
    updatedAt: Date.now(),
  };

  klinesCache.set(cacheKey, {
    data: response,
    expiresAt: Date.now() + 8000,
  });

  return response;
}

async function fetchBinanceHistorical(
  symbol: string,
  interval: Timeframe,
  targetCandles: number
): Promise<{ source: string; candles: Candle[] }> {
  const all: Candle[] = [];
  let endTime: number | undefined = undefined;
  const maxPages = Math.ceil(targetCandles / 1500);

  for (let p = 0; p < maxPages && all.length < targetCandles; p++) {
    const limit = Math.min(1500, targetCandles - all.length);
    const url =
      `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}` +
      (endTime ? `&endTime=${endTime}` : '');
    const raw = await fetchJsonWithTimeout<unknown[][]>(url, 7000);
    if (!Array.isArray(raw) || raw.length === 0) break;

    const page: Candle[] = raw.map((k) => ({
      time: Number(k[0]),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
    }));

    all.unshift(...page);
    endTime = page[0].time - 1;
    if (raw.length < limit) break;
  }

  // Deduplicate & sort ascending
  const dedup = new Map<number, Candle>();
  for (const c of all) dedup.set(c.time, c);
  const candles = Array.from(dedup.values())
    .sort((a, b) => a.time - b.time)
    .slice(-targetCandles);

  if (candles.length < 150) {
    throw new Error('Insufficient Binance historical candles');
  }
  return { source: 'Binance Futures', candles };
}

async function fetchBybitHistorical(
  symbol: string,
  interval: Timeframe,
  targetCandles: number
): Promise<{ source: string; candles: Candle[] }> {
  const bybitInt = mapBybitInterval(interval);
  const all: Candle[] = [];
  let endMs: number | undefined = undefined;
  const maxPages = Math.ceil(targetCandles / 1000);

  for (let p = 0; p < maxPages && all.length < targetCandles; p++) {
    const limit = Math.min(1000, targetCandles - all.length);
    const url =
      `https://api.bybit.com/v5/market/kline?category=linear&symbol=${symbol}&interval=${bybitInt}&limit=${limit}` +
      (endMs ? `&end=${endMs}` : '');
    const resp = await fetchJsonWithTimeout<{
      retCode: number;
      result?: { list?: string[][] };
    }>(url, 7000);

    const list = resp.result?.list;
    if (resp.retCode !== 0 || !Array.isArray(list) || list.length === 0) break;

    const page: Candle[] = [...list].reverse().map((k) => ({
      time: Number(k[0]),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
    }));

    all.unshift(...page);
    endMs = page[0].time - 1;
    if (list.length < limit) break;
  }

  const dedup = new Map<number, Candle>();
  for (const c of all) dedup.set(c.time, c);
  const candles = Array.from(dedup.values())
    .sort((a, b) => a.time - b.time)
    .slice(-targetCandles);

  if (candles.length < 150) {
    throw new Error('Insufficient Bybit historical candles');
  }
  return { source: 'Bybit Perpetual', candles };
}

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

export function dropStillFormingCandle(candles: Candle[], interval: Timeframe): Candle[] {
  if (candles.length <= 1) return candles;
  const last = candles[candles.length - 1];
  const closeMs = last.time + getIntervalMs(interval);
  return Date.now() < closeMs ? candles.slice(0, -1) : candles;
}

export async function getHistoricalKlines(
  rawSymbol: string,
  interval: Timeframe,
  requestedCandles = 4000
): Promise<{ symbol: string; interval: Timeframe; source: string; candles: Candle[] }> {
  const normalizedSymbol = resolvePairSymbol(rawSymbol) || 'BTCUSDT';
  const targetCandles = Math.max(200, Math.min(4000, Math.round(requestedCandles)));
  const cacheKey = `hist:${normalizedSymbol}:${interval}:${targetCandles}`;

  const cached = historicalCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      symbol: normalizedSymbol,
      interval,
      source: cached.data.source,
      candles: cached.data.candles,
    };
  }

  const providers = [fetchBinanceHistorical, fetchBybitHistorical];
  let lastErr: unknown = null;

  for (const provider of providers) {
    try {
      const feed = await provider(normalizedSymbol, interval, targetCandles);
      const closedCandles = dropStillFormingCandle(feed.candles, interval);
      const cleanFeed = { source: feed.source, candles: closedCandles };
      historicalCache.set(cacheKey, {
        data: cleanFeed,
        expiresAt: Date.now() + 120_000,
      });
      return {
        symbol: normalizedSymbol,
        interval,
        source: cleanFeed.source,
        candles: cleanFeed.candles,
      };
    } catch (err) {
      lastErr = err;
    }
  }

  throw new Error(
    `Unable to fetch historical data for ${normalizedSymbol}: ${
      lastErr instanceof Error ? lastErr.message : 'Upstream feeds unavailable'
    }`
  );
}

export async function getHistoricalKlinesWithHtf(
  rawSymbol: string,
  interval: Timeframe,
  requestedCandles = 4000
): Promise<{
  symbol: string;
  interval: Timeframe;
  source: string;
  candles: Candle[];
  htfInterval: Timeframe;
  htfCandles: Candle[];
}> {
  const htfInterval = htfFor(interval);
  const ltfTarget = Math.max(300, Math.min(4000, Math.round(requestedCandles)));

  if (htfInterval === interval) {
    const ltf = await getHistoricalKlines(rawSymbol, interval, ltfTarget);
    return {
      ...ltf,
      htfInterval,
      htfCandles: ltf.candles,
    };
  }

  const htfRatio = getIntervalMs(interval) / getIntervalMs(htfInterval);
  const htfTarget = Math.max(300, Math.min(4000, Math.ceil(ltfTarget * htfRatio) + 180));

  const [ltf, htf] = await Promise.all([
    getHistoricalKlines(rawSymbol, interval, ltfTarget),
    getHistoricalKlines(rawSymbol, htfInterval, htfTarget).catch(() => null),
  ]);

  return {
    ...ltf,
    htfInterval,
    htfCandles: htf ? htf.candles : [],
  };
}

export async function getWatchlistScanner(interval: Timeframe = '15m'): Promise<WatchlistTicker[]> {
  if (watchlistCache && watchlistCache.expiresAt > Date.now()) {
    return watchlistCache.data;
  }

  const settled = await Promise.allSettled(
    WATCHLIST_SYMBOLS.map((sym) => getMarketKlines(sym, interval))
  );

  const tickers: WatchlistTicker[] = [];
  for (const item of settled) {
    if (item.status === 'fulfilled') {
      const d = item.value;
      tickers.push({
        symbol: d.symbol,
        baseAsset: d.symbol.replace(/USDT$/, ''),
        markPrice: d.markPrice,
        change24hPercent: d.change24hPercent,
        fundingRate: d.fundingRate,
        volume24hUsd: d.volume24hUsd,
        rsi14: d.signal.rsiValue,
        macdHistogram: d.signal.macdHistogram,
        signalLabel: d.signal.signalLabel,
        bias: d.signal.bias,
      });
    }
  }

  if (tickers.length > 0) {
    watchlistCache = {
      data: tickers,
      expiresAt: Date.now() + 15000,
    };
  }

  return tickers;
}
