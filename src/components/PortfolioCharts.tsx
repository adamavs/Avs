import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type LogicalRange,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import type {
  ExecutionMarker,
  PortfolioBacktestResult,
  PortfolioSymbolChartData,
  Trade,
} from '../types';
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

interface PortfolioChartsProps {
  result: PortfolioBacktestResult;
  selectedSymbol: string;
  onSelectSymbol: (symbol: string) => void;
  focusedTrade: Trade | null;
  splitLineTime?: number | null;
  overrideSymbolData?: PortfolioSymbolChartData | null;
  isLoadingSymbolChart?: boolean;
  symbolChartError?: string | null;
}

interface PortfolioHoverReadout {
  timeMs: number;
  equity: number;
  buyAndHoldEquity: number;
  drawdownPct: number;
  openPositionsCount: number;
  capitalUtilizationPct: number;
}

interface SymbolHoverReadout {
  timeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  barMarkers: ExecutionMarker[];
}

export const PortfolioCharts: React.FC<PortfolioChartsProps> = ({
  result,
  selectedSymbol,
  onSelectSymbol,
  focusedTrade,
  splitLineTime = null,
  overrideSymbolData = null,
  isLoadingSymbolChart = false,
  symbolChartError = null,
}) => {
  const equityContainerRef = useRef<HTMLDivElement | null>(null);
  const drawdownContainerRef = useRef<HTMLDivElement | null>(null);
  const equityChartRef = useRef<IChartApi | null>(null);
  const drawdownChartRef = useRef<IChartApi | null>(null);

  const symbolPriceContainerRef = useRef<HTMLDivElement | null>(null);
  const symbolPriceChartRef = useRef<IChartApi | null>(null);

  const [portfolioHover, setPortfolioHover] = useState<PortfolioHoverReadout | null>(null);
  const [symbolHover, setSymbolHover] = useState<SymbolHoverReadout | null>(null);
  const [portfolioSplitX, setPortfolioSplitX] = useState<number | null>(null);
  const [symbolSplitX, setSymbolSplitX] = useState<number | null>(null);

  const equityByTime = useMemo(() => {
    const map = new Map<number, (typeof result.equityCurve)[number]>();
    for (const pt of result.equityCurve) map.set(pt.time, pt);
    return map;
  }, [result.equityCurve]);

  const symbolData =
    overrideSymbolData ??
    result.symbolCharts[selectedSymbol] ??
    Object.values(result.symbolCharts)[0];

  const symbolCandleByTime = useMemo(() => {
    const map = new Map<number, (typeof symbolData.candles)[number]>();
    if (!symbolData) return map;
    for (const c of symbolData.candles) map.set(c.time, c);
    return map;
  }, [symbolData]);

  const symbolMarkersByTime = useMemo(() => {
    const map = new Map<number, ExecutionMarker[]>();
    if (!symbolData) return map;
    for (const m of symbolData.markers) {
      const list = map.get(m.time);
      if (list) list.push(m);
      else map.set(m.time, [m]);
    }
    return map;
  }, [symbolData]);

  // 1. Unified Portfolio Equity Curve (with dashed Equal-Weight Buy & Hold) + Drawdown Curve
  useEffect(() => {
    const eqEl = equityContainerRef.current;
    const ddEl = drawdownContainerRef.current;
    if (!eqEl || !ddEl || result.equityCurve.length === 0) return;

    const isMobile = eqEl.clientWidth < 640;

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

    const equityChart = createChart(eqEl, {
      width: eqEl.clientWidth,
      height: isMobile ? 250 : 320,
      layout: commonLayout,
      grid: commonGrid,
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#474d57', style: LineStyle.Dashed, labelBackgroundColor: '#2b3139' },
        horzLine: { color: '#474d57', style: LineStyle.Dashed, labelBackgroundColor: '#2b3139' },
      },
      rightPriceScale: {
        borderColor: '#1e2530',
        scaleMargins: { top: 0.16, bottom: 0.1 },
      },
      timeScale: {
        borderColor: '#1e2530',
        timeVisible: true,
        secondsVisible: false,
      },
    });

    const drawdownChart = createChart(ddEl, {
      width: ddEl.clientWidth,
      height: isMobile ? 120 : 145,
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

    equityChartRef.current = equityChart;
    drawdownChartRef.current = drawdownChart;

    // Equal-Weight Buy & Hold dashed comparison line (behind equity area)
    const bhSeries = equityChart.addSeries(LineSeries, {
      color: '#848e9c',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: true,
      title: 'EW B&H',
      priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
    });

    bhSeries.setData(
      result.equityCurve.map((p) => ({
        time: p.time as Time,
        value: p.buyAndHoldEquity ?? result.config.initialCapital,
      }))
    );

    // Portfolio Equity Area Series
    const isProfit = result.metrics.netProfitUsd >= 0;
    const equitySeries = equityChart.addSeries(AreaSeries, {
      lineColor: isProfit ? '#0ecb81' : '#f6465d',
      topColor: isProfit ? 'rgba(14, 203, 129, 0.22)' : 'rgba(246, 70, 93, 0.22)',
      bottomColor: isProfit ? 'rgba(14, 203, 129, 0.01)' : 'rgba(246, 70, 93, 0.01)',
      lineWidth: 2,
      priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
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
      lineStyle: LineStyle.Dotted,
      axisLabelVisible: true,
      title: 'Initial',
    });

    // Drawdown Curve (0% down to -MaxDD%)
    const drawdownSeries = drawdownChart.addSeries(AreaSeries, {
      lineColor: '#f6465d',
      topColor: 'rgba(246, 70, 93, 0.04)',
      bottomColor: 'rgba(246, 70, 93, 0.28)',
      lineWidth: 1,
      invertFilledArea: true,
      priceFormat: {
        type: 'custom',
        formatter: (price: number) => `${price.toFixed(2)}%`,
        minMove: 0.01,
      },
    });

    drawdownSeries.setData(
      result.equityCurve.map((p) => ({
        time: p.time as Time,
        value: -Math.abs(p.drawdownPct),
      }))
    );

    drawdownSeries.createPriceLine({
      price: 0,
      color: '#2b3139',
      lineWidth: 1,
      lineStyle: LineStyle.Solid,
      axisLabelVisible: false,
      title: '',
    });

    equityChart.timeScale().fitContent();
    drawdownChart.timeScale().fitContent();

    const updateSplitPos = () => {
      if (typeof splitLineTime !== 'number' || !equityContainerRef.current) {
        setPortfolioSplitX(null);
        return;
      }
      const coord = equityChart.timeScale().timeToCoordinate(splitLineTime as Time);
      const plotMaxX = Math.max(0, equityContainerRef.current.clientWidth - 76);
      if (coord !== null && coord >= 0 && coord <= plotMaxX) {
        setPortfolioSplitX(coord);
      } else {
        setPortfolioSplitX(null);
      }
    };
    updateSplitPos();

    let syncingRange = false;
    const syncRange = (target: IChartApi) => (range: LogicalRange | null) => {
      if (syncingRange || !range) return;
      syncingRange = true;
      target.timeScale().setVisibleLogicalRange(range);
      syncingRange = false;
      updateSplitPos();
    };

    equityChart.timeScale().subscribeVisibleLogicalRangeChange(syncRange(drawdownChart));
    drawdownChart.timeScale().subscribeVisibleLogicalRangeChange(syncRange(equityChart));

    let syncingCrosshair = false;
    const updateReadout = (timeVal: Time | undefined) => {
      if (typeof timeVal !== 'number') {
        setPortfolioHover(null);
        return;
      }
      const pt = equityByTime.get(timeVal);
      if (!pt) {
        setPortfolioHover(null);
        return;
      }
      setPortfolioHover({
        timeMs: timeVal * 1000,
        equity: pt.equity,
        buyAndHoldEquity: pt.buyAndHoldEquity ?? result.config.initialCapital,
        drawdownPct: pt.drawdownPct,
        openPositionsCount: pt.openPositionsCount ?? 0,
        capitalUtilizationPct: pt.capitalUtilizationPct ?? 0,
      });
    };

    equityChart.subscribeCrosshairMove((param) => {
      if (syncingCrosshair) return;
      syncingCrosshair = true;
      if (typeof param.time === 'number') {
        const pt = equityByTime.get(param.time);
        if (pt) {
          drawdownChart.setCrosshairPosition(-Math.abs(pt.drawdownPct), param.time as Time, drawdownSeries);
        }
        updateReadout(param.time);
      } else {
        drawdownChart.clearCrosshairPosition();
        updateReadout(undefined);
      }
      syncingCrosshair = false;
    });

    drawdownChart.subscribeCrosshairMove((param) => {
      if (syncingCrosshair) return;
      syncingCrosshair = true;
      if (typeof param.time === 'number') {
        const pt = equityByTime.get(param.time);
        if (pt) {
          equityChart.setCrosshairPosition(pt.equity, param.time as Time, equitySeries);
        }
        updateReadout(param.time);
      } else {
        equityChart.clearCrosshairPosition();
        updateReadout(undefined);
      }
      syncingCrosshair = false;
    });

    const resizeObserver = new ResizeObserver(() => {
      if (!equityContainerRef.current || !drawdownContainerRef.current) return;
      const w = equityContainerRef.current.clientWidth;
      if (w <= 0) return;
      const mobile = w < 640;
      equityChart.applyOptions({ width: w, height: mobile ? 250 : 320 });
      drawdownChart.applyOptions({ width: w, height: mobile ? 120 : 145 });
      updateSplitPos();
    });
    resizeObserver.observe(eqEl);

    return () => {
      resizeObserver.disconnect();
      equityChart.remove();
      drawdownChart.remove();
      equityChartRef.current = null;
      drawdownChartRef.current = null;
    };
  }, [result, equityByTime, splitLineTime]);

  // 2. Individual Symbol Price Chart Inspector (Candlesticks + exact Buy/Sell/SL/TP markers)
  const symbolPriceDecimals = symbolData
    ? Math.max(2, getDecimalsFromStep(symbolData.exchangeRules.tickSize, 2, 8))
    : 2;
  const symbolMinMove = Number(
    (1 / Math.pow(10, symbolPriceDecimals)).toFixed(symbolPriceDecimals)
  );

  useEffect(() => {
    const el = symbolPriceContainerRef.current;
    if (!el || !symbolData || symbolData.candles.length === 0) {
      setSymbolSplitX(null);
      return;
    }

    const isMobile = el.clientWidth < 640;
    const priceChart = createChart(el, {
      width: el.clientWidth,
      height: isMobile ? 270 : 340,
      layout: {
        background: { type: ColorType.Solid, color: '#12161c' },
        textColor: '#848e9c',
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#1b212b' },
        horzLines: { color: '#1b212b' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#474d57', style: LineStyle.Dashed, labelBackgroundColor: '#2b3139' },
        horzLine: { color: '#474d57', style: LineStyle.Dashed, labelBackgroundColor: '#2b3139' },
      },
      rightPriceScale: {
        borderColor: '#1e2530',
        scaleMargins: { top: 0.16, bottom: 0.12 },
      },
      timeScale: {
        borderColor: '#1e2530',
        timeVisible: true,
        secondsVisible: false,
      },
    });

    symbolPriceChartRef.current = priceChart;

    const candleSeries = priceChart.addSeries(CandlestickSeries, {
      upColor: '#0ecb81',
      downColor: '#f6465d',
      borderVisible: false,
      wickUpColor: '#0ecb81',
      wickDownColor: '#f6465d',
      priceFormat: {
        type: 'price',
        precision: symbolPriceDecimals,
        minMove: symbolMinMove,
      },
    });

    candleSeries.setData(
      symbolData.candles.map((c) => ({
        time: c.time as Time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    const seriesMarkers: SeriesMarker<Time>[] = symbolData.markers.map((m) => {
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
        text:
          m.reason === 'Stop Loss'
            ? 'SL'
            : m.reason === 'Take Profit'
              ? 'TP'
              : m.reason === 'Trailing Stop'
                ? 'TS'
                : 'S',
      };
    });
    createSeriesMarkers(candleSeries, seriesMarkers);

    priceChart.timeScale().fitContent();

    const updateSymSplit = () => {
      if (typeof splitLineTime !== 'number' || !symbolPriceContainerRef.current) {
        setSymbolSplitX(null);
        return;
      }
      const coord = priceChart.timeScale().timeToCoordinate(splitLineTime as Time);
      const plotMaxX = Math.max(0, symbolPriceContainerRef.current.clientWidth - 76);
      if (coord !== null && coord >= 0 && coord <= plotMaxX) {
        setSymbolSplitX(coord);
      } else {
        setSymbolSplitX(null);
      }
    };
    updateSymSplit();

    priceChart.timeScale().subscribeVisibleLogicalRangeChange(() => {
      updateSymSplit();
    });

    priceChart.subscribeCrosshairMove((param) => {
      if (typeof param.time !== 'number') {
        setSymbolHover(null);
        return;
      }
      const c = symbolCandleByTime.get(param.time);
      if (!c) {
        setSymbolHover(null);
        return;
      }
      setSymbolHover({
        timeMs: c.openTime,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        barMarkers: symbolMarkersByTime.get(param.time) || [],
      });
    });

    const resizeObserver = new ResizeObserver(() => {
      if (!symbolPriceContainerRef.current) return;
      const w = symbolPriceContainerRef.current.clientWidth;
      if (w <= 0) return;
      priceChart.applyOptions({ width: w, height: w < 640 ? 270 : 340 });
      updateSymSplit();
    });
    resizeObserver.observe(el);

    return () => {
      resizeObserver.disconnect();
      priceChart.remove();
      symbolPriceChartRef.current = null;
    };
  }, [
    symbolData,
    symbolCandleByTime,
    symbolMarkersByTime,
    symbolPriceDecimals,
    symbolMinMove,
    splitLineTime,
  ]);

  // Zoom individual symbol price chart when a trade row is clicked
  useEffect(() => {
    if (!focusedTrade || !symbolPriceChartRef.current || !symbolData) return;
    if (focusedTrade.symbol && focusedTrade.symbol !== symbolData.symbol) return;
    const total = symbolData.candles.length;
    if (total === 0) return;
    const span = Math.max(24, focusedTrade.exitIndex - focusedTrade.entryIndex);
    const pad = Math.max(12, Math.round(span * 0.45));
    const from = Math.max(0, focusedTrade.entryIndex - pad);
    const to = Math.min(total - 1, focusedTrade.exitIndex + pad);
    symbolPriceChartRef.current.timeScale().setVisibleLogicalRange({ from, to });
  }, [focusedTrade, symbolData]);

  const lastEq = result.equityCurve[result.equityCurve.length - 1];
  const activePortfolioReadout: PortfolioHoverReadout | null =
    portfolioHover ??
    (lastEq
      ? {
          timeMs: lastEq.time * 1000,
          equity: lastEq.equity,
          buyAndHoldEquity: lastEq.buyAndHoldEquity ?? result.config.initialCapital,
          drawdownPct: lastEq.drawdownPct,
          openPositionsCount: lastEq.openPositionsCount ?? 0,
          capitalUtilizationPct: lastEq.capitalUtilizationPct ?? 0,
        }
      : null);

  const lastSymCandle =
    symbolData && symbolData.candles.length > 0
      ? symbolData.candles[symbolData.candles.length - 1]
      : null;

  const activeSymbolReadout: SymbolHoverReadout | null =
    symbolHover ??
    (lastSymCandle
      ? {
          timeMs: lastSymCandle.openTime,
          open: lastSymCandle.open,
          high: lastSymCandle.high,
          low: lastSymCandle.low,
          close: lastSymCandle.close,
          barMarkers: [],
        }
      : null);

  const tradesCountBySymbol = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of result.assetBreakdown) {
      counts.set(row.symbol, row.trades);
    }
    return counts;
  }, [result.assetBreakdown]);

  return (
    <div className="space-y-5">
      {/* 1. Unified Portfolio Equity Curve + Drawdown Curve */}
      <div
        data-testid="portfolio-equity-charts"
        className="overflow-hidden rounded-md border border-[#1e2530] bg-[#12161c]"
      >
        {/* Portfolio Equity Pane */}
        <div className="relative border-b border-[#1e2530]">
          {activePortfolioReadout && (
            <div className="pointer-events-none absolute top-2 left-2.5 z-10 inline-flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded bg-[#12161c]/88 px-2 py-1 pr-24 font-mono text-[11px] tabular-nums backdrop-blur-[2px]">
              <span className="font-semibold text-[#eaecef]">Portfolio Equity</span>
              <span className="text-[#848e9c]">
                {formatUtcTimestamp(activePortfolioReadout.timeMs)} UTC
              </span>
              <span
                className={
                  activePortfolioReadout.equity >= result.config.initialCapital
                    ? 'font-medium text-[#0ecb81]'
                    : 'font-medium text-[#f6465d]'
                }
              >
                {formatUsd(activePortfolioReadout.equity)}
              </span>
              <span className="text-[#848e9c]">
                EW B&amp;H{' '}
                <span className="text-[#c9d1d9]">
                  {formatUsd(activePortfolioReadout.buyAndHoldEquity)}
                </span>
              </span>
              <span className="text-[#848e9c]">
                Open{' '}
                <span className="text-[#eaecef]">{activePortfolioReadout.openPositionsCount}</span>
              </span>
              <span className="text-[#848e9c]">
                Util{' '}
                <span className="text-[#eaecef]">
                  {formatPct(activePortfolioReadout.capitalUtilizationPct)}
                </span>
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              equityChartRef.current?.timeScale().fitContent();
              drawdownChartRef.current?.timeScale().fitContent();
            }}
            className="absolute top-2 right-[88px] z-10 rounded border border-[#2b3139] bg-[#0b0e11]/90 px-2 py-0.5 font-mono text-[11px] text-[#848e9c] transition-colors hover:border-[#474d57] hover:text-[#eaecef] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] whitespace-nowrap"
          >
            Fit Chart
          </button>

          {portfolioSplitX !== null && (
            <div
              data-testid="chart-split-line"
              aria-hidden="true"
              className="pointer-events-none absolute top-0 bottom-[26px] z-10 border-l border-dashed border-[#f0b90b]/60"
              style={{ left: `${portfolioSplitX}px` }}
            >
              <span className="absolute top-8 -translate-x-1/2 rounded border border-[#f0b90b]/35 bg-[#0b0e11]/90 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#f0b90b] whitespace-nowrap">
                IS | OOS
              </span>
            </div>
          )}

          <div ref={equityContainerRef} className="w-full" />
        </div>

        {/* Synchronized Drawdown Pane */}
        <div className="relative">
          {activePortfolioReadout && (
            <div className="pointer-events-none absolute top-2 left-2.5 z-10 inline-flex flex-wrap items-center gap-x-3 rounded bg-[#12161c]/88 px-2 py-0.5 font-mono text-[11px] tabular-nums backdrop-blur-[2px]">
              <span className="font-medium text-[#848e9c]">Drawdown Curve</span>
              <span
                className={
                  activePortfolioReadout.drawdownPct > 0 ? 'text-[#f6465d]' : 'text-[#848e9c]'
                }
              >
                -{formatPct(activePortfolioReadout.drawdownPct)}
              </span>
            </div>
          )}

          {portfolioSplitX !== null && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 bottom-[26px] z-10 border-l border-dashed border-[#f0b90b]/50"
              style={{ left: `${portfolioSplitX}px` }}
            />
          )}

          <div ref={drawdownContainerRef} className="w-full" />
        </div>
      </div>

      {/* 2. Individual Symbol Price Inspector (Candlestick + Buy/Sell/SL/TP Markers) */}
      <div
        data-testid="symbol-inspector-chart"
        className="overflow-hidden rounded-md border border-[#1e2530] bg-[#12161c]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1e2530] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-sm font-semibold text-[#eaecef]">Asset Price Chart</h3>
            <label htmlFor="portfolio-chart-symbol" className="sr-only">
              Inspect Symbol Chart
            </label>
            <select
              id="portfolio-chart-symbol"
              aria-label="Inspect Symbol Chart"
              value={symbolData?.symbol ?? selectedSymbol}
              onChange={(e) => onSelectSymbol(e.target.value)}
              className="h-8 rounded-md border border-[#2b3139] bg-[#0b0e11] px-2.5 font-mono text-xs font-medium text-[#eaecef] transition-colors focus:border-[#f0b90b] focus:outline-none"
            >
              {result.symbols.map((sym) => (
                <option key={sym} value={sym}>
                  {sym} ({tradesCountBySymbol.get(sym) ?? 0} trades)
                </option>
              ))}
            </select>
            {symbolData && (
              <span className="font-mono text-xs text-[#848e9c] tabular-nums">
                {result.config.timeframe} · {symbolData.candles.length.toLocaleString()} candles ·{' '}
                {symbolData.markers.length} executions
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => symbolPriceChartRef.current?.timeScale().fitContent()}
            className="rounded border border-[#2b3139] bg-[#0b0e11] px-2.5 py-1 font-mono text-[11px] text-[#848e9c] transition-colors hover:border-[#474d57] hover:text-[#eaecef] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] whitespace-nowrap"
          >
            Fit Symbol Chart
          </button>
        </div>

        {isLoadingSymbolChart ? (
          <div
            data-testid="symbol-chart-loading"
            className="px-4 py-12 text-center font-mono text-xs text-[#848e9c]"
          >
            Loading <span className="text-[#eaecef]">{selectedSymbol}</span> candles from server...
          </div>
        ) : symbolChartError ? (
          <div className="px-4 py-12 text-center font-mono text-xs text-[#ff8a98]">
            {symbolChartError}
          </div>
        ) : !symbolData || symbolData.candles.length === 0 ? (
          <div className="px-4 py-12 text-center text-sm text-[#848e9c]">
            No candles available for <span className="font-mono text-[#eaecef]">{selectedSymbol}</span>{' '}
            in this period.
          </div>
        ) : (
          <div className="relative">
            {activeSymbolReadout && (
              <div className="pointer-events-none absolute top-2 left-2.5 z-10 flex flex-col gap-1 pr-24">
                <div className="inline-flex w-fit flex-wrap items-center gap-x-3 gap-y-0.5 rounded bg-[#12161c]/88 px-2 py-1 font-mono text-[11px] tabular-nums backdrop-blur-[2px]">
                  <span className="font-semibold text-[#eaecef]">
                    {symbolData.symbol} · {result.config.timeframe}
                  </span>
                  <span className="text-[#848e9c]">
                    {formatUtcTimestamp(activeSymbolReadout.timeMs)} UTC
                  </span>
                  <span className="text-[#848e9c]">
                    O{' '}
                    <span className="text-[#eaecef]">
                      {formatPrice(activeSymbolReadout.open, symbolData.exchangeRules.tickSize)}
                    </span>
                  </span>
                  <span className="text-[#848e9c]">
                    H{' '}
                    <span className="text-[#eaecef]">
                      {formatPrice(activeSymbolReadout.high, symbolData.exchangeRules.tickSize)}
                    </span>
                  </span>
                  <span className="text-[#848e9c]">
                    L{' '}
                    <span className="text-[#eaecef]">
                      {formatPrice(activeSymbolReadout.low, symbolData.exchangeRules.tickSize)}
                    </span>
                  </span>
                  <span className="text-[#848e9c]">
                    C{' '}
                    <span
                      className={
                        activeSymbolReadout.close >= activeSymbolReadout.open
                          ? 'text-[#0ecb81]'
                          : 'text-[#f6465d]'
                      }
                    >
                      {formatPrice(activeSymbolReadout.close, symbolData.exchangeRules.tickSize)}
                    </span>
                  </span>
                </div>

                {activeSymbolReadout.barMarkers.length > 0 && (
                  <div className="inline-flex w-fit flex-wrap items-center gap-x-3 gap-y-1 rounded border border-[#2b3139] bg-[#0b0e11]/92 px-2 py-1 font-mono text-[11px] tabular-nums">
                    {activeSymbolReadout.barMarkers.map((m, idx) => (
                      <span key={`${m.type}-${idx}`} className="flex items-center gap-1.5">
                        <span
                          className={
                            m.type === 'BUY'
                              ? 'font-semibold text-[#0ecb81]'
                              : 'font-semibold text-[#f6465d]'
                          }
                        >
                          {m.type} ({m.reason})
                        </span>
                        <span className="text-[#eaecef]">
                          @{formatPrice(m.price, symbolData.exchangeRules.tickSize)}
                        </span>
                        <span className="text-[#848e9c]">
                          qty {formatQty(m.quantity, symbolData.exchangeRules.stepSize)}
                        </span>
                        {m.type === 'SELL' &&
                          m.netPnl !== undefined &&
                          m.netPnlPct !== undefined && (
                            <span
                              className={
                                m.netPnl >= 0
                                  ? 'font-medium text-[#0ecb81]'
                                  : 'font-medium text-[#f6465d]'
                              }
                            >
                              PnL {formatSignedUsd(m.netPnl)} ({formatSignedPct(m.netPnlPct)})
                            </span>
                          )}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {symbolSplitX !== null && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0 bottom-[26px] z-10 border-l border-dashed border-[#f0b90b]/55"
                style={{ left: `${symbolSplitX}px` }}
              />
            )}

            <div ref={symbolPriceContainerRef} className="w-full" />
          </div>
        )}
      </div>
    </div>
  );
};
