const mongoose = require('mongoose');

const chatMessageSchema = new mongoose.Schema({
  shopId: { type: String, required: true, index: true },
  userId: { type: String, required: true, index: true },
  role: { type: String, enum: ['user', 'assistant'], required: true },
  content: { type: String, required: true },
  intent: { type: String, default: '' },
  structuredData: { type: mongoose.Schema.Types.Mixed, default: null },
  timestamp: { type: Date, default: Date.now }
}, {
  timestamps: true
});

chatMessageSchema.index({ shopId: 1, userId: 1, timestamp: -1 });

module.exports = mongoose.models.ChatHistory || mongoose.model('ChatHistory', chatMessageSchema);
