"use client";

import { STAGE_LABELS } from "@/lib/constants";

interface TelemetrySidebarProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  faceIndicatorRef: React.RefObject<HTMLDivElement | null>;
  webcamActive: boolean;
  pressureLevel: number;
  turnCount: number;
  contradictions: number;
  weakAnswers: number;
  currentStage: string;
  sttConnected: boolean;
  voiceEnabled: boolean;
  phoneAlerted: boolean;
  tabSwitchTotal: number;
  pasteFlagged: boolean;
  sending: boolean;
  loadingText: string;
}

export default function TelemetrySidebar({
  videoRef,
  faceIndicatorRef,
  webcamActive,
  pressureLevel,
  turnCount,
  contradictions,
  weakAnswers,
  currentStage,
  sttConnected,
  voiceEnabled,
  phoneAlerted,
  tabSwitchTotal,
  pasteFlagged,
  sending,
  loadingText,
}: TelemetrySidebarProps) {
  return (
    <div className="telemetry-col">
      <div
        className="webcam-box layer-shadow"
        style={{ display: webcamActive ? "block" : "none", height: "200px" }}
      >
        <video
          ref={videoRef}
          className="webcam-video"
          playsInline
          muted
          style={{ transform: "scaleX(-1)" }}
        />
        <div className="webcam-label">
          <span className="material-symbols-outlined" style={{ fontSize: 14 }}>
            mic
          </span>
          You
        </div>
        {webcamActive && (
          <div ref={faceIndicatorRef} className="face-indicator">
            Initializing Vision...
          </div>
        )}
      </div>

      <div
        className="glass-panel"
        style={{
          borderRadius: 12,
          padding: "8px 12px",
          fontSize: 11,
          lineHeight: 1.45,
          color: "var(--on-surface-variant)",
          display: "flex",
          alignItems: "flex-start",
          gap: 6,
        }}
      >
        <span
          className="material-symbols-outlined"
          style={{ fontSize: 15, color: "var(--primary)", flexShrink: 0, marginTop: 1 }}
        >
          lock
        </span>
        <span>
          <strong>On-Device Privacy:</strong> Webcam video &amp; audio replays stay
          strictly in your browser — never saved to our servers or used for AI training.
        </span>
      </div>

      <div className="analysis-card glass-panel layer-shadow">
        <div className="analysis-gradient-bar" />
        <div className="analysis-header">
          <h3 className="analysis-title">
            <span
              className="material-symbols-outlined"
              style={{ fontSize: 16, color: "var(--primary)" }}
            >
              data_usage
            </span>
            Live Analysis
          </h3>
          <span className="live-dot-wrapper">
            <span className="ping-ring-sm" />
            <span className="live-dot-sm" />
          </span>
        </div>

        <div className="metric-group">
          <div className="metric-row">
            <span className="metric-label">Pressure Level</span>
            <span className="metric-value" style={{ color: "var(--primary)" }}>
              {Math.round(pressureLevel * 100)}%
            </span>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${pressureLevel * 100}%` }}>
              <div className="progress-shimmer" />
            </div>
          </div>
        </div>

        <div className="metric-group">
          <div className="metric-row">
            <span className="metric-label">Turn Count</span>
            <span className="metric-value-mono">{turnCount}</span>
          </div>
        </div>

        {contradictions > 0 && (
          <div className="metric-group">
            <div className="metric-row">
              <span className="metric-label" style={{ color: "var(--error)" }}>
                Contradictions
              </span>
              <span className="metric-value" style={{ color: "var(--error)" }}>
                {contradictions}
              </span>
            </div>
          </div>
        )}

        {weakAnswers > 0 && (
          <div className="metric-group">
            <div className="metric-row">
              <span className="metric-label" style={{ color: "#d97706" }}>
                Weak Answers
              </span>
              <span className="metric-value" style={{ color: "#d97706" }}>
                {weakAnswers}
              </span>
            </div>
          </div>
        )}
      </div>

      <div className="detected-card glass-panel layer-shadow">
        <h3 className="detected-title">Session Status</h3>
        <div className="detected-tags">
          <span className="detected-tag">
            <span className="material-symbols-outlined" style={{ fontSize: 14 }}>
              flag
            </span>
            {STAGE_LABELS[currentStage] || currentStage}
          </span>
          <span className="detected-tag">
            <span className="material-symbols-outlined" style={{ fontSize: 14 }}>
              {sttConnected ? "graphic_eq" : voiceEnabled ? "volume_up" : "keyboard"}
            </span>
            {sttConnected ? "Mic Live" : voiceEnabled ? "Voice Ready" : "Text Mode"}
          </span>
          {phoneAlerted ? (
            <span
              className="detected-tag"
              style={{ color: "var(--error)", borderColor: "var(--error)" }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 14 }}>
                smartphone
              </span>
              Phone Flagged
            </span>
          ) : tabSwitchTotal > 0 ? (
            <span
              className="detected-tag"
              style={{ color: "#d97706", borderColor: "#d97706" }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 14 }}>
                tab
              </span>
              Tab Switches: {tabSwitchTotal}
            </span>
          ) : pasteFlagged ? (
            <span
              className="detected-tag"
              style={{ color: "#d97706", borderColor: "#d97706" }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 14 }}>
                content_paste
              </span>
              Paste Flagged
            </span>
          ) : (
            <span className="detected-tag">
              <span className="material-symbols-outlined" style={{ fontSize: 14 }}>
                verified_user
              </span>
              Integrity Clear
            </span>
          )}
          {sending && (
            <span className="detected-tag loading-tag">{loadingText}</span>
          )}
        </div>
      </div>
    </div>
  );
}
