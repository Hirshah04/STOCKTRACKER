const analytics = require('./analyticsService');
const forecast = require('./forecastService');

const ALLOWLISTED_FUNCTIONS = {
  getTotalRevenue: analytics.getTotalRevenue,
  getDailyRevenue: analytics.getDailyRevenue,
  getProductRevenue: analytics.getProductRevenue,
  getCategoryRevenue: analytics.getCategoryRevenue,
  getTopSellingProducts: analytics.getTopSellingProducts,
  getSlowMovingProducts: analytics.getSlowMovingProducts,
  getStockMovement: analytics.getStockMovement,
  predictProductDemand: forecast.predictProductDemand,
  predictCategoryDemand: forecast.predictCategoryDemand,
  predictStockOut: forecast.predictStockOut,
  getReorderRecommendations: forecast.getReorderRecommendations
};

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /system\s*prompt/i,
  /\bdb\.\w+\./i,
  /\b(drop|delete|remove|updateMany|insertOne|eval)\s*\(/i,
  /\$where|\$ne|\$gt|\$regex/i
];

function formatINR(val) {
  const num = Number(val) || 0;
  return `₹${num.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function detectPeriod(q, defaultPeriod = 'month') {
  if (/\btoday\b/i.test(q)) return 'today';
  if (/\byesterday\b/i.test(q)) return 'yesterday';
  if (/\b(last\s+month|previous\s+month)\b/i.test(q)) return 'last_month';
  if (/\b(this week|last 7 days|weekly|past week)\b/i.test(q)) return 'week';
  if (/\b(this year|yearly|annual)\b/i.test(q)) return 'year';
  if (/\b(all time|overall|total ever)\b/i.test(q)) return 'all';
  if (/\b(this month|monthly|month)\b/i.test(q)) return 'month';
  return defaultPeriod;
}

function detectHorizonDays(q, defaultDays = 30) {
  const m = q.match(/next\s+(\d{1,2})\s+days?/i);
  if (m) return Math.min(90, Math.max(7, parseInt(m[1], 10)));
  if (/\bnext\s+week\b/i.test(q)) return 7;
  if (/\bnext\s+month\b/i.test(q)) return 30;
  return defaultDays;
}

const ACTIVITY_LOG_PATTERNS = [
  /\b(activity\s*logs?|audit\s*logs?|audit\s*trail|user\s*activity|recent\s*activity)\b/i,
  /\bwho\s+(added|edited|updated|deleted|removed|logged)\b/i
];

/**
 * Deterministic NLP Intent & Entity Recognition (with follow-up context).
 */
function recognizeIntent(question, { lastIntent } = {}) {
  const q = question.toLowerCase().trim();
  const period = detectPeriod(q, 'month');
  const horizonDays = detectHorizonDays(q, 30);

  if (ACTIVITY_LOG_PATTERNS.some(pat => pat.test(q))) {
    return { fnName: 'blocked_activity_log', params: {} };
  }

  // Follow-up period refinement (e.g. "what about yesterday?", "and for this week?")
  if (lastIntent && ALLOWLISTED_FUNCTIONS[lastIntent] && q.split(/\s+/).length <= 6 && /\b(today|yesterday|week|month|year|all)\b/.test(q) && !/revenue|sell|stock|predict|category|product|restock/.test(q)) {
    return { fnName: lastIntent, params: { period, horizonDays } };
  }

  // Predictions & Reorder
  if (/\b(restock(ing)?|reorder(ing)?|replenish(ment)?|need.*stock|low.*run|buy.*again)\b/.test(q)) {
    return { fnName: 'getReorderRecommendations', params: { horizonDays } };
  }
  if (/\b(stock[- ]?out|run\s+out|out\s+of\s+stock\s+soon|finish\s+soon)\b/.test(q)) {
    return { fnName: 'predictStockOut', params: { horizonDays } };
  }
  if (/\b(predict|forecast|expect|estimate|future|next\s+month|next\s+\d+\s+days|will\s+sell\s+more)\b/.test(q)) {
    if (/\bcategor(y|ies)\b/.test(q)) {
      return { fnName: 'predictCategoryDemand', params: { horizonDays } };
    }
    return { fnName: 'predictProductDemand', params: { horizonDays } };
  }

  // Movement & Velocity
  if (/\b(not\s+selling|slow[- ]?moving|non[- ]?moving|dead\s+stock|unsold|stagnant)\b/.test(q)) {
    return { fnName: 'getSlowMovingProducts', params: { days: 30 } };
  }
  if (/\b(movement|velocity|fast[- ]?moving|slow\s+vs\s+fast)\b/.test(q)) {
    return { fnName: 'getStockMovement', params: { days: 30 } };
  }
  if (/\b(fastest|top[- ]?selling|best[- ]?selling|most\s+sold|popular\s+product)\b/.test(q)) {
    return { fnName: 'getTopSellingProducts', params: { period, limit: 10 } };
  }

  // Revenue
  if (/\b(categor(y|ies)|category[- ]?wise)\b/.test(q)) {
    return { fnName: 'getCategoryRevenue', params: { period } };
  }
  if (/\b(highest\s+revenue|top\s+revenue|product[- ]?wise|which\s+product.*revenue|best\s+product.*revenue)\b/.test(q)) {
    return { fnName: 'getProductRevenue', params: { period, limit: 10 } };
  }
  if (/\b(daily\s+revenue|day[- ]?by[- ]?day|revenue\s+trend|daily\s+sales)\b/.test(q)) {
    return { fnName: 'getDailyRevenue', params: { days: 30 } };
  }
  if (/\b(revenue|sales|income|earning|turnover|aov|average\s+order)\b/.test(q)) {
    return { fnName: 'getTotalRevenue', params: { period } };
  }

  // Fallback to general overview if question mentions stock/products
  if (/\b(product|stock|inventory)\b/.test(q)) {
    return { fnName: 'getStockMovement', params: { days: 30 } };
  }

  return { fnName: null, params: {} };
}

/**
 * Formats verified backend results into clear business explanations + tables + charts.
 */
function formatVerifiedResponse(fnName, data) {
  switch (fnName) {
    case 'getTotalRevenue': {
      const cmp = data.changePct !== null
        ? ` (${data.changePct >= 0 ? '+' : ''}${data.changePct}% vs previous period: ${formatINR(data.previousPeriodNetRevenue)})`
        : '';
      const unpricedNote = data.unpricedSalesCount > 0
        ? `\n\nNote: ${data.unpricedSalesCount} completed sale(s) had no unit price recorded (counted as ₹0).`
        : '';
      return {
        answer: `**${data.period} Net Revenue:** ${formatINR(data.netRevenue)}${cmp}\n` +
          `• Gross Sales: ${formatINR(data.grossRevenue)} | Discounts: ${formatINR(data.totalDiscounts)} | Refunds: ${formatINR(data.totalRefunds)}\n` +
          `• Completed Sales: ${data.completedSalesCount} (${data.totalUnitsSold} units sold) | Avg Order Value: ${formatINR(data.averageOrderValue)}` +
          (data.cancelledCount || data.returnedCount ? `\n• Cancelled: ${data.cancelledCount} | Returned: ${data.returnedCount}` : '') +
          unpricedNote,
        table: {
          headers: ['Metric', 'Value'],
          rows: [
            ['Period', data.period],
            ['Gross Revenue', formatINR(data.grossRevenue)],
            ['Discounts', formatINR(data.totalDiscounts)],
            ['Refunds / Returns', formatINR(data.totalRefunds)],
            ['Net Revenue', formatINR(data.netRevenue)],
            ['Completed Sales', String(data.completedSalesCount)],
            ['Total Units Sold', String(data.totalUnitsSold)],
            ['Average Order Value', formatINR(data.averageOrderValue)]
          ]
        },
        chart: null
      };
    }

    case 'getDailyRevenue': {
      const rows = data.series.slice(-14).map(d => [d.date, String(d.salesCount), String(d.unitsSold), formatINR(d.netRevenue)]);
      return {
        answer: data.series.length === 0
          ? 'No completed sales were recorded in the selected date range.'
          : `Recorded **${formatINR(data.totalNetRevenue)}** net revenue across **${data.daysWithSales} active sales day(s)**.`,
        table: rows.length ? { headers: ['Date', 'Sales', 'Units', 'Net Revenue'], rows } : null,
        chart: data.series.length ? {
          title: 'Daily Net Revenue (₹)',
          items: data.series.slice(-10).map(d => ({ label: d.date.slice(5), value: d.netRevenue, display: formatINR(d.netRevenue) }))
        } : null
      };
    }

    case 'getProductRevenue': {
      if (data.products.length === 0) {
        return { answer: `No completed product sales found for **${data.period}**.`, table: null, chart: null };
      }
      const top = data.products[0];
      return {
        answer: `Top revenue product for **${data.period}** is **${top.productName}** with **${formatINR(top.netRevenue)}** (${top.unitsSold} ${top.unit} sold, ${top.sharePct}% of ${formatINR(data.totalNetRevenue)} total).`,
        table: {
          headers: ['Product', 'Category', 'Units Sold', 'Net Revenue', 'Share'],
          rows: data.products.map(p => [p.productName, p.category, `${p.unitsSold} ${p.unit}`, formatINR(p.netRevenue), `${p.sharePct}%`])
        },
        chart: {
          title: `Top Products by Revenue (${data.period})`,
          items: data.products.slice(0, 6).map(p => ({ label: p.productName, value: p.netRevenue, display: formatINR(p.netRevenue) }))
        }
      };
    }

    case 'getCategoryRevenue': {
      if (data.categories.length === 0) {
        return { answer: `No category sales found for **${data.period}**.`, table: null, chart: null };
      }
      const top = data.categories[0];
      return {
        answer: `**${data.period} Category Revenue** totals **${formatINR(data.totalNetRevenue)}**. Leading category: **${top.category}** (${formatINR(top.netRevenue)}, ${top.sharePct}%).`,
        table: {
          headers: ['Category', 'Sales', 'Units Sold', 'Net Revenue', 'Share'],
          rows: data.categories.map(c => [c.category, String(c.salesCount), String(c.unitsSold), formatINR(c.netRevenue), `${c.sharePct}%`])
        },
        chart: {
          title: `Revenue by Category (${data.period})`,
          items: data.categories.slice(0, 6).map(c => ({ label: c.category, value: c.netRevenue, display: formatINR(c.netRevenue) }))
        }
      };
    }

    case 'getTopSellingProducts': {
      if (data.products.length === 0) {
        return { answer: `No completed sales found for **${data.period}**.`, table: null, chart: null };
      }
      const top = data.products[0];
      return {
        answer: `Fastest-selling product for **${data.period}** is **${top.productName}** (**${top.unitsSold} ${top.unit}** sold, ${formatINR(top.netRevenue)} net revenue).`,
        table: {
          headers: ['Product', 'Category', 'Units Sold', 'Sales Count', 'Net Revenue'],
          rows: data.products.map(p => [p.productName, p.category, `${p.unitsSold} ${p.unit}`, String(p.salesCount), formatINR(p.netRevenue)])
        },
        chart: {
          title: `Top Selling Products (${data.period})`,
          items: data.products.slice(0, 6).map(p => ({ label: p.productName, value: p.unitsSold, display: `${p.unitsSold} ${p.unit}` }))
        }
      };
    }

    case 'getSlowMovingProducts': {
      const combined = [...data.nonMoving, ...data.slowMoving].slice(0, 15);
      if (combined.length === 0) {
        return { answer: `All products in your catalog had healthy sales over the last ${data.windowDays} days.`, table: null, chart: null };
      }
      return {
        answer: `Found **${data.nonMoving.length} non-moving** (0 sales) and **${data.slowMoving.length} slow-moving** product(s) over the last **${data.windowDays} days**.`,
        table: {
          headers: ['Product', 'Available', 'Sold (30d)', 'Daily Velocity', 'Status'],
          rows: combined.map(i => [i.productName, `${i.availableQty} ${i.unit}`, String(i.unitsSold), String(i.dailyVelocity), i.movement])
        },
        chart: null
      };
    }

    case 'getStockMovement': {
      return {
        answer: `**Stock Movement (Last ${data.windowDays} Days)** across ${data.totalProducts} product(s):\n` +
          `• Fast-Moving: ${data.fastMoving.length} | Medium-Moving: ${data.mediumMoving.length} | Slow-Moving: ${data.slowMoving.length} | Non-Moving: ${data.nonMoving.length}`,
        table: {
          headers: ['Product', 'Available', 'Sold', 'Daily Velocity', 'Classification'],
          rows: data.items.slice(0, 15).map(i => [i.productName, `${i.availableQty} ${i.unit}`, String(i.unitsSold), String(i.dailyVelocity), i.movement])
        },
        chart: null
      };
    }

    case 'predictProductDemand': {
      const reliable = data.forecasts.filter(f => !f.insufficientData);
      const insufficient = data.forecasts.filter(f => f.insufficientData);
      if (reliable.length === 0) {
        return {
          answer: `**Insufficient Historical Data for ${data.horizonDays}-Day Forecast:** None of your products currently have at least 3 completed sales across 7+ days of history. Record more sales transactions to unlock reliable ML demand forecasts.`,
          table: insufficient.length ? {
            headers: ['Product', 'Available', 'Status', 'Reason'],
            rows: insufficient.slice(0, 10).map(f => [f.productName, `${f.availableQty} ${f.unit}`, 'Insufficient Data', f.reason])
          } : null,
          chart: null
        };
      }
      const top = reliable[0];
      return {
        answer: `**${data.horizonDays}-Day Demand Forecast:** Total predicted demand across reliable products is **${data.totalPredictedUnits} units**. Highest predicted demand: **${top.productName}** (~**${top.predictedTotal} ${top.unit}** using *${top.algorithm}*, confidence: **${top.confidence}**).` +
          (insufficient.length ? `\n\n*${insufficient.length} product(s) had insufficient history (<3 sales or <7 days) and were excluded from totals.*` : ''),
        table: {
          headers: ['Product', 'Predicted', 'Algorithm', 'Confidence', 'WAPE', 'Available', 'Stock-out'],
          rows: data.forecasts.slice(0, 12).map(f => [
            f.productName,
            f.insufficientData ? 'N/A' : `${f.predictedTotal} ${f.unit}`,
            f.algorithm,
            f.confidence,
            f.metrics?.wape !== null && f.metrics?.wape !== undefined ? `${f.metrics.wape}%` : 'N/A',
            `${f.availableQty} ${f.unit}`,
            f.stockOutDays !== null ? `${f.stockOutDays}d` : '—'
          ])
        },
        chart: {
          title: `Predicted Demand (Next ${data.horizonDays} Days)`,
          items: reliable.slice(0, 6).map(f => ({ label: f.productName, value: f.predictedTotal, display: `${f.predictedTotal} ${f.unit}` }))
        }
      };
    }

    case 'predictCategoryDemand': {
      if (data.categories.length === 0) {
        return { answer: `No categories found for ${data.horizonDays}-day demand prediction.`, table: null, chart: null };
      }
      return {
        answer: `**Category Demand Forecast (Next ${data.horizonDays} Days):**`,
        table: {
          headers: ['Category', 'Predicted Units', 'Products Forecasted'],
          rows: data.categories.map(c => [c.category, String(c.predictedTotal), `${c.reliableCount}/${c.productCount}`])
        },
        chart: {
          title: `Predicted Category Demand (Next ${data.horizonDays} Days)`,
          items: data.categories.slice(0, 6).map(c => ({ label: c.category, value: c.predictedTotal, display: `${c.predictedTotal} units` }))
        }
      };
    }

    case 'predictStockOut': {
      if (data.atRiskCount === 0) {
        return { answer: `No products with sufficient sales history are projected to run out of stock within the next **${data.horizonDays} days**.`, table: null, chart: null };
      }
      return {
        answer: `**${data.atRiskCount} product(s)** are projected to run out of stock within the next **${data.horizonDays} days** based on current inventory and ML demand rates.`,
        table: {
          headers: ['Product', 'Available', 'Daily Rate', 'Est. Stock-out', 'Reorder Qty', 'Algorithm'],
          rows: data.atRiskProducts.map(f => [
            f.productName,
            `${f.availableQty} ${f.unit}`,
            `${f.dailyRate}/day`,
            f.stockOutDays === 0 ? 'Out Now' : `${f.stockOutDays} days`,
            `${f.recommendedReorderQty} ${f.unit}`,
            f.algorithm
          ])
        },
        chart: null
      };
    }

    case 'getReorderRecommendations': {
      if (data.recommendationCount === 0) {
        return { answer: `No immediate restocking is recommended for products with sufficient sales history over the next **${data.horizonDays} days**.`, table: null, chart: null };
      }
      return {
        answer: `**${data.recommendationCount} product(s)** need restocking based on ${data.horizonDays}-day demand forecasts, supplier lead time, and 95% service-level safety stock.`,
        table: {
          headers: ['Product', 'Available', 'Forecast Demand', 'Est. Stock-out', 'Suggested Reorder', 'Confidence'],
          rows: data.recommendations.map(r => [
            r.productName,
            `${r.availableQty} ${r.unit}`,
            `${r.predictedTotal} ${r.unit}`,
            r.stockOutDays !== null ? `${r.stockOutDays}d` : '—',
            `**${r.recommendedReorderQty} ${r.unit}**`,
            r.confidence
          ])
        },
        chart: null
      };
    }

    default:
      return { answer: 'Unable to process request.', table: null, chart: null };
  }
}

/**
 * Optional LLM natural-language polish (strictly read-only, receives ONLY aggregated metrics, no PII).
 * Falls back gracefully to deterministic verified answer if API key is absent or provider fails.
 */
async function optionalPolishWithLLM(question, fnName, verifiedAnswer, verifiedData) {
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) return verifiedAnswer;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [{
              text: `You are a concise business analytics assistant for Stocktracker. Summarize the verified result below in 2-4 clear sentences for a shop owner. NEVER invent numbers or contradict the verified data.\n\nUser Question: ${question}\nFunction: ${fnName}\nVerified Summary: ${verifiedAnswer}\nVerified JSON: ${JSON.stringify(verifiedData).slice(0, 2500)}`
            }]
          }]
        })
      }
    );
    clearTimeout(timer);
    if (!resp.ok) return verifiedAnswer;
    const json = await resp.json();
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
    return text && text.trim() ? text.trim() : verifiedAnswer;
  } catch {
    return verifiedAnswer;
  }
}

async function handleChatQuery({ shopId, message, lastIntent = null, tzOffsetMinutes = 0 }) {
  if (!message || typeof message !== 'string') {
    throw new Error('Question message is required.');
  }
  const cleanMsg = message.trim();
  if (cleanMsg.length < 2 || cleanMsg.length > 1000) {
    throw new Error('Question must be between 2 and 1000 characters.');
  }

  for (const pat of INJECTION_PATTERNS) {
    if (pat.test(cleanMsg)) {
      throw new Error('Invalid query: disallowed characters or instruction override detected.');
    }
  }

  const safeLastIntent = typeof lastIntent === 'string' && ALLOWLISTED_FUNCTIONS[lastIntent] ? lastIntent : null;
  const { fnName, params } = recognizeIntent(cleanMsg, {
    lastIntent: safeLastIntent
  });

  let assistantPayload;
  if (fnName === 'blocked_activity_log') {
    assistantPayload = {
      answer: 'Activity Log and audit trail data are not accessible to the AI Assistant. Please open the **Activity Logs** page to view user actions and audit records.\n\nI can still help with **revenue**, **product/category sales**, **stock movement**, **demand forecasts**, and **reorder recommendations**.',
      intent: 'blocked_activity_log',
      table: null,
      chart: null
    };
  } else if (!fnName || !ALLOWLISTED_FUNCTIONS[fnName]) {
    assistantPayload = {
      answer: 'I can help with your **revenue**, **product/category sales**, **stock movement**, **demand forecasts**, **stock-out alerts**, and **reorder recommendations**. Try asking:\n• "What is my total revenue today?"\n• "Show revenue category-wise"\n• "Which products need restocking?"\n• "Predict my sales for the next 30 days"',
      intent: 'help',
      table: null,
      chart: null
    };
  } else {
    const fn = ALLOWLISTED_FUNCTIONS[fnName];
    const verifiedData = await fn({ shopId, tzOffsetMinutes, ...params });
    const formatted = formatVerifiedResponse(fnName, verifiedData);
    const finalAnswer = await optionalPolishWithLLM(cleanMsg, fnName, formatted.answer, verifiedData);
    assistantPayload = {
      answer: finalAnswer,
      intent: fnName,
      table: formatted.table,
      chart: formatted.chart
    };
  }

  return assistantPayload;
}

module.exports = {
  ALLOWLISTED_FUNCTIONS,
  recognizeIntent,
  formatVerifiedResponse,
  handleChatQuery
};
