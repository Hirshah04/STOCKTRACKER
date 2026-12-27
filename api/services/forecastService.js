const Activity = require('../models/Activity');
const Stock = require('../models/Stock');
const ForecastCache = require('../models/ForecastCache');

const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

/**
 * Pure ML Algorithm A: Weighted Moving Average (WMA)
 * Linearly increasing weights [1..k] over the most recent window.
 */
function weightedMovingAverage(dailySeries, windowSize = 14) {
  const slice = dailySeries.slice(-windowSize);
  if (slice.length === 0) return 0;
  let weightSum = 0;
  let weightedTotal = 0;
  slice.forEach((val, idx) => {
    const w = idx + 1;
    weightedTotal += val * w;
    weightSum += w;
  });
  return Math.max(0, weightedTotal / weightSum);
}

/**
 * Pure ML Algorithm B: Holt's Linear Trend Exponential Smoothing
 * Fits level & trend using simple grid search on SSE when >= 14 days exist.
 */
function holtExponentialSmoothing(dailySeries) {
  if (dailySeries.length < 2) {
    return { dailyRate: dailySeries[0] || 0, level: dailySeries[0] || 0, trend: 0 };
  }
  let bestErr = Infinity;
  let bestAlpha = 0.3;
  let bestBeta = 0.1;
  let bestLevel = dailySeries[0];
  let bestTrend = dailySeries[1] - dailySeries[0];

  for (const alpha of [0.2, 0.35, 0.5]) {
    for (const beta of [0.05, 0.15, 0.3]) {
      let level = dailySeries[0];
      let trend = dailySeries[1] - dailySeries[0];
      let sse = 0;
      for (let t = 1; t < dailySeries.length; t++) {
        const forecast = Math.max(0, level + trend);
        const err = dailySeries[t] - forecast;
        sse += err * err;
        const prevLevel = level;
        level = alpha * dailySeries[t] + (1 - alpha) * (level + trend);
        trend = beta * (level - prevLevel) + (1 - beta) * trend;
      }
      if (sse < bestErr) {
        bestErr = sse;
        bestAlpha = alpha;
        bestBeta = beta;
        bestLevel = level;
        bestTrend = trend;
      }
    }
  }
  const dailyRate = Math.max(0, bestLevel + bestTrend * 0.5);
  return { dailyRate, level: bestLevel, trend: bestTrend, alpha: bestAlpha, beta: bestBeta };
}

/**
 * Pure ML Algorithm C: Croston's Method (SBA bias-corrected)
 * Designed for intermittent / irregular demand (> 40% zero-sale days).
 */
function crostonsMethod(dailySeries, alpha = 0.2) {
  let demandEstimate = null;
  let intervalEstimate = null;
  let periodsSinceLast = 1;

  for (const y of dailySeries) {
    if (y > 0) {
      if (demandEstimate === null) {
        demandEstimate = y;
        intervalEstimate = periodsSinceLast;
      } else {
        demandEstimate = alpha * y + (1 - alpha) * demandEstimate;
        intervalEstimate = alpha * periodsSinceLast + (1 - alpha) * intervalEstimate;
      }
      periodsSinceLast = 1;
    } else {
      periodsSinceLast++;
    }
  }

  if (!demandEstimate || !intervalEstimate || intervalEstimate <= 0) return 0;
  // Syntetos-Boylan Approximation (SBA) bias correction: (1 - alpha/2)
  return Math.max(0, (1 - alpha / 2) * (demandEstimate / intervalEstimate));
}

/**
 * Computes MAE, RMSE, and WAPE (%) using walk-forward holdout evaluation.
 */
