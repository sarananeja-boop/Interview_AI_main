"use client";

import { DEEPGRAM_VOICES } from "@/lib/constants";
import { formatCountdown } from "../types";

interface CenterStageOrbProps {
  isSpeaking: boolean;
  isListening: boolean;
  sending: boolean;
  isComplete: boolean;
  voiceEnabled: boolean;
  selectedVoice: string;
  countdown: number;
  onToggleMic: () => void;
  onEnd: () => void;
  onToggleVoice: () => void;
  onVoiceChange: (voiceId: string) => void;
}

const BASE_HEIGHTS = [24, 48, 64, 48, 24];
const ACTIVE_HEIGHTS = [48, 80, 120, 80, 48];

export default function CenterStageOrb({
  isSpeaking,
  isListening,
  sending,
  isComplete,
  voiceEnabled,
  selectedVoice,
  countdown,
  onToggleMic,
  onEnd,
  onToggleVoice,
  onVoiceChange,
}: CenterStageOrbProps) {
  return (
    <div className="center-col">
      <div
        className="orb-wrapper"
        style={{ width: "min(85vw, 500px)", height: "min(85vw, 500px)" }}
      >
        <div className={`orb-glow ${isSpeaking ? "breathe-anim" : ""}`} />
        {isSpeaking && (
          <>
            <div className="pulse-ring" />
            <div
              className="pulse-ring pulse-ring-inner"
              style={{ animationDelay: "1s" }}
            />
          </>
        )}
        <div
          className={`orb-sphere glass-panel layer-shadow ${isSpeaking ? "breathe-anim" : ""}`}
          style={{
            width: "min(65vw, 360px)",
            height: "min(65vw, 360px)",
            animationDuration: "3.5s",
            boxShadow:
              "inset 0px 0px 40px var(--surface-container-highest), 0 0 60px rgba(21,69,57,0.15)",
          }}
        >
          <div className="orb-gradient-overlay" />

          <div className="voice-bars-container">
            {BASE_HEIGHTS.map((baseH, i) => {
              const h = isSpeaking ? ACTIVE_HEIGHTS[i] : baseH;
              return (
                <div
                  key={i}
                  className={`voice-bar ${isSpeaking ? "voice-bar-active" : ""}`}
                  style={{
                    height: `${h}px`,
                    animationDelay: `${i * 0.15}s`,
                    transitionDuration: "400ms",
                  }}
                />
              );
            })}
          </div>
        </div>
      </div>

      <div className="controls-bar glass-panel layer-shadow">
        <button
          className="ctrl-btn-wrap"
          style={{ background: "transparent", border: "none", cursor: "pointer" }}
          onClick={onToggleMic}
          disabled={sending || isComplete}
          title="Toggle Microphone (Cmd/Ctrl + M)"
        >
          <div
            className="ctrl-btn"
            style={{
              background: isListening
                ? "color-mix(in srgb, var(--primary) 15%, transparent)"
                : "var(--surface-container)",
              borderColor: isListening
                ? "color-mix(in srgb, var(--primary) 30%, transparent)"
                : "var(--outline-variant)",
              color: isListening ? "var(--primary)" : "var(--on-surface-variant)",
            }}
          >
            <span
              className="material-symbols-outlined"
              style={{ fontSize: 20, fontVariationSettings: "'wght' 300" }}
            >
              {isListening ? "mic" : "mic_off"}
            </span>
          </div>
          <span className="ctrl-label">
            {isListening ? "Mute" : "Unmute"}{" "}
            <kbd
              style={{
                fontSize: 9,
                opacity: 0.7,
                padding: "1px 4px",
                borderRadius: 4,
                border: "1px solid var(--outline-variant)",
              }}
            >
              ⌘M
            </kbd>
          </span>
        </button>

        <button
          className="ctrl-btn-wrap"
          style={{ background: "transparent", border: "none", cursor: "pointer" }}
          onClick={onEnd}
          disabled={isComplete}
          title="End Interview Call (Cmd/Ctrl + W or Cmd/Ctrl + E)"
        >
          <div className="end-btn">
            <span
              className="material-symbols-outlined"
              style={{ fontSize: 30, fontVariationSettings: "'FILL' 1, 'wght' 400" }}
            >
              call_end
            </span>
          </div>
          <span className="ctrl-label">
            End{" "}
            <kbd
              style={{
                fontSize: 9,
                opacity: 0.7,
                padding: "1px 4px",
                borderRadius: 4,
                border: "1px solid var(--outline-variant)",
              }}
            >
              ⌘W
            </kbd>
          </span>
        </button>

        <button
          className="ctrl-btn-wrap"
          style={{ background: "transparent", border: "none", cursor: "pointer" }}
          onClick={onToggleVoice}
          title="Toggle Speaker Audio (Cmd/Ctrl + D)"
        >
          <div
            className="ctrl-btn"
            style={{
              background: voiceEnabled
                ? "var(--surface-container)"
                : "color-mix(in srgb, var(--error) 15%, transparent)",
              borderColor: voiceEnabled
                ? "var(--outline-variant)"
                : "color-mix(in srgb, var(--error) 30%, transparent)",
              color: voiceEnabled ? "var(--on-surface-variant)" : "var(--error)",
            }}
          >
            <span
              className="material-symbols-outlined"
              style={{ fontSize: 20, fontVariationSettings: "'wght' 300" }}
            >
              {voiceEnabled ? "volume_up" : "volume_off"}
            </span>
          </div>
          <span className="ctrl-label">
            {voiceEnabled ? "Speaker" : "Muted"}{" "}
            <kbd
              style={{
                fontSize: 9,
                opacity: 0.7,
                padding: "1px 4px",
                borderRadius: 4,
                border: "1px solid var(--outline-variant)",
              }}
            >
              ⌘D
            </kbd>
          </span>
        </button>

        <div
          className="countdown-display"
          style={{
            color: countdown < 120 ? "var(--error)" : "var(--on-surface-variant)",
          }}
        >
          {formatCountdown(countdown)}
        </div>

        {voiceEnabled && (
          <div style={{ marginLeft: 8 }}>
            <select
              className="voice-select"
              style={{
                background: "var(--surface-container)",
                color: "var(--on-surface)",
                border: "1px solid var(--outline-variant)",
              }}
              value={selectedVoice}
              onChange={(e) => onVoiceChange(e.target.value)}
            >
              {DEEPGRAM_VOICES.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
    </div>
  );
}
