import React, { useState } from 'react';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { ToastProvider } from './hooks/useToast';

// Styles
import './styles/variables.css';
import './styles/global.css';
import './styles/layout.css';
import './styles/components.css';
import './styles/forms.css';
import './styles/tables.css';
import './styles/responsive.css';

// Components
import Navbar from './components/Navbar';
import Sidebar from './components/Sidebar';
import BottomNavigation from './components/BottomNavigation';
import LoadingIndicator from './components/LoadingIndicator';
import EmailSetupModal from './components/EmailSetupModal';
import FloatingAIChat from './components/FloatingAIChat';

// Pages
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import AddProduct from './pages/AddProduct';
import AddStock from './pages/AddStock';
import SellStock from './pages/SellStock';
import DefectiveStock from './pages/DefectiveStock';
import StockCategory from './pages/StockCategory';
import ActivityLog from './pages/ActivityLog';
import TotalSellStock from './pages/TotalSellStock';
import UniqueProductStock from './pages/UniqueProductStock';
import AIAssistant from './pages/AIAssistant';
import Profile from './pages/Profile';

function MainApp() {
  const { user, loading, isOwner, canManageStock } = useAuth();
  const [activeTab, setActiveTab] = useState('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Preselection parameters passed between views
  const [sellPreselectedId, setSellPreselectedId] = useState(null);
  const [defectivePreselectedId, setDefectivePreselectedId] = useState(null);

  if (loading) {
    return <LoadingIndicator fullPage text="Initializing Stock Tracker..." />;
  }

  if (!user) {
    return <Login />;
  }

  // Handle cross-navigation with preselected items
  const handleTriggerSell = (productId) => {
    setSellPreselectedId(productId);
    setActiveTab('sell-stock');
  };

  const handleTriggerDefective = (stockId) => {
    setDefectivePreselectedId(stockId);
    setActiveTab('defective-stock');
  };

  const handleTabChange = (tabId) => {
    // Reset temporary preselection states when navigating normally
    if (tabId !== 'sell-stock') setSellPreselectedId(null);
    if (tabId !== 'defective-stock') setDefectivePreselectedId(null);

    // Enforce role restrictions:
    // Partner has full inventory & AI analytics access (products, add-stock, ai-assistant)
    // Profile is owner-only
    if (['products', 'add-stock', 'ai-assistant'].includes(tabId) && !canManageStock) {
      setActiveTab('dashboard');
      return;
    }
    if (tabId === 'profile' && !isOwner) {
      setActiveTab('dashboard');
      return;
    }

    setActiveTab(tabId);
  };

  // Map active tab to display title
  const tabTitles = {
    'dashboard': 'Dashboard Overview',
    'products': 'Master Products Catalog',
    'inventory': 'Stock Catalog & Inventory',
    'add-stock': 'Add Stock & Deliveries',
    'sell-stock': 'Sell Stock & Counter Sales',
    'total-sell-stock': 'Total Sell Stock',
    'unique-product-stock': 'Unique Product Stock',
    'defective-stock': 'Defective & Damaged Goods',
    'transactions': 'Activity Logs & Audit Trail',
    'ai-assistant': 'AI Business Assistant',
    'profile': 'Shop Settings & Team'
  };

  return (
    <div className="app-layout">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={handleTabChange}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="main-wrapper">
        <Navbar
          activeTabTitle={tabTitles[activeTab] || 'Dashboard'}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onNavigateProfile={isOwner ? () => handleTabChange('profile') : undefined}
        />

        <main className="main-content" style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, width: '100%', maxWidth: '100%' }}>
          {activeTab === 'dashboard' && (
            <Dashboard onNavigate={handleTabChange} />
          )}

          {activeTab === 'products' && canManageStock && (
            <AddProduct />
          )}

          {activeTab === 'inventory' && (
            <StockCategory
              onNavigate={handleTabChange}
              onTriggerSell={handleTriggerSell}
              onTriggerDefective={handleTriggerDefective}
            />
          )}

          {activeTab === 'add-stock' && canManageStock && (
            <AddStock onNavigate={handleTabChange} />
          )}

          {activeTab === 'sell-stock' && (
            <SellStock
              onNavigate={handleTabChange}
              preselectedProductId={sellPreselectedId}
            />
          )}

          {activeTab === 'defective-stock' && (
            <DefectiveStock
              onNavigate={handleTabChange}
              preselectedStockId={defectivePreselectedId}
            />
          )}

          {activeTab === 'transactions' && (
            <ActivityLog />
          )}

          {activeTab === 'total-sell-stock' && (
            <TotalSellStock onNavigate={handleTabChange} />
          )}

          {activeTab === 'unique-product-stock' && (
            <UniqueProductStock onNavigate={handleTabChange} />
          )}

          {activeTab === 'ai-assistant' && canManageStock && (
            <AIAssistant />
          )}

          {activeTab === 'profile' && isOwner && (
            <Profile />
          )}
        </main>

        {/* Mobile bottom navigation — hidden on desktop via CSS */}
        <BottomNavigation
          activeTab={activeTab}
          onSelectTab={handleTabChange}
        />

        {/* Modal for legacy accounts missing an email address */}
        <EmailSetupModal />

        {/* Global Floating Stocktracker AI Chatbot (Owner & Partner Only) */}
        {canManageStock && <FloatingAIChat />}
      </div>
    </div>
  );
}

export function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <MainApp />
      </AuthProvider>
    </ToastProvider>
  );
}

export default App;