function evaluateBacktest(dailySeries, predictFn) {
  if (dailySeries.length < 10) {
    return { mae: null, rmse: null, wape: null };
  }
  const splitIdx = Math.max(5, Math.floor(dailySeries.length * 0.75));
  const absErrors = [];
  const sqErrors = [];
  let actualSum = 0;

  for (let i = splitIdx; i < dailySeries.length; i++) {
    const train = dailySeries.slice(0, i);
    const pred = predictFn(train);
    const actual = dailySeries[i];
    const err = Math.abs(actual - pred);
    absErrors.push(err);
    sqErrors.push(err * err);
    actualSum += actual;
  }

  const n = absErrors.length;
  if (n === 0) return { mae: null, rmse: null, wape: null };
  const mae = Number((absErrors.reduce((a, b) => a + b, 0) / n).toFixed(3));
  const rmse = Number(Math.sqrt(sqErrors.reduce((a, b) => a + b, 0) / n).toFixed(3));
  const wape = actualSum > 0 ? Number(((absErrors.reduce((a, b) => a + b, 0) / actualSum) * 100).toFixed(1)) : null;
  return { mae, rmse, wape };
}

/**
 * Trains / computes forecast for a single product daily time series.
 */
function computeProductForecast({ product, dailySeries, salesCount, historyDaysUsed, horizonDays = 30 }) {
  const availableQty = Number(product.quantity) || 0;
  const leadTimeDays = Number(product.leadTimeDays) || 7;

  // Insufficient data guard
  if (salesCount < 3 || historyDaysUsed < 7) {
    return {
      productId: product.productId || product.stockId,
      productName: product.name,
      category: product.category || 'Uncategorized',
      unit: product.unit || 'piece',
      horizonDays,
      algorithm: 'Insufficient Data',
      predictedTotal: 0,
      dailyRate: 0,
      confidence: 'insufficient',
      insufficientData: true,
      reason: `Only ${salesCount} sale transaction(s) over ${historyDaysUsed} day(s). At least 3 sales across 7+ days are required for reliable forecasting.`,
      metrics: { mae: null, rmse: null, wape: null },
      availableQty,
      stockOutDays: null,
      recommendedReorderQty: 0,
      salesCountAtTraining: salesCount,
      historyDaysUsed
    };
  }

  const zeroDays = dailySeries.filter(v => v === 0).length;
  const zeroRatio = zeroDays / dailySeries.length;

  let algorithm = 'Weighted Moving Average (WMA)';
  let dailyRate = 0;
  let predictFn = (s) => weightedMovingAverage(s, 14);

  if (zeroRatio > 0.4) {
    algorithm = "Croston's Method (SBA Intermittent Demand)";
    predictFn = (s) => crostonsMethod(s, 0.2);
    dailyRate = crostonsMethod(dailySeries, 0.2);
  } else if (dailySeries.length >= 14) {
    algorithm = "Holt's Exponential Smoothing (Trend)";
    predictFn = (s) => holtExponentialSmoothing(s).dailyRate;
    dailyRate = holtExponentialSmoothing(dailySeries).dailyRate;
  } else {
    dailyRate = weightedMovingAverage(dailySeries, 14);
  }

  dailyRate = Number(Math.max(0, dailyRate).toFixed(3));
  const predictedTotal = Math.round(dailyRate * horizonDays);
  const metrics = evaluateBacktest(dailySeries, predictFn);

  let confidence = 'medium';
  if (salesCount >= 15 && historyDaysUsed >= 21 && (metrics.wape === null || metrics.wape <= 35)) {
    confidence = 'high';
  } else if (salesCount < 6 || (metrics.wape !== null && metrics.wape > 60)) {
    confidence = 'low';
  }

  // Std dev for safety stock
  const mean = dailySeries.reduce((a, b) => a + b, 0) / dailySeries.length;
  const variance = dailySeries.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / dailySeries.length;
  const stdDev = Math.sqrt(variance);
  const safetyStock = 1.65 * stdDev * Math.sqrt(leadTimeDays); // 95% service level

  const stockOutDays = availableQty <= 0
    ? 0
    : (dailyRate > 0 ? Math.floor(availableQty / dailyRate) : null);

  const recommendedReorderQty = dailyRate > 0
    ? Math.max(0, Math.ceil(dailyRate * (horizonDays + leadTimeDays) + safetyStock - availableQty))
    : 0;

  return {
    productId: product.productId || product.stockId,
    productName: product.name,
    category: product.category || 'Uncategorized',
    unit: product.unit || 'piece',
    horizonDays,
    algorithm,
    predictedTotal,
    dailyRate,
    confidence,
    insufficientData: false,
    reason: `Based on ${salesCount} completed sales over ${historyDaysUsed} days (${zeroRatio > 0.4 ? 'intermittent demand' : 'continuous demand'}).`,
    metrics,
    availableQty,
    leadTimeDays,
    stockOutDays,
    recommendedReorderQty,
    salesCountAtTraining: salesCount,
    historyDaysUsed
  };
}

