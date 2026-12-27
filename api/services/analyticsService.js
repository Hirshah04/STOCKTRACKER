const Activity = require('../models/Activity');
const Stock = require('../models/Stock');

/**
 * Resolves start/end Date bounds for a named period or custom range,
 * plus the immediately preceding comparison period of equal length.
 */
function resolveDateRange({ period = 'month', startDate = null, endDate = null, tzOffsetMinutes = 0 } = {}) {
  const offsetMs = (Number(tzOffsetMinutes) || 0) * 60 * 1000;
  const nowLocal = new Date(Date.now() - offsetMs);

  const startOfDayUtc = (y, m, d) => new Date(Date.UTC(y, m, d, 0, 0, 0, 0) + offsetMs);
  const endOfDayUtc = (y, m, d) => new Date(Date.UTC(y, m, d, 23, 59, 59, 999) + offsetMs);

  if (startDate && endDate) {
    const s = new Date(startDate);
    const e = new Date(endDate);
    if (!isNaN(s.getTime()) && !isNaN(e.getTime())) {
      const start = startOfDayUtc(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate());
      const end = endOfDayUtc(e.getUTCFullYear(), e.getUTCMonth(), e.getUTCDate());
      const spanMs = Math.max(86400000, end.getTime() - start.getTime() + 1);
      return {
        label: `${startDate} to ${endDate}`,
        start,
        end,
        prevStart: new Date(start.getTime() - spanMs),
        prevEnd: new Date(start.getTime() - 1)
      };
    }
  }

  const y = nowLocal.getUTCFullYear();
  const m = nowLocal.getUTCMonth();
  const d = nowLocal.getUTCDate();

  switch (period) {
    case 'today': {
      const start = startOfDayUtc(y, m, d);
      const end = endOfDayUtc(y, m, d);
      return {
        label: 'Today',
        start,
        end,
        prevStart: startOfDayUtc(y, m, d - 1),
        prevEnd: endOfDayUtc(y, m, d - 1)
      };
    }
    case 'yesterday': {
      const start = startOfDayUtc(y, m, d - 1);
      const end = endOfDayUtc(y, m, d - 1);
      return {
        label: 'Yesterday',
        start,
        end,
        prevStart: startOfDayUtc(y, m, d - 2),
        prevEnd: endOfDayUtc(y, m, d - 2)
      };
    }
    case 'week': {
      const start = startOfDayUtc(y, m, d - 6);
      const end = endOfDayUtc(y, m, d);
      return {
        label: 'Last 7 Days',
        start,
        end,
        prevStart: startOfDayUtc(y, m, d - 13),
        prevEnd: endOfDayUtc(y, m, d - 7)
      };
    }
    case 'year': {
      const start = startOfDayUtc(y, 0, 1);
      const end = endOfDayUtc(y, m, d);
      return {
        label: `Year ${y}`,
        start,
        end,
        prevStart: startOfDayUtc(y - 1, 0, 1),
        prevEnd: endOfDayUtc(y - 1, m, d)
      };
    }
    case 'last_month': {
      const start = startOfDayUtc(y, m - 1, 1);
      const end = endOfDayUtc(y, m, 0);
      return {
        label: 'Last Month',
        start,
        end,
        prevStart: startOfDayUtc(y, m - 2, 1),
        prevEnd: endOfDayUtc(y, m - 1, 0)
      };
    }
    case 'all': {
      return {
        label: 'All Time',
        start: null,
        end: null,
        prevStart: null,
        prevEnd: null
      };
    }
    case 'month':
    default: {
      const start = startOfDayUtc(y, m, 1);
      const end = endOfDayUtc(y, m, d);
      return {
        label: 'This Month',
        start,
        end,
        prevStart: startOfDayUtc(y, m - 1, 1),
        prevEnd: endOfDayUtc(y, m, 0)
      };
    }
  }
}

function buildEffectiveDateExpr() {
  return { $ifNull: ['$saleDate', '$timestamp'] };
}

