import { apiRequest } from './api';

export const aiService = {
  async getInsights() {
    const tzOffsetMinutes = new Date().getTimezoneOffset();
    return apiRequest(`/api/ai/insights?tzOffsetMinutes=${tzOffsetMinutes}`);
  },

  async getHistory() {
    return apiRequest('/api/ai/history');
  },

  async sendMessage(message) {
    return apiRequest('/api/ai/chat', {
      method: 'POST',
      body: {
        message,
        tzOffsetMinutes: new Date().getTimezoneOffset()
      }
    });
  },

  async clearHistory() {
    return apiRequest('/api/ai/history', {
      method: 'DELETE'
    });
  }
};

export default aiService;
