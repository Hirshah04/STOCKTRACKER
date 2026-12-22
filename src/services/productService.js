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
  }
};

export default productService;
