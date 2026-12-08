import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  evaluateOpenAnalyses,
  getAccuracySummary,
  recordAnalysisEntry,
} from './server/accuracyLog.ts';
import {
  normalizeTimeframe,
  runAnalyzeChartFlow,
} from './server/chartAnalyzer.ts';
import {
  getHistoricalKlinesWithHtf,
  getMarketKlines,
  getWatchlistScanner,
  resolvePairSymbol,
} from './server/marketData.ts';
import {
  DEFAULT_SMC_CONFIG,
  runMultiSymbolValidation,
  runSingleWalkForwardBacktest,
} from './src/lib/backtest.ts';
import type { HtfFilterMode } from './src/types/trading.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const VALID_HTF_FILTERS = new Set<HtfFilterMode>(['off', 'trend', 'trend+location']);
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MB decoded limit

// Simple per-IP sliding window rate limiter for the paid Gemini endpoint
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 12;
const analyzeRateMap = new Map<string, number[]>();

function checkAnalyzeRateLimit(clientIp: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_MS;
  const timestamps = (analyzeRateMap.get(clientIp) || []).filter((ts) => ts > windowStart);

  if (timestamps.length >= RATE_LIMIT_MAX_REQUESTS) {
    const oldest = timestamps[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000));
    analyzeRateMap.set(clientIp, timestamps);
    return { allowed: false, retryAfterSec };
  }

  timestamps.push(now);
  analyzeRateMap.set(clientIp, timestamps);
  return { allowed: true, retryAfterSec: 0 };
}

