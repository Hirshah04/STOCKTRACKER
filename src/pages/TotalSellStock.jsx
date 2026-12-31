import React, { useState, useEffect, useMemo } from 'react';
import { stockService } from '../services/stockService';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import {
  formatDate,
  formatCurrency,
  formatUnit,
  getTodayString,
  sanitizeNumericInput,
  isValidNumericValue
} from '../utils/formatters';
import DataTable from '../components/DataTable';
import SearchBar from '../components/SearchBar';
import ConfirmationModal from '../components/ConfirmationModal';
import LoadingIndicator from '../components/LoadingIndicator';
import { Pencil, Trash2, ArrowUpDown, X, PlusCircle } from 'lucide-react';

const PAGE_SIZE = 10;

function extractCustomer(tx) {
  if (tx.customerName) return tx.customerName;
  if (tx.customer) return tx.customer;
  if (tx.notes) {
    const match = String(tx.notes).match(/customer[:\s-]+([^|,\n]+)/i);
    if (match && match[1]) return match[1].trim();
  }
  return '-';
}

function formatInvoiceId(tx) {
  if (tx.billNo) return `Bill: ${tx.billNo}`;
  if (tx.challanNo) return `Challan: ${tx.challanNo}`;
  return tx.activityId || tx.id || '-';
}

