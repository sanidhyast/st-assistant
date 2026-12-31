export type AvailabilityMode = 'available' | 'sleeping' | 'working';
export type AwayMode = 'sleeping' | 'working';

export type IncomingEventType = 'message' | 'voice_call' | 'video_call';

export interface ReplyTemplates {
  sleeping: string;
  working: string;
}

export interface CallSettings {
  autoReplyCalls: boolean;
  rejectWhileSleeping: boolean;
  rejectWhileWorking: boolean;
  excludedContacts: string[];
}

export interface ContactCooldown {
  contactKey: string;
  displayName: string;
  lastReplyAtMs: number;
  expiresAtMs: number;
  lastEventType?: IncomingEventType;
}

export type SimulationOutcome =
  | 'replied'
  | 'suppressed_available'
  | 'suppressed_cooldown'
  | 'suppressed_disabled';

export type CallDisposition = 'allowed' | 'rejected';

export type CallDispositionReason =
  | 'available'
  | 'excluded_contact'
  | 'rejection_disabled'
  | 'auto_rejected';

export interface SimulatedMessage {
  id: string;
  eventType: IncomingEventType;
  contactKey: string;
  contactName: string;
  incomingText: string;
  timestampMs: number;
  effectiveModeAtTime: AvailabilityMode;
  outcome: SimulationOutcome;
  replyText: string | null;
  cooldownRemainingMs?: number;
  callDisposition?: CallDisposition;
  callDispositionReason?: CallDispositionReason;
}

/**
 * Shared availability & automation settings synchronized between dashboard and SQLite backend.
 */
export interface SharedAssistantSettings {
  selectedMode: AvailabilityMode;
  startTimeMs: number | null;
  durationMinutes: number;
  endTimeMs: number | null;
  timerArmed: boolean;
  customDurationDraft: number | null;
  lastDurationByMode: Record<AwayMode, number>;
  templates: ReplyTemplates;
  callTemplates: ReplyTemplates;
  callSettings: CallSettings;
  whatsappAutomationEnabled: boolean;
  autoSwitchedNoticeAtMs: number | null;
}

export interface DashboardState extends SharedAssistantSettings {
  cooldowns: Record<string, ContactCooldown>;
  messages: SimulatedMessage[];
}

export type WhatsAppConnectionStatus =
  | 'disconnected'
  | 'initializing'
  | 'qr'
  | 'authenticated'
  | 'connected'
  | 'error';

export interface WhatsAppConnectionInfo {
  status: WhatsAppConnectionStatus;
  qrDataUrl: string | null;
  accountName: string | null;
  phoneNumber: string | null;
  errorMessage: string | null;
  updatedAtMs: number;
}

export type LiveActivityOutcome =
  | 'replied'
  | 'suppressed_available'
  | 'suppressed_disabled'
  | 'suppressed_cooldown'
  | 'suppressed_call_replies_off'
  | 'ignored_non_personal'
  | 'error';

export interface WhatsAppActivityLog {
  id: string;
  timestampMs: number;
  eventType: IncomingEventType;
  contactLabel: string;
  effectiveMode: AvailabilityMode;
  outcome: LiveActivityOutcome;
  replySent: boolean;
  callDisposition?: CallDisposition;
  callDispositionReason?: CallDispositionReason;
  cooldownRemainingMs?: number;
  details?: string;
}

export interface BackendSyncPayload {
  settings: SharedAssistantSettings;
  connection: WhatsAppConnectionInfo;
  liveCooldowns: ContactCooldown[];
  activityLogs: WhatsAppActivityLog[];
}

export interface EffectiveStatus {
  /** The mode currently active in real-time (e.g. 'available' if a future start hasn't arrived or timer ended). */
  effectiveMode: AvailabilityMode;
  /** Whether an away session is scheduled to start in the future. */
  isScheduledFuture: boolean;
  /** Whether an away session's computed end time is currently in the past while editing. */
  isEndTimeInPast: boolean;
  /** Remaining ms until availability (when active) or until start (when scheduled future). */
  countdownMs: number;
  /** Progress percentage (0-100) for active away session. */
  progressPercent: number;
}
