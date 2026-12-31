/**
 * ==============================================================================
 * DASHBOARD PAGE
 * ==============================================================================
 * Overview analytics page displaying key stock indicators:
 *  - Unique Products Count, Total Stock Quantity, Low Stock Items, Damaged Items.
 *  - Today's sales summary and quick shortcut navigation buttons.
 *  - Interactive summary modal inspection (unique catalog items, low stock alerts).
 * ==============================================================================
 */
import React, { useState, useEffect, useMemo } from 'react';
import { useAuth } from '../hooks/useAuth';
import { stockService } from '../services/stockService';
import { productService } from '../services/productService';
import { formatTimeAgo, formatUnit, formatDate, formatCurrency } from '../utils/formatters';
import LoadingIndicator from '../components/LoadingIndicator';
import DataTable from '../components/DataTable';
import {
  Boxes,
  PackageCheck,
  AlertTriangle,
  MinusCircle,
  PlusCircle,
  TrendingDown,
  Layers,
  ArrowRight,
  ArrowLeft,
  Search,
  ArrowUpDown,
  CheckCircle2
} from 'lucide-react';
import './Dashboard.css';

const PAGE_SIZE = 10;

function getCurrentWeekRange() {
  const now = new Date();
  const day = now.getDay(); // 0 = Sun, 1 = Mon, ...
  const diffToMon = (day + 6) % 7;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diffToMon, 0, 0, 0, 0);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6, 23, 59, 59, 999);
  return {
    start,
    end,
    label: `${formatDate(start)} – ${formatDate(end)}`
  };
}

function extractCustomerName(tx) {
  if (tx.customerName) return tx.customerName;
  if (tx.customer) return tx.customer;
  if (tx.notes) {
    const match = String(tx.notes).match(/customer[:\s-]+([^|,\n]+)/i);
    if (match && match[1]) return match[1].trim();
  }
  return '-';
}