function buildSalesMatch(shopId, start, end) {
  const match = { shopId, type: 'sell' };
  if (start && end) {
    match.$expr = {
      $and: [
        { $gte: [buildEffectiveDateExpr(), start] },
        { $lte: [buildEffectiveDateExpr(), end] }
      ]
    };
  }
  return match;
}

async function aggregateRevenueSummary(shopId, start, end) {
  const match = buildSalesMatch(shopId, start, end);
  const rows = await Activity.aggregate([
    { $match: match },
    {
      $addFields: {
        effStatus: { $ifNull: ['$status', 'completed'] },
        lineGross: {
          $multiply: [
            { $ifNull: ['$quantity', 0] },
            { $ifNull: ['$price', 0] }
          ]
        },
        lineDiscount: { $ifNull: ['$discount', 0] },
        lineRefund: { $ifNull: ['$refundAmount', 0] }
      }
    },
    {
      $group: {
        _id: null,
        completedSalesCount: { $sum: { $cond: [{ $eq: ['$effStatus', 'completed'] }, 1, 0] } },
        cancelledCount: { $sum: { $cond: [{ $eq: ['$effStatus', 'cancelled'] }, 1, 0] } },
        returnedCount: { $sum: { $cond: [{ $eq: ['$effStatus', 'returned'] }, 1, 0] } },
        unpricedSalesCount: {
          $sum: {
            $cond: [
              { $and: [{ $eq: ['$effStatus', 'completed'] }, { $eq: [{ $ifNull: ['$price', null] }, null] }] },
              1,
              0
            ]
          }
        },
        totalUnitsSold: { $sum: { $cond: [{ $eq: ['$effStatus', 'completed'] }, { $ifNull: ['$quantity', 0] }, 0] } },
        grossRevenue: { $sum: { $cond: [{ $ne: ['$effStatus', 'cancelled'] }, '$lineGross', 0] } },
        totalDiscounts: { $sum: { $cond: [{ $ne: ['$effStatus', 'cancelled'] }, '$lineDiscount', 0] } },
        totalRefunds: {
          $sum: {
            $cond: [
              { $eq: ['$effStatus', 'returned'] },
              { $max: ['$lineRefund', '$lineGross'] },
              { $cond: [{ $eq: ['$effStatus', 'completed'] }, '$lineRefund', 0] }
            ]
          }
        }
      }
    }
  ]);

  const r = rows[0] || {
    completedSalesCount: 0,
    cancelledCount: 0,
    returnedCount: 0,
    unpricedSalesCount: 0,
    totalUnitsSold: 0,
    grossRevenue: 0,
    totalDiscounts: 0,
    totalRefunds: 0
  };
  const netRevenue = Math.max(0, Number((r.grossRevenue - r.totalDiscounts - r.totalRefunds).toFixed(2)));
  const averageOrderValue = r.completedSalesCount > 0 ? Number((netRevenue / r.completedSalesCount).toFixed(2)) : 0;

  return {
    completedSalesCount: r.completedSalesCount,
    cancelledCount: r.cancelledCount,
    returnedCount: r.returnedCount,
    unpricedSalesCount: r.unpricedSalesCount,
    totalUnitsSold: r.totalUnitsSold,
    grossRevenue: Number(r.grossRevenue.toFixed(2)),
    totalDiscounts: Number(r.totalDiscounts.toFixed(2)),
    totalRefunds: Number(r.totalRefunds.toFixed(2)),
    netRevenue,
    averageOrderValue
  };
}

/**
 * 1. getTotalRevenue
 */
async function getTotalRevenue({ shopId, period = 'month', startDate = null, endDate = null, tzOffsetMinutes = 0 }) {
  const range = resolveDateRange({ period, startDate, endDate, tzOffsetMinutes });
  const current = await aggregateRevenueSummary(shopId, range.start, range.end);

  let previous = null;
  let changePct = null;
  if (range.prevStart && range.prevEnd) {
    previous = await aggregateRevenueSummary(shopId, range.prevStart, range.prevEnd);
    if (previous.netRevenue > 0) {
      changePct = Number((((current.netRevenue - previous.netRevenue) / previous.netRevenue) * 100).toFixed(1));
    } else if (current.netRevenue > 0) {
      changePct = 100;
    } else {
      changePct = 0;
    }
  }

  return {
    period: range.label,
    startDate: range.start ? range.start.toISOString() : null,
    endDate: range.end ? range.end.toISOString() : null,
    ...current,
    previousPeriodNetRevenue: previous ? previous.netRevenue : null,
    changePct
  };
}

