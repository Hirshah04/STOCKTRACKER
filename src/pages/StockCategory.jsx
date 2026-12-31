/**
 * ==============================================================================
 * STOCK CATEGORY (INVENTORY EXPLORER) PAGE
 * ==============================================================================
 * Main inventory catalog data grid with comprehensive controls:
 *  - Instant search across product name, category, colour, brand, and bill number.
 *  - Multi-attribute filter drawer (category, unit, transaction type, location).
 *  - Export full inventory dataset as a downloadable CSV spreadsheet.
 *  - Direct item quick actions: Sell, Mark Defective, or Delete item.
 * ==============================================================================
 */
import React, { useState, useEffect, useMemo } from 'react';
import { stockService } from '../services/stockService';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { formatCurrency, formatUnit, formatDate, sanitizeNumericInput, isValidNumericValue } from '../utils/formatters';
import { exportInventoryToCSV } from '../utils/exportCSV';
import DataTable from '../components/DataTable';
import SearchBar from '../components/SearchBar';
import FilterPanel from '../components/FilterPanel';
import ConfirmationModal from '../components/ConfirmationModal';
import LoadingIndicator from '../components/LoadingIndicator';
import {
  Layers,
  Filter,
  Download,
  PlusCircle,
  TrendingDown,
  AlertOctagon,
  Trash2,
  History,
  Pencil,
  Tag,
  Plus,
  X
} from 'lucide-react';
import './StockCategory.css';

