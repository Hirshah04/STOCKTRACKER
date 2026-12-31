import { apiRequest } from './api';

export const productService = {
  async getProducts() {
    return apiRequest('/api/products');
  },

  async createProduct({ name, category, sku }) {
    return apiRequest('/api/products', {
      method: 'POST',
      body: { name, category, sku }
    });
  },

  async updateProduct(id, { name, category, sku }) {
    return apiRequest(`/api/products/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: { name, category, sku }
    });
  },

  async deleteProduct(id) {
    return apiRequest(`/api/products/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });
  }
};

export default productService;