/**
 * 2. getDailyRevenue
 */
async function getDailyRevenue({ shopId, days = 30, startDate = null, endDate = null, tzOffsetMinutes = 0 }) {
  const end = endDate ? new Date(endDate) : new Date();
  const start = startDate ? new Date(startDate) : new Date(end.getTime() - (Math.max(1, days) - 1) * 86400000);
  const range = resolveDateRange({
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
    tzOffsetMinutes
  });

  const rows = await Activity.aggregate([
    { $match: buildSalesMatch(shopId, range.start, range.end) },
    {
      $addFields: {
        effStatus: { $ifNull: ['$status', 'completed'] },
        effDate: buildEffectiveDateExpr(),
        lineGross: { $multiply: [{ $ifNull: ['$quantity', 0] }, { $ifNull: ['$price', 0] }] },
        lineDiscount: { $ifNull: ['$discount', 0] },
        lineRefund: { $ifNull: ['$refundAmount', 0] }
      }
    },
    { $match: { effStatus: { $ne: 'cancelled' } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$effDate' } },
        grossRevenue: { $sum: '$lineGross' },
        discounts: { $sum: '$lineDiscount' },
        refunds: {
          $sum: {
            $cond: [{ $eq: ['$effStatus', 'returned'] }, { $max: ['$lineRefund', '$lineGross'] }, '$lineRefund']
          }
        },
        unitsSold: { $sum: { $cond: [{ $eq: ['$effStatus', 'completed'] }, { $ifNull: ['$quantity', 0] }, 0] } },
        salesCount: { $sum: { $cond: [{ $eq: ['$effStatus', 'completed'] }, 1, 0] } }
      }
    },
    { $sort: { _id: 1 } }
  ]);

  const series = rows.map(r => {
    const net = Math.max(0, Number((r.grossRevenue - r.discounts - r.refunds).toFixed(2)));
    return {
      date: r._id,
      grossRevenue: Number(r.grossRevenue.toFixed(2)),
      discounts: Number(r.discounts.toFixed(2)),
      refunds: Number(r.refunds.toFixed(2)),
      netRevenue: net,
      unitsSold: r.unitsSold,
      salesCount: r.salesCount
    };
  });

  const totalNet = series.reduce((s, d) => s + d.netRevenue, 0);
  return {
    startDate: range.start.toISOString(),
    endDate: range.end.toISOString(),
    totalNetRevenue: Number(totalNet.toFixed(2)),
    daysWithSales: series.length,
    series
  };
}

/**
 * 3. getProductRevenue
 */
