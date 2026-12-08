import type { TradeBias } from '../types/trading.ts';

export function formatPrice(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1000) {
    return value.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  if (abs >= 1) {
    return value.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    });
  }
  if (abs >= 0.01) {
    return value.toFixed(5);
  }
  return value.toFixed(7);
}

export function formatCompactUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 1_000_000_000) {
    return `$${(value / 1_000_000_000).toFixed(2)}B`;
  }
  if (Math.abs(value) >= 1_000_000) {
    return `$${(value / 1_000_000).toFixed(2)}M`;
  }
  if (Math.abs(value) >= 1_000) {
    return `$${(value / 1_000).toFixed(1)}K`;
  }
  return `$${value.toFixed(2)}`;
}

export function formatPercent(value: number | null | undefined, signed = true): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const prefix = signed && value > 0 ? '+' : '';
  return `${prefix}${value.toFixed(2)}%`;
}

export function formatCandleTime(timestampMs: number, interval: string): string {
  const d = new Date(timestampMs);
  if (interval === '1d') {
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function calculatePerpPosition(params: {
  accountBalance: number;
  riskPercent: number;
  leverage: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  bias: TradeBias;
}) {
  const {
    accountBalance,
    riskPercent,
    leverage,
    entryPrice,
    stopLoss,
    takeProfit1,
    takeProfit2,
    takeProfit3,
    bias,
  } = params;

  const valid =
    accountBalance > 0 &&
    riskPercent > 0 &&
    leverage >= 1 &&
    entryPrice > 0 &&
    stopLoss > 0 &&
    entryPrice !== stopLoss;

  if (!valid) {
    return {
      isValid: false,
      riskAmountUsd: 0,
      stopDistancePercent: 0,
      positionNotionalUsd: 0,
      tokenQuantity: 0,
      requiredMarginUsd: 0,
      estLiquidationPrice: 0,
      tp1ProfitUsd: 0,
      tp2ProfitUsd: 0,
      tp3ProfitUsd: 0,
      tp1Percent: 0,
      tp2Percent: 0,
      tp3Percent: 0,
      rrToTp2: 0,
    };
  }

  const direction = bias === 'SHORT' ? -1 : 1;
  const riskAmountUsd = accountBalance * (riskPercent / 100);
  const stopDistanceRatio = Math.abs(entryPrice - stopLoss) / entryPrice;
  const stopDistancePercent = stopDistanceRatio * 100;

  const positionNotionalUsd = stopDistanceRatio > 0 ? riskAmountUsd / stopDistanceRatio : 0;
  const tokenQuantity = positionNotionalUsd / entryPrice;
  const requiredMarginUsd = positionNotionalUsd / leverage;

  // Approximate isolated margin liquidation price (0.5% maintenance margin buffer)
  const maintenanceMarginRate = 0.005;
  const liqMoveRatio = Math.max(0.002, 1 / leverage - maintenanceMarginRate);
  const estLiquidationPrice =
    direction === 1
      ? entryPrice * (1 - liqMoveRatio)
      : entryPrice * (1 + liqMoveRatio);

  const calcProfit = (tp: number) => {
    if (!tp || tp <= 0) return { usd: 0, pct: 0 };
    const priceDiff = direction === 1 ? tp - entryPrice : entryPrice - tp;
    const pct = (priceDiff / entryPrice) * 100;
    const usd = tokenQuantity * priceDiff;
    return { usd, pct };
  };

  const p1 = calcProfit(takeProfit1);
  const p2 = calcProfit(takeProfit2);
  const p3 = calcProfit(takeProfit3);

  const rrToTp2 =
    stopDistanceRatio > 0 ? Math.abs(takeProfit2 - entryPrice) / Math.abs(entryPrice - stopLoss) : 0;

  return {
    isValid: true,
    riskAmountUsd,
    stopDistancePercent,
    positionNotionalUsd,
    tokenQuantity,
    requiredMarginUsd,
    estLiquidationPrice,
    tp1ProfitUsd: p1.usd,
    tp2ProfitUsd: p2.usd,
    tp3ProfitUsd: p3.usd,
    tp1Percent: p1.pct,
    tp2Percent: p2.pct,
    tp3Percent: p3.pct,
    rrToTp2,
  };
}
