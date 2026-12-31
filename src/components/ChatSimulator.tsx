import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  MessageSquare,
  Phone,
  PhoneCall,
  PhoneOff,
  Send,
  ShieldAlert,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { COOLDOWN_MS, formatCountdown, formatTimeShort } from '../engine';
import {
  CallDispositionReason,
  DashboardState,
  IncomingEventType,
} from '../types';

interface ChatSimulatorProps {
  state: DashboardState;
  nowMs: number;
  onSimulateEvent: (
    eventType: IncomingEventType,
    contactName: string,
    messageText: string,
  ) => void;
  onClearHistory: () => void;
  onClearCooldown: (contactKey: string) => void;
  onClearAllCooldowns: () => void;
}

const SUGGESTED_CONTACTS = ['Alex', 'Maya', 'Sam', 'Mom'];

function formatReasonLabel(
  reason: CallDispositionReason | undefined,
  mode: string,
): string {
  switch (reason) {
    case 'available':
      return 'ST is Available — call rings normally';
    case 'excluded_contact':
      return 'Excluded contact — bypassed auto-rejection';
    case 'rejection_disabled':
      return `Auto-reject off for ${mode}`;
    case 'auto_rejected':
      return `Auto-rejected in ${mode} mode`;
    default:
      return '';
  }
}

