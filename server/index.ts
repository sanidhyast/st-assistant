import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import {
  reconcileSettings,
  selectAvailabilityMode,
  updateSchedule,
} from '../src/engine';
import {
  AvailabilityMode,
  AwayMode,
  BackendSyncPayload,
  CallSettings,
  SharedAssistantSettings,
} from '../src/types';
import {
  AuthManager,
  loadOrCreateSessionSecret,
  resolveDashboardPassword,
} from './auth';
import { AssistantDatabase } from './db';
import { WhatsAppBridge } from './whatsapp';

// Load local .env if present (Node 22+ built-in)
if (typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile();
  } catch {
    // .env is optional when env vars are provided by Bot-Hosting.net
  }
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Resolve project root both in dev (`tsx server/index.ts`) and bundled prod (`dist-server/index.mjs`)
const projectRoot = fs.existsSync(path.resolve(__dirname, '..', 'package.json'))
  ? path.resolve(__dirname, '..')
  : process.cwd();

const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.SERVER_PORT || process.env.PORT || 3001);
const DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];

const dataDir = path.join(projectRoot, 'server', 'data');
const dbPath = path.join(dataDir, 'st-assistant.db');
const authDataPath = path.join(projectRoot, '.baileys_auth');
const distPath = path.join(projectRoot, 'dist');

const db = new AssistantDatabase(dbPath);
const sessionSecret = loadOrCreateSessionSecret(dataDir);
const { password: dashboardPassword, isGenerated } =
  resolveDashboardPassword();
const auth = new AuthManager(dashboardPassword, sessionSecret);

if (isGenerated) {
  console.warn(
    `[ST Assistant] WARNING: DASHBOARD_PASSWORD env var is not set. Temporary dashboard password: ${dashboardPassword}`,
  );
}

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow same-origin requests (no Origin header) and local Vite dev servers
      if (!origin || DEV_ORIGINS.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST'],
  }),
);
app.use(express.json({ limit: '64kb' }));

const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: DEV_ORIGINS,
    credentials: true,
    methods: ['GET', 'POST'],
  },
});

// Reject unauthenticated Socket.IO connections (protects QR codes, logs, and controls)
io.use((socket, next) => {
  if (!auth.isRequestAuthenticated(socket.request.headers.cookie)) {
    next(new Error('UNAUTHORIZED'));
    return;
  }
  next();
});

function buildSyncPayload(nowMs: number = Date.now()): BackendSyncPayload {
  const settings = db.getSettings(nowMs);
  const liveCooldowns = db.getActiveCooldowns(nowMs);
  const activityLogs = db.getActivityLogs(60);
  return {
    settings,
    connection: bridge.getConnectionInfo(),
    liveCooldowns,
    activityLogs,
  };
}

function broadcastSync(): void {
  io.emit('state:sync', buildSyncPayload(Date.now()));
}

const bridge = new WhatsAppBridge(
  db,
  authDataPath,
  () => broadcastSync(),
  (connectionInfo) => {
    io.emit('whatsapp:connection', connectionInfo);
  },
);

// Public auth & health routes (never expose session files, logs, or QR codes)
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    timezone: 'Asia/Kolkata',
    whatsappStatus: bridge.getConnectionInfo().status,
  });
});

app.get('/api/auth/me', (req, res) => {
  res.json({
    authenticated: auth.isRequestAuthenticated(req.headers.cookie),
  });
});

app.post('/api/auth/login', (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const rate = auth.checkRateLimit(ip);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSeconds));
    res.status(429).json({
      error: `Too many failed attempts. Try again in ${rate.retryAfterSeconds}s.`,
    });
    return;
  }

  const submitted =
    typeof req.body?.password === 'string' ? req.body.password : '';
  if (!auth.verifyPassword(submitted)) {
    auth.recordFailedAttempt(ip);
    res.status(401).json({ error: 'Invalid dashboard password.' });
    return;
  }

  auth.clearFailedAttempts(ip);
  const token = auth.createSessionToken();
  auth.setSessionCookie(req, res, token);
  res.json({ authenticated: true });
});

app.post('/api/auth/logout', (req, res) => {
  auth.clearSessionCookie(req, res);
  res.json({ authenticated: false });
});

