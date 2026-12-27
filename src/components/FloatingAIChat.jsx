import React, { useState, useEffect, useRef } from 'react';
import { aiService } from '../services/aiService';
import { Sparkles, X, Send, Trash2 } from 'lucide-react';
import './FloatingAIChat.css';

const SUGGESTED_QUESTIONS = [
  "Today's Revenue",
  'Monthly Revenue',
  'Top Selling Products',
  'Category-wise Sales',
  'Slow Moving Stock',
  'Stock Reorder Suggestions',
  "Predict Next Month's Sales"
];

function renderBoldText(text) {
  const parts = String(text || '').split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) =>
    part.startsWith('**') && part.endsWith('**')
      ? <strong key={idx}>{part.slice(2, -2)}</strong>
      : <React.Fragment key={idx}>{part}</React.Fragment>
  );
}

function CompactTable({ table }) {
  if (!table || !Array.isArray(table.headers) || !Array.isArray(table.rows) || table.rows.length === 0) {
    return null;
  }
  return (
    <div className="floating-ai-table-wrap">
      <table className="floating-ai-table">
        <thead>
          <tr>{table.headers.map((h, i) => <th key={i}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {table.rows.map((row, rIdx) => (
            <tr key={rIdx}>
              {row.map((cell, cIdx) => <td key={cIdx}>{renderBoldText(cell)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CompactChart({ chart }) {
  if (!chart || !Array.isArray(chart.items) || chart.items.length === 0) return null;
  const maxVal = Math.max(...chart.items.map(i => Number(i.value) || 0), 1);
  return (
    <div className="floating-ai-chart">
      <div className="floating-ai-chart-title">{chart.title}</div>
      {chart.items.map((item, idx) => {
        const pct = Math.max(2, Math.round(((Number(item.value) || 0) / maxVal) * 100));
        return (
          <div key={idx} className="floating-ai-chart-row">
            <span className="floating-ai-chart-label" title={item.label}>{item.label}</span>
            <div className="floating-ai-chart-track">
              <div className="floating-ai-chart-fill" style={{ width: `${pct}%` }} />
            </div>
            <span className="floating-ai-chart-val">{item.display}</span>
          </div>
        );
      })}
    </div>
  );
}

export function FloatingAIChat() {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [sending, setSending] = useState(false);
  const [hasUnread, setHasUnread] = useState(false);
  const [input, setInput] = useState('');
  const endRef = useRef(null);

  useEffect(() => {
    const openHandler = () => setIsOpen(true);
    window.addEventListener('stocktracker_open_ai_chat', openHandler);
    return () => window.removeEventListener('stocktracker_open_ai_chat', openHandler);
  }, []);

  useEffect(() => {
    if (!isOpen || historyLoaded) return;
    aiService.getHistory()
      .then(res => {
        setMessages(res.data || []);
        setHistoryLoaded(true);
      })
      .catch(() => setHistoryLoaded(true));
  }, [isOpen, historyLoaded]);

  useEffect(() => {
    if (isOpen) {
      setHasUnread(false);
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [isOpen, messages, sending]);

  const handleSend = async (textOverride) => {
    const text = (textOverride !== undefined ? textOverride : input).trim();
    if (!text || sending) return;

    const userMsg = { _id: `u_${Date.now()}`, role: 'user', content: text };
    setMessages(prev => [...prev, userMsg]);
    if (textOverride === undefined) setInput('');
    setSending(true);

    try {
      const res = await aiService.sendMessage(text);
      const data = res.data || {};
      setMessages(prev => [
        ...prev,
        {
          _id: `a_${Date.now()}`,
          role: 'assistant',
          content: data.answer || '',
          structuredData: { table: data.table, chart: data.chart }
        }
      ]);
      if (!isOpen) setHasUnread(true);
    } catch (err) {
      setMessages(prev => [
        ...prev,
        {
          _id: `e_${Date.now()}`,
          role: 'assistant',
          isError: true,
          content: err.message || 'AI service is currently unavailable. Please try again.'
        }
      ]);
    } finally {
      setSending(false);
    }
  };

  const handleClear = async () => {
    if (sending) return;
    try {
      await aiService.clearHistory();
      setMessages([]);
    } catch {
      // Ignore transient clear errors
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <>
      <div
        className={`floating-ai-panel${isOpen ? ' open' : ''}`}
        role="dialog"
        aria-label="Stocktracker AI Assistant"
        aria-hidden={!isOpen}
      >
        <div className="floating-ai-header">
          <div className="floating-ai-header-left">
            <div className="floating-ai-avatar">
              <Sparkles size={18} />
            </div>
            <div>
              <div className="floating-ai-title">Stocktracker AI</div>
              <div className="floating-ai-subtitle">
                <span className="floating-ai-online-dot" />
                <span>Your Business Assistant</span>
              </div>
            </div>
          </div>
          <div className="floating-ai-header-actions">
            {messages.length > 0 && (
              <button
                type="button"
                className="floating-ai-icon-btn"
                onClick={handleClear}
                title="Clear conversation"
                aria-label="Clear conversation"
                disabled={sending}
              >
                <Trash2 size={15} />
              </button>
            )}
            <button
              type="button"
              className="floating-ai-icon-btn"
              onClick={() => setIsOpen(false)}
              title="Close chat"
              aria-label="Close chat"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="floating-ai-messages">
          {messages.length === 0 ? (
            <div className="floating-ai-empty">
              <div className="floating-ai-empty-title">
                Ask about revenue, stock movement, or demand forecasts:
              </div>
              <div className="floating-ai-suggestions">
                {SUGGESTED_QUESTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    className="floating-ai-chip"
                    onClick={() => handleSend(q)}
                    disabled={sending}
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m, idx) => (
              <div
                key={m._id || idx}
                className={`floating-ai-bubble ${m.role}${m.isError ? ' error' : ''}`}
              >
                <div>{renderBoldText(m.content)}</div>
                {m.role === 'assistant' && m.structuredData?.table && (
                  <CompactTable table={m.structuredData.table} />
                )}
                {m.role === 'assistant' && m.structuredData?.chart && (
                  <CompactChart chart={m.structuredData.chart} />
                )}
              </div>
            ))
          )}
          {sending && (
            <div className="floating-ai-bubble assistant">
              Analyzing your business data...
            </div>
          )}
          <div ref={endRef} />
        </div>

        <div className="floating-ai-input-area">
          <textarea
            rows={1}
            className="floating-ai-textarea"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask anything about your business..."
            disabled={sending}
            maxLength={1000}
            aria-label="Chat message"
          />
          <button
            type="button"
            className="floating-ai-send-btn"
            onClick={() => handleSend()}
            disabled={sending || !input.trim()}
            aria-label="Send message"
          >
            <Send size={16} />
          </button>
        </div>
      </div>

      <button
        type="button"
        className="floating-ai-trigger"
        onClick={() => setIsOpen(prev => !prev)}
        aria-label={isOpen ? 'Close Stocktracker AI' : 'Open Stocktracker AI'}
        aria-expanded={isOpen}
      >
        {isOpen ? <X size={22} /> : <Sparkles size={22} />}
        {!isOpen && <span className="floating-ai-badge-dot" aria-hidden="true" />}
      </button>
    </>
  );
}

export default FloatingAIChat;
