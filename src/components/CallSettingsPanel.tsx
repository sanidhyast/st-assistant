import { FormEvent, useMemo, useState } from 'react';
import { PhoneIncoming, Plus, ShieldCheck, X } from 'lucide-react';
import { normalizeContactKey } from '../engine';
import { CallSettings, SimulatedMessage } from '../types';

interface CallSettingsPanelProps {
  callSettings: CallSettings;
  messages: SimulatedMessage[];
  onUpdateCallSettings: (updates: Partial<CallSettings>) => void;
}

interface ToggleRowProps {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

function ToggleRow({
  id,
  label,
  description,
  checked,
  onChange,
}: ToggleRowProps) {
  return (
    <div className="toggle-row">
      <div className="toggle-copy">
        <label className="toggle-label" htmlFor={id}>
          {label}
        </label>
        <span className="toggle-desc">{description}</span>
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        className={`switch-btn ${checked ? 'checked' : ''}`}
        onClick={() => onChange(!checked)}
      >
        <span className="switch-thumb" />
      </button>
    </div>
  );
}

export function CallSettingsPanel({
  callSettings,
  messages,
  onUpdateCallSettings,
}: CallSettingsPanelProps) {
  const [excludeInput, setExcludeInput] = useState('');

  const excludedKeys = useMemo(
    () =>
      new Set(
        callSettings.excludedContacts.map((name) => normalizeContactKey(name)),
      ),
    [callSettings.excludedContacts],
  );

  const quickAddCandidates = useMemo(() => {
    const map = new Map<string, string>();
    for (const defaultName of ['Mom', 'Alex', 'Maya']) {
      map.set(normalizeContactKey(defaultName), defaultName);
    }
    for (const msg of messages) {
      map.set(msg.contactKey, msg.contactName);
    }
    return Array.from(map.entries())
      .filter(([key]) => !excludedKeys.has(key))
      .map(([, name]) => name)
      .slice(0, 4);
  }, [messages, excludedKeys]);

  const addExcludedContact = (rawName: string) => {
    const trimmed = rawName.trim();
    if (!trimmed) return;
    const key = normalizeContactKey(trimmed);
    if (excludedKeys.has(key)) {
      setExcludeInput('');
      return;
    }
    onUpdateCallSettings({
      excludedContacts: [...callSettings.excludedContacts, trimmed],
    });
    setExcludeInput('');
  };

  const removeExcludedContact = (nameToRemove: string) => {
    const targetKey = normalizeContactKey(nameToRemove);
    onUpdateCallSettings({
      excludedContacts: callSettings.excludedContacts.filter(
        (name) => normalizeContactKey(name) !== targetKey,
      ),
    });
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    addExcludedContact(excludeInput);
  };

  return (
    <section className="card" aria-label="Call handling settings">
      <div className="card-header">
        <div className="card-title-group">
          <PhoneIncoming size={17} color="#9ca3af" />
          <div>
            <h3 className="card-title">Call Handling Rules</h3>
            <p className="card-subtitle">
              Configure voice &amp; video call rejection, exclusions, and auto-replies
            </p>
          </div>
        </div>
      </div>

      <div className="toggle-list">
        <ToggleRow
          id="toggle-auto-reply-calls"
          label="Auto-reply to incoming calls"
          description="Send a follow-up message with your expected availability time"
          checked={callSettings.autoReplyCalls}
          onChange={(checked) =>
            onUpdateCallSettings({ autoReplyCalls: checked })
          }
        />
        <ToggleRow
          id="toggle-reject-sleeping"
          label="Auto-reject calls while sleeping"
          description="Automatically decline incoming voice & video calls in Sleeping mode"
          checked={callSettings.rejectWhileSleeping}
          onChange={(checked) =>
            onUpdateCallSettings({ rejectWhileSleeping: checked })
          }
        />
        <ToggleRow
          id="toggle-reject-working"
          label="Auto-reject calls while working"
          description="Automatically decline incoming voice & video calls in Working mode"
          checked={callSettings.rejectWhileWorking}
          onChange={(checked) =>
            onUpdateCallSettings({ rejectWhileWorking: checked })
          }
        />
      </div>

      <div className="exclusion-box">
        <div className="field-label-row" style={{ marginBottom: 8 }}>
          <span className="cooldown-title">
            <ShieldCheck size={13} />
            Excluded from Automatic Call Rejection
          </span>
          <span className="field-label mono">
            {callSettings.excludedContacts.length} contact
            {callSettings.excludedContacts.length === 1 ? '' : 's'}
          </span>
        </div>

        <form className="exclusion-form" onSubmit={handleSubmit}>
          <input
            aria-label="Contact name to exclude from call rejection"
            type="text"
            className="input"
            placeholder="Add contact name (e.g. Mom, Boss)..."
            value={excludeInput}
            onChange={(e) => setExcludeInput(e.target.value)}
          />
          <button
            type="submit"
            className="ghost-btn"
            style={{ padding: '0 13px', height: 38 }}
            disabled={!excludeInput.trim()}
          >
            <Plus size={13} />
            Exclude
          </button>
        </form>

        {quickAddCandidates.length > 0 && (
          <div className="chip-row" style={{ marginTop: 9 }}>
            <span
              style={{
                fontSize: '0.72rem',
                color: 'var(--text-muted)',
                alignSelf: 'center',
              }}
            >
              Quick add:
            </span>
            {quickAddCandidates.map((name) => (
              <button
                key={name}
                type="button"
                className="chip-btn"
                onClick={() => addExcludedContact(name)}
              >
                + {name}
              </button>
            ))}
          </div>
        )}

        <div className="exclusion-list">
          {callSettings.excludedContacts.length === 0 ? (
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
              No contacts excluded. Calls follow the sleeping/working rejection toggles above.
            </span>
          ) : (
            callSettings.excludedContacts.map((name) => (
              <span key={name} className="exclusion-pill">
                <span>{name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${name} from exclusions`}
                  onClick={() => removeExcludedContact(name)}
                >
                  <X size={12} />
                </button>
              </span>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
