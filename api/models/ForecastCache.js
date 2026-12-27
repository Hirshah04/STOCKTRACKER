const mongoose = require('mongoose');

const forecastCacheSchema = new mongoose.Schema({
  shopId: { type: String, required: true, index: true },
  productId: { type: String, required: true },
  productName: { type: String, default: '' },
  category: { type: String, default: '' },
  horizonDays: { type: Number, required: true, default: 30 },
  algorithm: { type: String, required: true },
  predictedTotal: { type: Number, default: 0 },
  dailyRate: { type: Number, default: 0 },
  confidence: { type: String, default: 'low' },
  insufficientData: { type: Boolean, default: false },
  reason: { type: String, default: '' },
  metrics: {
    mae: { type: Number, default: null },
    rmse: { type: Number, default: null },
    wape: { type: Number, default: null }
  },
  availableQty: { type: Number, default: 0 },
  stockOutDays: { type: Number, default: null },
  recommendedReorderQty: { type: Number, default: 0 },
  salesCountAtTraining: { type: Number, default: 0 },
  historyDaysUsed: { type: Number, default: 0 },
  generatedAt: { type: Date, default: Date.now }
}, {
  timestamps: true
});

forecastCacheSchema.index({ shopId: 1, productId: 1, horizonDays: 1 }, { unique: true });

module.exports = mongoose.models.ForecastCache || mongoose.model('ForecastCache', forecastCacheSchema);
