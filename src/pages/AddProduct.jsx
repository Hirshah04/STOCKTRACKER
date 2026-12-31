/**
 * ==============================================================================
 * MASTER PRODUCT CATALOG PAGE
 * ==============================================================================
 * Defines the standard product types and categories for the shop:
 *  - Restricted to Owners and authorized managerial roles.
 *  - Serves as the master list referenced when adding stock or selling items.
 * ==============================================================================
 */
import React, { useState, useEffect } from 'react';
import { productService } from '../services/productService';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { formatDate } from '../utils/formatters';
import DataTable from '../components/DataTable';
import SearchBar from '../components/SearchBar';
import ConfirmationModal from '../components/ConfirmationModal';
import LoadingIndicator from '../components/LoadingIndicator';
import { Boxes, Plus, X, Tag, PackagePlus, Pencil, Trash2 } from 'lucide-react';
import './AddProduct.css';

export function AddProduct() {
  const { canManageStock } = useAuth();
  const { showToast } = useToast();

  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Form State
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [category, setCategory] = useState('');

  const loadProducts = async () => {
    try {
      setLoading(true);
      const res = await productService.getProducts();
      setProducts(res.data || []);
    } catch (err) {
      showToast('Failed to load products: ' + err.message, 'danger');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProducts();
  }, []);

  const openAddModal = () => {
    setEditingProduct(null);
    setName('');
    setSku('');
    setCategory('');
    setIsModalOpen(true);
  };

  const openEditModal = (row) => {
    setEditingProduct(row);
    setName(row.name || '');
    setSku(row.sku || '');
    setCategory(row.category || '');
    setIsModalOpen(true);
  };

  const handleSaveProduct = async (e) => {
    e.preventDefault();
    if (!name.trim() || !category.trim()) {
      showToast('Product name and category are required.', 'warning');
      return;
    }

    if (!canManageStock) {
      showToast('Forbidden: Staff accounts are not authorized to manage products.', 'danger');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        name: name.trim(),
        category: category.trim(),
        sku: sku.trim()
      };
      const res = editingProduct
        ? await productService.updateProduct(editingProduct.productId || editingProduct.id, payload)
        : await productService.createProduct(payload);

      showToast(
        res.message || (editingProduct ? `Product "${name}" updated!` : `Product "${name}" added to master list!`),
        'success'
      );
      setName('');
      setSku('');
      setCategory('');
      setEditingProduct(null);
      setIsModalOpen(false);
      await loadProducts();
    } catch (err) {
      showToast(err.message || 'Failed to save product.', 'danger');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    try {
      const res = await productService.deleteProduct(deleteTarget.productId || deleteTarget.id);
      showToast(res.message || `Deleted "${deleteTarget.name}"`, 'success');
      setDeleteTarget(null);
      await loadProducts();
    } catch (err) {
      showToast(err.message || 'Failed to delete product.', 'danger');
    } finally {
      setIsDeleting(false);
    }
  };

  // Filtered products
  const filteredProducts = products.filter(p => {
    const q = search.toLowerCase();
    return (p.name || '').toLowerCase().includes(q) ||
      (p.category || '').toLowerCase().includes(q) ||
      (p.sku || '').toLowerCase().includes(q);
  });

  const columns = [
    {
      header: 'Product Name',
      key: 'name',
      render: (row) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong style={{ color: 'var(--text-primary)' }}>{row.name}</strong>
          {row.sku && <code style={{ fontSize: '0.75rem' }}>{row.sku}</code>}
        </div>
      )
    },
    {
      header: 'Category',
      key: 'category',
      render: (row) => <span className="badge badge-indigo">{row.category}</span>
    },
    {
      header: 'Created By',
      key: 'createdBy',
      render: (row) => <code>@{row.createdBy || 'system'}</code>
    },
    {
      header: 'Date Added',
      key: 'createdAt',
      render: (row) => <span style={{ color: 'var(--text-muted)' }}>{formatDate(row.createdAt)}</span>
    },
    ...(canManageStock
      ? [{
          header: 'Actions',
          key: 'actions',
          align: 'right',
          render: (row) => (
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
              <button
                type="button"
                className="btn-table-action"
                title="Edit Product"
                onClick={() => openEditModal(row)}
              >
                <Pencil size={15} />
              </button>
              <button
                type="button"
                className="btn-table-action text-danger"
                title="Delete Product"
                onClick={() => setDeleteTarget(row)}
              >
                <Trash2 size={15} />
              </button>
            </div>
          )
        }]
      : [])
  ];

  if (loading && products.length === 0) {
    return <LoadingIndicator fullPage text="Loading master products..." />;
  }

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1 className="page-title">Products Master List</h1>
          <p className="page-subtitle">
            Maintain catalog definitions and categories for stock management.
          </p>
        </div>

        {canManageStock && (
          <div className="page-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={openAddModal}
            >
              <Plus size={16} />
              <span>Add New Product</span>
            </button>
          </div>
        )}
      </div>

      <div className="products-controls-bar">
        <SearchBar
          value={search}
          onChange={setSearch}
          placeholder="Search products by name or category..."
        />
        <div style={{ fontSize: '0.8125rem', color: 'var(--text-muted)', fontWeight: 500 }}>
          Total Master Products: {products.length}
        </div>
      </div>

      <DataTable
        columns={columns}
        data={filteredProducts}
        keyField="id"
        emptyMessage="No products created yet. Click 'Add New Product' to begin."
        loading={loading}
      />

      {/* Add Product Modal */}
      {isModalOpen && (
        <div className="modal-backdrop" onClick={() => setIsModalOpen(false)}>
          <div className="modal-container" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{
                  width: 32,
                  height: 32,
                  borderRadius: 'var(--radius-sm)',
                  backgroundColor: 'var(--primary-light)',
                  color: 'var(--primary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}>
                  <PackagePlus size={18} />
                </div>
                <h3>{editingProduct ? 'Edit Product' : 'Add New Product'}</h3>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => { setIsModalOpen(false); setEditingProduct(null); }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveProduct}>
              <div className="modal-body">
                <p style={{ color: 'var(--text-muted)', fontSize: '0.8125rem', marginBottom: 16 }}>
                  {editingProduct
                    ? 'Update master product details. Linked stock quantities and transaction history are preserved.'
                    : 'Create a master product record. Master products can subsequently be selected when adding stock.'}
                </p>

                <div className="form-group">
                  <label>Product Name*</label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Cotton, Polyester, Silk, Shoes, Wheat Flour"
                    required
                    autoFocus
                  />
                </div>

                <div className="form-group">
                  <label>Product Code / SKU (Optional)</label>
                  <input
                    type="text"
                    value={sku}
                    onChange={(e) => setSku(e.target.value)}
                    placeholder="e.g. BRIH4200"
                  />
                </div>

                <div className="form-group">
                  <label>Category*</label>
                  <input
                    type="text"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    placeholder="e.g. Fabric, Apparel, Footwear, Groceries"
                    required
                  />
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => setIsModalOpen(false)}
                  disabled={submitting}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submitting}
                >
                  {submitting ? (editingProduct ? 'Saving...' : 'Adding...') : (editingProduct ? 'Save Changes' : 'Add Product')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmationModal
        isOpen={Boolean(deleteTarget)}
        title="Delete Product"
        message={`Are you sure you want to delete "${deleteTarget?.name}" from the master catalog? Products with existing inventory or transaction history cannot be deleted.`}
        confirmText="Delete Product"
        confirmVariant="danger"
        isLoading={isDeleting}
        onConfirm={handleConfirmDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}

export default AddProduct;
