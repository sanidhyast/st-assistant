import { useMemo } from 'react';
import {
  Activity,
  Clock,
  LogOut,
  MessageSquare,
  Phone,
  PhoneCall,
  PhoneOff,
  Power,
  QrCode,
  Radio,
  ShieldAlert,
  Smartphone,
  Trash2,
  Unplug,
  Video,
  X,
} from 'lucide-react';
import { COOLDOWN_MS, formatCountdown, formatTimeShort } from '../engine';
import {
  ContactCooldown,
  WhatsAppActivityLog,
  WhatsAppConnectionInfo,
  WhatsAppConnectionStatus,
} from '../types';

interface WhatsAppPanelProps {
  backendConnected: boolean;
  automationEnabled: boolean;
  connection: WhatsAppConnectionInfo;
  liveCooldowns: ContactCooldown[];
  activityLogs: WhatsAppActivityLog[];
  nowMs: number;
  onToggleAutomation: (enabled: boolean) => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onLogout: () => void;
  onClearCooldown: (contactKey: string) => void;
  onClearAllCooldowns: () => void;
  onClearLogs: () => void;
}

function getStatusLabel(status: WhatsAppConnectionStatus): string {
  switch (status) {
    case 'connected':
      return 'Connected';
    case 'authenticated':
      return 'Authenticated';
    case 'qr':
      return 'Scan QR Code';
    case 'initializing':
      return 'Connecting...';
    case 'error':
      return 'Error';
    default:
      return 'Disconnected';
  }
}

function getOutcomeBadge(log: WhatsAppActivityLog): {
  label: string;
  tone: 'replied' | 'muted' | 'warn' | 'error';
} {
  switch (log.outcome) {
    case 'replied':
      return { label: 'Auto-reply sent', tone: 'replied' };
    case 'suppressed_cooldown':
      return { label: 'Cooldown active', tone: 'warn' };
    case 'suppressed_available':
      return { label: 'Available mode', tone: 'muted' };
    case 'suppressed_disabled':
      return { label: 'Automation off', tone: 'muted' };
    case 'suppressed_call_replies_off':
      return { label: 'Call reply off', tone: 'muted' };
    case 'error':
      return { label: 'Send error', tone: 'error' };
    default:
      return { label: 'Ignored', tone: 'muted' };
  }
}

