import { apiRequest } from './api';

export const aiService = {
  async getInsights() {
    const tzOffsetMinutes = new Date().getTimezoneOffset();
    return apiRequest(`/api/ai/insights?tzOffsetMinutes=${tzOffsetMinutes}`);
  },

  async sendMessage(message, { lastIntent = null, signal = undefined } = {}) {
    return apiRequest('/api/ai/chat', {
      method: 'POST',
      signal,
      body: {
        message,
        lastIntent: lastIntent || undefined,
        tzOffsetMinutes: new Date().getTimezoneOffset()
      }
    });
  }
};

export default aiService;