export function ChatSimulator({
  state,
  nowMs,
  onSimulateEvent,
  onClearHistory,
  onClearCooldown,
  onClearAllCooldowns,
}: ChatSimulatorProps) {
  const [eventType, setEventType] = useState<IncomingEventType>('message');
  const [contactName, setContactName] = useState('Alex');
  const [incomingText, setIncomingText] = useState('');
  const feedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [state.messages.length]);

  const activeCooldowns = useMemo(() => {
    return Object.values(state.cooldowns)
      .map((entry) => ({
        ...entry,
        remainingMs: Math.max(0, COOLDOWN_MS - (nowMs - entry.lastReplyAtMs)),
      }))
      .filter((entry) => entry.remainingMs > 0)
      .sort((a, b) => b.remainingMs - a.remainingMs);
  }, [state.cooldowns, nowMs]);

  const quickContacts = useMemo(() => {
    const map = new Map<string, string>();
    for (const name of SUGGESTED_CONTACTS) {
      map.set(name.toLowerCase(), name);
    }
    for (const excluded of state.callSettings.excludedContacts) {
      map.set(excluded.trim().toLowerCase(), excluded.trim());
    }
    for (const entry of state.messages) {
      map.set(entry.contactKey, entry.contactName);
    }
    return Array.from(map.values()).slice(0, 7);
  }, [state.messages, state.callSettings.excludedContacts]);

  const isCallEvent = eventType === 'voice_call' || eventType === 'video_call';
  const canSubmit = isCallEvent
    ? contactName.trim().length > 0
    : contactName.trim().length > 0 && incomingText.trim().length > 0;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    onSimulateEvent(eventType, contactName.trim(), incomingText.trim());
    if (!isCallEvent) {
      setIncomingText('');
    }
  };

  return (
    <section className="card sim-card" aria-label="Chat simulator">
      <div className="card-header">
        <div className="card-title-group">
          <MessageSquare size={17} color="#9ca3af" />
          <div>
            <h3 className="card-title">Chat &amp; Call Simulator</h3>
            <p className="card-subtitle">
              Test incoming messages, voice calls, video calls &amp; shared 30m cooldowns
            </p>
          </div>
        </div>

        {state.messages.length > 0 && (
          <button
            type="button"
            className="ghost-btn"
            onClick={onClearHistory}
          >
            <Trash2 size={12} />
            Clear Feed
          </button>
        )}
      </div>

      <form className="sim-form" onSubmit={handleSubmit}>
        <div
          className="event-type-bar"
          role="group"
          aria-label="Simulation event type"
        >
          <button
            type="button"
            className={`event-type-btn ${eventType === 'message' ? 'active' : ''}`}
            aria-pressed={eventType === 'message'}
            onClick={() => setEventType('message')}
          >
            <MessageSquare size={13} />
            Incoming Message
          </button>
          <button
            type="button"
            className={`event-type-btn ${eventType === 'voice_call' ? 'active' : ''}`}
            aria-pressed={eventType === 'voice_call'}
            onClick={() => setEventType('voice_call')}
          >
            <Phone size={13} />
            Voice Call
          </button>
          <button
            type="button"
            className={`event-type-btn ${eventType === 'video_call' ? 'active' : ''}`}
            aria-pressed={eventType === 'video_call'}
            onClick={() => setEventType('video_call')}
          >
            <Video size={13} />
            Video Call
          </button>
        </div>

        <div className={`sim-input-row ${isCallEvent ? 'call-mode' : ''}`}>
          <input
            aria-label="Contact name"
            type="text"
            className="input"
            placeholder="Contact name"
            value={contactName}
            onChange={(e) => setContactName(e.target.value)}
          />
          {!isCallEvent && (
            <input
              aria-label="Incoming message"
              type="text"
              className="input"
              placeholder="Type an incoming message..."
              value={incomingText}
              onChange={(e) => setIncomingText(e.target.value)}
            />
          )}
          <button type="submit" className="primary-btn" disabled={!canSubmit}>
            {eventType === 'voice_call' ? (
              <Phone size={14} />
            ) : eventType === 'video_call' ? (
              <Video size={14} />
            ) : (
              <Send size={14} />
            )}
            {eventType === 'voice_call'
              ? 'Simulate Voice Call'
              : eventType === 'video_call'
                ? 'Simulate Video Call'
                : 'Simulate'}
          </button>
        </div>

        <div className="chip-row" style={{ marginTop: 2 }}>
          {quickContacts.map((name) => (
            <button
              key={name}
              type="button"
              className={`chip-btn ${
                contactName.trim().toLowerCase() === name.toLowerCase()
                  ? 'active'
                  : ''
              }`}
              onClick={() => setContactName(name)}
            >
              {name}
            </button>
          ))}
        </div>
      </form>

      <div className="cooldown-panel">
        <div className="cooldown-header">
          <span className="cooldown-title">
            <Clock size={13} />
            Shared Per-Contact Cooldowns (30m)
          </span>
          {activeCooldowns.length > 0 && (
            <button
              type="button"
              className="ghost-btn"
              onClick={onClearAllCooldowns}
            >
              Reset All
            </button>
          )}
        </div>

        {activeCooldowns.length === 0 ? (
          <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
            No contacts currently on cooldown.
          </div>
        ) : (
          <div className="cooldown-list">
            {activeCooldowns.map((cd) => (
              <span key={cd.contactKey} className="cooldown-pill">
                <span>{cd.displayName}</span>
                <span className="mono" style={{ color: '#a5b4fc' }}>
                  {formatCountdown(cd.remainingMs)}
                </span>
                <button
                  type="button"
                  title={`Reset cooldown for ${cd.displayName}`}
                  aria-label={`Reset cooldown for ${cd.displayName}`}
                  onClick={() => onClearCooldown(cd.contactKey)}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="chat-feed" ref={feedRef} aria-live="polite">
        {state.messages.length === 0 ? (
          <div className="chat-empty">
            No simulated events yet. Select a mode, pick Message, Voice Call,
            or Video Call above, and observe call handling, auto-replies, and
            shared cooldowns.
          </div>
        ) : (
          state.messages.map((msg) => {
            const isCall =
              msg.eventType === 'voice_call' || msg.eventType === 'video_call';
            const liveCooldownEntry = state.cooldowns[msg.contactKey];
            const liveRemainingMs = liveCooldownEntry
              ? Math.max(0, COOLDOWN_MS - (nowMs - liveCooldownEntry.lastReplyAtMs))
              : 0;

            return (
              <div key={msg.id} className="chat-turn">
                <div className="bubble-row incoming">
                  <div className="bubble-meta">
                    <strong>{msg.contactName}</strong>
                    <span>·</span>
                    <span className="mono">{formatTimeShort(msg.timestampMs)}</span>
                  </div>

                  {isCall ? (
                    <div className="call-event-card">
                      <div className="call-event-header">
                        <span className="call-event-kind">
                          {msg.eventType === 'video_call' ? (
                            <Video size={14} color="#a5b4fc" />
                          ) : (
                            <Phone size={14} color="#a5b4fc" />
                          )}
                          {msg.eventType === 'video_call'
                            ? 'Incoming Video Call'
                            : 'Incoming Voice Call'}
                        </span>

                        {msg.callDisposition && (
                          <span
                            className={`call-disposition-badge ${msg.callDisposition}`}
                          >
                            {msg.callDisposition === 'allowed' ? (
                              <>
                                <PhoneCall size={11} />
                                Allowed
                              </>
                            ) : (
                              <>
                                <PhoneOff size={11} />
                                Rejected
                              </>
                            )}
                          </span>
                        )}
                      </div>

                      <div className="call-disposition-reason">
                        {formatReasonLabel(
                          msg.callDispositionReason,
                          msg.effectiveModeAtTime,
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="bubble incoming">{msg.incomingText}</div>
                  )}
                </div>

                {msg.outcome === 'replied' && msg.replyText ? (
                  <div className="bubble-row outgoing">
                    <div className="bubble-meta">
                      <span>ST Assistant ({msg.effectiveModeAtTime})</span>
                      <span>·</span>
                      <span>
                        {isCall ? 'Call auto-reply sent' : 'Auto-reply sent'}
                      </span>
                      {liveRemainingMs > 0 && (
                        <>
                          <span>·</span>
                          <span className="mono">
                            Cooldown {formatCountdown(liveRemainingMs)}
                          </span>
                        </>
                      )}
                    </div>
                    <div
                      className={`bubble ${
                        msg.effectiveModeAtTime === 'sleeping'
                          ? 'outgoing-sleeping'
                          : 'outgoing-working'
                      }`}
                    >
                      {msg.replyText}
                    </div>
                  </div>
                ) : (
                  <div className="suppressed-tag">
                    {msg.outcome === 'suppressed_available' ? (
                      'No auto-reply sent — ST is Available'
                    ) : msg.outcome === 'suppressed_disabled' ? (
                      <>
                        No auto-reply sent — Call auto-replies disabled
                        {msg.cooldownRemainingMs !== undefined &&
                        msg.cooldownRemainingMs > 0
                          ? ` (Cooldown ${formatCountdown(msg.cooldownRemainingMs)} left)`
                          : ''}
                      </>
                    ) : (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                        }}
                      >
                        <ShieldAlert size={12} />
                        No auto-reply — Cooldown active for {msg.contactName} (
                        <span className="mono">
                          {formatCountdown(msg.cooldownRemainingMs ?? 0)}
                        </span>{' '}
                        remaining)
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