async function getProductRevenue({ shopId, period = 'month', startDate = null, endDate = null, productQuery = '', limit = 15, tzOffsetMinutes = 0 }) {
  const range = resolveDateRange({ period, startDate, endDate, tzOffsetMinutes });
  const match = buildSalesMatch(shopId, range.start, range.end);

  const pipeline = [
    { $match: match },
    {
      $addFields: {
        effStatus: { $ifNull: ['$status', 'completed'] },
        lineGross: { $multiply: [{ $ifNull: ['$quantity', 0] }, { $ifNull: ['$price', 0] }] },
        lineDiscount: { $ifNull: ['$discount', 0] },
        lineRefund: { $ifNull: ['$refundAmount', 0] }
      }
    },
    { $match: { effStatus: { $ne: 'cancelled' } } },
    {
      $group: {
        _id: { $cond: [{ $gt: [{ $ifNull: ['$productId', ''] }, ''] }, '$productId', '$itemName'] },
        productName: { $first: '$itemName' },
        category: { $first: '$category' },
        unit: { $first: '$unit' },
        grossRevenue: { $sum: '$lineGross' },
        discounts: { $sum: '$lineDiscount' },
        refunds: {
          $sum: {
            $cond: [{ $eq: ['$effStatus', 'returned'] }, { $max: ['$lineRefund', '$lineGross'] }, '$lineRefund']
          }
        },
        unitsSold: { $sum: { $cond: [{ $eq: ['$effStatus', 'completed'] }, { $ifNull: ['$quantity', 0] }, 0] } },
        salesCount: { $sum: { $cond: [{ $eq: ['$effStatus', 'completed'] }, 1, 0] } }
      }
    }
  ];

  let rows = await Activity.aggregate(pipeline);
  if (productQuery && productQuery.trim()) {
    const q = productQuery.trim().toLowerCase();
    rows = rows.filter(r => (r.productName || '').toLowerCase().includes(q));
  }

  const mapped = rows
    .map(r => {
      const netRevenue = Math.max(0, Number((r.grossRevenue - r.discounts - r.refunds).toFixed(2)));
      return {
        productId: r._id,
        productName: r.productName,
        category: r.category || 'Uncategorized',
        unit: r.unit || 'piece',
        unitsSold: r.unitsSold,
        salesCount: r.salesCount,
        grossRevenue: Number(r.grossRevenue.toFixed(2)),
        netRevenue
      };
    })
    .sort((a, b) => b.netRevenue - a.netRevenue || b.unitsSold - a.unitsSold);

  const totalNet = mapped.reduce((s, r) => s + r.netRevenue, 0);
  const top = mapped.slice(0, limit).map(r => ({
    ...r,
    sharePct: totalNet > 0 ? Number(((r.netRevenue / totalNet) * 100).toFixed(1)) : 0
  }));

  return {
    period: range.label,
    totalNetRevenue: Number(totalNet.toFixed(2)),
    productCount: mapped.length,
    products: top
  };
}

/**
 * 4. getCategoryRevenue
 */
async function getCategoryRevenue({ shopId, period = 'month', startDate = null, endDate = null, tzOffsetMinutes = 0 }) {
  const range = resolveDateRange({ period, startDate, endDate, tzOffsetMinutes });
  const rows = await Activity.aggregate([
    { $match: buildSalesMatch(shopId, range.start, range.end) },
    {
      $addFields: {
        effStatus: { $ifNull: ['$status', 'completed'] },
        lineGross: { $multiply: [{ $ifNull: ['$quantity', 0] }, { $ifNull: ['$price', 0] }] },
        lineDiscount: { $ifNull: ['$discount', 0] },
        lineRefund: { $ifNull: ['$refundAmount', 0] }
      }
    },
    { $match: { effStatus: { $ne: 'cancelled' } } },
    {
      $group: {
        _id: { $cond: [{ $gt: [{ $ifNull: ['$category', ''] }, ''] }, '$category', 'Uncategorized'] },
        grossRevenue: { $sum: '$lineGross' },
        discounts: { $sum: '$lineDiscount' },
        refunds: {
          $sum: {
            $cond: [{ $eq: ['$effStatus', 'returned'] }, { $max: ['$lineRefund', '$lineGross'] }, '$lineRefund']
          }
        },
        unitsSold: { $sum: { $cond: [{ $eq: ['$effStatus', 'completed'] }, { $ifNull: ['$quantity', 0] }, 0] } },
        salesCount: { $sum: { $cond: [{ $eq: ['$effStatus', 'completed'] }, 1, 0] } }
      }
    }
  ]);

  const categories = rows
    .map(r => ({
      category: r._id,
      unitsSold: r.unitsSold,
      salesCount: r.salesCount,
      grossRevenue: Number(r.grossRevenue.toFixed(2)),
      netRevenue: Math.max(0, Number((r.grossRevenue - r.discounts - r.refunds).toFixed(2)))
    }))
    .sort((a, b) => b.netRevenue - a.netRevenue || b.unitsSold - a.unitsSold);

  const totalNet = categories.reduce((s, c) => s + c.netRevenue, 0);
  return {
    period: range.label,
    totalNetRevenue: Number(totalNet.toFixed(2)),
    categories: categories.map(c => ({
      ...c,
      sharePct: totalNet > 0 ? Number(((c.netRevenue / totalNet) * 100).toFixed(1)) : 0
    }))
  };
}

