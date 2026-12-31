import fs from 'node:fs';
import path from 'node:path';
import type { Boom } from '@hapi/boom';
import {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeWASocket,
  useMultiFileAuthState,
  type WACallEvent,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import {
  computeEndTimeMs,
  evaluateCallDisposition,
  getEffectiveStatus,
  reconcileSettings,
  renderReplyTemplate,
} from '../src/engine';
import {
  AwayMode,
  IncomingEventType,
  SharedAssistantSettings,
  WhatsAppActivityLog,
  WhatsAppConnectionInfo,
} from '../src/types';
import { AssistantDatabase } from './db';

const silentLogger = pino({ level: 'silent' });

export class WhatsAppBridge {
  private sock: WASocket | null = null;
  private lifecycleLock: Promise<void> = Promise.resolve();
  private contactLocks = new Map<string, Promise<void>>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private manualDisconnect = false;
  private connection: WhatsAppConnectionInfo = {
    status: 'disconnected',
    qrDataUrl: null,
    accountName: null,
    phoneNumber: null,
    errorMessage: null,
    updatedAtMs: Date.now(),
  };

  constructor(
    private readonly db: AssistantDatabase,
    private readonly authDataPath: string,
    private readonly onStateChanged: () => void,
    private readonly onConnectionChanged: (info: WhatsAppConnectionInfo) => void,
  ) {}

  getConnectionInfo(): WhatsAppConnectionInfo {
    return { ...this.connection };
  }

  hasSavedSession(): boolean {
    const credsFile = path.join(this.authDataPath, 'creds.json');
    return fs.existsSync(credsFile);
  }

  private setConnection(partial: Partial<WhatsAppConnectionInfo>): void {
    this.connection = {
      ...this.connection,
      ...partial,
      updatedAtMs: Date.now(),
    };
    this.onConnectionChanged(this.getConnectionInfo());
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private runLifecycle<T>(task: () => Promise<T>): Promise<T> {
    const next = this.lifecycleLock.then(task, task);
    this.lifecycleLock = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private withContactLock<T>(
    contactKey: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const prev = this.contactLocks.get(contactKey) ?? Promise.resolve();
    const next = prev.then(task, task);
    const cleanup = next.then(
      () => {
        if (this.contactLocks.get(contactKey) === cleanup) {
          this.contactLocks.delete(contactKey);
        }
      },
      () => {
        if (this.contactLocks.get(contactKey) === cleanup) {
          this.contactLocks.delete(contactKey);
        }
      },
    );
    this.contactLocks.set(contactKey, cleanup);
    return next;
  }

  async connect(): Promise<void> {
    return this.runLifecycle(async () => {
      this.manualDisconnect = false;
      this.clearReconnectTimer();

      if (
        this.sock &&
        (this.connection.status === 'initializing' ||
          this.connection.status === 'qr' ||
          this.connection.status === 'authenticated' ||
          this.connection.status === 'connected')
      ) {
        return;
      }

      await this.disposeSocket();

      this.setConnection({
        status: 'initializing',
        qrDataUrl: null,
        errorMessage: null,
      });

      try {
        if (!fs.existsSync(this.authDataPath)) {
          fs.mkdirSync(this.authDataPath, { recursive: true, mode: 0o700 });
        }

        const { state, saveCreds } = await useMultiFileAuthState(
          this.authDataPath,
        );

        let version: [number, number, number] | undefined;
        try {
          const latest = await fetchLatestBaileysVersion();
          version = latest.version;
        } catch {
          // Fall back to Baileys bundled WA Web version if offline/blocked
        }

        const sock = makeWASocket({
          ...(version ? { version } : {}),
          auth: state,
          logger: silentLogger,
          browser: Browsers.ubuntu('ST Assistant'),
          syncFullHistory: false,
          markOnlineOnConnect: false,
          generateHighQualityLinkPreview: false,
          shouldIgnoreJid: (jid: string) =>
            jid === 'status@broadcast' ||
            jid.endsWith('@g.us') ||
            jid.endsWith('@broadcast') ||
            jid.endsWith('@newsletter'),
        });

        this.sock = sock;
        this.attachSocketListeners(sock, saveCreds);
      } catch (err) {
        this.sock = null;
        this.setConnection({
          status: 'error',
          qrDataUrl: null,
          errorMessage:
            err instanceof Error
              ? err.message
              : 'Failed to initialize Baileys WhatsApp socket',
        });
      }
    });
  }

  async disconnect(): Promise<void> {
    return this.runLifecycle(async () => {
      this.manualDisconnect = true;
      this.clearReconnectTimer();
      await this.disposeSocket();

      this.setConnection({
        status: 'disconnected',
        qrDataUrl: null,
        accountName: null,
        phoneNumber: null,
        errorMessage: null,
      });
    });
  }

  async logout(): Promise<void> {
    return this.runLifecycle(async () => {
      this.manualDisconnect = true;
      this.clearReconnectTimer();

      if (this.sock) {
        try {
          await this.sock.logout();
        } catch {
          // Continue cleanup even if socket already closed
        }
      }
      await this.disposeSocket();
      this.wipeAuthDirectory();

      this.setConnection({
        status: 'disconnected',
        qrDataUrl: null,
        accountName: null,
        phoneNumber: null,
        errorMessage: null,
      });
    });
  }

  private async disposeSocket(): Promise<void> {
    if (!this.sock) return;
    const current = this.sock;
    this.sock = null;
    try {
      current.end(undefined);
    } catch {
      // Ignore cleanup errors
    }
  }

  private wipeAuthDirectory(): void {
    if (!fs.existsSync(this.authDataPath)) return;
    try {
      fs.rmSync(this.authDataPath, { recursive: true, force: true });
    } catch {
      // Ignore partial fs errors
    }
  }

  private attachSocketListeners(
    sock: WASocket,
    saveCreds: () => Promise<void>,
  ): void {
    sock.ev.on('creds.update', () => {
      void saveCreds();
    });

    sock.ev.on('connection.update', async (update) => {
      if (this.sock !== sock) return;

      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        try {
          const qrDataUrl = await QRCode.toDataURL(qr, {
            margin: 2,
            scale: 5,
            color: { dark: '#090a0d', light: '#f4f5f7' },
          });
          this.setConnection({
            status: 'qr',
            qrDataUrl,
            errorMessage: null,
          });
        } catch {
          this.setConnection({
            status: 'error',
            qrDataUrl: null,
            errorMessage: 'Failed to generate QR code',
          });
        }
      }

      if (connection === 'connecting' && !qr) {
        this.setConnection({
          status: 'initializing',
          errorMessage: null,
        });
      }

      if (connection === 'open') {
        const userId = sock.user?.id || '';
        const digits = userId.split(':')[0].split('@')[0];
        this.setConnection({
          status: 'connected',
          qrDataUrl: null,
          accountName: sock.user?.name || 'Personal Account',
          phoneNumber: digits ? `+${digits}` : null,
          errorMessage: null,
        });
      }

      if (connection === 'close') {
        this.sock = null;
        const statusCode = (lastDisconnect?.error as Boom | undefined)?.output
          ?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;

        if (this.manualDisconnect) {
          this.setConnection({
            status: 'disconnected',
            qrDataUrl: null,
            accountName: null,
            phoneNumber: null,
            errorMessage: null,
          });
          return;
        }

        if (isLoggedOut) {
          this.wipeAuthDirectory();
          this.setConnection({
            status: 'disconnected',
            qrDataUrl: null,
            accountName: null,
            phoneNumber: null,
            errorMessage: 'Logged out from WhatsApp. Click Connect to scan QR.',
          });
          return;
        }

        // Reconnect automatically (required for 515 restartRequired after QR scan & transient drops)
        this.setConnection({
          status: 'initializing',
          qrDataUrl: null,
          errorMessage: null,
        });
        this.clearReconnectTimer();
        this.reconnectTimer = setTimeout(() => {
          void this.connect();
        }, 1500);
      }
    });

    sock.ev.on('messages.upsert', ({ messages, type }) => {
      if (this.sock !== sock || type !== 'notify') return;
      for (const msg of messages) {
        void this.handleIncomingMessage(sock, msg);
      }
    });

    sock.ev.on('call', (calls: WACallEvent[]) => {
      if (this.sock !== sock) return;
      for (const call of calls) {
        void this.handleIncomingCall(sock, call);
      }
    });
  }

  private isPersonalJid(jid: string | null | undefined): jid is string {
    if (!jid) return false;
    if (
      jid === 'status@broadcast' ||
      jid.endsWith('@g.us') ||
      jid.endsWith('@broadcast') ||
      jid.endsWith('@newsletter')
    ) {
      return false;
    }
    return jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid');
  }

  private async handleIncomingMessage(
    sock: WASocket,
    msg: WAMessage,
  ): Promise<void> {
    if (this.sock !== sock) return;

    try {
      const remoteJid = msg.key?.remoteJid;
      if (
        !this.isPersonalJid(remoteJid) ||
        msg.key?.fromMe ||
        !msg.message
      ) {
        return;
      }

      const contactKey = remoteJid;
      const eventId = `msg:${
        msg.key.id || `${remoteJid}:${String(msg.messageTimestamp ?? Date.now())}`
      }`;
      const contactLabel =
        msg.pushName?.trim() || remoteJid.split('@')[0] || 'Contact';

      await this.withContactLock(contactKey, async () => {
        const nowMs = Date.now();
        const currentSettings = reconcileSettings(
          this.db.getSettings(nowMs),
          nowMs,
        );
        this.db.saveSettings(currentSettings, nowMs);
        const effective = getEffectiveStatus(currentSettings, nowMs);

        if (!currentSettings.whatsappAutomationEnabled) {
          if (!this.db.markEventIfNew(eventId, nowMs)) return;
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType: 'message',
            contactLabel,
            effectiveMode: effective.effectiveMode,
            outcome: 'suppressed_disabled',
            replySent: false,
            details: 'Master automation switch is off',
          });
          return;
        }

        if (effective.effectiveMode === 'available') {
          if (!this.db.markEventIfNew(eventId, nowMs)) return;
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType: 'message',
            contactLabel,
            effectiveMode: 'available',
            outcome: 'suppressed_available',
            replySent: false,
            details: 'Available mode — no automatic reply sent',
          });
          return;
        }

        const reservation = this.db.tryReserveCooldown(
          eventId,
          contactKey,
          contactLabel,
          'message',
          nowMs,
        );

        if (reservation.status === 'duplicate') return;

        if (reservation.status === 'cooldown') {
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType: 'message',
            contactLabel,
            effectiveMode: effective.effectiveMode,
            outcome: 'suppressed_cooldown',
            replySent: false,
            cooldownRemainingMs: reservation.remainingMs,
            details: 'Skipped — 30m contact cooldown active',
          });
          return;
        }

        const awayMode: AwayMode = effective.effectiveMode;
        const expectedAvailableMs = this.resolveExpectedAvailableMs(
          currentSettings,
          nowMs,
        );
        const replyText = renderReplyTemplate(
          currentSettings.templates[awayMode],
          expectedAvailableMs,
        );

        try {
          await sock.sendMessage(
            remoteJid,
            { text: replyText },
            { quoted: msg },
          );
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType: 'message',
            contactLabel,
            effectiveMode: awayMode,
            outcome: 'replied',
            replySent: true,
            details: `Sent ${awayMode} auto-reply`,
          });
        } catch (err) {
          this.db.rollbackCooldownReservation(
            contactKey,
            reservation.previousRow,
          );
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType: 'message',
            contactLabel,
            effectiveMode: awayMode,
            outcome: 'error',
            replySent: false,
            details:
              err instanceof Error ? err.message : 'Failed to send reply',
          });
        }
      });
    } catch {
      // Prevent listener crash on malformed message events
    }
  }

  private async handleIncomingCall(
    sock: WASocket,
    call: WACallEvent,
  ): Promise<void> {
    if (this.sock !== sock) return;

    try {
      if (
        !call ||
        call.status !== 'offer' ||
        call.isGroup ||
        !this.isPersonalJid(call.from)
      ) {
        return;
      }

      const contactKey = call.from;
      const eventType: IncomingEventType = call.isVideo
        ? 'video_call'
        : 'voice_call';
      const eventId = `call:${call.id}`;
      const contactNumber = call.from.split('@')[0] || call.from;
      const contactLabel = contactNumber;

      await this.withContactLock(contactKey, async () => {
        const nowMs = Date.now();
        const currentSettings = reconcileSettings(
          this.db.getSettings(nowMs),
          nowMs,
        );
        this.db.saveSettings(currentSettings, nowMs);
        const effective = getEffectiveStatus(currentSettings, nowMs);

        if (!currentSettings.whatsappAutomationEnabled) {
          if (!this.db.markEventIfNew(eventId, nowMs)) return;
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType,
            contactLabel,
            effectiveMode: effective.effectiveMode,
            outcome: 'suppressed_disabled',
            replySent: false,
            callDisposition: 'allowed',
            details: 'Master automation switch is off — call left undisturbed',
          });
          return;
        }

        if (effective.effectiveMode === 'available') {
          if (!this.db.markEventIfNew(eventId, nowMs)) return;
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType,
            contactLabel,
            effectiveMode: 'available',
            outcome: 'suppressed_available',
            replySent: false,
            callDisposition: 'allowed',
            callDispositionReason: 'available',
            details: 'Available mode — call allowed without reply',
          });
          return;
        }

        const awayMode: AwayMode = effective.effectiveMode;
        const callEval = evaluateCallDisposition(
          awayMode,
          currentSettings.callSettings,
          contactLabel,
          contactNumber,
        );

        let rejectionNote = '';
        if (callEval.disposition === 'rejected') {
          try {
            await sock.rejectCall(call.id, call.from);
            rejectionNote = `Call auto-rejected (${awayMode})`;
          } catch (err) {
            rejectionNote = `Call reject attempted (${
              err instanceof Error ? err.message : 'unsupported'
            })`;
          }
        } else if (callEval.reason === 'excluded_contact') {
          rejectionNote = 'Excluded contact — call allowed';
        } else {
          rejectionNote = `Auto-reject disabled for ${awayMode}`;
        }

        if (!currentSettings.callSettings.autoReplyCalls) {
          if (!this.db.markEventIfNew(eventId, nowMs)) return;
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType,
            contactLabel,
            effectiveMode: awayMode,
            outcome: 'suppressed_call_replies_off',
            replySent: false,
            callDisposition: callEval.disposition,
            callDispositionReason: callEval.reason,
            details: `${rejectionNote}; call auto-replies disabled`,
          });
          return;
        }

        const reservation = this.db.tryReserveCooldown(
          eventId,
          contactKey,
          contactLabel,
          eventType,
          nowMs,
        );

        if (reservation.status === 'duplicate') return;

        if (reservation.status === 'cooldown') {
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType,
            contactLabel,
            effectiveMode: awayMode,
            outcome: 'suppressed_cooldown',
            replySent: false,
            callDisposition: callEval.disposition,
            callDispositionReason: callEval.reason,
            cooldownRemainingMs: reservation.remainingMs,
            details: `${rejectionNote}; reply skipped (30m cooldown)`,
          });
          return;
        }

        const expectedAvailableMs = this.resolveExpectedAvailableMs(
          currentSettings,
          nowMs,
        );
        const replyText = renderReplyTemplate(
          currentSettings.callTemplates[awayMode],
          expectedAvailableMs,
        );

        try {
          await sock.sendMessage(contactKey, { text: replyText });
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType,
            contactLabel,
            effectiveMode: awayMode,
            outcome: 'replied',
            replySent: true,
            callDisposition: callEval.disposition,
            callDispositionReason: callEval.reason,
            details: `${rejectionNote}; sent ${awayMode} call reply`,
          });
        } catch (err) {
          this.db.rollbackCooldownReservation(
            contactKey,
            reservation.previousRow,
          );
          this.recordActivity({
            id: eventId,
            timestampMs: nowMs,
            eventType,
            contactLabel,
            effectiveMode: awayMode,
            outcome: 'error',
            replySent: false,
            callDisposition: callEval.disposition,
            callDispositionReason: callEval.reason,
            details: `${rejectionNote}; reply failed: ${
              err instanceof Error ? err.message : 'unknown error'
            }`,
          });
        }
      });
    } catch {
      // Keep socket alive on unexpected call payload
    }
  }

  private resolveExpectedAvailableMs(
    settings: SharedAssistantSettings,
    nowMs: number,
  ): number {
    return (
      settings.endTimeMs ??
      computeEndTimeMs(settings.startTimeMs ?? nowMs, settings.durationMinutes)
    );
  }

  private recordActivity(entry: WhatsAppActivityLog): void {
    this.db.addActivityLog(entry);
    this.onStateChanged();
  }
}