/**
 * Loads aggregated daily sales per product from MongoDB (never loads raw documents),
 * uses ForecastCache when valid, and refreshes stale/missing forecasts.
 */
async function getOrComputeShopForecasts(shopId, horizonDays = 30) {
  const [stocks, dailyAgg, caches] = await Promise.all([
    Stock.find({ shopId }).lean(),
    Activity.aggregate([
      {
        $match: {
          shopId,
          type: 'sell',
          $expr: { $eq: [{ $ifNull: ['$status', 'completed'] }, 'completed'] }
        }
      },
      {
        $addFields: {
          effDate: { $ifNull: ['$saleDate', '$timestamp'] },
          pid: { $cond: [{ $gt: [{ $ifNull: ['$productId', ''] }, ''] }, '$productId', '$itemName'] }
        }
      },
      {
        $group: {
          _id: {
            productId: '$pid',
            day: { $dateToString: { format: '%Y-%m-%d', date: '$effDate' } }
          },
          qty: { $sum: { $ifNull: ['$quantity', 0] } },
          txCount: { $sum: 1 }
        }
      },
      { $sort: { '_id.day': 1 } }
    ]),
    ForecastCache.find({ shopId, horizonDays }).lean()
  ]);

  // Group daily totals by productId
  const salesByProduct = new Map();
  dailyAgg.forEach(row => {
    const pid = String(row._id.productId);
    if (!salesByProduct.has(pid)) {
      salesByProduct.set(pid, { days: new Map(), txCount: 0, firstDay: row._id.day });
    }
    const entry = salesByProduct.get(pid);
    entry.days.set(row._id.day, row.qty);
    entry.txCount += row.txCount;
  });

  const cacheMap = new Map();
  caches.forEach(c => cacheMap.set(c.productId, c));

  const today = new Date();
  const todayStr = today.toISOString().slice(0, 10);
  const results = [];

  for (const stock of stocks) {
    const pid = String(stock.productId || stock.stockId);
    const salesInfo = salesByProduct.get(pid) || salesByProduct.get(stock.name) || { days: new Map(), txCount: 0, firstDay: todayStr };
    const cached = cacheMap.get(pid);

    const isCacheFresh = cached &&
      cached.salesCountAtTraining === salesInfo.txCount &&
      cached.availableQty === stock.quantity &&
      (Date.now() - new Date(cached.generatedAt).getTime()) < CACHE_TTL_MS;

    if (isCacheFresh) {
      results.push({ ...cached, unit: stock.unit || 'piece', leadTimeDays: stock.leadTimeDays || 7 });
      continue;
    }

    // Build contiguous daily series from firstDay to today (capped at 180 days)
    const firstDate = new Date(salesInfo.firstDay + 'T00:00:00Z');
    const rawSpanDays = Math.max(1, Math.floor((today - firstDate) / 86400000) + 1);
    const spanDays = Math.min(180, rawSpanDays);
    const startDate = new Date(today.getTime() - (spanDays - 1) * 86400000);

    const dailySeries = [];
    for (let i = 0; i < spanDays; i++) {
      const d = new Date(startDate.getTime() + i * 86400000).toISOString().slice(0, 10);
      dailySeries.push(salesInfo.days.get(d) || 0);
    }

    const forecast = computeProductForecast({
      product: stock,
      dailySeries,
      salesCount: salesInfo.txCount,
      historyDaysUsed: salesInfo.txCount > 0 ? spanDays : 0,
      horizonDays
    });

    await ForecastCache.updateOne(
      { shopId, productId: pid, horizonDays },
      { $set: { ...forecast, shopId, productId: pid, horizonDays, generatedAt: new Date() } },
      { upsert: true }
    );

    results.push(forecast);
  }

  return results;
}