/**
 * 5. getTopSellingProducts
 */
async function getTopSellingProducts({ shopId, period = 'month', startDate = null, endDate = null, limit = 10, tzOffsetMinutes = 0 }) {
  const res = await getProductRevenue({ shopId, period, startDate, endDate, limit: 100, tzOffsetMinutes });
  const sortedByUnits = [...res.products]
    .sort((a, b) => b.unitsSold - a.unitsSold || b.netRevenue - a.netRevenue)
    .slice(0, limit);
  return {
    period: res.period,
    products: sortedByUnits
  };
}

/**
 * 6 & 7. getStockMovement & getSlowMovingProducts
 */
async function getStockMovement({ shopId, days = 30 }) {
  const windowDays = Math.max(1, Number(days) || 30);
  const since = new Date(Date.now() - windowDays * 86400000);

  const [stocks, salesRows] = await Promise.all([
    Stock.find({ shopId }).lean(),
    Activity.aggregate([
      {
        $match: {
          shopId,
          type: 'sell',
          $expr: {
            $and: [
              { $gte: [buildEffectiveDateExpr(), since] },
              { $eq: [{ $ifNull: ['$status', 'completed'] }, 'completed'] }
            ]
          }
        }
      },
      {
        $group: {
          _id: { $cond: [{ $gt: [{ $ifNull: ['$productId', ''] }, ''] }, '$productId', '$itemName'] },
          unitsSold: { $sum: { $ifNull: ['$quantity', 0] } },
          salesCount: { $sum: 1 }
        }
      }
    ])
  ]);

  const salesMap = new Map();
  salesRows.forEach(r => salesMap.set(String(r._id), r));

  const items = stocks.map(s => {
    const key = s.productId || s.name;
    const sale = salesMap.get(String(key)) || salesMap.get(s.name) || { unitsSold: 0, salesCount: 0 };
    const dailyVelocity = Number((sale.unitsSold / windowDays).toFixed(3));
    return {
      productId: s.productId || s.stockId,
      productName: s.name,
      category: s.category,
      availableQty: s.quantity,
      unit: s.unit,
      unitsSold: sale.unitsSold,
      salesCount: sale.salesCount,
      dailyVelocity
    };
  });

  // Classify using relative velocity among active items
  const activeVelocities = items.filter(i => i.dailyVelocity > 0).map(i => i.dailyVelocity).sort((a, b) => a - b);
  const p66 = activeVelocities.length > 0 ? activeVelocities[Math.floor(activeVelocities.length * 0.66)] : 1;
  const p33 = activeVelocities.length > 0 ? activeVelocities[Math.floor(activeVelocities.length * 0.33)] : 0.2;

  const classified = items.map(i => {
    let movement = 'Non-Moving';
    if (i.unitsSold > 0) {
      if (i.dailyVelocity >= p66) movement = 'Fast-Moving';
      else if (i.dailyVelocity >= p33) movement = 'Medium-Moving';
      else movement = 'Slow-Moving';
    }
    return { ...i, movement };
  }).sort((a, b) => b.dailyVelocity - a.dailyVelocity);

  return {
    windowDays,
    totalProducts: classified.length,
    fastMoving: classified.filter(i => i.movement === 'Fast-Moving'),
    mediumMoving: classified.filter(i => i.movement === 'Medium-Moving'),
    slowMoving: classified.filter(i => i.movement === 'Slow-Moving'),
    nonMoving: classified.filter(i => i.movement === 'Non-Moving'),
    items: classified
  };
}

async function getSlowMovingProducts({ shopId, days = 30 }) {
  const movement = await getStockMovement({ shopId, days });
  return {
    windowDays: movement.windowDays,
    slowMoving: movement.slowMoving,
    nonMoving: movement.nonMoving,
    combinedCount: movement.slowMoving.length + movement.nonMoving.length
  };
}

module.exports = {
  resolveDateRange,
  getTotalRevenue,
  getDailyRevenue,
  getProductRevenue,
  getCategoryRevenue,
  getTopSellingProducts,
  getSlowMovingProducts,
  getStockMovement
};