export function TotalSellStock({ onNavigate }) {
  const { canManageStock } = useAuth();
  const { showToast } = useToast();

  const [sales, setSales] = useState([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [search, setSearch] = useState('');
  const [dateFilter, setDateFilter] = useState('all'); // 'all' | 'today' | 'week' | 'month' | 'custom'
  const [customDate, setCustomDate] = useState('');
  const [sortConfig, setSortConfig] = useState({ key: 'saleTs', dir: 'desc' });
  const [currentPage, setCurrentPage] = useState(1);

  // Edit sale modal
  const [editSale, setEditSale] = useState(null);
  const [editForm, setEditForm] = useState({
    quantity: '',
    price: '',
    saleDate: '',
    transactionType: '',
    billNo: '',
    challanNo: '',
    notes: ''
  });
  const [isSaving, setIsSaving] = useState(false);

  // Delete confirmation
  const [deleteSaleTarget, setDeleteSaleTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const loadSales = async () => {
    try {
      setLoading(true);
      setErrorMsg('');
      const res = await stockService.getActivities({ period: 'all', sort: 'desc' });
      const sellRows = (res.data || []).filter((tx) => tx.type === 'sell');
      setSales(sellRows);
    } catch (err) {
      setErrorMsg(err.message || 'Failed to load sales records.');
      showToast('Failed to load sales records: ' + err.message, 'danger');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSales();
  }, []);

  const normalizedSales = useMemo(() => {
    return sales
      .filter((tx) => !['cancelled', 'failed', 'returned'].includes(String(tx.status || 'completed').toLowerCase()))
      .map((tx, idx) => {
        const dt = new Date(tx.saleDate || tx.timestamp);
        const qty = Number(tx.quantity) || 0;
        const priceNum = tx.price !== null && tx.price !== undefined ? Number(tx.price) : 0;
        const discount = Number(tx.discount) || 0;
        const refund = Number(tx.refundAmount) || 0;
        const totalAmount = Math.max(0, qty * priceNum - discount - refund);

        return {
          ...tx,
          id: tx.activityId || tx.id || `sale_${idx}`,
          saleTs: isNaN(dt.getTime()) ? 0 : dt.getTime(),
          saleDateStr: tx.saleDate || tx.timestamp,
          customer: extractCustomer(tx),
          invoiceId: formatInvoiceId(tx),
          totalAmount
        };
      });
  }, [sales]);

  const filteredSales = useMemo(() => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    const day = now.getDay();
    const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((day + 6) % 7), 0, 0, 0, 0);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);

    const q = search.trim().toLowerCase();

    return normalizedSales
      .filter((row) => {
        if (dateFilter === 'today') {
          if (row.saleTs < todayStart.getTime() || row.saleTs > todayEnd.getTime()) return false;
        } else if (dateFilter === 'week') {
          if (row.saleTs < weekStart.getTime()) return false;
        } else if (dateFilter === 'month') {
          if (row.saleTs < monthStart.getTime()) return false;
        } else if (dateFilter === 'custom' && customDate) {
          const [y, m, d] = customDate.split('-').map(Number);
          const cs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
          const ce = new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
          if (row.saleTs < cs || row.saleTs > ce) return false;
        }

        if (!q) return true;
        return (
          (row.itemName || '').toLowerCase().includes(q) ||
          (row.category || '').toLowerCase().includes(q) ||
          (row.customer || '').toLowerCase().includes(q) ||
          (row.invoiceId || '').toLowerCase().includes(q) ||
          (row.activityId || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const mult = sortConfig.dir === 'asc' ? 1 : -1;
        const va = a[sortConfig.key];
        const vb = b[sortConfig.key];
        if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * mult;
        return String(va ?? '').localeCompare(String(vb ?? '')) * mult;
      });
  }, [normalizedSales, search, dateFilter, customDate, sortConfig]);

  const summary = useMemo(() => {
    return filteredSales.reduce(
      (acc, r) => {
        acc.qty += Number(r.quantity) || 0;
        acc.amount += Number(r.totalAmount) || 0;
        return acc;
      },
      { qty: 0, amount: 0 }
    );
  }, [filteredSales]);

  const totalPages = Math.max(1, Math.ceil(filteredSales.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedRows = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredSales.slice(start, start + PAGE_SIZE);
  }, [filteredSales, safePage]);

  const toggleSort = (key) => {
    setCurrentPage(1);
    setSortConfig((prev) =>
      prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }
    );
  };

  const openEditModal = (row) => {
    const d = row.saleDateStr ? new Date(row.saleDateStr) : new Date();
    const isoDate = !isNaN(d.getTime()) ? d.toISOString().split('T')[0] : getTodayString();
    setEditSale(row);
    setEditForm({
      quantity: String(row.quantity ?? 1),
      price: row.price !== null && row.price !== undefined ? String(row.price) : '',
      saleDate: isoDate,
      transactionType: row.transactionType || '',
      billNo: row.billNo || '',
      challanNo: row.challanNo || '',
      notes: row.notes || ''
    });
  };

  const handleSaveSale = async (e) => {
    e.preventDefault();
    if (!editSale) return;
    if (!isValidNumericValue(editForm.quantity, { allowDecimal: false, required: true, min: 1 })) {
      showToast('Quantity must be a positive whole number greater than 0.', 'warning');
      return;
    }
    if (editForm.price !== '' && !isValidNumericValue(editForm.price, { allowDecimal: true, required: false, min: 0 })) {
      showToast('Selling price must be a valid non-negative number.', 'warning');
      return;
    }

    setIsSaving(true);
    try {
      await stockService.updateSale(editSale.activityId || editSale.id, {
        quantity: parseInt(editForm.quantity, 10),
        price: editForm.price === '' ? '' : parseFloat(editForm.price),
        saleDate: editForm.saleDate,
        transactionType: editForm.transactionType,
        billNo: editForm.billNo,
        challanNo: editForm.challanNo,
        notes: editForm.notes
      });
      showToast('Sale entry updated and inventory recalculated!', 'success');
      setEditSale(null);
      await loadSales();
    } catch (err) {
      showToast(err.message || 'Failed to update sale.', 'danger');
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteSaleTarget) return;
    setIsDeleting(true);
    try {
      const res = await stockService.deleteSale(deleteSaleTarget.activityId || deleteSaleTarget.id);
      showToast(res.message || 'Sale entry deleted and stock restored.', 'success');
      setDeleteSaleTarget(null);
      await loadSales();
    } catch (err) {
      showToast(err.message || 'Failed to delete sale.', 'danger');
    } finally {
      setIsDeleting(false);
    }
  };

  const columns = [
    {
      key: 'saleTs',
      header: (
        <button type="button" className="dashboard-sort-btn" onClick={() => toggleSort('saleTs')}>
          <span>Sale Date</span>
          <ArrowUpDown size={13} />
        </button>
      ),
      render: (row) => formatDate(row.saleDateStr)
    },
    {
      key: 'itemName',
      header: (
        <button type="button" className="dashboard-sort-btn" onClick={() => toggleSort('itemName')}>
          <span>Product Name</span>
          <ArrowUpDown size={13} />
        </button>
      ),
      render: (row) => <strong>{row.itemName}</strong>
    },
    {
      key: 'category',
      header: 'Category',
      render: (row) => <span className="badge badge-indigo">{row.category || '-'}</span>
    },
    {
      key: 'quantity',
      header: (
        <button type="button" className="dashboard-sort-btn" onClick={() => toggleSort('quantity')}>
          <span>Quantity Sold</span>
          <ArrowUpDown size={13} />
        </button>
      ),
      render: (row) => `${row.quantity} ${formatUnit(row.unit)}`
    },
    {
      key: 'price',
      header: 'Selling Price',
      render: (row) => formatCurrency(row.price)
    },
    {
      key: 'totalAmount',
      header: (
        <button type="button" className="dashboard-sort-btn" onClick={() => toggleSort('totalAmount')}>
          <span>Total Sale Amount</span>
          <ArrowUpDown size={13} />
        </button>
      ),
      render: (row) => <strong style={{ color: 'var(--success)' }}>{formatCurrency(row.totalAmount)}</strong>
    },
    {
      key: 'customer',
      header: 'Customer Name',
      render: (row) => row.customer || '-'
    },
    {
      key: 'invoiceId',
      header: 'Transaction / Invoice ID',
      render: (row) => <code style={{ fontSize: '0.75rem' }}>{row.invoiceId}</code>
    },
    ...(canManageStock
      ? [{
          key: 'actions',
          header: 'Actions',
          align: 'right',
          render: (row) => (
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
              <button
                type="button"
                className="btn-table-action"
                title="Edit Sale"
                onClick={() => openEditModal(row)}
              >
                <Pencil size={15} />
              </button>
              <button
                type="button"
                className="btn-table-action text-danger"
                title="Delete Sale"
                onClick={() => setDeleteSaleTarget(row)}
              >
                <Trash2 size={15} />
              </button>
            </div>
          )
        }]
      : [])
  ];

  if (loading && sales.length === 0) {
    return <LoadingIndicator fullPage text="Loading total sales ledger..." />;
  }

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1 className="page-title">Total Sell Stock</h1>
          <p className="page-subtitle">
            Complete ledger of all completed sales transactions across your shop.
          </p>
        </div>

        <div className="page-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onNavigate('sell-stock')}
          >
            <PlusCircle size={16} />
            <span>Record Sale</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="card" style={{ borderColor: 'var(--danger)', marginBottom: 16, padding: 12, color: 'var(--danger)' }}>
          {errorMsg}
        </div>
      )}

      <div className="dashboard-detail-controls" style={{ marginBottom: 16 }}>
        <div className="dashboard-detail-summary">
          <span className="badge badge-neutral">Entries: {filteredSales.length}</span>
          <span className="badge badge-indigo">Total Qty Sold: {summary.qty}</span>
          <span className="badge badge-success">Total Sales: {formatCurrency(summary.amount)}</span>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <select
            className="form-control"
            style={{ width: 'auto', minWidth: 140 }}
            value={dateFilter}
            onChange={(e) => {
              setDateFilter(e.target.value);
              setCurrentPage(1);
            }}
          >
            <option value="all">All Dates</option>
            <option value="today">Today</option>
            <option value="week">This Week</option>
            <option value="month">This Month</option>
            <option value="custom">Custom Date</option>
          </select>

          {dateFilter === 'custom' && (
            <input
              type="date"
              className="form-control"
              style={{ width: 'auto' }}
              value={customDate}
              max={getTodayString()}
              onChange={(e) => {
                setCustomDate(e.target.value);
                setCurrentPage(1);
              }}
            />
          )}

          <SearchBar
            value={search}
            onChange={(val) => {
              setSearch(val);
              setCurrentPage(1);
            }}
            placeholder="Search product, category, customer, invoice..."
          />
        </div>
      </div>

      <DataTable
        columns={columns}
        data={paginatedRows}
        keyField="id"
        emptyMessage="No sales transactions match your search or date filter."
        loading={loading}
      />

      {filteredSales.length > PAGE_SIZE && (
        <div className="dashboard-pagination">
          <span>
            Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filteredSales.length)} of {filteredSales.length}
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

      {editSale && (
        <div className="modal-backdrop" onClick={() => setEditSale(null)}>
          <div className="modal-container" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className="modal-header">
              <h3 style={{ margin: 0 }}>Edit Sale: {editSale.itemName}</h3>
              <button type="button" className="modal-close-btn" onClick={() => setEditSale(null)} aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleSaveSale}>
              <div className="modal-body">
                <div className="form-group">
                  <label>Quantity Sold*</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={editForm.quantity}
                    onChange={(e) => setEditForm((f) => ({ ...f, quantity: sanitizeNumericInput(e.target.value) }))}
                    required
                  />
                </div>
                <div className="form-group">
                  <label>Selling Price (₹)</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={editForm.price}
                    onChange={(e) => setEditForm((f) => ({ ...f, price: sanitizeNumericInput(e.target.value, { allowDecimal: true }) }))}
                  />
                </div>
                <div className="form-group">
                  <label>Sale Date</label>
                  <input
                    type="date"
                    value={editForm.saleDate}
                    max={getTodayString()}
                    onChange={(e) => setEditForm((f) => ({ ...f, saleDate: e.target.value }))}
                  />
                </div>
                <div className="form-group">
                  <label>Transaction Type</label>
                  <select
                    value={editForm.transactionType}
                    onChange={(e) => setEditForm((f) => ({ ...f, transactionType: e.target.value }))}
                  >
                    <option value="">Unspecified</option>
                    <option value="cash">Cash</option>
                    <option value="bill">Bill</option>
                    <option value="challan">Challan</option>
                  </select>
                </div>
                {editForm.transactionType === 'bill' && (
                  <div className="form-group">
                    <label>Bill Number</label>
                    <input
                      type="text"
                      value={editForm.billNo}
                      onChange={(e) => setEditForm((f) => ({ ...f, billNo: e.target.value }))}
                    />
                  </div>
                )}
                {editForm.transactionType === 'challan' && (
                  <div className="form-group">
                    <label>Challan Number</label>
                    <input
                      type="text"
                      value={editForm.challanNo}
                      onChange={(e) => setEditForm((f) => ({ ...f, challanNo: e.target.value }))}
                    />
                  </div>
                )}
                <div className="form-group">
                  <label>Notes / Customer</label>
                  <input
                    type="text"
                    value={editForm.notes}
                    onChange={(e) => setEditForm((f) => ({ ...f, notes: e.target.value }))}
                  />
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-outline" onClick={() => setEditSale(null)} disabled={isSaving}>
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
        isOpen={Boolean(deleteSaleTarget)}
        title="Delete Sale Entry"
        message={`Are you sure you want to delete this sale of ${deleteSaleTarget?.quantity} ${formatUnit(deleteSaleTarget?.unit)} of "${deleteSaleTarget?.itemName}"? This will restore ${deleteSaleTarget?.quantity} ${formatUnit(deleteSaleTarget?.unit)} back to inventory.`}
        confirmText="Delete & Restore Stock"
        confirmVariant="danger"
        isLoading={isDeleting}
        onConfirm={handleConfirmDelete}
        onClose={() => setDeleteSaleTarget(null)}
      />
    </div>
  );
}

export default TotalSellStock;