export function Dashboard({ onNavigate }) {
  const { user, shopInfo, canManageStock } = useAuth();

  const [products, setProducts] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [activities, setActivities] = useState([]);
  const [loading, setLoading] = useState(true);

  // Drill-down view states: 'unique' | 'available' | 'sell' | 'low' | 'minus' | null
  const [activeView, setActiveView] = useState(null);
  const [detailSearch, setDetailSearch] = useState('');
  const [sortConfig, setSortConfig] = useState({ key: 'default', dir: 'desc' });
  const [currentPage, setCurrentPage] = useState(1);

  const loadDashboardData = async ({ silent = false } = {}) => {
    try {
      if (!silent) setLoading(true);
      const [prodsRes, stocksRes, actsRes] = await Promise.all([
        productService.getProducts().catch(() => ({ data: [] })),
        stockService.getStocks().catch(() => ({ data: [] })),
        stockService.getActivities({ period: 'all', sort: 'desc' }).catch(() => ({ data: [] }))
      ]);

      setProducts(prodsRes.data || []);
      setInventory(stocksRes.data || []);
      setActivities(actsRes.data || []);
    } catch (err) {
      console.error('Error loading dashboard:', err);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    loadDashboardData();
    const handleRefresh = () => loadDashboardData({ silent: true });
    window.addEventListener('focus', handleRefresh);
    return () => window.removeEventListener('focus', handleRefresh);
  }, []);

  // Unique Products Count (Distinct product names across products & inventory)
  const uniqueProductsCount = useMemo(() => {
    const set = new Set();
    products.forEach(p => p.name && set.add(p.name.trim().toLowerCase()));
    inventory.forEach(i => i.name && set.add(i.name.trim().toLowerCase()));
    return set.size;
  }, [products, inventory]);

  // Available Stock Sum
  const totalStockQuantity = useMemo(() => {
    return inventory.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
  }, [inventory]);

  // Weekly Sales Summary & Rows (Current Week Only, Completed Sales Only)
  const weekRange = useMemo(() => getCurrentWeekRange(), []);
  const weeklySalesData = useMemo(() => {
    const rows = [];
    let totalQty = 0;
    let totalAmount = 0;

    activities.forEach((tx, idx) => {
      if (tx.type !== 'sell') return;
      const status = String(tx.status || 'completed').toLowerCase();
      if (status === 'cancelled' || status === 'failed' || status === 'returned') return;

      const txDate = new Date(tx.saleDate || tx.timestamp);
      if (isNaN(txDate.getTime()) || txDate < weekRange.start || txDate > weekRange.end) return;

      const qty = Number(tx.quantity) || 0;
      const price = Number(tx.price) || 0;
      const discount = Number(tx.discount) || 0;
      const refund = Number(tx.refundAmount) || 0;
      const rowTotal = Math.max(0, qty * price - discount - refund);

      totalQty += qty;
      totalAmount += rowTotal;

      rows.push({
        id: tx.id || tx.activityId || `sale_${idx}`,
        saleDate: tx.saleDate || tx.timestamp,
        saleTs: txDate.getTime(),
        itemName: tx.itemName || 'Unnamed Product',
        quantity: qty,
        unit: tx.unit || 'piece',
        price: tx.price,
        totalAmount: rowTotal,
        customer: extractCustomerName(tx)
      });
    });

    return { rows, totalQty, totalAmount };
  }, [activities, weekRange]);

  // Available Stock Table Rows (Current Sellable Stock + 0-stock Master Products)
  const availableStockRows = useMemo(() => {
    const prodById = new Map();
    const prodByName = new Map();
    products.forEach(p => {
      if (p.productId) prodById.set(p.productId, p);
      if (p.name) prodByName.set(p.name.trim().toLowerCase(), p);
    });

    const presentProductIds = new Set();
    const presentNames = new Set();

    const rows = inventory.map((item, idx) => {
      const qty = Number(item.quantity) || 0;
      const matchedProd = (item.productId && prodById.get(item.productId)) ||
        (item.name && prodByName.get(item.name.trim().toLowerCase()));
      if (item.productId) presentProductIds.add(item.productId);
      if (item.name) presentNames.add(item.name.trim().toLowerCase());

      const isAlertOn = item.lowStockAlertEnabled === true || item.lowStockAlertEnabled === 'true';
      const threshold = item.lowStockThreshold !== undefined ? Number(item.lowStockThreshold) : 5;

      let stockStatus = 'In Stock';
      if (qty <= 0) {
        stockStatus = 'Out of Stock';
      } else if (isAlertOn && qty <= threshold) {
        stockStatus = 'Low Stock';
      }

      return {
        id: item.id || item.stockId || `stk_${idx}`,
        name: item.name || 'Unnamed Product',
        skuOrId: matchedProd?.sku || item.productId || item.stockId || '-',
        category: item.category || matchedProd?.category || '-',
        quantity: qty,
        unit: item.unit || 'piece',
        price: item.price ?? null,
        stockStatus
      };
    });

    products.forEach((p, idx) => {
      const pid = p.productId || p.id;
      const cleanName = (p.name || '').trim().toLowerCase();
      if ((pid && presentProductIds.has(pid)) || (cleanName && presentNames.has(cleanName))) {
        return;
      }
      rows.push({
        id: pid || `prod_${idx}`,
        name: p.name || 'Unnamed Product',
        skuOrId: p.sku || pid || '-',
        category: p.category || '-',
        quantity: 0,
        unit: 'piece',
        price: null,
        stockStatus: 'Out of Stock'
      });
    });

    return rows;
  }, [inventory, products]);

  // Low Stock Items (lowStockAlertEnabled && quantity <= threshold, including negative)
  const lowStockItems = useMemo(() => {
    return inventory.filter(item => {
      const isAlertOn = item.lowStockAlertEnabled === true || item.lowStockAlertEnabled === 'true';
      const threshold = item.lowStockThreshold !== undefined ? Number(item.lowStockThreshold) : 5;
      return isAlertOn && Number(item.quantity) <= threshold;
    });
  }, [inventory]);

  // Minus Stock Items (quantity < 0)
  const minusStockItems = useMemo(() => {
    return inventory
      .filter(item => Number(item.quantity) < 0)
      .sort((a, b) => Number(a.quantity) - Number(b.quantity));
  }, [inventory]);

  // Unique Products Grouped by Name and Unit
  const uniqueProductsGrouped = useMemo(() => {
    const groupMap = new Map();

    inventory.forEach(item => {
      const name = (item.name || '').trim();
      const unit = (item.unit || 'piece').toLowerCase();
      const key = `${name}___${unit}`;

      if (!groupMap.has(key)) {
        groupMap.set(key, {
          id: key,
          name,
          unit,
          totalQty: 0,
          colours: new Set(),
          brands: new Set()
        });
      }

      const g = groupMap.get(key);
      g.totalQty += Number(item.quantity) || 0;
      if (item.colour && item.colour !== 'N/A') g.colours.add(item.colour);
      if (item.brandName) g.brands.add(item.brandName);
    });

    // Master products with 0 stock
    products.forEach(p => {
      const name = (p.name || '').trim();
      const exists = Array.from(groupMap.values()).some(g => g.name.toLowerCase() === name.toLowerCase());
      if (!exists) {
        const key = `${name}___piece`;
        groupMap.set(key, {
          id: key,
          name,
          unit: 'piece',
          totalQty: 0,
          colours: new Set(),
          brands: new Set()
        });
      }
    });

    return Array.from(groupMap.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [products, inventory]);

  const openDetailView = (view) => {
    setActiveView(prev => {
      const next = prev === view ? null : view;
      if (next) loadDashboardData({ silent: true });
      return next;
    });
    setDetailSearch('');
    setCurrentPage(1);
    const defaultSort =
      view === 'sell'
        ? { key: 'saleTs', dir: 'desc' }
        : view === 'minus'
          ? { key: 'quantity', dir: 'asc' }
          : { key: 'name', dir: 'asc' };
    setSortConfig(defaultSort);
  };

  const toggleSort = (key) => {
    setCurrentPage(1);
    setSortConfig(prev =>
      prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: 'asc' }
    );
  };

  const filteredSortedRows = useMemo(() => {
    let base = [];
    if (activeView === 'sell') base = weeklySalesData.rows;
    else if (activeView === 'available') base = availableStockRows;
    else if (activeView === 'unique') base = uniqueProductsGrouped;
    else if (activeView === 'low') base = lowStockItems;
    else if (activeView === 'minus') base = minusStockItems;

    const q = detailSearch.trim().toLowerCase();
    const filtered = !q
      ? base
      : base.filter(row => {
          if (activeView === 'sell') {
            return (row.itemName || '').toLowerCase().includes(q) ||
              (row.customer || '').toLowerCase().includes(q);
          }
          if (activeView === 'unique') {
            const cols = Array.from(row.colours || []).join(' ').toLowerCase();
            const brs = Array.from(row.brands || []).join(' ').toLowerCase();
            return (row.name || '').toLowerCase().includes(q) ||
              (row.unit || '').toLowerCase().includes(q) ||
              cols.includes(q) ||
              brs.includes(q);
          }
          return (row.name || '').toLowerCase().includes(q) ||
            (row.skuOrId || '').toLowerCase().includes(q) ||
            (row.category || '').toLowerCase().includes(q) ||
            (row.colour || '').toLowerCase().includes(q) ||
            (row.brandName || '').toLowerCase().includes(q) ||
            (row.stockStatus || '').toLowerCase().includes(q);
        });

    const { key, dir } = sortConfig;
    const mult = dir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const va = a[key];
      const vb = b[key];
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * mult;
      return String(va ?? '').localeCompare(String(vb ?? '')) * mult;
    });
  }, [activeView, weeklySalesData.rows, availableStockRows, uniqueProductsGrouped, lowStockItems, minusStockItems, detailSearch, sortConfig]);

  const totalPages = Math.max(1, Math.ceil(filteredSortedRows.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedRows = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredSortedRows.slice(start, start + PAGE_SIZE);
  }, [filteredSortedRows, safePage]);

  if (loading) {
    return <LoadingIndicator fullPage text="Loading dashboard statistics..." />;
  }

  return (
    <div className="page-container">
      {/* Page Header */}
      <div className="page-header">
        <div>
          <h1 className="page-title">
            Welcome back, {(user?.name || user?.username || 'User').toUpperCase()}!
          </h1>
          <p className="page-subtitle">
            {shopInfo
              ? `Inventory summary for ${shopInfo.name} (${shopInfo.phone || 'Shop'})`
              : 'Inventory summary for your shop.'}
          </p>
        </div>

        {/* Quick Actions */}
        <div className="page-actions">
          {canManageStock && (
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => onNavigate('products')}
            >
              <Boxes size={16} />
              <span>Add Product</span>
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

          <button
            type="button"
            className="btn btn-outline"
            onClick={() => onNavigate('sell-stock')}
          >
            <TrendingDown size={16} />
            <span>Sell Stock</span>
          </button>
        </div>
      </div>

      {/* 4 Stat Cards */}
      <div className="dashboard-stats-grid">
        {/* Unique Products */}
        <div
          className={`stat-card clickable${activeView === 'unique' ? ' active-card' : ''}`}
          onClick={() => openDetailView('unique')}
          title="Click to view unique products breakdown"
        >
          <div className="stat-icon stat-icon-indigo">
            <Boxes />
          </div>
          <div className="stat-details">
            <span className="stat-label">Unique Products</span>
            <span className="stat-value">{uniqueProductsCount}</span>
          </div>
        </div>

        {/* Available Stock */}
        <div
          className={`stat-card clickable${activeView === 'available' ? ' active-card' : ''}`}
          onClick={() => openDetailView('available')}
          title="Click to view available sellable stock"
        >
          <div className="stat-icon stat-icon-emerald">
            <PackageCheck />
          </div>
          <div className="stat-details">
            <span className="stat-label">Available Stock</span>
            <span className="stat-value">{totalStockQuantity}</span>
          </div>
        </div>

        {/* Sell Stock (This Week) */}
        <div
          className={`stat-card clickable${activeView === 'sell' ? ' active-card' : ''}`}
          onClick={() => openDetailView('sell')}
          title="Click to view this week's completed sales"
        >
          <div className="stat-icon stat-icon-indigo">
            <TrendingDown />
          </div>
          <div className="stat-details">
            <span className="stat-label">Sell Stock (This Week)</span>
            <span className="stat-value">{weeklySalesData.totalQty}</span>
          </div>
        </div>

        {/* Low Stock Alerts */}
        <div
          className={`stat-card clickable${activeView === 'low' ? ' active-card' : ''}`}
          onClick={() => openDetailView('low')}
          title="Click to view low stock items"
        >
          <div className="stat-icon stat-icon-amber">
            <AlertTriangle />
          </div>
          <div className="stat-details">
            <span className="stat-label">Low Stock</span>
            <span className="stat-value" style={{ color: lowStockItems.length > 0 ? 'var(--warning)' : undefined }}>
              {lowStockItems.length}
            </span>
          </div>
        </div>

        {/* Minus Stock Items */}
        <div
          className={`stat-card clickable${activeView === 'minus' ? ' active-card' : ''}`}
          onClick={() => openDetailView('minus')}
          title="Click to view minus stock products"
        >
          <div className="stat-icon stat-icon-rose">
            <MinusCircle />
          </div>
          <div className="stat-details">
            <span className="stat-label">Minus Stock</span>
            <span className="stat-value" style={{ color: minusStockItems.length > 0 ? 'var(--danger)' : undefined }}>
              {minusStockItems.length}
            </span>
          </div>
        </div>
      </div>

      {/* ================= DRILL-DOWN TABLE: ALL DASHBOARD STAT CARDS ================= */}
      {activeView && (
        <div className="card dashboard-detail-panel">
          <div className="dashboard-detail-header">
            <div>
              <h3 className="card-title">
                {activeView === 'sell'
                  ? 'Sell Stock (This Week)'
                  : activeView === 'available'
                    ? 'Available Stock'
                    : activeView === 'unique'
                      ? 'Unique Products Summary'
                      : activeView === 'low'
                        ? 'Low Stock Products'
                        : 'Minus Stock Products'}
              </h3>
              <p className="page-subtitle" style={{ marginTop: 4 }}>
                {activeView === 'sell'
                  ? `Current Week: ${weekRange.label} (Completed sales only)`
                  : activeView === 'available'
                    ? 'Current sellable inventory excluding defective or written-off stock.'
                    : activeView === 'unique'
                      ? 'Overview of unique products and total available stock aggregated by product name and unit.'
                      : activeView === 'low'
                        ? 'Products currently at or below their configured low stock alert threshold.'
                        : 'Products currently having negative stock levels (sold more than currently recorded in stock).'}
              </p>
            </div>

            <button
              type="button"
              className="btn btn-outline"
              onClick={() => setActiveView(null)}
            >
              <ArrowLeft size={16} />
              <span>Back to Dashboard</span>
            </button>
          </div>

          <div className="dashboard-detail-controls">
            <div className="dashboard-detail-summary">
              {activeView === 'sell' && (
                <>
                  <span className="badge badge-indigo">
                    Weekly Qty Sold: {weeklySalesData.totalQty}
                  </span>
                  <span className="badge badge-success">
                    Weekly Sales: {formatCurrency(weeklySalesData.totalAmount)}
                  </span>
                </>
              )}
              {activeView === 'available' && (
                <span className="badge badge-success">
                  Total Available Stock: {totalStockQuantity}
                </span>
              )}
              {activeView === 'unique' && (
                <span className="badge badge-indigo">
                  Unique Products: {uniqueProductsCount}
                </span>
              )}
              {activeView === 'low' && (
                <span className="badge badge-warning">
                  Low Stock Items: {lowStockItems.length}
                </span>
              )}
              {activeView === 'minus' && (
                <span className="badge badge-danger">
                  Minus Stock Items: {minusStockItems.length}
                </span>
              )}
            </div>

            <div className="dashboard-detail-search">
              <Search size={15} className="dashboard-detail-search-icon" />
              <input
                type="text"
                value={detailSearch}
                onChange={(e) => {
                  setDetailSearch(e.target.value);
                  setCurrentPage(1);
                }}
                placeholder={
                  activeView === 'sell'
                    ? 'Search product or customer...'
                    : activeView === 'unique'
                      ? 'Search product, unit, colour, brand...'
                      : 'Search product, category, colour, brand...'
                }
              />
            </div>
          </div>

          <DataTable
            columns={
              activeView === 'sell'
                ? [
                    {
                      key: 'saleTs',
                      header: (
                        <button type="button" className="dashboard-sort-btn" onClick={() => toggleSort('saleTs')}>
                          <span>Sale Date</span>
                          <ArrowUpDown size={13} />
                        </button>
                      ),
                      render: (row) => formatDate(row.saleDate)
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
                      header: 'Customer',
                      render: (row) => row.customer || '-'
                    }
                  ]
                : activeView === 'unique'
                  ? [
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
                        key: 'totalQty',
                        header: (
                          <button type="button" className="dashboard-sort-btn" onClick={() => toggleSort('totalQty')}>
                            <span>Available Stock</span>
                            <ArrowUpDown size={13} />
                          </button>
                        ),
                        render: (row) => (
                          <strong style={{ color: row.totalQty < 0 ? 'var(--danger)' : 'var(--success)' }}>
                            {row.totalQty} {formatUnit(row.unit)}
                          </strong>
                        )
                      },
                      {
                        key: 'unit',
                        header: 'Unit',
                        render: (row) => <code>{formatUnit(row.unit)}</code>
                      },
                      {
                        key: 'details',
                        header: 'Variants / Details',
                        render: (row) => (
                          <span style={{ fontSize: '0.8125rem', color: 'var(--text-muted)' }}>
                            Colours: {Array.from(row.colours || []).join(', ') || 'N/A'} | Brands: {Array.from(row.brands || []).join(', ') || '-'}
                          </span>
                        )
                      }
                    ]
                  : activeView === 'low'
                    ? [
                        {
                          key: 'name',
                          header: (
                            <button type="button" className="dashboard-sort-btn" onClick={() => toggleSort('name')}>
                              <span>Product Name</span>
                              <ArrowUpDown size={13} />
                            </button>
                          ),
                          render: (row) => (
                            <span>
                              <strong>{row.name}</strong>
                              {row.category && <span style={{ color: 'var(--text-muted)', marginLeft: 6 }}>({row.category})</span>}
                            </span>
                          )
                        },
                        {
                          key: 'quantity',
                          header: (
                            <button type="button" className="dashboard-sort-btn" onClick={() => toggleSort('quantity')}>
                              <span>Available Stock</span>
                              <ArrowUpDown size={13} />
                            </button>
                          ),
                          render: (row) => (
                            <strong style={{ color: Number(row.quantity) < 0 ? 'var(--danger)' : 'var(--warning)' }}>
                              {row.quantity} {formatUnit(row.unit)}
                            </strong>
                          )
                        },
                        {
                          key: 'lowStockThreshold',
                          header: 'Alert Threshold',
                          render: (row) => (
                            <code>{row.lowStockThreshold !== undefined ? row.lowStockThreshold : 5} {formatUnit(row.unit)}</code>
                          )
                        },
                        {
                          key: 'colour',
                          header: 'Colour',
                          render: (row) => (
                            <span className="colour-pill">
                              <span className="colour-dot" />
                              {row.colour || 'N/A'}
                            </span>
                          )
                        },
                        {
                          key: 'brandName',
                          header: 'Brand',
                          render: (row) => row.brandName || '-'
                        }
                      ]
                    : activeView === 'minus'
                      ? [
                          {
                            key: 'name',
                            header: (
                              <button type="button" className="dashboard-sort-btn" onClick={() => toggleSort('name')}>
                                <span>Product Name</span>
                                <ArrowUpDown size={13} />
                              </button>
                            ),
                            render: (row) => (
                              <span>
                                <strong>{row.name}</strong>
                                {row.category && <span style={{ color: 'var(--text-muted)', marginLeft: 6 }}>({row.category})</span>}
                              </span>
                            )
                          },
                          {
                            key: 'colour',
                            header: 'Colour',
                            render: (row) => (
                              <span className="colour-pill">
                                <span className="colour-dot" />
                                {row.colour || 'N/A'}
                              </span>
                            )
                          },
                          {
                            key: 'brandName',
                            header: 'Brand',
                            render: (row) => row.brandName || '-'
                          },
                          {
                            key: 'quantity',
                            header: (
                              <button type="button" className="dashboard-sort-btn" onClick={() => toggleSort('quantity')}>
                                <span>Current Negative Stock</span>
                                <ArrowUpDown size={13} />
                              </button>
                            ),
                            render: (row) => (
                              <strong style={{ color: 'var(--danger)' }}>
                                {row.quantity} {formatUnit(row.unit)}
                              </strong>
                            )
                          },
                          {
                            key: 'unit',
                            header: 'Unit',
                            render: (row) => <code>{formatUnit(row.unit)}</code>
                          }
                        ]
                      : [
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
                            key: 'skuOrId',
                            header: 'SKU / Product ID',
                            render: (row) => <code>{row.skuOrId}</code>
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
                            key: 'quantity',
                            header: (
                              <button type="button" className="dashboard-sort-btn" onClick={() => toggleSort('quantity')}>
                                <span>Available Quantity</span>
                                <ArrowUpDown size={13} />
                              </button>
                            ),
                            render: (row) => (
                              <strong style={{ color: row.quantity <= 0 ? 'var(--danger)' : 'var(--text-primary)' }}>
                                {row.quantity}
                              </strong>
                            )
                          },
                          {
                            key: 'unit',
                            header: 'Unit',
                            render: (row) => formatUnit(row.unit)
                          },
                          {
                            key: 'price',
                            header: 'Selling Price',
                            render: (row) => formatCurrency(row.price)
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
                          }
                        ]
            }
            data={paginatedRows}
            keyField="id"
            emptyMessage={
              activeView === 'sell'
                ? 'No completed sales recorded for this week.'
                : activeView === 'unique'
                  ? 'No products found.'
                  : activeView === 'low'
                    ? 'No products currently below low stock threshold.'
                    : activeView === 'minus'
                      ? 'No products currently in minus stock.'
                      : 'No inventory records found.'
            }
          />

          {filteredSortedRows.length > PAGE_SIZE && (
            <div className="dashboard-pagination">
              <span>
                Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filteredSortedRows.length)} of {filteredSortedRows.length}
              </span>
              <div className="dashboard-pagination-actions">
                <button
                  type="button"
                  className="btn btn-outline"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <span>Page {safePage} of {totalPages}</span>
                <button
                  type="button"
                  className="btn btn-outline"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Details Grid: Low Stock Warnings & Recent Activity */}
      <div className="dashboard-details-grid">
        {/* Low Stock Alerts Card */}
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Low Stock Alerts</h3>
            <span className={`badge ${lowStockItems.length > 0 ? 'badge-warning' : 'badge-neutral'}`}>
              {lowStockItems.length} Item{lowStockItems.length !== 1 ? 's' : ''}
            </span>
          </div>

          <div className="dashboard-alert-list">
            {lowStockItems.length === 0 ? (
              <div className="empty-state" style={{ padding: '32px 0' }}>
                <CheckCircle2 size={36} color="var(--success)" style={{ opacity: 0.8 }} />
                <p>All stock levels are healthy!</p>
              </div>
            ) : (
              lowStockItems.slice(0, 5).map((item, idx) => {
                const isMinus = Number(item.quantity) < 0;
                const unitText = formatUnit(item.unit);
                const threshold = item.lowStockThreshold !== undefined ? item.lowStockThreshold : 5;
                return (
                  <div key={item.id || item.stockId || idx} className="dashboard-list-item">
                    <div className="dashboard-list-info">
                      <span className="dashboard-list-title">
                        {item.name}
                        {item.colour && item.colour !== 'N/A' && (
                          <span className="colour-pill">
                            <span className="colour-dot" />
                            {item.colour}
                          </span>
                        )}
                      </span>
                      <span className="dashboard-list-subtitle">
                        {item.category} {item.brandName ? `• ${item.brandName}` : ''}
                      </span>
                    </div>
                    <div className="dashboard-list-meta">
                      <span className={`badge ${isMinus ? 'badge-danger' : 'badge-warning'}`}>
                        {item.quantity} {unitText}
                      </span>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                        Alert at {threshold}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Recent Activity Card */}
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Recent Activity</h3>
            <button
              type="button"
              className="btn btn-outline"
              style={{ padding: '4px 10px', fontSize: '0.8125rem' }}
              onClick={() => onNavigate('transactions')}
            >
              <span>View All</span>
              <ArrowRight size={14} />
            </button>
          </div>

          <div className="dashboard-activity-list">
            {activities.length === 0 ? (
              <div className="empty-state" style={{ padding: '32px 0' }}>
                <Layers size={36} color="var(--text-muted)" style={{ opacity: 0.8 }} />
                <p>No activity logged yet.</p>
              </div>
            ) : (
              activities.slice(0, 5).map((tx, idx) => {
                let badgeClass = 'badge-indigo';
                let prefix = '';
                let qtyColor = 'var(--text-primary)';

                if (tx.type === 'sell') {
                  badgeClass = 'badge-success';
                  prefix = '-';
                  qtyColor = 'var(--success)';
                } else if (tx.type === 'add' || tx.type === 'product_add') {
                  badgeClass = 'badge-indigo';
                  prefix = '+';
                  qtyColor = 'var(--primary)';
                } else if (tx.type === 'damage') {
                  badgeClass = 'badge-danger';
                  prefix = '-';
                  qtyColor = 'var(--danger)';
                }

                const unitText = formatUnit(tx.unit);

                return (
                  <div key={tx.id || tx.activityId || idx} className="dashboard-list-item">
                    <div className="dashboard-list-info">
                      <span className="dashboard-list-title">
                        {tx.itemName}
                        {tx.colour && tx.colour !== 'N/A' && (
                          <span className="colour-pill">
                            <span className="colour-dot" />
                            {tx.colour}
                          </span>
                        )}
                      </span>
                      <span className="dashboard-list-subtitle">
                        {formatTimeAgo(tx.timestamp)} by @{tx.user}
                      </span>
                    </div>
                    <div className="dashboard-list-meta">
                      <strong style={{ fontSize: '0.875rem', color: qtyColor }}>
                        {prefix}{tx.quantity} {unitText}
                      </strong>
                      <span className={`badge ${badgeClass}`} style={{ fontSize: '0.7rem' }}>
                        {tx.type}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

    </div>
  );
}

export default Dashboard;