io.on('connection', (socket) => {
  socket.emit('state:sync', buildSyncPayload(Date.now()));

  socket.on(
    'settings:selectMode',
    (payload: { mode?: AvailabilityMode }, ack?: (ok: boolean) => void) => {
      if (
        payload?.mode !== 'available' &&
        payload?.mode !== 'sleeping' &&
        payload?.mode !== 'working'
      ) {
        ack?.(false);
        return;
      }
      const nowMs = Date.now();
      const current = db.getSettings(nowMs);
      const next = selectAvailabilityMode(current, payload.mode, nowMs);
      db.saveSettings(next, nowMs);
      broadcastSync();
      ack?.(true);
    },
  );

  socket.on(
    'settings:updateSchedule',
    (
      payload: { startTimeMs?: number | null; durationMinutes?: number },
      ack?: (ok: boolean) => void,
    ) => {
      const nowMs = Date.now();
      const current = db.getSettings(nowMs);
      const next = updateSchedule(current, payload ?? {}, nowMs);
      db.saveSettings(next, nowMs);
      broadcastSync();
      ack?.(true);
    },
  );

  socket.on(
    'settings:updateTemplate',
    (payload: { kind: 'message' | 'call'; mode: AwayMode; value: string }) => {
      if (
        (payload?.mode !== 'sleeping' && payload?.mode !== 'working') ||
        typeof payload?.value !== 'string'
      ) {
        return;
      }
      const nowMs = Date.now();
      const current = db.getSettings(nowMs);
      const next: SharedAssistantSettings =
        payload.kind === 'call'
          ? {
              ...current,
              callTemplates: {
                ...current.callTemplates,
                [payload.mode]: payload.value,
              },
            }
          : {
              ...current,
              templates: {
                ...current.templates,
                [payload.mode]: payload.value,
              },
            };
      db.saveSettings(next, nowMs);
      broadcastSync();
    },
  );

  socket.on('settings:updateCallSettings', (updates: Partial<CallSettings>) => {
    if (!updates || typeof updates !== 'object') return;
    const nowMs = Date.now();
    const current = db.getSettings(nowMs);
    const next: SharedAssistantSettings = {
      ...current,
      callSettings: {
        ...current.callSettings,
        ...updates,
      },
    };
    db.saveSettings(next, nowMs);
    broadcastSync();
  });

  socket.on('settings:setAutomationEnabled', (enabled: boolean) => {
    const nowMs = Date.now();
    const current = db.getSettings(nowMs);
    const next: SharedAssistantSettings = {
      ...current,
      whatsappAutomationEnabled: Boolean(enabled),
    };
    db.saveSettings(next, nowMs);
    broadcastSync();
  });

  socket.on('settings:dismissNotice', () => {
    const nowMs = Date.now();
    const current = db.getSettings(nowMs);
    db.saveSettings({ ...current, autoSwitchedNoticeAtMs: null }, nowMs);
    broadcastSync();
  });

  socket.on('whatsapp:connect', () => {
    void bridge.connect();
  });

  socket.on('whatsapp:disconnect', () => {
    void bridge.disconnect();
  });

  socket.on('whatsapp:logout', () => {
    void bridge.logout();
  });

  socket.on('cooldowns:clearOne', (contactKey: string) => {
    if (typeof contactKey !== 'string') return;
    db.clearCooldown(contactKey);
    broadcastSync();
  });

  socket.on('cooldowns:clearAll', () => {
    db.clearAllCooldowns();
    broadcastSync();
  });

  socket.on('logs:clear', () => {
    db.clearActivityLogs();
    broadcastSync();
  });
});

// Serve React production build from the same single Node.js process
if (fs.existsSync(distPath)) {
  app.use(
    express.static(distPath, {
      maxAge: '1h',
      etag: true,
    }),
  );

  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) {
      next();
      return;
    }
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

// Server-side 1-second timer keeps schedules & auto-switching accurate even with browser closed
let lastActiveCooldownCount = db.getActiveCooldowns(Date.now()).length;
const ticker = setInterval(() => {
  const nowMs = Date.now();
  const current = db.getSettings(nowMs);
  const reconciled = reconcileSettings(current, nowMs);
  const pruned = db.pruneExpiredCooldowns(nowMs);
  const activeCount = db.getActiveCooldowns(nowMs).length;

  if (reconciled !== current) {
    db.saveSettings(reconciled, nowMs);
    broadcastSync();
  } else if (pruned > 0 || activeCount !== lastActiveCooldownCount) {
    lastActiveCooldownCount = activeCount;
    broadcastSync();
  }
}, 1000);

// Prune processed deduplication cache older than 6 hours every 30 minutes
const cleanupTicker = setInterval(() => {
  db.pruneOldProcessedEvents(Date.now() - 6 * 60 * 60 * 1000);
}, 30 * 60 * 1000);

httpServer.listen(PORT, HOST, () => {
  console.log(
    `[ST Assistant] Server listening on http://${HOST}:${PORT} (Asia/Kolkata)`,
  );
  if (bridge.hasSavedSession()) {
    console.log(
      '[ST Assistant] Found saved Baileys auth session — reconnecting...',
    );
    void bridge.connect();
  }
});

async function shutdown(): Promise<void> {
  clearInterval(ticker);
  clearInterval(cleanupTicker);
  await bridge.disconnect();
  db.close();
  httpServer.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});
