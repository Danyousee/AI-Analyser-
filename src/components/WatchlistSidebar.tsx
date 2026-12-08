import React, { useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { formatPercent, formatPrice } from '../lib/format.ts';
import type { Timeframe, WatchlistTicker } from '../types/trading.ts';

interface WatchlistSidebarProps {
  tickers: WatchlistTicker[];
  activeSymbol: string;
  scannerTimeframe: Timeframe;
  isLoading: boolean;
  onSelectSymbol: (symbol: string) => void;
  onScannerTimeframeChange: (tf: Timeframe) => void;
  onRefresh: () => void;
}

export const WatchlistSidebar: React.FC<WatchlistSidebarProps> = ({
  tickers,
  activeSymbol,
  scannerTimeframe,
  isLoading,
  onSelectSymbol,
  onScannerTimeframeChange,
  onRefresh,
}) => {
  const [query, setQuery] = useState('');

  const filtered = tickers.filter(
    (t) =>
      t.symbol.toLowerCase().includes(query.trim().toLowerCase()) ||
      t.baseAsset.toLowerCase().includes(query.trim().toLowerCase())
  );

  return (
    <aside className="w-full lg:w-[272px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E131E] flex flex-col">
      <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Perpetual Signal Scanner
          </h2>
          <button
            type="button"
            onClick={onRefresh}
            aria-label="Refresh watchlist signals"
            className="p-1.5 rounded text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Scanner Timeframe Segmented Control */}
        <div className="flex items-center gap-1 p-0.5 bg-slate-100 dark:bg-slate-900 rounded-md border border-slate-200 dark:border-slate-800">
          {(['15m', '1h', '4h'] as const).map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => onScannerTimeframeChange(tf)}
              className={`flex-1 py-1 text-xs font-mono rounded transition-colors whitespace-nowrap shrink-0 ${
                scannerTimeframe === tf
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-semibold shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {tf}
            </button>
          ))}
        </div>

        {/* Search Input */}
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter pair (e.g. BTC, SOL)"
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-md bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </div>

      {/* Dense Watchlist Table Rows */}
      <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
        {isLoading && tickers.length === 0 ? (
          <div className="p-4 space-y-2">
            {Array.from({ length: 8 }).map((_, idx) => (
              <div key={idx} className="h-10 bg-slate-100 dark:bg-slate-900 rounded animate-pulse" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
            No matching perpetual pairs found.
          </div>
        ) : (
          filtered.map((item) => {
            const isSelected = item.symbol === activeSymbol;
            const hasChange = item.change24hPercent !== null;
            const isUp = (item.change24hPercent ?? 0) >= 0;
            const signalColor =
              item.bias === 'LONG'
                ? 'text-emerald-600 dark:text-emerald-400'
                : item.bias === 'SHORT'
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-slate-500 dark:text-slate-400';

            return (
              <button
                key={item.symbol}
                type="button"
                onClick={() => onSelectSymbol(item.symbol)}
                className={`w-full text-left px-4 py-2.5 flex items-center justify-between gap-2 transition-colors ${
                  isSelected
                    ? 'bg-blue-500/10 dark:bg-blue-500/10'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold font-mono text-slate-900 dark:text-slate-100">
                      {item.baseAsset}
                    </span>
                    <span className="text-[11px] font-mono text-slate-400">PERP</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                    <span>RSI {item.rsi14 !== null ? item.rsi14.toFixed(0) : '—'}</span>
                    <span aria-hidden="true">·</span>
                    <span className={signalColor}>{item.signalLabel}</span>
                  </div>
                </div>

                <div className="text-right shrink-0 font-mono tabular-nums">
                  <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                    ${formatPrice(item.markPrice)}
                  </div>
                  <div
                    className={`text-[11px] ${
                      !hasChange
                        ? 'text-slate-400 dark:text-slate-500'
                        : isUp
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {formatPercent(item.change24hPercent)}
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
};
