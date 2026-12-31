import { apiRequest } from './api';

export const stockService = {
  async getStocks() {
    return apiRequest('/api/stocks');
  },

  async getStock(id) {
    return apiRequest(`/api/stocks/${id}`);
  },

  async getPurchaseHistory(id) {
    return apiRequest(`/api/stocks/${id}/purchases`);
  },

  async addStock(stockData) {
    return apiRequest('/api/stocks', {
      method: 'POST',
      body: stockData
    });
  },

  async updateStock(id, stockData) {
    return apiRequest(`/api/stocks/${id}`, {
      method: 'PUT',
      body: stockData
    });
  },

  async deleteStock(id) {
    return apiRequest(`/api/stocks/${id}`, {
      method: 'DELETE'
    });
  },

  async sellStock(id, sellData) {
    return apiRequest(`/api/stocks/${id}/sell`, {
      method: 'POST',
      body: sellData
    });
  },

  async defectiveStock(id, defectiveData) {
    return apiRequest(`/api/stocks/${id}/defective`, {
      method: 'POST',
      body: defectiveData
    });
  },

  async getActivities({ period = 'all', date = '', sort = 'desc' } = {}) {
    let query = `?sort=${sort}`;
    if (date) {
      query += `&date=${date}`;
    } else if (period && period !== 'all') {
      query += `&period=${period}`;
    }
    return apiRequest(`/api/activities${query}`);
  },

  async getCategories() {
    return apiRequest('/api/categories');
  },

  async createCategory(name) {
    return apiRequest('/api/categories', {
      method: 'POST',
      body: { name }
    });
  },

  async updateCategory(oldName, newName) {
    return apiRequest('/api/categories', {
      method: 'PUT',
      body: { oldName, newName }
    });
  },

  async deleteCategory(name) {
    return apiRequest(`/api/categories/${encodeURIComponent(name)}`, {
      method: 'DELETE'
    });
  },

  async updateSale(activityId, saleData) {
    return apiRequest(`/api/sales/${encodeURIComponent(activityId)}`, {
      method: 'PUT',
      body: saleData
    });
  },

  async deleteSale(activityId) {
    return apiRequest(`/api/sales/${encodeURIComponent(activityId)}`, {
      method: 'DELETE'
    });
  }
};

export default stockService;
