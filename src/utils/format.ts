import type { Trade } from '../types';

export function getDecimalsFromStep(step: number, fallback = 2, max = 8): number {
  if (!Number.isFinite(step) || step <= 0) return fallback;
  if (step >= 1) return 0;
  const decimals = Math.ceil(-Math.log10(step) - 1e-9);
  return Math.min(max, Math.max(0, decimals));
}

export function formatPrice(value: number, tickSize = 0.01): string {
  if (!Number.isFinite(value)) return '—';
  const decimals = Math.max(2, getDecimalsFromStep(tickSize, 2, 8));
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatQty(value: number, stepSize = 0.00001): string {
  if (!Number.isFinite(value)) return '—';
  const decimals = getDecimalsFromStep(stepSize, 5, 8);
  return value.toLocaleString('en-US', {
    minimumFractionDigits: Math.min(decimals, 4),
    maximumFractionDigits: decimals,
  });
}

export function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return value < 0 ? `-$${formatted}` : `$${formatted}`;
}

export function formatSignedUsd(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (value > 0) return `+$${formatted}`;
  if (value < 0) return `-$${formatted}`;
  return `$0.00`;
}

export function formatSignedPct(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const prefix = value > 0 ? '+' : '';
  return `${prefix}${value.toFixed(2)}%`;
}

export function formatPct(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return `${value.toFixed(2)}%`;
}

export function formatUtcTimestamp(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

export function getDefaultDateRange(daysBack = 90): { startDate: string; endDate: string } {
  const now = new Date();
  const endUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const startUtc = new Date(endUtc.getTime() - daysBack * 86_400_000);
  return {
    startDate: startUtc.toISOString().slice(0, 10),
    endDate: endUtc.toISOString().slice(0, 10),
  };
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildTradesCsv(trades: readonly Trade[], symbol: string): string {
  const headers = [
    'Trade #',
    'Symbol',
    'Entry Time (UTC)',
    'Entry Price',
    'Exit Time (UTC)',
    'Exit Price',
    'Quantity',
    'Gross PnL (USDT)',
    'Fees + Slippage (USDT)',
    'Net PnL (USDT)',
    'Net PnL (%)',
    'Exit Reason',
  ];

  const rows = trades.map((t) => [
    t.id,
    t.symbol ?? symbol,
    formatUtcTimestamp(t.entryTime),
    t.entryPrice.toFixed(8),
    formatUtcTimestamp(t.exitTime),
    t.exitPrice.toFixed(8),
    t.quantity.toFixed(8),
    t.grossPnl.toFixed(4),
    t.feesAndSlippage.toFixed(4),
    t.netPnl.toFixed(4),
    t.netPnlPct.toFixed(4),
    t.exitReason,
  ]);

  return [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n');
}
