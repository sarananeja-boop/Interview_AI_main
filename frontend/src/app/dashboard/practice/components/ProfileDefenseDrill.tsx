"use client";

import { useCallback, useRef, useState } from "react";
import { respondProfileDefenseDrill, startProfileDefenseDrill } from "@/lib/api";
import { useDrillVoice } from "../hooks/useDrillVoice";

interface ProfileDefenseMode {
  mode: string;
  title: string;
  subtitle: string;
  badges: string[];
}

interface ProfileDefenseDrillProps {
  profileId: string;
  modeInfo: ProfileDefenseMode;
  onCompleted: () => void;
}

const TOPIC_FOCUS_OPTIONS = [
  { id: "auto", label: "Auto-Rotate (Fresh Topic)" },
  { id: "academics", label: "Academics" },
  { id: "experience", label: "Internships / Work-Ex" },
  { id: "leadership", label: "Leadership & PORs" },
  { id: "achievements", label: "Certs & Achievements" },
  { id: "mba_motivation", label: "Why MBA & Goals" },
] as const;

export default function ProfileDefenseDrill({
  profileId,
  modeInfo,
  onCompleted,
}: ProfileDefenseDrillProps) {
  const [focusMode, setFocusMode] = useState(modeInfo.mode);
  const [topicFocus, setTopicFocus] = useState<string>("auto");
  const [selectedTopicLabel, setSelectedTopicLabel] = useState<string>("");
  const [history, setHistory] = useState<{ role: string; content: string }[]>([]);
  const [answer, setAnswer] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [scorecard, setScorecard] = useState<any | null>(null);
  const [lastSpeechMetrics, setLastSpeechMetrics] = useState<any | null>(null);
  const [turnNumber, setTurnNumber] = useState(0);
  const [autoSpeak, setAutoSpeak] = useState(true);

  const startedAtRef = useRef<number | null>(null);
  const scorecardRef = useRef<HTMLDivElement | null>(null);

  const handleFinalTranscript = useCallback((chunk: string) => {
    if (!startedAtRef.current) {
      startedAtRef.current = performance.now();
    }
    setAnswer((prev) => (prev ? `${prev} ${chunk}` : chunk));
  }, []);

  const {
    isListening,
    isConnecting,
    interimText,
    voiceError,
    isSpeaking,
    toggleListening,
    stopListening,
    speakPrompt,
    stopSpeaking,
  } = useDrillVoice({
    profileId,
    onFinalTranscript: handleFinalTranscript,
  });

  const handleStart = async (overrideTopic?: string) => {
    stopListening();
    stopSpeaking();
    setLoading(true);
    setError("");
    setScorecard(null);
    setLastSpeechMetrics(null);
    setAnswer("");
    setTurnNumber(0);
    startedAtRef.current = null;
    try {
      const data = await startProfileDefenseDrill(profileId, overrideTopic ?? topicFocus);
      setFocusMode(data.focus_mode);
      setSelectedTopicLabel(data.selected_topic_label || "");
      setHistory([{ role: "interviewer", content: data.opening_question }]);
      if (autoSpeak && data.opening_question) {
        void speakPrompt(data.opening_question);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not start drill");
    } finally {
      setLoading(false);
    }
  };

  const handleSend = async () => {
    const combined = `${answer} ${interimText}`.trim();
    if (!combined || loading) return;
    stopListening();
    stopSpeaking();

    const durationSec = startedAtRef.current
      ? Math.max(2, (performance.now() - startedAtRef.current) / 1000)
      : null;

    setLoading(true);
    setError("");
    const currentHist = [...history];
    setHistory([...currentHist, { role: "candidate", content: combined }]);
    setAnswer("");
    startedAtRef.current = null;

    try {
      const res = await respondProfileDefenseDrill({
        profile_id: profileId,
        focus_mode: focusMode,
        history: currentHist,
        answer: combined,
        duration_seconds: durationSec,
      });
      setTurnNumber(res.turn_number || turnNumber + 1);
      if (res.speech_metrics) {
        setLastSpeechMetrics(res.speech_metrics);
      }
      if (res.completed) {
        setScorecard(res.scorecard || {
          overall_score: 0,
          ownership_score: 0,
          depth_score: 0,
          composure_score: 0,
          summary: "Drill completed. Review your transcript above.",
          what_worked: [],
          what_to_fix: [],
          model_defense: "",
        });
        onCompleted();
        setTimeout(() => {
          scorecardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 120);
      } else if (res.followup_question) {
        setHistory((prev) => [
          ...prev,
          { role: "interviewer", content: res.followup_question },
        ]);
        if (autoSpeak) {
          void speakPrompt(res.followup_question);
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to submit turn");
    } finally {
      setLoading(false);
    }
  };

  const displayAnswer = interimText ? `${answer}${answer ? " " : ""}${interimText}` : answer;

  return (
    <div className="drill-workspace">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "1rem", flexWrap: "wrap" }}>
        <div>
          <h3 style={{ fontSize: "1.15rem", fontWeight: 700, marginBottom: 4 }}>
            {modeInfo.title}
          </h3>
          <p style={{ fontSize: "0.86rem", color: "var(--on-surface-variant)" }}>
            {modeInfo.subtitle}
          </p>
        </div>
        <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", alignItems: "center" }}>
          {selectedTopicLabel ? (
            <span className="drill-pill" style={{ background: "rgba(181, 211, 200, 0.25)", color: "var(--primary)" }}>
              Focus: {selectedTopicLabel}
            </span>
          ) : (
            modeInfo.badges.map((b) => (
              <span key={b} className="drill-pill">{b}</span>
            ))
          )}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              if (autoSpeak) stopSpeaking();
              setAutoSpeak((v) => !v);
            }}
            style={{ padding: "0.3rem 0.65rem", fontSize: "0.75rem" }}
            title="Toggle Panelist Voice Readout"
          >
            <span className="material-symbols-outlined" style={{ fontSize: 15 }}>
              {autoSpeak ? "volume_up" : "volume_off"}
            </span>
            {autoSpeak ? "Voice On" : "Voice Off"}
          </button>
        </div>
      </div>

      {/* Topic Focus Selector so user is never stuck on one resume item */}
      <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap", alignItems: "center" }}>
        <span style={{ fontSize: "0.76rem", fontWeight: 600, color: "var(--outline)", marginRight: 4 }}>
          Grill Angle:
        </span>
        {TOPIC_FOCUS_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            className={`btn ${topicFocus === opt.id ? "btn-primary" : "btn-secondary"}`}
            style={{ padding: "0.32rem 0.72rem", fontSize: "0.76rem" }}
            disabled={loading}
            onClick={() => setTopicFocus(opt.id)}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {history.length === 0 ? (
        <div>
          <p style={{ fontSize: "0.88rem", color: "var(--on-surface-variant)", marginBottom: "1rem", lineHeight: 1.55 }}>
            3 sharp back-to-back panel turns that automatically rotate across your full CV (academics,
            internships, leadership, certifications, achievements, and Why MBA) without repeating
            recently grilled topics. Speak into your mic or type.
          </p>
          <button className="btn btn-primary" onClick={() => void handleStart()} disabled={loading}>
            {loading ? "Preparing Panelist..." : "Start 3-Turn Profile Defense"}
          </button>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "0.9rem" }}>
          {history.map((msg, i) => (
            <div
              key={i}
              className={`chat-bubble ${msg.role === "interviewer" ? "chat-bubble-panel" : "chat-bubble-user"}`}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                <span style={{ fontSize: "0.7rem", fontWeight: 700, textTransform: "uppercase", color: "var(--outline)" }}>
                  {msg.role === "interviewer" ? "Panelist" : "Your Defense"}
                </span>
                {msg.role === "interviewer" && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => (isSpeaking ? stopSpeaking() : void speakPrompt(msg.content))}
                    style={{ padding: "0.18rem 0.5rem", fontSize: "0.72rem" }}
                  >
                    <span className="material-symbols-outlined" style={{ fontSize: 14 }}>
                      {isSpeaking ? "stop" : "volume_up"}
                    </span>
                    {isSpeaking ? "Stop" : "Listen"}
                  </button>
                )}
              </div>
              {msg.content}
            </div>
          ))}

          {!scorecard && (
            <div style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
                <span style={{ fontSize: "0.8rem", fontWeight: 600, color: isListening ? "var(--primary)" : "var(--on-surface-variant)" }}>
                  {isListening
                    ? "● Listening live via microphone — speak naturally..."
                    : isConnecting
                      ? "Connecting microphone..."
                      : `Turn ${Math.min(3, turnNumber + 1)} of 3 — Speak with Mic or Type`}
                </span>
                <button
                  type="button"
                  className={`btn ${isListening ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => {
                    if (!startedAtRef.current && !isListening) {
                      startedAtRef.current = performance.now();
                    }
                    toggleListening();
                  }}
                  disabled={loading}
                  style={{
                    padding: "0.45rem 0.95rem",
                    fontSize: "0.82rem",
                    background: isListening ? "#dc2626" : undefined,
                    borderColor: isListening ? "#dc2626" : undefined,
                    color: isListening ? "#fff" : undefined,
                  }}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 17 }}>
                    {isListening ? "mic_off" : "mic"}
                  </span>
                  {isListening ? "Stop Mic" : isConnecting ? "Starting Mic..." : "Speak Answer"}
                </button>
              </div>

              <textarea
                className="input"
                rows={4}
                placeholder={`Turn ${Math.min(3, turnNumber + 1)} of 3 — click "Speak Answer" or type concisely with evidence...`}
                value={displayAnswer}
                onChange={(e) => {
                  if (!startedAtRef.current && e.target.value.trim()) {
                    startedAtRef.current = performance.now();
                  }
                  setAnswer(e.target.value);
                }}
                disabled={loading}
              />

              <div style={{ display: "flex", gap: "0.75rem", alignItems: "center", flexWrap: "wrap" }}>
                <button
                  className="btn btn-primary"
                  onClick={handleSend}
                  disabled={!displayAnswer.trim() || loading}
                >
                  {loading
                    ? turnNumber >= 2
                      ? "Generating Scorecard..."
                      : "Panelist Reviewing..."
                    : turnNumber >= 2
                      ? "Submit Final Turn & Get Scorecard"
                      : "Submit Answer"}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void handleStart()}
                  disabled={loading}
                  style={{ fontSize: "0.82rem" }}
                >
                  Skip &amp; Rotate Topic
                </button>
                {displayAnswer.trim() && !loading && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      stopListening();
                      setAnswer("");
                      startedAtRef.current = null;
                    }}
                    style={{ fontSize: "0.82rem" }}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          )}

          {scorecard && (
            <div
              ref={scorecardRef}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "1rem",
                paddingTop: "1rem",
                borderTop: "var(--border-subtle)",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.5rem" }}>
                <h4 style={{ fontSize: "1.05rem", fontWeight: 700, color: "var(--primary)" }}>
                  3-Turn Profile Defense Scorecard &amp; Review
                </h4>
                {lastSpeechMetrics && (
                  <span style={{ fontSize: "0.8rem", color: "var(--on-surface-variant)" }}>
                    Fillers: {lastSpeechMetrics.filler_count ?? 0}
                    {lastSpeechMetrics.wpm ? ` · Pace: ${lastSpeechMetrics.wpm} WPM` : ""}
                  </span>
                )}
              </div>

              <div className="score-grid">
                <div className="score-tile">
                  <div className="score-tile-label">Overall</div>
                  <div className="score-tile-val">{Number(scorecard.overall_score ?? 0).toFixed(1)} / 10</div>
                </div>
                <div className="score-tile">
                  <div className="score-tile-label">Ownership</div>
                  <div className="score-tile-val">{Number(scorecard.ownership_score ?? 0).toFixed(1)}</div>
                </div>
                <div className="score-tile">
                  <div className="score-tile-label">Depth</div>
                  <div className="score-tile-val">{Number(scorecard.depth_score ?? 0).toFixed(1)}</div>
                </div>
                <div className="score-tile">
                  <div className="score-tile-label">Composure</div>
                  <div className="score-tile-val">{Number(scorecard.composure_score ?? 0).toFixed(1)}</div>
                </div>
              </div>

              {(scorecard.defensive_tone_detected || scorecard.bluff_detected) && (
                <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
                  {scorecard.defensive_tone_detected && (
                    <span style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--error)", background: "var(--error-container)", padding: "4px 10px", borderRadius: 8 }}>
                      ⚠ Defensive / Apologetic Tone Flagged
                    </span>
                  )}
                  {scorecard.bluff_detected && (
                    <span style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--error)", background: "var(--error-container)", padding: "4px 10px", borderRadius: 8 }}>
                      ⚠ Speculative Bluff Flagged
                    </span>
                  )}
                </div>
              )}

              <p style={{ fontSize: "0.92rem", lineHeight: 1.6 }}>
                <strong>Panel Verdict:</strong> {scorecard.summary}
              </p>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "0.85rem" }}>
                {Array.isArray(scorecard.what_worked) && scorecard.what_worked.length > 0 && (
                  <div className="prompt-box" style={{ borderLeftColor: "#16a34a" }}>
                    <div style={{ fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase", color: "#16a34a", marginBottom: 6 }}>
                      What Worked
                    </div>
                    <ul style={{ paddingLeft: "1.1rem", display: "flex", flexDirection: "column", gap: 4, fontSize: "0.86rem", lineHeight: 1.5 }}>
                      {scorecard.what_worked.map((pt: string, i: number) => (
                        <li key={i}>{pt}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {Array.isArray(scorecard.what_to_fix) && scorecard.what_to_fix.length > 0 && (
                  <div className="prompt-box" style={{ borderLeftColor: "var(--error)" }}>
                    <div style={{ fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase", color: "var(--error)", marginBottom: 6 }}>
                      What To Fix Next Time
                    </div>
                    <ul style={{ paddingLeft: "1.1rem", display: "flex", flexDirection: "column", gap: 4, fontSize: "0.86rem", lineHeight: 1.5 }}>
                      {scorecard.what_to_fix.map((pt: string, i: number) => (
                        <li key={i}>{pt}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              {scorecard.model_defense && (
                <div className="prompt-box">
                  <div style={{ fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase", color: "var(--primary)", marginBottom: 4 }}>
                    9/10 Resume-Grounded Model Defense
                  </div>
                  <p style={{ fontSize: "0.9rem", lineHeight: 1.6 }}>{scorecard.model_defense}</p>
                </div>
              )}

              <button className="btn btn-primary" onClick={() => void handleStart()} style={{ alignSelf: "flex-start" }}>
                Run Another 3-Turn Grill (New Topic)
              </button>
            </div>
          )}
        </div>
      )}

      {(error || voiceError) && (
        <p style={{ color: "var(--error)", fontSize: "0.85rem" }}>{error || voiceError}</p>
      )}
    </div>
  );
}