function detectImageMimeFromBuffer(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

function normalizeHtfFilter(mode?: string): HtfFilterMode {
  const clean = String(mode || 'off').toLowerCase() as HtfFilterMode;
  return VALID_HTF_FILTERS.has(clean) ? clean : 'off';
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '6mb' }));

  // Live perpetual market tickers & RSI/MACD watchlist scanner
  app.get('/api/market/tickers', async (req, res) => {
    try {
      const interval = normalizeTimeframe(
        typeof req.query.interval === 'string' ? req.query.interval : '15m'
      );
      const tickers = await getWatchlistScanner(interval);
      res.json({ interval, tickers, updatedAt: Date.now() });
    } catch (error) {
      res.status(502).json({
        error: error instanceof Error ? error.message : 'Failed to load perpetual watchlist.',
      });
    }
  });

  // Live perpetual OHLCV candles + RSI(14), MACD(12,26,9), EMA(20/50), ATR(14), SMC, and HTF context
  app.get('/api/market/klines', async (req, res) => {
    try {
      const symbol =
        typeof req.query.symbol === 'string' && req.query.symbol.trim()
          ? req.query.symbol.trim()
          : 'BTCUSDT';
      const interval = normalizeTimeframe(
        typeof req.query.interval === 'string' ? req.query.interval : '15m'
      );
      const data = await getMarketKlines(symbol, interval);
      res.json(data);
    } catch (error) {
      res.status(502).json({
        error: error instanceof Error ? error.message : 'Failed to fetch market klines.',
      });
    }
  });

  // Single-symbol walk-forward backtest (up to 4000 candles) with HTF filter & baselines
  app.post('/api/backtest/single', async (req, res) => {
    try {
      const {
        symbol = 'BTCUSDT',
        interval = '15m',
        candleLimit = 2500,
        minConfluence = DEFAULT_SMC_CONFIG.minConfluence,
        atrStopMult = DEFAULT_SMC_CONFIG.atrStopMult,
        rrTarget = DEFAULT_SMC_CONFIG.rrTarget,
        htfFilter = 'off',
      } = req.body as {
        symbol?: string;
        interval?: string;
        candleLimit?: number;
        minConfluence?: number;
        atrStopMult?: number;
        rrTarget?: number;
        htfFilter?: string;
      };

      const tf = normalizeTimeframe(interval);
      const normalizedFilter = normalizeHtfFilter(htfFilter);
      const hist = await getHistoricalKlinesWithHtf(symbol, tf, candleLimit);
      const result = runSingleWalkForwardBacktest({
        symbol: hist.symbol,
        interval: tf,
        source: hist.source,
        candles: hist.candles,
        htfCandles: hist.htfCandles,
        htfInterval: hist.htfInterval,
        config: {
          minConfluence: Math.max(2, Math.min(8, Number(minConfluence) || 4)),
          atrStopMult: Math.max(0.8, Math.min(3.0, Number(atrStopMult) || 1.4)),
          rrTarget: Math.max(1.2, Math.min(4.0, Number(rrTarget) || 2.2)),
          htfFilter: normalizedFilter,
        },
      });
      res.json(result);
    } catch (error) {
      res.status(502).json({
        error: error instanceof Error ? error.message : 'Backtest execution failed.',
      });
    }
  });

  // Multi-symbol walk-forward validation across all 3 HTF filter variants (off, trend, trend+location)
  app.post('/api/backtest/validate', async (req, res) => {
    try {
      const {
        symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'],
        interval = '15m',
        candlesPerSymbol = 4000,
        inSampleRatio = 0.7,
        runSweep = false,
      } = req.body as {
        symbols?: string[];
        interval?: string;
        candlesPerSymbol?: number;
        inSampleRatio?: number;
        runSweep?: boolean;
      };

      const cleanSymbols = Array.isArray(symbols)
        ? Array.from(
            new Set(
              symbols
                .map((s) => resolvePairSymbol(String(s)))
                .filter((s): s is string => Boolean(s))
            )
          ).slice(0, 6)
        : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];

      if (cleanSymbols.length === 0) {
        res.status(400).json({ error: 'At least one valid trading symbol is required.' });
        return;
      }

      const tf = normalizeTimeframe(interval);
      const fetched = await Promise.all(
        cleanSymbols.map((sym) => getHistoricalKlinesWithHtf(sym, tf, candlesPerSymbol))
      );

      const clampedRatio = Math.max(0.5, Math.min(0.85, Number(inSampleRatio) || 0.7));
      const validation = runMultiSymbolValidation({
        datasets: fetched.map((f) => ({
          symbol: f.symbol,
          source: f.source,
          candles: f.candles,
          htfCandles: f.htfCandles,
        })),
        interval: tf,
        inSampleRatio: clampedRatio,
        runSweep: Boolean(runSweep),
      });

      res.json(validation);
    } catch (error) {
      res.status(502).json({
        error: error instanceof Error ? error.message : 'Multi-symbol validation failed.',
      });
    }
  });

  // Multimodal chart analyzer: Live-Data Primary when symbol resolves, Screenshot-Estimate fallback otherwise
  app.post('/api/analyze-chart', async (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const rateCheck = checkAnalyzeRateLimit(clientIp);
    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSec));
      res.status(429).json({
        error: `Rate limit exceeded. Please wait ${rateCheck.retryAfterSec}s before analyzing another chart.`,
      });
      return;
    }

    try {
      const {
        imageBase64,
        mimeType = 'image/png',
        symbolHint = '',
        timeframeHint = '',
        biasPreference = 'Auto',
        syncLiveIndicators = true,
      } = req.body as {
        imageBase64?: string;
        mimeType?: string;
        symbolHint?: string;
        timeframeHint?: string;
        biasPreference?: 'Auto' | 'Long Bias' | 'Short Bias';
        syncLiveIndicators?: boolean;
      };

      if (!imageBase64 || typeof imageBase64 !== 'string') {
        res.status(400).json({ error: 'Chart image data is required.' });
        return;
      }

      const declaredMime = String(mimeType).toLowerCase().trim();
      if (!ALLOWED_MIME_TYPES.has(declaredMime)) {
        res.status(400).json({
          error: 'Unsupported image format. Please upload a PNG, JPEG, or WebP chart screenshot.',
        });
        return;
      }

      const dataUrlPrefixMatch = imageBase64.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,/);
      if (dataUrlPrefixMatch && !ALLOWED_MIME_TYPES.has(dataUrlPrefixMatch[1].toLowerCase())) {
        res.status(400).json({
          error: 'Unsupported image data URI format. Allowed: PNG, JPEG, WebP.',
        });
        return;
      }

      const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
      const imageBuffer = Buffer.from(cleanBase64, 'base64');

      if (imageBuffer.byteLength === 0) {
        res.status(400).json({ error: 'Uploaded chart image is empty or invalid base64.' });
        return;
      }

      if (imageBuffer.byteLength > MAX_IMAGE_BYTES) {
        res.status(413).json({
          error: 'Chart image exceeds the 4 MB maximum decoded size. Please upload a smaller or downscaled screenshot.',
        });
        return;
      }

      const detectedMagicMime = detectImageMimeFromBuffer(imageBuffer);
      if (!detectedMagicMime || !ALLOWED_MIME_TYPES.has(detectedMagicMime)) {
        res.status(400).json({
          error: 'File content is not a valid PNG, JPEG, or WebP image.',
        });
        return;
      }

      const result = await runAnalyzeChartFlow({
        base64Data: cleanBase64,
        mimeType: detectedMagicMime,
        symbolHint,
        timeframeHint,
        biasPreference,
        syncLiveIndicators,
      });

      recordAnalysisEntry(result, timeframeHint);
      res.json(result);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Chart analysis failed.';
      const status =
        message.includes('API_KEY') || message.includes('PERMISSION_DENIED')
          ? 403
          : message.includes('RESOURCE_EXHAUSTED')
            ? 429
            : 500;
      res.status(status).json({ error: message });
    }
  });

  // Part C: Accuracy log read & background outcome refresh endpoints
  app.get('/api/accuracy', (_req, res) => {
    try {
      res.json(getAccuracySummary());
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Failed to load accuracy log.',
      });
    }
  });

  app.post('/api/accuracy/refresh', async (_req, res) => {
    try {
      await evaluateOpenAnalyses();
      res.json(getAccuracySummary());
    } catch (error) {
      res.status(502).json({
        error: error instanceof Error ? error.message : 'Failed to evaluate open analyses.',
      });
    }
  });

  // Periodic background job checking open analyses against post-creation closed candles
  const accuracyTimer = setInterval(() => {
    evaluateOpenAnalyses().catch(() => {});
  }, 60_000);
  accuracyTimer.unref();

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PerpSight server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