export function WhatsAppPanel({
  backendConnected,
  automationEnabled,
  connection,
  liveCooldowns,
  activityLogs,
  nowMs,
  onToggleAutomation,
  onConnect,
  onDisconnect,
  onLogout,
  onClearCooldown,
  onClearAllCooldowns,
  onClearLogs,
}: WhatsAppPanelProps) {
  const activeCooldowns = useMemo(() => {
    return liveCooldowns
      .map((entry) => ({
        ...entry,
        remainingMs: Math.max(0, COOLDOWN_MS - (nowMs - entry.lastReplyAtMs)),
      }))
      .filter((entry) => entry.remainingMs > 0)
      .sort((a, b) => b.remainingMs - a.remainingMs);
  }, [liveCooldowns, nowMs]);

  const canConnect =
    backendConnected &&
    (connection.status === 'disconnected' || connection.status === 'error');
  const canDisconnect =
    backendConnected &&
    (connection.status === 'initializing' ||
      connection.status === 'qr' ||
      connection.status === 'authenticated' ||
      connection.status === 'connected');
  const canLogout =
    backendConnected &&
    (connection.status === 'connected' ||
      connection.status === 'authenticated' ||
      connection.status === 'qr');

  return (
    <section className="card wa-card" aria-label="WhatsApp live integration">
      <div className="card-header">
        <div className="card-title-group">
          <Smartphone size={17} color="#9ca3af" />
          <div>
            <h3 className="card-title">WhatsApp Live Integration</h3>
            <p className="card-subtitle">
              Baileys WhatsApp bridge · separate from Simulator
            </p>
          </div>
        </div>

        <div className="wa-header-badges">
          <span
            className={`wa-pill ${backendConnected ? 'online' : 'offline'}`}
          >
            <Radio size={11} />
            {backendConnected ? 'Server Online' : 'Server Offline'}
          </span>
          <span className={`wa-pill status-${connection.status}`}>
            {getStatusLabel(connection.status)}
          </span>
        </div>
      </div>

      {/* Master On/Off Switch */}
      <div
        className={`master-switch-box ${
          automationEnabled ? 'enabled' : 'disabled'
        }`}
      >
        <div className="toggle-copy">
          <label className="toggle-label" htmlFor="master-automation-switch">
            Master Live Automation Switch
          </label>
          <span className="toggle-desc">
            {automationEnabled
              ? 'Enabled — live WhatsApp messages & calls follow your mode, exclusions, and 30m cooldown.'
              : 'Disabled by default — incoming WhatsApp events are logged without sending replies or rejecting calls.'}
          </span>
        </div>
        <button
          id="master-automation-switch"
          type="button"
          role="switch"
          aria-checked={automationEnabled}
          className={`switch-btn ${automationEnabled ? 'checked' : ''}`}
          onClick={() => onToggleAutomation(!automationEnabled)}
        >
          <span className="switch-thumb" />
        </button>
      </div>

      {/* Connection Controls */}
      <div className="wa-controls-row">
        <div className="wa-btn-group">
          <button
            type="button"
            className="primary-btn"
            disabled={!canConnect}
            onClick={onConnect}
          >
            <Power size={14} />
            Connect
          </button>
          <button
            type="button"
            className="ghost-btn"
            disabled={!canDisconnect}
            onClick={onDisconnect}
          >
            <Unplug size={13} />
            Disconnect
          </button>
          <button
            type="button"
            className="ghost-btn danger-ghost"
            disabled={!canLogout}
            onClick={onLogout}
          >
            <LogOut size={13} />
            Logout
          </button>
        </div>

        {connection.status === 'connected' && (
          <div className="wa-account-chip">
            <span className="pulse-dot" style={{ color: '#34d399' }} />
            <span>{connection.accountName || 'WhatsApp Linked'}</span>
            {connection.phoneNumber && (
              <span className="mono" style={{ color: 'var(--text-muted)' }}>
                {connection.phoneNumber}
              </span>
            )}
          </div>
        )}
      </div>

      {!backendConnected && (
        <div className="warning-banner">
          <span>
            Backend Socket.IO stream is offline. Make sure the Node.js server is
            running.
          </span>
        </div>
      )}

      {connection.status === 'error' && connection.errorMessage && (
        <div className="wa-error-banner" role="alert">
          <ShieldAlert size={14} />
          <span>{connection.errorMessage}</span>
        </div>
      )}

      {/* QR Code Display */}
      {connection.status === 'qr' && connection.qrDataUrl && (
        <div className="wa-qr-box">
          <div className="wa-qr-frame">
            <img
              src={connection.qrDataUrl}
              alt="WhatsApp Web QR code for linking personal device"
            />
          </div>
          <div className="wa-qr-instructions">
            <div className="wa-qr-title">
              <QrCode size={15} />
              Scan to link your WhatsApp account
            </div>
            <p>
              Open WhatsApp on your phone → <strong>Linked Devices</strong> →{' '}
              <strong>Link a Device</strong>. Session persists locally via{' '}
              <code>LocalAuth</code>.
            </p>
          </div>
        </div>
      )}

      {/* Live SQLite Cooldowns */}
      <div className="cooldown-panel">
        <div className="cooldown-header">
          <span className="cooldown-title">
            <Clock size={13} />
            Live WhatsApp Cooldowns (SQLite · 30m)
          </span>
          {activeCooldowns.length > 0 && (
            <button
              type="button"
              className="ghost-btn"
              disabled={!backendConnected}
              onClick={onClearAllCooldowns}
            >
              Reset All
            </button>
          )}
        </div>

        {activeCooldowns.length === 0 ? (
          <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
            No live WhatsApp contacts on cooldown.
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

      {/* Live Activity Logs (metadata only — no private message text stored) */}
      <div className="wa-logs-header">
        <span className="cooldown-title">
          <Activity size={13} />
          Live WhatsApp Activity Logs
        </span>
        {activityLogs.length > 0 && (
          <button
            type="button"
            className="ghost-btn"
            disabled={!backendConnected}
            onClick={onClearLogs}
          >
            <Trash2 size={12} />
            Clear Logs
          </button>
        )}
      </div>

      <div className="wa-logs-feed" aria-live="polite">
        {activityLogs.length === 0 ? (
          <div className="chat-empty">
            No live WhatsApp activity recorded yet. Private message content is
            never stored in logs.
          </div>
        ) : (
          activityLogs.map((log) => {
            const badge = getOutcomeBadge(log);
            return (
              <div key={log.id} className="wa-log-row">
                <div className="wa-log-top">
                  <span className="wa-log-contact">
                    {log.eventType === 'voice_call' ? (
                      <Phone size={13} color="#a5b4fc" />
                    ) : log.eventType === 'video_call' ? (
                      <Video size={13} color="#a5b4fc" />
                    ) : (
                      <MessageSquare size={13} color="#9ca3af" />
                    )}
                    <strong>{log.contactLabel}</strong>
                    <span className="wa-log-time mono">
                      {formatTimeShort(log.timestampMs)}
                    </span>
                  </span>

                  <div className="wa-log-badges">
                    {log.callDisposition && (
                      <span
                        className={`call-disposition-badge ${log.callDisposition}`}
                      >
                        {log.callDisposition === 'allowed' ? (
                          <>
                            <PhoneCall size={10} />
                            Allowed
                          </>
                        ) : (
                          <>
                            <PhoneOff size={10} />
                            Rejected
                          </>
                        )}
                      </span>
                    )}
                    <span className={`wa-outcome-badge tone-${badge.tone}`}>
                      {badge.label}
                    </span>
                  </div>
                </div>

                <div className="wa-log-details">
                  <span>Mode: {log.effectiveMode}</span>
                  {log.details && (
                    <>
                      <span>·</span>
                      <span>{log.details}</span>
                    </>
                  )}
                  {log.cooldownRemainingMs !== undefined &&
                    log.cooldownRemainingMs > 0 && (
                      <>
                        <span>·</span>
                        <span className="mono">
                          {formatCountdown(log.cooldownRemainingMs)} left
                        </span>
                      </>
                    )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
