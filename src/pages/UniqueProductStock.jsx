import React, { useState, useEffect, useMemo } from 'react';
import { productService } from '../services/productService';
import { stockService } from '../services/stockService';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { formatCurrency, formatUnit } from '../utils/formatters';
import DataTable from '../components/DataTable';
import SearchBar from '../components/SearchBar';
import ConfirmationModal from '../components/ConfirmationModal';
import LoadingIndicator from '../components/LoadingIndicator';
import { Pencil, Trash2, ArrowUpDown, X, Layers } from 'lucide-react';

const PAGE_SIZE = 10;

export function UniqueProductStock({ onNavigate }) {
  const { canManageStock } = useAuth();
  const { showToast } = useToast();

  const [products, setProducts] = useState([]);
  const [stocks, setStocks] = useState([]);
  const [purchases, setPurchases] = useState([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [sortConfig, setSortConfig] = useState({ key: 'name', dir: 'asc' });
  const [currentPage, setCurrentPage] = useState(1);

  // Edit product master modal (preserves stock quantities)
  const [editProd, setEditProd] = useState(null);
  const [editForm, setEditForm] = useState({ name: '', sku: '', category: '' });
  const [isSaving, setIsSaving] = useState(false);

  // Delete product confirmation
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const loadData = async () => {
    try {
      setLoading(true);
      setErrorMsg('');
      const [prodRes, stockRes, actRes] = await Promise.all([
        productService.getProducts(),
        stockService.getStocks(),
        stockService.getActivities({ period: 'all', sort: 'desc' })
      ]);
      setProducts(prodRes.data || []);
      setStocks(stockRes.data || []);
      setPurchases((actRes.data || []).filter((a) => a.type === 'add'));
    } catch (err) {
      setErrorMsg(err.message || 'Failed to load unique product stock.');
      showToast('Failed to load unique product stock: ' + err.message, 'danger');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  // Aggregate one row per unique product
  const uniqueRows = useMemo(() => {
    const latestPurchasePriceByProd = new Map();
    purchases.forEach((p) => {
      const key = p.productId || (p.itemName || '').trim().toLowerCase();
      if (key && !latestPurchasePriceByProd.has(key) && p.price !== null && p.price !== undefined) {
        latestPurchasePriceByProd.set(key, p.price);
      }
    });

    const prodMap = new Map();
    products.forEach((p) => {
      const key = p.productId || p.id || (p.name || '').trim().toLowerCase();
      prodMap.set(key, {
        id: p.productId || p.id,
        productId: p.productId || p.id,
        name: p.name || 'Unnamed Product',
        category: p.category || 'Uncategorized',
        sku: p.sku || '',
        totalQty: 0,
        unit: 'piece',
        purchasePrice: latestPurchasePriceByProd.get(p.productId) ?? latestPurchasePriceByProd.get((p.name || '').trim().toLowerCase()) ?? null,
        sellingPrice: null,
        hasAlert: false,
        threshold: 5,
        hasMasterRecord: true
      });
    });

    stocks.forEach((s) => {
      const byIdKey = s.productId && prodMap.has(s.productId) ? s.productId : null;
      let matchKey = byIdKey;
      if (!matchKey) {
        const nameLower = (s.name || '').trim().toLowerCase();
        for (const [k, v] of prodMap.entries()) {
          if (v.name.trim().toLowerCase() === nameLower) {
            matchKey = k;
            break;
          }
        }
      }

      if (!matchKey) {
        matchKey = s.productId || (s.name || '').trim().toLowerCase();
        prodMap.set(matchKey, {
          id: s.productId || s.stockId || matchKey,
          productId: s.productId || '',
          name: s.name || 'Unnamed Product',
          category: s.category || 'Uncategorized',
          sku: '',
          totalQty: 0,
          unit: s.unit || 'piece',
          purchasePrice: latestPurchasePriceByProd.get(s.productId) ?? latestPurchasePriceByProd.get((s.name || '').trim().toLowerCase()) ?? null,
          sellingPrice: null,
          hasAlert: false,
          threshold: 5,
          hasMasterRecord: false
        });
      }

      const row = prodMap.get(matchKey);
      row.totalQty += Number(s.quantity) || 0;
      if (s.unit) row.unit = s.unit;
      if (s.price !== null && s.price !== undefined) row.sellingPrice = s.price;
      if (s.lowStockAlertEnabled === true || s.lowStockAlertEnabled === 'true') {
        row.hasAlert = true;
        row.threshold = s.lowStockThreshold !== undefined ? Number(s.lowStockThreshold) : 5;
      }
    });

    return Array.from(prodMap.values()).map((row) => {
      let stockStatus = 'In Stock';
      if (row.totalQty <= 0) stockStatus = 'Out of Stock';
      else if (row.hasAlert && row.totalQty <= row.threshold) stockStatus = 'Low Stock';
      return { ...row, stockStatus };
    });
  }, [products, stocks, purchases]);

  // Category-wise totals and product counts
  const categorySummary = useMemo(() => {
    const map = new Map();
    uniqueRows.forEach((r) => {
      const cat = r.category || 'Uncategorized';
      if (!map.has(cat)) map.set(cat, { category: cat, count: 0, totalQty: 0 });
      const entry = map.get(cat);
      entry.count += 1;
      entry.totalQty += r.totalQty;
    });
    return Array.from(map.values()).sort((a, b) => a.category.localeCompare(b.category));
  }, [uniqueRows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return uniqueRows
      .filter((row) => {
        if (selectedCategory !== 'all' && row.category !== selectedCategory) return false;
        if (!q) return true;
        return (
          (row.name || '').toLowerCase().includes(q) ||
          (row.category || '').toLowerCase().includes(q) ||
          (row.sku || '').toLowerCase().includes(q) ||
          (row.productId || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const mult = sortConfig.dir === 'asc' ? 1 : -1;
        const va = a[sortConfig.key];
        const vb = b[sortConfig.key];
        if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * mult;
        return String(va ?? '').localeCompare(String(vb ?? '')) * mult;
      });
  }, [uniqueRows, selectedCategory, search, sortConfig]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedRows = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredRows.slice(start, start + PAGE_SIZE);
  }, [filteredRows, safePage]);

  const toggleSort = (key) => {
    setCurrentPage(1);
    setSortConfig((prev) =>
      prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }
    );
  };

  const openEditProduct = (row) => {
    setEditProd(row);
    setEditForm({
      name: row.name || '',
      sku: row.sku || '',
      category: row.category || ''
    });
  };

  const handleSaveProduct = async (e) => {
    e.preventDefault();
    if (!editProd || !editForm.name.trim() || !editForm.category.trim()) {
      showToast('Product name and category are required.', 'warning');
      return;
    }
    setIsSaving(true);
    try {
      await productService.updateProduct(editProd.productId, {
        name: editForm.name.trim(),
        sku: editForm.sku.trim(),
        category: editForm.category.trim()
      });
      showToast(`Product "${editForm.name.trim()}" updated without altering stock quantities!`, 'success');
      setEditProd(null);
      await loadData();
    } catch (err) {
      showToast(err.message || 'Failed to update product.', 'danger');
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    try {
      const res = await productService.deleteProduct(deleteTarget.productId);
      showToast(res.message || 'Product deleted.', 'success');
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      showToast(err.message || 'Cannot delete product.', 'danger');
      setDeleteTarget(null);
    } finally {
      setIsDeleting(false);
    }
  };

  const columns = [
    {
      key: 'name',
      header: (
        <button type="button" className="dashboard-sort-btn" onClick={() => toggleSort('name')}>
          <span>Product Name</span>
          <ArrowUpDown size={13} />
        </button>
      ),
      render: (row) => <strong>{row.name}</strong>
    },
    {
      key: 'category',
      header: (
        <button type="button" className="dashboard-sort-btn" onClick={() => toggleSort('category')}>
          <span>Category</span>
          <ArrowUpDown size={13} />
        </button>
      ),
      render: (row) => <span className="badge badge-indigo">{row.category}</span>
    },
    {
      key: 'sku',
      header: 'SKU / Product Code',
      render: (row) => <code>{row.sku || row.productId || '-'}</code>
    },
    {
      key: 'totalQty',
      header: (
        <button type="button" className="dashboard-sort-btn" onClick={() => toggleSort('totalQty')}>
          <span>Total Available Quantity</span>
          <ArrowUpDown size={13} />
        </button>
      ),
      render: (row) => (
        <strong style={{ color: row.totalQty <= 0 ? 'var(--danger)' : 'var(--text-primary)' }}>
          {row.totalQty}
        </strong>
      )
    },
    {
      key: 'unit',
      header: 'Unit',
      render: (row) => formatUnit(row.unit)
    },
    {
      key: 'purchasePrice',
      header: 'Purchase Price',
      render: (row) => formatCurrency(row.purchasePrice)
    },
    {
      key: 'sellingPrice',
      header: 'Selling Price',
      render: (row) => formatCurrency(row.sellingPrice)
    },
    {
      key: 'stockStatus',
      header: (
        <button type="button" className="dashboard-sort-btn" onClick={() => toggleSort('stockStatus')}>
          <span>Stock Status</span>
          <ArrowUpDown size={13} />
        </button>
      ),
      render: (row) => {
        const cls =
          row.stockStatus === 'Out of Stock'
            ? 'badge-danger'
            : row.stockStatus === 'Low Stock'
              ? 'badge-warning'
              : 'badge-success';
        return <span className={`badge ${cls}`}>{row.stockStatus}</span>;
      }
    },
    ...(canManageStock
      ? [{
          key: 'actions',
          header: 'Actions',
          align: 'right',
          render: (row) =>
            row.hasMasterRecord ? (
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                <button
                  type="button"
                  className="btn-table-action"
                  title="Edit Product Details"
                  onClick={() => openEditProduct(row)}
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
            ) : (
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>-</span>
            )
        }]
      : [])
  ];

  if (loading && products.length === 0 && stocks.length === 0) {
    return <LoadingIndicator fullPage text="Loading unique product inventory..." />;
  }

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1 className="page-title">Unique Product Stock</h1>
          <p className="page-subtitle">
            One consolidated row per unique product with combined sellable stock across all purchases and dealers.
          </p>
        </div>

        <div className="page-actions">
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => onNavigate('inventory')}
          >
            <Layers size={16} />
            <span>Stock Catalog</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="card" style={{ borderColor: 'var(--danger)', marginBottom: 16, padding: 12, color: 'var(--danger)' }}>
          {errorMsg}
        </div>
      )}

      {/* Category-wise Totals & Filter */}
      {categorySummary.length > 0 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
          <button
            type="button"
            className={`btn ${selectedCategory === 'all' ? 'btn-primary' : 'btn-outline'}`}
            style={{ padding: '6px 12px', fontSize: '0.8125rem' }}
            onClick={() => {
              setSelectedCategory('all');
              setCurrentPage(1);
            }}
          >
            All Categories ({uniqueRows.length})
          </button>
          {categorySummary.map((cat) => (
            <button
              key={cat.category}
              type="button"
              className={`btn ${selectedCategory === cat.category ? 'btn-primary' : 'btn-outline'}`}
              style={{ padding: '6px 12px', fontSize: '0.8125rem' }}
              onClick={() => {
                setSelectedCategory(cat.category);
                setCurrentPage(1);
              }}
            >
              {cat.category}: {cat.count} prod • {cat.totalQty} qty
            </button>
          ))}
        </div>
      )}

      <div className="dashboard-detail-controls" style={{ marginBottom: 16 }}>
        <div className="dashboard-detail-summary">
          <span className="badge badge-indigo">Unique Products: {filteredRows.length}</span>
          <span className="badge badge-success">
            Combined Stock: {filteredRows.reduce((s, r) => s + r.totalQty, 0)}
          </span>
        </div>

        <SearchBar
          value={search}
          onChange={(val) => {
            setSearch(val);
            setCurrentPage(1);
          }}
          placeholder="Search by product name, category, or SKU..."
        />
      </div>

      <DataTable
        columns={columns}
        data={paginatedRows}
        keyField="id"
        emptyMessage="No unique products match your search or category filter."
        loading={loading}
      />

      {filteredRows.length > PAGE_SIZE && (
        <div className="dashboard-pagination">
          <span>
            Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filteredRows.length)} of {filteredRows.length}
          </span>
          <div className="dashboard-pagination-actions">
            <button
              type="button"
              className="btn btn-outline"
              disabled={safePage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </button>
            <span>Page {safePage} of {totalPages}</span>
            <button
              type="button"
              className="btn btn-outline"
              disabled={safePage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
            >
              Next
            </button>
          </div>
        </div>
      )}

      {editProd && (
        <div className="modal-backdrop" onClick={() => setEditProd(null)}>
          <div className="modal-container" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className="modal-header">
              <h3 style={{ margin: 0 }}>Edit Product Master</h3>
              <button type="button" className="modal-close-btn" onClick={() => setEditProd(null)} aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleSaveProduct}>
              <div className="modal-body">
                <p style={{ color: 'var(--text-muted)', fontSize: '0.8125rem', marginBottom: 14 }}>
                  Updating product master details preserves all existing stock quantities and transaction history.
                </p>
                <div className="form-group">
                  <label>Product Name*</label>
                  <input
                    type="text"
                    value={editForm.name}
                    onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                    required
                  />
                </div>
                <div className="form-group">
                  <label>SKU / Product Code</label>
                  <input
                    type="text"
                    value={editForm.sku}
                    onChange={(e) => setEditForm((f) => ({ ...f, sku: e.target.value }))}
                  />
                </div>
                <div className="form-group">
                  <label>Category*</label>
                  <input
                    type="text"
                    value={editForm.category}
                    onChange={(e) => setEditForm((f) => ({ ...f, category: e.target.value }))}
                    required
                  />
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-outline" onClick={() => setEditProd(null)} disabled={isSaving}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={isSaving}>
                  {isSaving ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmationModal
        isOpen={Boolean(deleteTarget)}
        title="Delete Product"
        message={`Are you sure you want to delete "${deleteTarget?.name}"? Products with existing inventory or transaction history are protected from permanent deletion.`}
        confirmText="Delete Product"
        confirmVariant="danger"
        isLoading={isDeleting}
        onConfirm={handleConfirmDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}

export default UniqueProductStock;
