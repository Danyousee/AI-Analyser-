import React, { useEffect, useState } from 'react';
import { calculatePerpPosition, formatPercent, formatPrice } from '../lib/format.ts';
import type { TradeBias } from '../types/trading.ts';

export interface CalculatorPreset {
  symbol: string;
  bias: TradeBias;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
}

interface PositionCalculatorProps {
  preset: CalculatorPreset | null;
}

export const PositionCalculator: React.FC<PositionCalculatorProps> = ({ preset }) => {
  const [accountBalance, setAccountBalance] = useState<string>('10000');
  const [riskPercent, setRiskPercent] = useState<string>('1.5');
  const [leverage, setLeverage] = useState<number>(10);
  const [bias, setBias] = useState<TradeBias>('LONG');
  const [entryPrice, setEntryPrice] = useState<string>('');
  const [stopLoss, setStopLoss] = useState<string>('');
  const [tp1, setTp1] = useState<string>('');
  const [tp2, setTp2] = useState<string>('');
  const [tp3, setTp3] = useState<string>('');

  useEffect(() => {
    if (!preset) return;
    setBias(preset.bias === 'NEUTRAL' ? 'LONG' : preset.bias);
    setEntryPrice(String(preset.entryPrice));
    setStopLoss(String(preset.stopLoss));
    setTp1(String(preset.takeProfit1));
    setTp2(String(preset.takeProfit2));
    setTp3(String(preset.takeProfit3));
  }, [preset]);

  const metrics = calculatePerpPosition({
    accountBalance: Number(accountBalance),
    riskPercent: Number(riskPercent),
    leverage,
    entryPrice: Number(entryPrice),
    stopLoss: Number(stopLoss),
    takeProfit1: Number(tp1),
    takeProfit2: Number(tp2),
    takeProfit3: Number(tp3),
    bias,
  });

  const liquidationWarning =
    metrics.isValid &&
    ((bias === 'LONG' && metrics.estLiquidationPrice >= Number(stopLoss)) ||
      (bias === 'SHORT' && metrics.estLiquidationPrice <= Number(stopLoss)));

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111622] p-5">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 mb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Perpetual Position & Liquidation Calculator
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {preset ? `Synced with ${preset.symbol} setup` : 'Size perpetual contracts from exact Entry and Stop Loss distance'}
          </p>
        </div>

        <div className="flex items-center gap-1 p-0.5 bg-slate-100 dark:bg-slate-900 rounded-md border border-slate-200 dark:border-slate-800">
          {(['LONG', 'SHORT'] as const).map((side) => (
            <button
              key={side}
              type="button"
              onClick={() => setBias(side)}
              className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap shrink-0 ${
                bias === side
                  ? side === 'LONG'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-rose-600 text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {side}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Inputs */}
        <div className="lg:col-span-6 grid grid-cols-2 sm:grid-cols-3 gap-3">
          <div>
            <label htmlFor="calc-balance" className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
              Account Equity ($)
            </label>
            <input
              id="calc-balance"
              type="number"
              min="1"
              step="any"
              value={accountBalance}
              onChange={(e) => setAccountBalance(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label htmlFor="calc-risk" className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
              Risk Per Trade (%)
            </label>
            <input
              id="calc-risk"
              type="number"
              min="0.1"
              max="25"
              step="0.1"
              value={riskPercent}
              onChange={(e) => setRiskPercent(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="col-span-2 sm:col-span-1">
            <label htmlFor="calc-lev" className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
              Leverage: <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{leverage}x</span>
            </label>
            <input
              id="calc-lev"
              type="range"
              min="1"
              max="50"
              value={leverage}
              onChange={(e) => setLeverage(Number(e.target.value))}
              className="w-full mt-2 accent-blue-600 cursor-pointer"
            />
          </div>

          <div>
            <label htmlFor="calc-entry" className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
              Entry Price
            </label>
            <input
              id="calc-entry"
              type="number"
              step="any"
              value={entryPrice}
              onChange={(e) => setEntryPrice(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label htmlFor="calc-sl" className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
              Stop Loss
            </label>
            <input
              id="calc-sl"
              type="number"
              step="any"
              value={stopLoss}
              onChange={(e) => setStopLoss(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label htmlFor="calc-tp2" className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
              Target (TP2)
            </label>
            <input
              id="calc-tp2"
              type="number"
              step="any"
              value={tp2}
              onChange={(e) => setTp2(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>

        {/* Computed Perpetual Risk Outputs */}
        <div className="lg:col-span-6 grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4 border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 pt-4 lg:pt-0 lg:pl-6">
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Position Size</div>
            <div className="text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {metrics.isValid ? `$${metrics.positionNotionalUsd.toLocaleString('en-US', { maximumFractionDigits: 0 })}` : '—'}
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {metrics.isValid ? `${metrics.tokenQuantity.toFixed(4)} units` : 'Enter Entry & SL'}
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Initial Margin</div>
            <div className="text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {metrics.isValid ? `$${metrics.requiredMarginUsd.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : '—'}
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              at {leverage}x isolated
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Est. Liquidation</div>
            <div
              className={`text-base font-semibold font-mono tabular-nums ${
                liquidationWarning
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              {metrics.isValid ? formatPrice(metrics.estLiquidationPrice) : '—'}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {liquidationWarning ? 'Reduce leverage (before SL)' : 'Beyond stop loss'}
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Max Loss at SL</div>
            <div className="text-sm font-semibold font-mono tabular-nums text-rose-600 dark:text-rose-400">
              {metrics.isValid ? `-$${metrics.riskAmountUsd.toFixed(2)}` : '—'}
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {metrics.isValid ? `${metrics.stopDistancePercent.toFixed(2)}% stop` : '—'}
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Profit at TP2</div>
            <div className="text-sm font-semibold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
              {metrics.isValid ? `+$${metrics.tp2ProfitUsd.toFixed(2)}` : '—'}
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {metrics.isValid ? formatPercent(metrics.tp2Percent) : '—'}
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Risk / Reward</div>
            <div className="text-sm font-semibold font-mono tabular-nums text-blue-600 dark:text-blue-400">
              {metrics.isValid ? `1 : ${metrics.rrToTp2.toFixed(2)}` : '—'}
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {metrics.isValid && Number(tp3) > 0 ? `TP3 +$${metrics.tp3ProfitUsd.toFixed(0)}` : 'To TP2'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
