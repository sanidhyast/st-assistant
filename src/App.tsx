import { useEffect, useMemo, useRef, useState } from 'react';
import { HardDrive, Lock } from 'lucide-react';
import { io, Socket } from 'socket.io-client';
import { AuthGate } from './components/AuthGate';
import { CallSettingsPanel } from './components/CallSettingsPanel';
import { ChatSimulator } from './components/ChatSimulator';
import { SchedulePanel } from './components/SchedulePanel';
import { StatusHero } from './components/StatusHero';
import { TemplatesPanel } from './components/TemplatesPanel';
import { WhatsAppPanel } from './components/WhatsAppPanel';
import {
  formatTimeShort,
  getEffectiveStatus,
  reconcileState,
  selectAvailabilityMode,
  simulateIncomingEvent,
  updateSchedule,
} from './engine';
import { loadDashboardState, saveDashboardState, STORAGE_KEY } from './storage';
import {
  AvailabilityMode,
  AwayMode,
  BackendSyncPayload,
  CallSettings,
  ContactCooldown,
  DashboardState,
  IncomingEventType,
  WhatsAppActivityLog,
  WhatsAppConnectionInfo,
} from './types';

const INITIAL_CONNECTION: WhatsAppConnectionInfo = {
  status: 'disconnected',
  qrDataUrl: null,
  accountName: null,
  phoneNumber: null,
  errorMessage: null,
  updatedAtMs: Date.now(),
};