/**
 * 8. predictProductDemand
 */
async function predictProductDemand({ shopId, productQuery = '', horizonDays = 30 }) {
  const days = Math.min(90, Math.max(7, Number(horizonDays) || 30));
  const all = await getOrComputeShopForecasts(shopId, days);
  let filtered = all;
  if (productQuery && productQuery.trim()) {
    const q = productQuery.trim().toLowerCase();
    filtered = all.filter(f => (f.productName || '').toLowerCase().includes(q));
  }
  const sorted = [...filtered].sort((a, b) => b.predictedTotal - a.predictedTotal);
  return {
    horizonDays: days,
    totalPredictedUnits: sorted.reduce((s, f) => s + (f.insufficientData ? 0 : f.predictedTotal), 0),
    forecasts: sorted.slice(0, 15)
  };
}

/**
 * 9. predictCategoryDemand
 */
async function predictCategoryDemand({ shopId, categoryQuery = '', horizonDays = 30 }) {
  const days = Math.min(90, Math.max(7, Number(horizonDays) || 30));
  const all = await getOrComputeShopForecasts(shopId, days);
  const catMap = new Map();

  for (const f of all) {
    const cat = f.category || 'Uncategorized';
    if (categoryQuery && !cat.toLowerCase().includes(categoryQuery.trim().toLowerCase())) continue;
    if (!catMap.has(cat)) {
      catMap.set(cat, { category: cat, predictedTotal: 0, productCount: 0, reliableCount: 0 });
    }
    const c = catMap.get(cat);
    c.productCount++;
    if (!f.insufficientData) {
      c.predictedTotal += f.predictedTotal;
      c.reliableCount++;
    }
  }

  return {
    horizonDays: days,
    categories: Array.from(catMap.values()).sort((a, b) => b.predictedTotal - a.predictedTotal)
  };
}

/**
 * 10. predictStockOut
 */
async function predictStockOut({ shopId, horizonDays = 30 }) {
  const days = Math.min(90, Math.max(7, Number(horizonDays) || 30));
  const all = await getOrComputeShopForecasts(shopId, days);
  const atRisk = all
    .filter(f => !f.insufficientData && f.stockOutDays !== null && f.stockOutDays <= days)
    .sort((a, b) => a.stockOutDays - b.stockOutDays);
  return {
    horizonDays: days,
    atRiskCount: atRisk.length,
    atRiskProducts: atRisk
  };
}

/**
 * 11. getReorderRecommendations
 */
async function getReorderRecommendations({ shopId, horizonDays = 30 }) {
  const days = Math.min(90, Math.max(7, Number(horizonDays) || 30));
  const all = await getOrComputeShopForecasts(shopId, days);
  const recommendations = all
    .filter(f => !f.insufficientData && f.recommendedReorderQty > 0)
    .sort((a, b) => (a.stockOutDays ?? 9999) - (b.stockOutDays ?? 9999));
  return {
    horizonDays: days,
    recommendationCount: recommendations.length,
    recommendations
  };
}

module.exports = {
  weightedMovingAverage,
  holtExponentialSmoothing,
  crostonsMethod,
  evaluateBacktest,
  computeProductForecast,
  getOrComputeShopForecasts,
  predictProductDemand,
  predictCategoryDemand,
  predictStockOut,
  getReorderRecommendations
};
