import React, { useState, useEffect, useRef, useCallback } from 'react';
import { aiService } from '../services/aiService';
import { Sparkles, X, Trash2 } from 'lucide-react';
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
  const [sending, setSending] = useState(false);
  const [input, setInput] = useState('');
  const [lastIntent, setLastIntent] = useState(null);
  const [viewportStyle, setViewportStyle] = useState({});

  const endRef = useRef(null);
  const inputRef = useRef(null);
  const sendingRef = useRef(false);
  const sessionIdRef = useRef(0);
  const abortControllerRef = useRef(null);

  const resetAndAbortSession = useCallback(() => {
    sessionIdRef.current += 1;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    sendingRef.current = false;
    setSending(false);
    setMessages([]);
    setInput('');
    setLastIntent(null);
  }, []);

  const openChat = useCallback(() => {
    resetAndAbortSession();
    setIsOpen(true);
  }, [resetAndAbortSession]);

  const closeChat = useCallback(() => {
    resetAndAbortSession();
    setIsOpen(false);
  }, [resetAndAbortSession]);

  useEffect(() => {
    const openHandler = () => openChat();
    window.addEventListener('stocktracker_open_ai_chat', openHandler);
    return () => {
      window.removeEventListener('stocktracker_open_ai_chat', openHandler);
      if (abortControllerRef.current) abortControllerRef.current.abort();
    };
  }, [openChat]);

  // Adjust panel cleanly above virtual keyboard on mobile via visualViewport
  useEffect(() => {
    if (!isOpen || typeof window === 'undefined' || !window.visualViewport) {
      setViewportStyle({});
      return;
    }

    const updateViewport = () => {
      if (window.innerWidth > 768) {
        setViewportStyle({});
        return;
      }
      const vv = window.visualViewport;
      const keyboardOffset = Math.max(0, window.innerHeight - (vv.height + vv.offsetTop));
      const isKeyboardOpen = keyboardOffset > 80;
      const bottomPx = isKeyboardOpen ? keyboardOffset + 8 : 74;
      const availHeight = Math.max(260, vv.height - (isKeyboardOpen ? 24 : 92));
      setViewportStyle({
        bottom: `${bottomPx}px`,
        height: `${Math.min(520, availHeight)}px`
      });
    };

    updateViewport();
    window.visualViewport.addEventListener('resize', updateViewport);
    window.visualViewport.addEventListener('scroll', updateViewport);
    return () => {
      window.visualViewport.removeEventListener('resize', updateViewport);
      window.visualViewport.removeEventListener('scroll', updateViewport);
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [isOpen, messages, sending]);

  const handleSend = async (textOverride) => {
    const text = (textOverride !== undefined ? textOverride : input).trim();
    if (!text || sendingRef.current) return;

    const currentSession = sessionIdRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    sendingRef.current = true;
    setSending(true);

    const userMsg = { _id: `u_${Date.now()}`, role: 'user', content: text };
    setMessages(prev => [...prev, userMsg]);
    if (textOverride === undefined) setInput('');

    try {
      const res = await aiService.sendMessage(text, {
        lastIntent,
        signal: controller.signal
      });
      // Ignore stale response if chat was closed or reset while pending
      if (sessionIdRef.current !== currentSession) return;

      const data = res.data || {};
      if (data.intent) setLastIntent(data.intent);
      setMessages(prev => [
        ...prev,
        {
          _id: `a_${Date.now()}`,
          role: 'assistant',
          content: data.answer || '',
          structuredData: { table: data.table, chart: data.chart }
        }
      ]);
    } catch (err) {
      if (err?.name === 'AbortError' || sessionIdRef.current !== currentSession) return;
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
      if (sessionIdRef.current === currentSession) {
        abortControllerRef.current = null;
        sendingRef.current = false;
        setSending(false);
      }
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
        style={isOpen ? viewportStyle : undefined}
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
                onClick={resetAndAbortSession}
                title="Clear conversation"
                aria-label="Clear conversation"
              >
                <Trash2 size={15} />
              </button>
            )}
            <button
              type="button"
              className="floating-ai-icon-btn"
              onClick={closeChat}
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

        <form
          className="floating-ai-input-area"
          onSubmit={(e) => {
            e.preventDefault();
            handleSend();
          }}
        >
          <textarea
            ref={inputRef}
            rows={1}
            className="floating-ai-textarea"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            enterKeyHint="send"
            placeholder="Ask anything about your business... (Enter to send)"
            disabled={sending}
            maxLength={1000}
            aria-label="Chat message"
          />
        </form>
      </div>

      <button
        type="button"
        className={`floating-ai-trigger${isOpen ? ' is-open' : ''}`}
        onClick={() => (isOpen ? closeChat() : openChat())}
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
