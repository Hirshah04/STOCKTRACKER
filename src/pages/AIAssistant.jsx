import React, { useState, useEffect, useCallback } from 'react';
import { aiService } from '../services/aiService';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { formatCurrency } from '../utils/formatters';
import LoadingIndicator from '../components/LoadingIndicator';
import {
  Sparkles,
  TrendingUp,
  PackageCheck,
  AlertTriangle,
  RefreshCw,
  MessageSquare,
  BarChart3
} from 'lucide-react';
import './AIAssistant.css';

export function AIAssistant() {
  const { canManageStock } = useAuth();
  const { showToast } = useToast();
  const [insights, setInsights] = useState(null);
  const [loading, setLoading] = useState(true);

  const loadInsights = useCallback(async () => {
    if (!canManageStock) return;
    try {
      setLoading(true);
      const res = await aiService.getInsights();
      setInsights(res.data || null);
    } catch (err) {
      showToast('Failed to load AI insights: ' + err.message, 'danger');
    } finally {
      setLoading(false);
    }
  }, [canManageStock, showToast]);

  useEffect(() => {
    loadInsights();
  }, [loadInsights]);

  if (!canManageStock) {
    return null;
  }

  const openFloatingChat = () => {
    window.dispatchEvent(new CustomEvent('stocktracker_open_ai_chat'));
  };

  if (loading && !insights) {
    return <LoadingIndicator fullPage text="Loading AI Business Assistant insights..." />;
  }

  const todayRev = insights?.todayRevenue || {};
  const monthRev = insights?.monthRevenue || {};
  const movement = insights?.stockMovement || {};
  const topProducts = insights?.topProducts?.products || [];
  const forecasts = insights?.demandForecast?.forecasts || [];
  const recommendations = insights?.reorderRecs?.recommendations || [];
  const categories = insights?.categoryRevenue?.categories || [];

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Sparkles size={24} color="var(--primary)" />
            <span>AI Business Assistant</span>
          </h1>
          <p className="page-subtitle">
            Real-time MongoDB revenue analytics, stock movement velocity, and ML demand forecasting insights.
          </p>
        </div>

        <div className="page-actions">
          <button
            type="button"
            className="btn btn-outline"
            onClick={loadInsights}
            disabled={loading}
          >
            <RefreshCw size={15} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={openFloatingChat}
          >
            <MessageSquare size={15} />
            <span>Ask Stocktracker AI</span>
          </button>
        </div>
      </div>

      {/* Key Analytics Summary Cards */}
      <div className="ai-insights-grid">
        <div className="ai-insight-card">
          <span className="ai-insight-label">Today&apos;s Net Revenue</span>
          <span className="ai-insight-value">{formatCurrency(todayRev.netRevenue || 0)}</span>
          <span className="ai-insight-meta">
            {todayRev.completedSalesCount || 0} completed sale(s) • {todayRev.totalUnitsSold || 0} units
          </span>
        </div>

        <div className="ai-insight-card">
          <span className="ai-insight-label">This Month Net Revenue</span>
          <span className="ai-insight-value">{formatCurrency(monthRev.netRevenue || 0)}</span>
          <span className="ai-insight-meta">
            {monthRev.changePct !== null && monthRev.changePct !== undefined
              ? `${monthRev.changePct >= 0 ? '+' : ''}${monthRev.changePct}% vs last month`
              : `Gross: ${formatCurrency(monthRev.grossRevenue || 0)}`}
          </span>
        </div>

        <div className="ai-insight-card">
          <span className="ai-insight-label">30-Day Predicted Demand</span>
          <span className="ai-insight-value">{insights?.demandForecast?.totalPredictedUnits || 0} units</span>
          <span className="ai-insight-meta">
            Across {forecasts.filter(f => !f.insufficientData).length} product(s) with sufficient history
          </span>
        </div>

        <div className="ai-insight-card">
          <span className="ai-insight-label">Reorder Recommendations</span>
          <span className="ai-insight-value" style={{ color: recommendations.length > 0 ? 'var(--warning)' : undefined }}>
            {recommendations.length}
          </span>
          <span className="ai-insight-meta">
            Products projected for replenishment in next 30d
          </span>
        </div>
      </div>

      {/* Revenue & Stock Insights */}
      <div className="ai-sections-grid">
        <div className="ai-panel-card">
          <div className="ai-panel-header">
            <h3 className="ai-panel-title">
              <BarChart3 size={18} color="var(--primary)" />
              <span>Category Revenue (This Month)</span>
            </h3>
          </div>
          {categories.length === 0 ? (
            <p className="ai-insight-meta">No completed category sales recorded this month.</p>
          ) : (
            <div className="ai-table-wrap">
              <table className="ai-table">
                <thead>
                  <tr>
                    <th>Category</th>
                    <th>Units Sold</th>
                    <th>Net Revenue</th>
                    <th>Share</th>
                  </tr>
                </thead>
                <tbody>
                  {categories.map((c) => (
                    <tr key={c.category}>
                      <td><strong>{c.category}</strong></td>
                      <td>{c.unitsSold}</td>
                      <td>{formatCurrency(c.netRevenue)}</td>
                      <td>{c.sharePct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="ai-panel-card">
          <div className="ai-panel-header">
            <h3 className="ai-panel-title">
              <PackageCheck size={18} color="var(--primary)" />
              <span>Stock Movement (Last {movement.windowDays || 30} Days)</span>
            </h3>
          </div>
          <div className="ai-movement-pills">
            <div className="ai-movement-pill">
              <span>Fast-Moving</span>
              <span className="badge badge-in-stock">{movement.fastCount || 0}</span>
            </div>
            <div className="ai-movement-pill">
              <span>Medium-Moving</span>
              <span className="badge badge-indigo">{movement.mediumCount || 0}</span>
            </div>
            <div className="ai-movement-pill">
              <span>Slow-Moving</span>
              <span className="badge badge-low-stock">{movement.slowCount || 0}</span>
            </div>
            <div className="ai-movement-pill">
              <span>Non-Moving (0 sales)</span>
              <span className="badge badge-minus-stock">{movement.nonMovingCount || 0}</span>
            </div>
          </div>
          <p className="ai-insight-meta" style={{ marginTop: 12 }}>
            Gross Month Sales: {formatCurrency(monthRev.grossRevenue || 0)} • Discounts: {formatCurrency(monthRev.totalDiscounts || 0)} • Refunds: {formatCurrency(monthRev.totalRefunds || 0)}
          </p>
        </div>
      </div>

      {/* Top-Performing Products & Forecasting Insights */}
      <div className="ai-sections-grid">
        <div className="ai-panel-card">
          <div className="ai-panel-header">
            <h3 className="ai-panel-title">
              <TrendingUp size={18} color="var(--primary)" />
              <span>Top-Performing Products (This Month)</span>
            </h3>
          </div>
          {topProducts.length === 0 ? (
            <p className="ai-insight-meta">No completed product sales recorded this month.</p>
          ) : (
            <div className="ai-table-wrap">
              <table className="ai-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Units Sold</th>
                    <th>Net Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {topProducts.map((p) => (
                    <tr key={p.productId}>
                      <td><strong>{p.productName}</strong></td>
                      <td>{p.unitsSold} {p.unit}</td>
                      <td>{formatCurrency(p.netRevenue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="ai-panel-card">
          <div className="ai-panel-header">
            <h3 className="ai-panel-title">
              <AlertTriangle size={18} color="var(--warning)" />
              <span>AI Reorder &amp; Demand Forecasts (30d)</span>
            </h3>
          </div>
          {recommendations.length === 0 && forecasts.length === 0 ? (
            <p className="ai-insight-meta">No products in catalog yet.</p>
          ) : (
            <div className="ai-table-wrap">
              <table className="ai-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>30d Forecast</th>
                    <th>Stock-Out</th>
                    <th>Reorder Qty</th>
                  </tr>
                </thead>
                <tbody>
                  {(recommendations.length > 0 ? recommendations : forecasts).slice(0, 6).map((f) => (
                    <tr key={f.productId}>
                      <td>
                        <strong>{f.productName}</strong>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                          {f.algorithm} ({f.confidence})
                        </div>
                      </td>
                      <td>{f.insufficientData ? 'Insufficient data' : `${f.predictedTotal} ${f.unit}`}</td>
                      <td>{f.stockOutDays !== null ? `${f.stockOutDays}d` : '—'}</td>
                      <td><strong>{f.recommendedReorderQty > 0 ? `${f.recommendedReorderQty} ${f.unit}` : 'OK'}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default AIAssistant;