export function StockCategory({ onNavigate, onTriggerSell, onTriggerDefective }) {
  const { canManageStock } = useAuth();
  const { showToast } = useToast();

  const [inventory, setInventory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [isFilterPanelOpen, setIsFilterPanelOpen] = useState(false);

  // Active filters
  const [filters, setFilters] = useState({
    product: 'all',
    category: 'all',
    colour: 'all',
    brand: 'all',
    unit: 'all',
    txType: 'all',
    status: 'all',
    location: 'all'
  });

  // Delete confirmation
  const [deleteItem, setDeleteItem] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Edit stock modal
  const [editItem, setEditItem] = useState(null);
  const [editForm, setEditForm] = useState({
    category: '',
    quantity: '',
    unit: 'piece',
    price: '',
    brandName: '',
    colour: '',
    location: 'Shop',
    ragNumber: '',
    lowStockAlertEnabled: false,
    lowStockThreshold: 5
  });
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  // Category management modal
  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);
  const [categories, setCategories] = useState([]);
  const [categoriesLoading, setCategoriesLoading] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [editingCatName, setEditingCatName] = useState(null);
  const [editingCatNewName, setEditingCatNewName] = useState('');
  const [categoryBusy, setCategoryBusy] = useState(false);
  const [deleteCategoryTarget, setDeleteCategoryTarget] = useState(null);

  // Purchase history modal
  const [historyItem, setHistoryItem] = useState(null);
  const [purchaseHistory, setPurchaseHistory] = useState([]);
  const [historySummary, setHistorySummary] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  const handleOpenHistory = async (row) => {
    setHistoryItem(row);
    setPurchaseHistory([]);
    setHistorySummary(null);
    setHistoryLoading(true);
    try {
      const res = await stockService.getPurchaseHistory(row.id || row.stockId);
      setPurchaseHistory(res.data?.purchases || []);
      setHistorySummary(res.data?.summary || null);
    } catch (err) {
      showToast('Failed to load purchase history: ' + err.message, 'danger');
    } finally {
      setHistoryLoading(false);
    }
  };

  const loadInventory = async () => {
    try {
      setLoading(true);
      const res = await stockService.getStocks();
      setInventory(res.data || []);
    } catch (err) {
      showToast('Failed to load inventory: ' + err.message, 'danger');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadInventory();
  }, []);

  // Filter logic implementing multi-condition AND matching
  const filteredInventory = useMemo(() => {
    const q = search.toLowerCase().trim();

    return inventory.filter(item => {
      const nameStr = (item.name || '').toLowerCase();
      const catStr = (item.category || '').toLowerCase();
      const colStr = (item.colour || '').toLowerCase();
      const brandStr = (item.brandName || '').toLowerCase();

      const matchesSearch = !q ||
        nameStr.includes(q) ||
        catStr.includes(q) ||
        colStr.includes(q) ||
        brandStr.includes(q);

      const matchesProduct = filters.product === 'all' ||
        (item.productId || item.id) === filters.product ||
        item.name === filters.product;

      const matchesCategory = filters.category === 'all' || item.category === filters.category;
      const matchesColour = filters.colour === 'all' || (item.colour && item.colour.toLowerCase() === filters.colour.toLowerCase());
      const matchesBrand = filters.brand === 'all' || (item.brandName && item.brandName.toLowerCase() === filters.brand.toLowerCase());
      const matchesUnit = filters.unit === 'all' || (item.unit && item.unit.toLowerCase() === filters.unit.toLowerCase());
      const matchesLocation = filters.location === 'all' || (item.location || 'Shop') === filters.location;
      const matchesTxType = filters.txType === 'all' || (item.transactionType && item.transactionType.toLowerCase() === filters.txType.toLowerCase());

      let matchesStatus = true;
      const qty = Number(item.quantity);
      const threshold = item.lowStockThreshold !== undefined ? Number(item.lowStockThreshold) : 5;

      if (filters.status === 'in-stock') {
        matchesStatus = qty > threshold;
      } else if (filters.status === 'low-stock') {
        const isAlertOn = item.lowStockAlertEnabled === true || item.lowStockAlertEnabled === 'true';
        matchesStatus = isAlertOn && qty <= threshold;
      } else if (filters.status === 'minus-stock') {
        matchesStatus = qty < 0;
      } else if (filters.status === 'out-of-stock') {
        matchesStatus = qty === 0;
      }

      return matchesSearch && matchesProduct && matchesCategory && matchesColour && matchesBrand && matchesUnit && matchesLocation && matchesTxType && matchesStatus;
    });
  }, [inventory, search, filters]);

  // Count active filters
  const activeFilterCount = useMemo(() => {
    return Object.values(filters).filter(v => v !== 'all').length;
  }, [filters]);

  // Handle Export CSV
  const handleExportCSV = () => {
    try {
      exportInventoryToCSV(filteredInventory);
      showToast('Inventory catalog CSV exported successfully!', 'success');
    } catch (err) {
      showToast(err.message, 'warning');
    }
  };

  // Handle Delete
  const handleConfirmDelete = async () => {
    if (!deleteItem) return;
    setIsDeleting(true);
    const id = deleteItem.id || deleteItem.stockId;

    try {
      await stockService.deleteStock(id);
      showToast(`"${deleteItem.name}" deleted from catalog.`, 'info');
      setDeleteItem(null);
      await loadInventory();
    } catch (err) {
      showToast('Failed to delete item: ' + err.message, 'danger');
    } finally {
      setIsDeleting(false);
    }
  };

  // Handle Edit Stock
  const handleOpenEdit = (row) => {
    setEditItem(row);
    setEditForm({
      category: row.category || '',
      quantity: String(row.quantity ?? 0),
      unit: (row.unit || 'piece').toLowerCase(),
      price: row.price !== null && row.price !== undefined ? String(row.price) : '',
      brandName: row.brandName || '',
      colour: row.colour || '',
      location: row.location || 'Shop',
      ragNumber: row.ragNumber || '',
      lowStockAlertEnabled: Boolean(row.lowStockAlertEnabled),
      lowStockThreshold: row.lowStockThreshold ?? 5
    });
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!editItem) return;
    if (!editForm.category.trim()) {
      showToast('Category is required.', 'warning');
      return;
    }
    if (!isValidNumericValue(editForm.quantity, { allowDecimal: false, required: true, min: 0 })) {
      showToast('Quantity must be a valid non-negative whole number.', 'warning');
      return;
    }
    const qtyNum = parseInt(editForm.quantity, 10);
    if (editForm.price !== '' && !isValidNumericValue(editForm.price, { allowDecimal: true, required: false, min: 0 })) {
      showToast('Price must be a valid non-negative number.', 'warning');
      return;
    }
    const priceNum = editForm.price === '' ? undefined : parseFloat(editForm.price);

    setIsSavingEdit(true);
    try {
      const id = editItem.id || editItem.stockId;
      await stockService.updateStock(id, {
        category: editForm.category.trim(),
        quantity: qtyNum,
        unit: editForm.unit,
        ...(priceNum !== undefined ? { price: priceNum } : {}),
        brandName: editForm.brandName.trim(),
        colour: editForm.colour.trim() || 'N/A',
        location: editForm.location.trim() || 'Shop',
        ragNumber: editForm.ragNumber.trim(),
        lowStockAlertEnabled: editForm.lowStockAlertEnabled,
        lowStockThreshold: parseInt(editForm.lowStockThreshold, 10) || 5
      });
      showToast(`"${editItem.name}" updated successfully!`, 'success');
      setEditItem(null);
      await loadInventory();
    } catch (err) {
      showToast('Failed to update stock: ' + err.message, 'danger');
    } finally {
      setIsSavingEdit(false);
    }
  };

  // Category CRUD handlers
  const loadCategories = async () => {
    setCategoriesLoading(true);
    try {
      const res = await stockService.getCategories();
      setCategories(res.data || []);
    } catch (err) {
      showToast('Failed to load categories: ' + err.message, 'danger');
    } finally {
      setCategoriesLoading(false);
    }
  };

  const handleOpenCategories = () => {
    setIsCategoryModalOpen(true);
    setEditingCatName(null);
    setNewCategoryName('');
    loadCategories();
  };

  const handleAddCategory = async (e) => {
    e.preventDefault();
    if (!newCategoryName.trim()) {
      showToast('Category name is required.', 'warning');
      return;
    }
    setCategoryBusy(true);
    try {
      const res = await stockService.createCategory(newCategoryName.trim());
      showToast(res.message || 'Category added!', 'success');
      setNewCategoryName('');
      await loadCategories();
    } catch (err) {
      showToast(err.message || 'Failed to add category.', 'danger');
    } finally {
      setCategoryBusy(false);
    }
  };

  const handleSaveCategoryRename = async (oldName) => {
    if (!editingCatNewName.trim()) {
      showToast('New category name is required.', 'warning');
      return;
    }
    setCategoryBusy(true);
    try {
      const res = await stockService.updateCategory(oldName, editingCatNewName.trim());
      showToast(res.message || 'Category updated!', 'success');
      setEditingCatName(null);
      setEditingCatNewName('');
      await Promise.all([loadCategories(), loadInventory()]);
    } catch (err) {
      showToast(err.message || 'Failed to update category.', 'danger');
    } finally {
      setCategoryBusy(false);
    }
  };

  const handleConfirmDeleteCategory = async () => {
    if (!deleteCategoryTarget) return;
    setCategoryBusy(true);
    try {
      const res = await stockService.deleteCategory(deleteCategoryTarget.name);
      showToast(res.message || 'Category deleted.', 'success');
      setDeleteCategoryTarget(null);
      await loadCategories();
    } catch (err) {
      showToast(err.message || 'Failed to delete category.', 'danger');
      setDeleteCategoryTarget(null);
    } finally {
      setCategoryBusy(false);
    }
  };

  const columns = [
    {
      header: 'Product Name',
      key: 'name',
      render: (row) => (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <strong className="product-name-highlight">{row.name}</strong>
            {row.brandName && <span className="badge badge-indigo" style={{ fontSize: '0.6875rem' }}>{row.brandName}</span>}
          </div>
          <div className="storage-location-row">
            <span className="storage-location-badge">{row.location || 'Shop'}</span>
            {row.ragNumber && <span className="storage-rag-badge">Rag: {row.ragNumber}</span>}
          </div>
        </div>
      )
    },
    {
      header: 'Category',
      key: 'category',
      render: (row) => <span style={{ color: 'var(--text-secondary)' }}>{row.category}</span>
    },
    {
      header: 'Colour',
      key: 'colour',
      render: (row) => (
        <span className="colour-pill">
          <span className="colour-dot" />
          {row.colour || 'N/A'}
        </span>
      )
    },
    {
      header: 'Quantity & Unit',
      key: 'quantity',
      render: (row) => {
        const qty = Number(row.quantity);
        const isMinus = qty < 0;
        return (
          <strong style={{ color: isMinus ? 'var(--danger)' : 'var(--text-primary)' }}>
            {row.quantity} {formatUnit(row.unit)}
          </strong>
        );
      }
    },
    {
      header: 'Price',
      key: 'price',
      render: (row) => <strong>{formatCurrency(row.price)}</strong>
    },
    {
      header: 'Status',
      key: 'status',
      render: (row) => {
        const qty = Number(row.quantity);
        const threshold = row.lowStockThreshold !== undefined ? Number(row.lowStockThreshold) : 5;
        const isAlertOn = row.lowStockAlertEnabled === true || row.lowStockAlertEnabled === 'true';

        if (qty < 0) {
          return <span className="badge badge-minus-stock">Minus Stock</span>;
        } else if (qty === 0) {
          return <span className="badge badge-minus-stock">Out of Stock</span>;
        } else if (isAlertOn && qty <= threshold) {
          return <span className="badge badge-low-stock">Low Stock</span>;
        } else {
          return <span className="badge badge-in-stock">In Stock</span>;
        }
      }
    },
    {
      header: 'Actions',
      key: 'actions',
      render: (row) => (
        <div className="table-actions">
          <button
            type="button"
            className="btn-table-action"
            title="Dealer Purchase History"
            onClick={() => handleOpenHistory(row)}
          >
            <History size={15} />
          </button>
          <button
            type="button"
            className="btn-table-action text-primary"
            title="Sell Stock"
            onClick={() => onTriggerSell ? onTriggerSell(row.productId || row.id) : onNavigate('sell-stock')}
          >
            <TrendingDown size={15} />
          </button>
          <button
            type="button"
            className="btn-table-action"
            title="Report Defective"
            onClick={() => onTriggerDefective ? onTriggerDefective(row.id || row.stockId) : onNavigate('defective-stock')}
          >
            <AlertOctagon size={15} />
          </button>
          {canManageStock && (
            <button
              type="button"
              className="btn-table-action"
              title="Edit Stock"
              onClick={() => handleOpenEdit(row)}
            >
              <Pencil size={15} />
            </button>
          )}
          {canManageStock && (
            <button
              type="button"
              className="btn-table-action text-danger"
              title="Delete Record"
              onClick={() => setDeleteItem(row)}
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
      )
    }
  ];

  if (loading && inventory.length === 0) {
    return <LoadingIndicator fullPage text="Loading stock catalog..." />;
  }

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1 className="page-title">Stock Catalog</h1>
          <p className="page-subtitle">
            Comprehensive inventory ledger, real-time stock levels, and unit tracking.
          </p>
        </div>

        <div className="page-actions">
          <button
            type="button"
            className="btn btn-outline"
            onClick={handleExportCSV}
          >
            <Download size={16} />
            <span>Export CSV</span>
          </button>

          {canManageStock && (
            <button
              type="button"
              className="btn btn-outline"
              onClick={handleOpenCategories}
            >
              <Tag size={16} />
              <span>Manage Categories</span>
            </button>
          )}

          {canManageStock && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onNavigate('add-stock')}
            >
              <PlusCircle size={16} />
              <span>Add Stock</span>
            </button>
          )}
        </div>
      </div>

      {/* Search and Filters Bar */}
      <div className="catalog-controls-bar">
        <div className="catalog-search-filters">
          <SearchBar
            value={search}
            onChange={setSearch}
            placeholder="Search stock by product, category, colour, or brand..."
          />
          <button
            type="button"
            className="btn btn-outline catalog-filter-btn"
            onClick={() => setIsFilterPanelOpen(true)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, position: 'relative' }}
          >
            <Filter size={16} />
            <span>Filter</span>
            {activeFilterCount > 0 && (
              <span className="badge badge-indigo" style={{ padding: '1px 6px', fontSize: '0.7rem' }}>
                {activeFilterCount}
              </span>
            )}
          </button>
        </div>
      </div>

      <div className="catalog-meta-bar">
        Showing: {filteredInventory.length} matching product{filteredInventory.length !== 1 ? 's' : ''} (from {inventory.length} total)
      </div>

      <DataTable
        columns={columns}
        data={filteredInventory}
        keyField="id"
        emptyMessage="No stock items match your search or filters."
        loading={loading}
      />

      {/* Filter Modal Panel */}
      <FilterPanel
        isOpen={isFilterPanelOpen}
        onClose={() => setIsFilterPanelOpen(false)}
        inventory={inventory}
        activeFilters={filters}
        onApplyFilters={setFilters}
        onResetFilters={setFilters}
      />

      {/* Delete Confirmation Modal */}
      <ConfirmationModal
        isOpen={Boolean(deleteItem)}
        title="Delete Stock Record"
        message={`Are you sure you want to permanently delete "${deleteItem?.name}" (${deleteItem?.colour || 'Standard'}) from the catalog? This action cannot be undone.`}
        confirmText="Delete Record"
        confirmVariant="danger"
        isLoading={isDeleting}
        onConfirm={handleConfirmDelete}
        onClose={() => setDeleteItem(null)}
      />

      {/* Delete Category Confirmation Modal */}
      <ConfirmationModal
        isOpen={Boolean(deleteCategoryTarget)}
        title="Delete Category"
        message={`Are you sure you want to delete category "${deleteCategoryTarget?.name}"? Categories linked to existing products or stock records cannot be deleted.`}
        confirmText="Delete Category"
        confirmVariant="danger"
        isLoading={categoryBusy}
        onConfirm={handleConfirmDeleteCategory}
        onClose={() => setDeleteCategoryTarget(null)}
      />

      {/* Edit Stock Modal */}
      {editItem && (
        <div className="modal-backdrop" onClick={() => setEditItem(null)}>
          <div className="modal-container modal-lg" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className="modal-header">
              <h3 style={{ margin: 0 }}>Edit Stock: {editItem.name}</h3>
              <button type="button" className="modal-close-btn" onClick={() => setEditItem(null)} aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleSaveEdit}>
              <div className="modal-body">
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
                  <div className="form-group">
                    <label>Category*</label>
                    <input
                      type="text"
                      value={editForm.category}
                      onChange={(e) => setEditForm(f => ({ ...f, category: e.target.value }))}
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label>Quantity*</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={editForm.quantity}
                      onChange={(e) => setEditForm(f => ({ ...f, quantity: sanitizeNumericInput(e.target.value) }))}
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label>Unit</label>
                    <select
                      value={editForm.unit}
                      onChange={(e) => setEditForm(f => ({ ...f, unit: e.target.value }))}
                    >
                      <option value="piece">Piece</option>
                      <option value="kg">Kg</option>
                      <option value="litre">Litre</option>
                      <option value="meter">Meter</option>
                      <option value="set">Set</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label>Price (₹)</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={editForm.price}
                      onChange={(e) => setEditForm(f => ({ ...f, price: sanitizeNumericInput(e.target.value, { allowDecimal: true }) }))}
                    />
                  </div>
                  <div className="form-group">
                    <label>Colour</label>
                    <input
                      type="text"
                      value={editForm.colour}
                      onChange={(e) => setEditForm(f => ({ ...f, colour: e.target.value }))}
                    />
                  </div>
                  <div className="form-group">
                    <label>Brand</label>
                    <input
                      type="text"
                      value={editForm.brandName}
                      onChange={(e) => setEditForm(f => ({ ...f, brandName: e.target.value }))}
                    />
                  </div>
                  <div className="form-group">
                    <label>Location</label>
                    <input
                      type="text"
                      value={editForm.location}
                      onChange={(e) => setEditForm(f => ({ ...f, location: e.target.value }))}
                    />
                  </div>
                  <div className="form-group">
                    <label>Rack / Shelf No.</label>
                    <input
                      type="text"
                      value={editForm.ragNumber}
                      onChange={(e) => setEditForm(f => ({ ...f, ragNumber: e.target.value }))}
                    />
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginTop: 12, flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={editForm.lowStockAlertEnabled}
                      onChange={(e) => setEditForm(f => ({ ...f, lowStockAlertEnabled: e.target.checked }))}
                    />
                    <span>Enable Low Stock Alert</span>
                  </label>
                  {editForm.lowStockAlertEnabled && (
                    <div className="form-group" style={{ marginBottom: 0, width: 160 }}>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={editForm.lowStockThreshold}
                        onChange={(e) => setEditForm(f => ({ ...f, lowStockThreshold: sanitizeNumericInput(e.target.value) }))}
                        placeholder="Threshold"
                      />
                    </div>
                  )}
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-outline" onClick={() => setEditItem(null)} disabled={isSavingEdit}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={isSavingEdit}>
                  {isSavingEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Stock Category Management Modal */}
      {isCategoryModalOpen && (
        <div className="modal-backdrop" onClick={() => setIsCategoryModalOpen(false)}>
          <div className="modal-container modal-lg" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className="modal-header">
              <h3 style={{ margin: 0 }}>Manage Stock Categories</h3>
              <button type="button" className="modal-close-btn" onClick={() => setIsCategoryModalOpen(false)} aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">
              <form onSubmit={handleAddCategory} style={{ display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
                <input
                  type="text"
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  placeholder="New category name (e.g. Lighting, Electronics)"
                  style={{ flex: 1, minWidth: 200 }}
                  disabled={categoryBusy}
                />
                <button type="submit" className="btn btn-primary" disabled={categoryBusy}>
                  <Plus size={16} />
                  <span>Add Category</span>
                </button>
              </form>

              {categoriesLoading ? (
                <LoadingIndicator text="Loading categories..." />
              ) : categories.length === 0 ? (
                <p style={{ color: 'var(--text-muted)', textAlign: 'center', padding: '24px 0' }}>
                  No categories found yet. Add one above to get started.
                </p>
              ) : (
                <div className="table-container">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Category Name</th>
                        <th>Products</th>
                        <th>Stock Records</th>
                        <th style={{ textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {categories.map((cat) => {
                        const isEditing = editingCatName === cat.name;
                        return (
                          <tr key={cat.name}>
                            <td>
                              {isEditing ? (
                                <input
                                  type="text"
                                  value={editingCatNewName}
                                  onChange={(e) => setEditingCatNewName(e.target.value)}
                                  disabled={categoryBusy}
                                />
                              ) : (
                                <strong>{cat.name}</strong>
                              )}
                            </td>
                            <td>{cat.productCount}</td>
                            <td>{cat.stockCount}</td>
                            <td style={{ textAlign: 'right' }}>
                              <div style={{ display: 'inline-flex', gap: 6 }}>
                                {isEditing ? (
                                  <>
                                    <button
                                      type="button"
                                      className="btn btn-primary"
                                      style={{ padding: '4px 10px', fontSize: '0.75rem' }}
                                      disabled={categoryBusy}
                                      onClick={() => handleSaveCategoryRename(cat.name)}
                                    >
                                      Save
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-outline"
                                      style={{ padding: '4px 10px', fontSize: '0.75rem' }}
                                      disabled={categoryBusy}
                                      onClick={() => setEditingCatName(null)}
                                    >
                                      Cancel
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="btn-table-action"
                                      title="Rename Category"
                                      disabled={categoryBusy}
                                      onClick={() => {
                                        setEditingCatName(cat.name);
                                        setEditingCatNewName(cat.name);
                                      }}
                                    >
                                      <Pencil size={15} />
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-table-action text-danger"
                                      title="Delete Category"
                                      disabled={categoryBusy}
                                      onClick={() => setDeleteCategoryTarget(cat)}
                                    >
                                      <Trash2 size={15} />
                                    </button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-outline" onClick={() => setIsCategoryModalOpen(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Dealer-wise Purchase History Modal */}
      {historyItem && (
        <div className="modal-backdrop" onClick={() => setHistoryItem(null)}>
          <div className="modal-container modal-lg" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className="modal-header">
              <div>
                <h3 style={{ margin: 0 }}>Purchase History: {historyItem.name}</h3>
                {historySummary && (
                  <p style={{ margin: '4px 0 0', fontSize: '0.8125rem', color: 'var(--text-muted)' }}>
                    {historySummary.purchaseCount} purchase{historySummary.purchaseCount !== 1 ? 's' : ''} • Total Purchased: {historySummary.totalPurchasedQty} {formatUnit(historyItem.unit)} • Current Available: {historySummary.availableQty} {formatUnit(historyItem.unit)}
                  </p>
                )}
              </div>
              <button type="button" className="modal-close-btn" onClick={() => setHistoryItem(null)} aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">
              {historyLoading ? (
                <LoadingIndicator text="Loading dealer purchase history..." />
              ) : purchaseHistory.length === 0 ? (
                <p style={{ color: 'var(--text-muted)', textAlign: 'center', padding: '24px 0' }}>
                  No purchase records found for this product.
                </p>
              ) : (
                <div className="table-container">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Dealer / Supplier</th>
                        <th>Purchase Date</th>
                        <th>Quantity</th>
                        <th>Price</th>
                        <th>Tx / Ref</th>
                        <th>Location</th>
                      </tr>
                    </thead>
                    <tbody>
                      {purchaseHistory.map((p) => {
                        let refStr = '-';
                        if (p.transactionType === 'bill') refStr = `Bill${p.billNo ? `: ${p.billNo}` : ''}`;
                        else if (p.transactionType === 'challan') refStr = `Challan${p.challanNo ? `: ${p.challanNo}` : ''}`;
                        else if (p.transactionType === 'cash') refStr = 'Cash';

                        return (
                          <tr key={p.id || p.activityId}>
                            <td>
                              <strong>{p.dealerName || p.brandName || 'Unspecified'}</strong>
                              {p.dealerName && p.brandName && (
                                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Brand: {p.brandName}</div>
                              )}
                            </td>
                            <td>{formatDate(p.buyDate || p.timestamp)}</td>
                            <td><strong>+{p.quantity} {formatUnit(p.unit)}</strong></td>
                            <td>{p.price !== null && p.price !== undefined ? formatCurrency(p.price) : '-'}</td>
                            <td>{refStr}</td>
                            <td>{p.location || 'Shop'}{p.ragNumber ? ` (${p.ragNumber})` : ''}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-outline" onClick={() => setHistoryItem(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default StockCategory;
