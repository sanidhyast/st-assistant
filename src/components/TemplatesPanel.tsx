import { useState } from 'react';
import {
  Briefcase,
  Info,
  MessageSquareQuote,
  Moon,
  Phone,
  RotateCcw,
} from 'lucide-react';
import {
  computeEndTimeMs,
  DEFAULT_CALL_TEMPLATES,
  DEFAULT_TEMPLATES,
  renderReplyTemplate,
} from '../engine';
import { AwayMode, DashboardState, ReplyTemplates } from '../types';

interface TemplatesPanelProps {
  state: DashboardState;
  nowMs: number;
  onUpdateTemplate: (mode: AwayMode, value: string) => void;
  onUpdateCallTemplate: (mode: AwayMode, value: string) => void;
}

export function TemplatesPanel({
  state,
  nowMs,
  onUpdateTemplate,
  onUpdateCallTemplate,
}: TemplatesPanelProps) {
  const [activeTab, setActiveTab] = useState<AwayMode>(
    state.selectedMode === 'sleeping' ? 'sleeping' : 'working',
  );

  const previewTimeMs =
    state.endTimeMs ??
    computeEndTimeMs(state.startTimeMs ?? nowMs, state.durationMinutes);

  const messageValue = state.templates[activeTab];
  const isMessageDefault = messageValue === DEFAULT_TEMPLATES[activeTab];

  const callValue = state.callTemplates[activeTab];
  const isCallDefault = callValue === DEFAULT_CALL_TEMPLATES[activeTab];

  const appendPlaceholder = (
    current: string,
    updater: (mode: AwayMode, next: string) => void,
  ) => {
    const spacer =
      current.length === 0 || current.endsWith(' ') ? '' : ' ';
    updater(activeTab, `${current}${spacer}[TIME]`);
  };

  return (
    <section className="card" aria-label="Automatic reply templates">
      <div className="card-header">
        <div className="card-title-group">
          <MessageSquareQuote size={17} color="#9ca3af" />
          <div>
            <h3 className="card-title">Automatic Reply Templates</h3>
            <p className="card-subtitle">
              Customize message &amp; call replies; [TIME] inserts expected return
            </p>
          </div>
        </div>

        <div className="template-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'sleeping'}
            className={`tab-btn ${activeTab === 'sleeping' ? 'active' : ''}`}
            onClick={() => setActiveTab('sleeping')}
          >
            <Moon size={13} />
            Sleeping
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'working'}
            className={`tab-btn ${activeTab === 'working' ? 'active' : ''}`}
            onClick={() => setActiveTab('working')}
          >
            <Briefcase size={13} />
            Working
          </button>
        </div>
      </div>

      <div className="template-stack">
        <div className="template-group">
          <div className="field">
            <div className="field-label-row">
              <label className="field-label" htmlFor="template-textarea">
                {activeTab === 'sleeping' ? 'Sleeping' : 'Working'} Message Auto-Reply
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="ghost-btn mono"
                  onClick={() => appendPlaceholder(messageValue, onUpdateTemplate)}
                >
                  + [TIME]
                </button>
                <button
                  type="button"
                  className="ghost-btn"
                  disabled={isMessageDefault}
                  onClick={() =>
                    onUpdateTemplate(
                      activeTab,
                      DEFAULT_TEMPLATES[activeTab as keyof ReplyTemplates],
                    )
                  }
                >
                  <RotateCcw size={12} />
                  Reset
                </button>
              </div>
            </div>

            <textarea
              id="template-textarea"
              className="textarea"
              value={messageValue}
              onChange={(e) => onUpdateTemplate(activeTab, e.target.value)}
            />
          </div>

          <div className="template-preview">
            <div className="template-preview-label">Message Reply Preview</div>
            <div>{renderReplyTemplate(messageValue, previewTimeMs)}</div>
          </div>
        </div>

        <div className="template-group">
          <div className="field">
            <div className="field-label-row">
              <label className="field-label" htmlFor="call-template-textarea">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Phone size={12} />
                  {activeTab === 'sleeping' ? 'Sleeping' : 'Working'} Call Auto-Reply
                </span>
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="ghost-btn mono"
                  onClick={() => appendPlaceholder(callValue, onUpdateCallTemplate)}
                >
                  + [TIME]
                </button>
                <button
                  type="button"
                  className="ghost-btn"
                  disabled={isCallDefault}
                  onClick={() =>
                    onUpdateCallTemplate(
                      activeTab,
                      DEFAULT_CALL_TEMPLATES[activeTab as keyof ReplyTemplates],
                    )
                  }
                >
                  <RotateCcw size={12} />
                  Reset
                </button>
              </div>
            </div>

            <textarea
              id="call-template-textarea"
              className="textarea"
              value={callValue}
              onChange={(e) => onUpdateCallTemplate(activeTab, e.target.value)}
            />
          </div>

          <div className="template-preview">
            <div className="template-preview-label">Call Reply Preview</div>
            <div>{renderReplyTemplate(callValue, previewTimeMs)}</div>
          </div>
        </div>
      </div>

      <div className="available-rule-note">
        <Info size={14} />
        <span>
          <strong>Available mode:</strong> Calls ring through normally and no
          automatic replies are sent.
        </span>
      </div>
    </section>
  );
}