export function App() {
  const [authStatus, setAuthStatus] = useState<
    'checking' | 'authenticated' | 'unauthenticated'
  >('checking');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [state, setState] = useState<DashboardState>(() =>
    loadDashboardState(undefined, Date.now()),
  );

  // Live WhatsApp backend state (kept cleanly separate from Simulator)
  const socketRef = useRef<Socket | null>(null);
  const [backendConnected, setBackendConnected] = useState(false);
  const [waConnection, setWaConnection] =
    useState<WhatsAppConnectionInfo>(INITIAL_CONNECTION);
  const [liveCooldowns, setLiveCooldowns] = useState<ContactCooldown[]>([]);
  const [activityLogs, setActivityLogs] = useState<WhatsAppActivityLog[]>([]);

  // Check existing HttpOnly session on boot
  useEffect(() => {
    let active = true;
    fetch('/api/auth/me', { credentials: 'include' })
      .then((res) => res.json())
      .then((data: { authenticated?: boolean }) => {
        if (!active) return;
        setAuthStatus(
          data.authenticated ? 'authenticated' : 'unauthenticated',
        );
      })
      .catch(() => {
        if (!active) return;
        setAuthStatus('unauthenticated');
      });
    return () => {
      active = false;
    };
  }, []);

  // Persist dashboard + simulator state to LocalStorage
  useEffect(() => {
    saveDashboardState(state);
  }, [state]);

  // Connect to same-origin Socket.IO backend only after authentication succeeds
  useEffect(() => {
    if (authStatus !== 'authenticated') {
      socketRef.current?.disconnect();
      socketRef.current = null;
      setBackendConnected(false);
      return;
    }

    const socket = io({
      withCredentials: true,
      transports: ['websocket', 'polling'],
      reconnectionAttempts: Infinity,
      reconnectionDelay: 2000,
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      setBackendConnected(true);
    });

    socket.on('disconnect', () => {
      setBackendConnected(false);
    });

    socket.on('connect_error', (err) => {
      setBackendConnected(false);
      if (err.message === 'UNAUTHORIZED') {
        setAuthStatus('unauthenticated');
      }
    });

    socket.on('state:sync', (payload: BackendSyncPayload) => {
      if (!payload) return;
      setState((prev) => ({
        ...prev,
        ...payload.settings,
        // Keep Simulator history & simulator cooldowns strictly local & separate
        cooldowns: prev.cooldowns,
        messages: prev.messages,
      }));
      if (payload.connection) setWaConnection(payload.connection);
      if (Array.isArray(payload.liveCooldowns))
        setLiveCooldowns(payload.liveCooldowns);
      if (Array.isArray(payload.activityLogs))
        setActivityLogs(payload.activityLogs);
    });

    socket.on('whatsapp:connection', (info: WhatsAppConnectionInfo) => {
      setWaConnection(info);
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [authStatus]);

  // 1-second wall-clock ticker for accurate countdowns and auto-switching
  useEffect(() => {
    const interval = window.setInterval(() => {
      const tickNow = Date.now();
      setNowMs(tickNow);
      setState((prev) => reconcileState(prev, tickNow));
    }, 1000);

    return () => window.clearInterval(interval);
  }, []);

  // Reconcile immediately when returning to tab or syncing across tabs
  useEffect(() => {
    const handleVisibilityOrFocus = () => {
      const current = Date.now();
      setNowMs(current);
      setState((prev) => reconcileState(prev, current));
    };

    const handleStorageSync = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        const current = Date.now();
        setNowMs(current);
        setState(loadDashboardState(undefined, current));
      }
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('storage', handleStorageSync);

    return () => {
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('storage', handleStorageSync);
    };
  }, []);

  const effective = useMemo(
    () => getEffectiveStatus(state, nowMs),
    [state, nowMs],
  );

  const handleLockDashboard = async () => {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
      });
    } catch {
      // Ignore network error during logout
    }
    socketRef.current?.disconnect();
    setAuthStatus('unauthenticated');
  };

  if (authStatus === 'checking') {
    return (
      <div className="auth-shell">
        <div className="card auth-card" style={{ textAlign: 'center' }}>
          <p className="auth-subtitle" style={{ margin: 0 }}>
            Checking ST Assistant session...
          </p>
        </div>
      </div>
    );
  }

  if (authStatus === 'unauthenticated') {
    return <AuthGate onAuthenticated={() => setAuthStatus('authenticated')} />;
  }

  const handleSelectMode = (mode: AvailabilityMode) => {
    const current = Date.now();
    setNowMs(current);
    setState((prev) => selectAvailabilityMode(prev, mode, current));
    socketRef.current?.emit('settings:selectMode', { mode });
  };

  const handleUpdateSchedule = (updates: {
    startTimeMs?: number | null;
    durationMinutes?: number;
  }) => {
    const current = Date.now();
    setNowMs(current);
    setState((prev) => updateSchedule(prev, updates, current));
    socketRef.current?.emit('settings:updateSchedule', updates);
  };

  const handleUpdateTemplate = (mode: AwayMode, value: string) => {
    setState((prev) => ({
      ...prev,
      templates: {
        ...prev.templates,
        [mode]: value,
      },
    }));
    socketRef.current?.emit('settings:updateTemplate', {
      kind: 'message',
      mode,
      value,
    });
  };

  const handleUpdateCallTemplate = (mode: AwayMode, value: string) => {
    setState((prev) => ({
      ...prev,
      callTemplates: {
        ...prev.callTemplates,
        [mode]: value,
      },
    }));
    socketRef.current?.emit('settings:updateTemplate', {
      kind: 'call',
      mode,
      value,
    });
  };

  const handleUpdateCallSettings = (updates: Partial<CallSettings>) => {
    setState((prev) => ({
      ...prev,
      callSettings: {
        ...prev.callSettings,
        ...updates,
      },
    }));
    socketRef.current?.emit('settings:updateCallSettings', updates);
  };

  const handleToggleAutomation = (enabled: boolean) => {
    setState((prev) => ({
      ...prev,
      whatsappAutomationEnabled: enabled,
    }));
    socketRef.current?.emit('settings:setAutomationEnabled', enabled);
  };

  const handleSimulateEvent = (
    eventType: IncomingEventType,
    contactName: string,
    messageText: string,
  ) => {
    const current = Date.now();
    setNowMs(current);
    setState(
      (prev) =>
        simulateIncomingEvent(prev, eventType, contactName, messageText, current)
          .nextState,
    );
  };

  const handleClearHistory = () => {
    setState((prev) => ({ ...prev, messages: [] }));
  };

  const handleClearCooldown = (contactKey: string) => {
    setState((prev) => {
      const next = { ...prev.cooldowns };
      delete next[contactKey];
      return { ...prev, cooldowns: next };
    });
  };

  const handleClearAllCooldowns = () => {
    setState((prev) => ({ ...prev, cooldowns: {} }));
  };

  const handleDismissNotice = () => {
    setState((prev) => ({ ...prev, autoSwitchedNoticeAtMs: null }));
    socketRef.current?.emit('settings:dismissNotice');
  };

  const handleStartNow = () => {
    const current = Date.now();
    setNowMs(current);
    setState((prev) => updateSchedule(prev, { startTimeMs: current }, current));
    socketRef.current?.emit('settings:updateSchedule', {
      startTimeMs: current,
    });
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">ST</div>
          <div className="brand-text">
            <h1>ST Assistant</h1>
            <p>Personal availability &amp; WhatsApp auto-reply console</p>
          </div>
        </div>

        <div className="topbar-meta">
          <span className="meta-pill mono">
            {formatTimeShort(nowMs)} · IST
          </span>
          <span className="meta-pill">
            <HardDrive size={13} />
            {backendConnected ? 'SQLite + LocalStorage' : 'LocalStorage Synced'}
          </span>
          <button
            type="button"
            className="ghost-btn"
            onClick={() => void handleLockDashboard()}
            title="Lock dashboard"
          >
            <Lock size={12} />
            Lock
          </button>
        </div>
      </header>

      <main className="dashboard-grid">
        <div className="column-stack">
          <StatusHero
            state={state}
            effective={effective}
            nowMs={nowMs}
            onSelectMode={handleSelectMode}
            onDismissNotice={handleDismissNotice}
            onStartNow={handleStartNow}
          />
          <SchedulePanel
            state={state}
            effective={effective}
            nowMs={nowMs}
            onUpdateSchedule={handleUpdateSchedule}
          />
          <CallSettingsPanel
            callSettings={state.callSettings}
            messages={state.messages}
            onUpdateCallSettings={handleUpdateCallSettings}
          />
          <TemplatesPanel
            state={state}
            nowMs={nowMs}
            onUpdateTemplate={handleUpdateTemplate}
            onUpdateCallTemplate={handleUpdateCallTemplate}
          />
        </div>

        <div className="column-stack">
          <WhatsAppPanel
            backendConnected={backendConnected}
            automationEnabled={state.whatsappAutomationEnabled}
            connection={waConnection}
            liveCooldowns={liveCooldowns}
            activityLogs={activityLogs}
            nowMs={nowMs}
            onToggleAutomation={handleToggleAutomation}
            onConnect={() => socketRef.current?.emit('whatsapp:connect')}
            onDisconnect={() => socketRef.current?.emit('whatsapp:disconnect')}
            onLogout={() => socketRef.current?.emit('whatsapp:logout')}
            onClearCooldown={(key) =>
              socketRef.current?.emit('cooldowns:clearOne', key)
            }
            onClearAllCooldowns={() =>
              socketRef.current?.emit('cooldowns:clearAll')
            }
            onClearLogs={() => socketRef.current?.emit('logs:clear')}
          />

          <ChatSimulator
            state={state}
            nowMs={nowMs}
            onSimulateEvent={handleSimulateEvent}
            onClearHistory={handleClearHistory}
            onClearCooldown={handleClearCooldown}
            onClearAllCooldowns={handleClearAllCooldowns}
          />
        </div>
      </main>
    </div>
  );
}

export default App;
