import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type LogicalRange,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import type { BacktestResult, ExecutionMarker, Trade } from '../types';
import {
  formatPct,
  formatPrice,
  formatQty,
  formatSignedPct,
  formatSignedUsd,
  formatUsd,
  formatUtcTimestamp,
  getDecimalsFromStep,
} from '../utils/format';

interface BacktestChartProps {
  result: BacktestResult;
  focusedTrade: Trade | null;
  splitLineTime?: number | null;
}

interface HoverReadout {
  timeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  equity: number;
  drawdownPct: number;
  barMarkers: ExecutionMarker[];
}

export const BacktestChart: React.FC<BacktestChartProps> = ({
  result,
  focusedTrade,
  splitLineTime = null,
}) => {
  const priceContainerRef = useRef<HTMLDivElement | null>(null);
  const equityContainerRef = useRef<HTMLDivElement | null>(null);
  const priceChartRef = useRef<IChartApi | null>(null);
  const equityChartRef = useRef<IChartApi | null>(null);

  const [hoverInfo, setHoverInfo] = useState<HoverReadout | null>(null);
  const [splitLineX, setSplitLineX] = useState<number | null>(null);

  const markersByTime = useMemo(() => {
    const map = new Map<number, ExecutionMarker[]>();
    for (const m of result.markers) {
      const list = map.get(m.time);
      if (list) list.push(m);
      else map.set(m.time, [m]);
    }
    return map;
  }, [result.markers]);

  const candleByTime = useMemo(() => {
    const map = new Map<number, (typeof result.candles)[number]>();
    for (const c of result.candles) map.set(c.time, c);
    return map;
  }, [result.candles]);

  const equityByTime = useMemo(() => {
    const map = new Map<number, (typeof result.equityCurve)[number]>();
    for (const e of result.equityCurve) map.set(e.time, e);
    return map;
  }, [result.equityCurve]);

  const priceDecimals = Math.max(2, getDecimalsFromStep(result.exchangeRules.tickSize, 2, 8));
  const minMove = Number((1 / Math.pow(10, priceDecimals)).toFixed(priceDecimals));

  useEffect(() => {
    const priceEl = priceContainerRef.current;
    const equityEl = equityContainerRef.current;
    if (!priceEl || !equityEl) return;

    const isMobile = priceEl.clientWidth < 640;

    const commonLayout = {
      background: { type: ColorType.Solid, color: '#12161c' },
      textColor: '#848e9c',
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      fontSize: 11,
    };

    const commonGrid = {
      vertLines: { color: '#1b212b' },
      horzLines: { color: '#1b212b' },
    };

    const priceChart = createChart(priceEl, {
      width: priceEl.clientWidth,
      height: isMobile ? 310 : 410,
      layout: commonLayout,
      grid: commonGrid,
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#474d57', style: LineStyle.Dashed, labelBackgroundColor: '#2b3139' },
        horzLine: { color: '#474d57', style: LineStyle.Dashed, labelBackgroundColor: '#2b3139' },
      },
      rightPriceScale: {
        borderColor: '#1e2530',
        scaleMargins: { top: 0.14, bottom: 0.12 },
      },
      timeScale: {
        borderColor: '#1e2530',
        timeVisible: true,
        secondsVisible: false,
      },
    });

    const equityChart = createChart(equityEl, {
      width: equityEl.clientWidth,
      height: isMobile ? 145 : 175,
      layout: commonLayout,
      grid: commonGrid,
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#474d57', style: LineStyle.Dashed, labelBackgroundColor: '#2b3139' },
        horzLine: { color: '#474d57', style: LineStyle.Dashed, labelBackgroundColor: '#2b3139' },
      },
      rightPriceScale: {
        borderColor: '#1e2530',
        scaleMargins: { top: 0.24, bottom: 0.12 },
      },
      timeScale: {
        borderColor: '#1e2530',
        timeVisible: true,
        secondsVisible: false,
      },
    });

    priceChartRef.current = priceChart;
    equityChartRef.current = equityChart;

    // Candlestick series
    const candleSeries = priceChart.addSeries(CandlestickSeries, {
      upColor: '#0ecb81',
      downColor: '#f6465d',
      borderVisible: false,
      wickUpColor: '#0ecb81',
      wickDownColor: '#f6465d',
      priceFormat: {
        type: 'price',
        precision: priceDecimals,
        minMove,
      },
    });

    candleSeries.setData(
      result.candles.map((c) => ({
        time: c.time as Time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    // Buy / Sell markers
    const seriesMarkers: SeriesMarker<Time>[] = result.markers.map((m) => {
      if (m.type === 'BUY') {
        return {
          time: m.time as Time,
          position: 'belowBar',
          color: '#0ecb81',
          shape: 'arrowUp',
          text: 'B',
        };
      }
      return {
        time: m.time as Time,
        position: 'aboveBar',
        color: '#f6465d',
        shape: 'arrowDown',
        text: m.reason === 'Stop Loss' ? 'SL' : m.reason === 'Take Profit' ? 'TP' : m.reason === 'Trailing Stop' ? 'TS' : 'S',
      };
    });
    createSeriesMarkers(candleSeries, seriesMarkers);

    // Equity Curve series
    const isProfit = result.metrics.netProfitUsd >= 0;
    const equitySeries = equityChart.addSeries(AreaSeries, {
      lineColor: isProfit ? '#0ecb81' : '#f6465d',
      topColor: isProfit ? 'rgba(14, 203, 129, 0.22)' : 'rgba(246, 70, 93, 0.22)',
      bottomColor: isProfit ? 'rgba(14, 203, 129, 0.01)' : 'rgba(246, 70, 93, 0.01)',
      lineWidth: 2,
      priceFormat: {
        type: 'price',
        precision: 2,
        minMove: 0.01,
      },
    });

    equitySeries.setData(
      result.equityCurve.map((p) => ({
        time: p.time as Time,
        value: p.equity,
      }))
    );

    equitySeries.createPriceLine({
      price: result.config.initialCapital,
      color: '#474d57',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: 'Initial',
    });

    priceChart.timeScale().fitContent();
    equityChart.timeScale().fitContent();

    const updateSplitLinePosition = () => {
      if (typeof splitLineTime !== 'number' || !priceContainerRef.current) {
        setSplitLineX(null);
        return;
      }
      const coord = priceChart.timeScale().timeToCoordinate(splitLineTime as Time);
      const plotMaxX = Math.max(0, priceContainerRef.current.clientWidth - 76);
      if (coord !== null && coord >= 0 && coord <= plotMaxX) {
        setSplitLineX(coord);
      } else {
        setSplitLineX(null);
      }
    };
    updateSplitLinePosition();

    // Synchronize visible logical range between Price and Equity charts
    let syncingRange = false;
    const syncRange = (source: IChartApi, target: IChartApi) => (range: LogicalRange | null) => {
      if (syncingRange || !range) return;
      syncingRange = true;
      target.timeScale().setVisibleLogicalRange(range);
      syncingRange = false;
      updateSplitLinePosition();
    };

    const handlePriceRange = syncRange(priceChart, equityChart);
    const handleEquityRange = syncRange(equityChart, priceChart);
    priceChart.timeScale().subscribeVisibleLogicalRangeChange(handlePriceRange);
    equityChart.timeScale().subscribeVisibleLogicalRangeChange(handleEquityRange);

    // Synchronize hover crosshair & readout
    let syncingCrosshair = false;
    const updateReadout = (timeValue: Time | undefined) => {
      if (typeof timeValue !== 'number') {
        setHoverInfo(null);
        return;
      }
      const c = candleByTime.get(timeValue);
      const eq = equityByTime.get(timeValue);
      if (!c) {
        setHoverInfo(null);
        return;
      }
      setHoverInfo({
        timeMs: c.openTime,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        equity: eq ? eq.equity : result.config.initialCapital,
        drawdownPct: eq ? eq.drawdownPct : 0,
        barMarkers: markersByTime.get(timeValue) || [],
      });
    };

    priceChart.subscribeCrosshairMove((param) => {
      if (syncingCrosshair) return;
      syncingCrosshair = true;
      if (typeof param.time === 'number') {
        const eq = equityByTime.get(param.time);
        if (eq) {
          equityChart.setCrosshairPosition(eq.equity, param.time as Time, equitySeries);
        }
        updateReadout(param.time);
      } else {
        equityChart.clearCrosshairPosition();
        updateReadout(undefined);
      }
      syncingCrosshair = false;
    });

    equityChart.subscribeCrosshairMove((param) => {
      if (syncingCrosshair) return;
      syncingCrosshair = true;
      if (typeof param.time === 'number') {
        const c = candleByTime.get(param.time);
        if (c) {
          priceChart.setCrosshairPosition(c.close, param.time as Time, candleSeries);
        }
        updateReadout(param.time);
      } else {
        priceChart.clearCrosshairPosition();
        updateReadout(undefined);
      }
      syncingCrosshair = false;
    });

    // Responsive resizing
    const resizeObserver = new ResizeObserver(() => {
      if (!priceContainerRef.current || !equityContainerRef.current) return;
      const w = priceContainerRef.current.clientWidth;
      if (w <= 0) return;
      const mobile = w < 640;
      priceChart.applyOptions({ width: w, height: mobile ? 310 : 410 });
      equityChart.applyOptions({ width: w, height: mobile ? 145 : 175 });
      updateSplitLinePosition();
    });
    resizeObserver.observe(priceEl);

    return () => {
      resizeObserver.disconnect();
      priceChart.remove();
      equityChart.remove();
      priceChartRef.current = null;
      equityChartRef.current = null;
    };
  }, [result, candleByTime, equityByTime, markersByTime, priceDecimals, minMove, splitLineTime]);

  // Smoothly focus chart range when user clicks a trade row
  useEffect(() => {
    if (!focusedTrade || !priceChartRef.current) return;
    const total = result.candles.length;
    const span = Math.max(24, focusedTrade.exitIndex - focusedTrade.entryIndex);
    const pad = Math.max(12, Math.round(span * 0.45));
    const from = Math.max(0, focusedTrade.entryIndex - pad);
    const to = Math.min(total - 1, focusedTrade.exitIndex + pad);
    priceChartRef.current.timeScale().setVisibleLogicalRange({ from, to });
  }, [focusedTrade, result.candles.length]);

  const lastCandle = result.candles[result.candles.length - 1];
  const lastEquity = result.equityCurve[result.equityCurve.length - 1];

  const activeOhlc = hoverInfo ?? (lastCandle
    ? {
        timeMs: lastCandle.openTime,
        open: lastCandle.open,
        high: lastCandle.high,
        low: lastCandle.low,
        close: lastCandle.close,
        volume: lastCandle.volume,
        equity: lastEquity?.equity ?? result.config.initialCapital,
        drawdownPct: lastEquity?.drawdownPct ?? 0,
        barMarkers: [],
      }
    : null);

  const handleFitChart = () => {
    priceChartRef.current?.timeScale().fitContent();
    equityChartRef.current?.timeScale().fitContent();
  };

  return (
    <div
      data-testid="backtest-charts"
      className="overflow-hidden rounded-md border border-[#1e2530] bg-[#12161c]"
    >
      {/* Candlestick Chart Container */}
      <div className="relative border-b border-[#1e2530]">
        {activeOhlc && (
          <div className="pointer-events-none absolute top-2 left-2.5 z-10 flex flex-col gap-1 pr-28">
            <div className="inline-flex w-fit flex-wrap items-center gap-x-3 gap-y-0.5 rounded bg-[#12161c]/88 px-2 py-1 font-mono text-[11px] tabular-nums backdrop-blur-[2px]">
              <span className="font-semibold text-[#eaecef]">
                {result.config.symbol} · {result.config.timeframe}
              </span>
              <span className="text-[#848e9c]">{formatUtcTimestamp(activeOhlc.timeMs)} UTC</span>
              <span className="text-[#848e9c]">
                O <span className="text-[#eaecef]">{formatPrice(activeOhlc.open, result.exchangeRules.tickSize)}</span>
              </span>
              <span className="text-[#848e9c]">
                H <span className="text-[#eaecef]">{formatPrice(activeOhlc.high, result.exchangeRules.tickSize)}</span>
              </span>
              <span className="text-[#848e9c]">
                L <span className="text-[#eaecef]">{formatPrice(activeOhlc.low, result.exchangeRules.tickSize)}</span>
              </span>
              <span className="text-[#848e9c]">
                C{' '}
                <span className={activeOhlc.close >= activeOhlc.open ? 'text-[#0ecb81]' : 'text-[#f6465d]'}>
                  {formatPrice(activeOhlc.close, result.exchangeRules.tickSize)}
                </span>
              </span>
            </div>

            {activeOhlc.barMarkers.length > 0 && (
              <div className="inline-flex w-fit flex-wrap items-center gap-x-3 gap-y-1 rounded border border-[#2b3139] bg-[#0b0e11]/92 px-2 py-1 font-mono text-[11px] tabular-nums">
                {activeOhlc.barMarkers.map((m, idx) => (
                  <span key={`${m.type}-${idx}`} className="flex items-center gap-1.5">
                    <span className={m.type === 'BUY' ? 'font-semibold text-[#0ecb81]' : 'font-semibold text-[#f6465d]'}>
                      {m.type} ({m.reason})
                    </span>
                    <span className="text-[#eaecef]">
                      @{formatPrice(m.price, result.exchangeRules.tickSize)}
                    </span>
                    <span className="text-[#848e9c]">
                      qty {formatQty(m.quantity, result.exchangeRules.stepSize)}
                    </span>
                    {m.type === 'SELL' && m.netPnl !== undefined && m.netPnlPct !== undefined && (
                      <span className={m.netPnl >= 0 ? 'font-medium text-[#0ecb81]' : 'font-medium text-[#f6465d]'}>
                        PnL {formatSignedUsd(m.netPnl)} ({formatSignedPct(m.netPnlPct)})
                      </span>
                    )}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
        <button
          type="button"
          onClick={handleFitChart}
          className="absolute top-2 right-[88px] z-10 rounded border border-[#2b3139] bg-[#0b0e11]/90 px-2 py-0.5 font-mono text-[11px] text-[#848e9c] transition-colors hover:border-[#474d57] hover:text-[#eaecef] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] whitespace-nowrap"
        >
          Fit Chart
        </button>
        {splitLineX !== null && (
          <div
            data-testid="chart-split-line"
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-[26px] z-10 border-l border-dashed border-[#f0b90b]/60"
            style={{ left: `${splitLineX}px` }}
          >
            <span className="absolute top-8 -translate-x-1/2 rounded bg-[#0b0e11]/90 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#f0b90b] whitespace-nowrap border border-[#f0b90b]/35">
              IS | OOS
            </span>
          </div>
        )}
        <div ref={priceContainerRef} className="w-full" />
      </div>

      {/* Synchronized Equity Curve Container */}
      <div className="relative">
        {activeOhlc && (
          <div className="pointer-events-none absolute top-2 left-2.5 z-10 inline-flex flex-wrap items-center gap-x-3 rounded bg-[#12161c]/88 px-2 py-0.5 font-mono text-[11px] tabular-nums backdrop-blur-[2px]">
            <span className="font-medium text-[#848e9c]">Equity Curve</span>
            <span className="text-[#eaecef]">{formatUsd(activeOhlc.equity)}</span>
            <span className="text-[#848e9c]">
              Drawdown{' '}
              <span className={activeOhlc.drawdownPct > 0 ? 'text-[#f6465d]' : 'text-[#848e9c]'}>
                -{formatPct(activeOhlc.drawdownPct)}
              </span>
            </span>
          </div>
        )}
        {splitLineX !== null && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-[26px] z-10 border-l border-dashed border-[#f0b90b]/50"
            style={{ left: `${splitLineX}px` }}
          />
        )}
        <div ref={equityContainerRef} className="w-full" />
      </div>
    </div>
  );
};
