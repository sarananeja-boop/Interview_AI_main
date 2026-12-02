"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { respondProfileDefenseDrill, startProfileDefenseDrill } from "@/lib/api";
import { useDrillVoice } from "../hooks/useDrillVoice";
import { playLockInChime, playRouletteTick } from "../utils/studioSound";
import FocusStudioDialog from "./FocusStudioDialog";

interface ProfileDefenseMode {
  mode: string;
  title: string;
  subtitle: string;
  badges: string[];
}

interface ProfileDefenseDrillProps {
  profileId: string;
  modeInfo: ProfileDefenseMode;
  topicFocus: string;
  isOpen: boolean;
  onClose: () => void;
  onCompleted: () => void;
}

type StudioPhase = "scanning" | "live" | "verdict";

const CV_SECTORS = [
  { id: "academics", label: "Academics & Rigor", icon: "school" },
  { id: "experience", label: "Internships & Work-Ex", icon: "work" },
  { id: "leadership", label: "Leadership & PORs", icon: "groups" },
  { id: "achievements", label: "Certs & Achievements", icon: "workspace_premium" },
  { id: "mba_motivation", label: "Why MBA & Goals", icon: "trending_up" },
  { id: "auto", label: "Full-CV Pressure", icon: "radar" },
] as const;

const TURN_STAGES = [
  { num: 1, label: "Opening Strike" },
  { num: 2, label: "Deep Probe" },
  { num: 3, label: "Final Defense" },
];

export default function ProfileDefenseDrill({
  profileId,
  modeInfo,
  topicFocus,
  isOpen,
  onClose,
  onCompleted,
}: ProfileDefenseDrillProps) {
  const [phase, setPhase] = useState<StudioPhase>("scanning");
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [scanIndex, setScanIndex] = useState(0);
  const [lockedSectorId, setLockedSectorId] = useState<string | null>(null);
  const [focusMode, setFocusMode] = useState(modeInfo.mode);
  const [selectedTopicLabel, setSelectedTopicLabel] = useState<string>("");
  const [history, setHistory] = useState<{ role: string; content: string }[]>([]);
  const [answer, setAnswer] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [scorecard, setScorecard] = useState<any | null>(null);
  const [lastSpeechMetrics, setLastSpeechMetrics] = useState<any | null>(null);
  const [turnNumber, setTurnNumber] = useState(0);
  const [showEarlier, setShowEarlier] = useState(false);

  const startedAtRef = useRef<number | null>(null);
  const soundEnabledRef = useRef(soundEnabled);
  const scanTimersRef = useRef<number[]>([]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  const handleFinalTranscript = useCallback((chunk: string) => {
    if (!startedAtRef.current) {
      startedAtRef.current = performance.now();
    }
    setAnswer((prev) => (prev ? `${prev} ${chunk}` : chunk));
  }, []);

  const {
    isListening,
    interimText,
    voiceError,
    isSpeaking,
    toggleListening,
    stopListening,
    speakPrompt,
    stopSpeaking,
  } = useDrillVoice({
    onFinalTranscript: handleFinalTranscript,
  });

  const clearScanTimers = useCallback(() => {
    scanTimersRef.current.forEach((id) => window.clearTimeout(id));
    scanTimersRef.current = [];
  }, []);

  const launchHotSeat = useCallback(async () => {
    clearScanTimers();
    stopListening();
    stopSpeaking();
    setPhase("scanning");
    setLockedSectorId(null);
    setLoading(true);
    setError("");
    setScorecard(null);
    setLastSpeechMetrics(null);
    setHistory([]);
    setAnswer("");
    setTurnNumber(0);
    setShowEarlier(false);
    startedAtRef.current = null;

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const minScanMs = reducedMotion ? 200 : 1650;
    const started = performance.now();

    if (!reducedMotion) {
      const tickMs = [90, 190, 305, 440, 600, 785, 995, 1230, 1470];
      tickMs.forEach((ms, idx) => {
        const tid = window.setTimeout(() => {
          setScanIndex(idx % CV_SECTORS.length);
          playRouletteTick(soundEnabledRef.current, 0.95 + (idx % 3) * 0.05);
        }, ms);
        scanTimersRef.current.push(tid);
      });
    }

    try {
      const data = await startProfileDefenseDrill(profileId, topicFocus);
      const elapsed = performance.now() - started;
      const remaining = Math.max(0, minScanMs - elapsed);
      if (remaining > 0) {
        await new Promise((resolve) => {
          const tid = window.setTimeout(resolve, remaining);
          scanTimersRef.current.push(tid);
        });
      }

      const matchedSector =
        CV_SECTORS.find((s) => s.id === data.selected_topic_category)?.id || "auto";
      setLockedSectorId(matchedSector);
      playLockInChime(soundEnabledRef.current);

      if (!reducedMotion) {
        await new Promise((resolve) => {
          const tid = window.setTimeout(resolve, 420);
          scanTimersRef.current.push(tid);
        });
      }

      setFocusMode(data.focus_mode);
      setSelectedTopicLabel(data.selected_topic_label || modeInfo.title);
      setHistory([{ role: "interviewer", content: data.opening_question }]);
      setPhase("live");
      if (soundEnabledRef.current && data.opening_question) {
        speakPrompt(data.opening_question);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not launch Profile Defense");
      setPhase("live");
    } finally {
      setLoading(false);
    }
  }, [clearScanTimers, modeInfo.title, profileId, speakPrompt, stopListening, stopSpeaking, topicFocus]);

  useEffect(() => {
    if (isOpen) {
      void launchHotSeat();
    } else {
      clearScanTimers();
      stopListening();
      stopSpeaking();
    }
  }, [clearScanTimers, isOpen, launchHotSeat, stopListening, stopSpeaking]);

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
    const nextHist = [...currentHist, { role: "candidate", content: combined }];
    setHistory(nextHist);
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
        playLockInChime(soundEnabledRef.current);
        setScorecard(
          res.scorecard || {
            overall_score: 0,
            ownership_score: 0,
            depth_score: 0,
            composure_score: 0,
            summary: "Drill completed. Review your transcript below.",
            what_worked: [],
            what_to_fix: [],
            model_defense: "",
          }
        );
        setPhase("verdict");
        onCompleted();
      } else if (res.followup_question) {
        setHistory((prev) => [
          ...prev,
          { role: "interviewer", content: res.followup_question },
        ]);
        if (soundEnabledRef.current) {
          speakPrompt(res.followup_question);
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to submit turn");
    } finally {
      setLoading(false);
    }
  };

  const handleClose = useCallback(() => {
    clearScanTimers();
    stopListening();
    stopSpeaking();
    onClose();
  }, [clearScanTimers, onClose, stopListening, stopSpeaking]);

  const latestPanelQuestion = [...history]
    .reverse()
    .find((m) => m.role === "interviewer")?.content;
  const earlierTurns = history.length > 1 ? history.slice(0, -1) : [];
  const activeTurnNum = Math.min(3, turnNumber + 1);
  const displayAnswer = interimText
    ? `${answer}${answer ? " " : ""}${interimText}`
    : answer;

  const statusText =
    phase === "scanning"
      ? "Locking CV Angle"
      : phase === "live"
        ? `Turn ${activeTurnNum} of 3 · ${selectedTopicLabel || "Hot Seat"}`
        : "3-Turn Verdict";

  return (
    <FocusStudioDialog
      isOpen={isOpen}
      title="Profile-Defense Hot Seat"
      statusText={statusText}
      soundEnabled={soundEnabled}
      onToggleSound={() => {
        if (soundEnabled) stopSpeaking();
        setSoundEnabled((v) => !v);
      }}
      onClose={handleClose}
    >
      {/* ACT 1: CV ANGLE LOCK-ON SCANNER */}
      {phase === "scanning" && (
        <div className="studio-stage-center">
          <div className="scanner-grid" aria-label="Scanning resume sectors for fresh angle">
            {CV_SECTORS.map((sec, idx) => {
              const isLocked = lockedSectorId === sec.id;
              const isHighlighted = !lockedSectorId && scanIndex === idx;
              return (
                <div
                  key={sec.id}
                  className={`scanner-tile ${isLocked ? "scanner-tile-locked" : isHighlighted ? "scanner-tile-active" : ""}`}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 22 }}>
                    {sec.icon}
                  </span>
                  <span>{sec.label}</span>
                </div>
              );
            })}
          </div>

          <p className="roulette-caption">
            {lockedSectorId
              ? "Target locked — panelist stepping in..."
              : "Rotating across your CV to pick an untouched defense angle..."}
          </p>
          <p className="roulette-subcaption">
            Avoids repeating recently grilled companies and calibrates follow-ups to your exact answers.
          </p>
        </div>
      )}

      {/* ACT 2: 3-TURN HOT-SEAT STAGE */}
      {phase === "live" && (
        <div className="studio-stage-flow studio-reveal">
          {/* 3-Turn Tactical Progress Rail */}
          <div className="turn-rail">
            {TURN_STAGES.map((st) => {
              const isDone = turnNumber >= st.num;
              const isActive = activeTurnNum === st.num;
              return (
                <div
                  key={st.num}
                  className={`turn-step ${isActive ? "turn-step-active" : isDone ? "turn-step-done" : ""}`}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 17 }}>
                    {isDone ? "check_circle" : isActive ? "radio_button_checked" : "radio_button_unchecked"}
                  </span>
                  <span>
                    {st.num}. {st.label}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Collapsible Earlier Exchange */}
          {earlierTurns.length > 0 && (
            <div>
              <button
                type="button"
                className="studio-btn studio-btn-secondary"
                style={{ padding: "0.4rem 0.85rem", fontSize: "0.78rem" }}
                onClick={() => setShowEarlier((v) => !v)}
              >
                <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                  {showEarlier ? "expand_less" : "history"}
                </span>
                {showEarlier
                  ? "Hide Earlier Turns"
                  : `View Earlier Exchange (${earlierTurns.length} messages)`}
              </button>
              {showEarlier && (
                <div style={{ display: "flex", flexDirection: "column", gap: "0.55rem", marginTop: "0.7rem" }}>
                  {earlierTurns.map((m, idx) => (
                    <div
                      key={idx}
                      className={`exchange-turn ${m.role === "candidate" ? "exchange-turn-user" : ""}`}
                    >
                      <div style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--on-surface-variant)", marginBottom: 3 }}>
                        {m.role === "interviewer" ? "Panelist" : "Your Defense"}
                      </div>
                      {m.content}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Center Panelist Presence Stage */}
          <div className="panelist-stage-card">
            <div className={`panelist-orb ${isSpeaking ? "panelist-orb-speaking" : ""}`}>
              <span className="material-symbols-outlined" style={{ fontSize: 30 }}>
                record_voice_over
              </span>
            </div>

            <h2 className="panelist-question-text">
              {loading && !latestPanelQuestion
                ? "Panelist is preparing your question..."
                : latestPanelQuestion || "Could not load panelist question."}
            </h2>

            {latestPanelQuestion && (
              <div style={{ display: "flex", gap: "0.6rem", alignItems: "center", flexWrap: "wrap", justifyContent: "center" }}>
                <button
                  type="button"
                  className="studio-btn studio-btn-secondary"
                  style={{ padding: "0.4rem 0.85rem", fontSize: "0.78rem" }}
                  onClick={() => (isSpeaking ? stopSpeaking() : speakPrompt(latestPanelQuestion))}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                    {isSpeaking ? "stop" : "volume_up"}
                  </span>
                  {isSpeaking ? "Stop Voice" : "Read Question Aloud"}
                </button>
                <button
                  type="button"
                  className="studio-btn studio-btn-secondary"
                  style={{ padding: "0.4rem 0.85rem", fontSize: "0.78rem" }}
                  disabled={loading}
                  onClick={() => void launchHotSeat()}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                    shuffle
                  </span>
                  Rotate Angle
                </button>
              </div>
            )}
          </div>

          {/* Bottom Voice-First Response Dock */}
          <div className="voice-dock">
            <div className="voice-dock-top">
              <button
                type="button"
                className={`voice-mic-cta ${isListening ? "voice-mic-cta-live" : ""}`}
                disabled={loading}
                onClick={() => {
                  if (!startedAtRef.current && !isListening) {
                    startedAtRef.current = performance.now();
                  }
                  toggleListening();
                }}
              >
                <span className="material-symbols-outlined" style={{ fontSize: 19 }}>
                  {isListening ? "mic_off" : "mic"}
                </span>
                {isListening ? "Stop Mic (Listening Live)" : "Speak Your Defense"}
              </button>
              <span style={{ fontSize: "0.78rem", color: "var(--on-surface-variant)" }}>
                Free browser mic · Or edit/type below
              </span>
            </div>

            <textarea
              className="studio-textarea"
              rows={4}
              placeholder={`Turn ${activeTurnNum} of 3 — speak concisely with concrete proof, zero excuses...`}
              value={displayAnswer}
              onChange={(e) => {
                if (!startedAtRef.current && e.target.value.trim()) {
                  startedAtRef.current = performance.now();
                }
                setAnswer(e.target.value);
              }}
              disabled={loading}
            />

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
              {displayAnswer.trim() && !loading ? (
                <button
                  type="button"
                  className="studio-btn studio-btn-secondary"
                  style={{ padding: "0.5rem 0.9rem", fontSize: "0.8rem" }}
                  onClick={() => {
                    stopListening();
                    setAnswer("");
                    startedAtRef.current = null;
                  }}
                >
                  Clear Text
                </button>
              ) : (
                <span />
              )}

              <button
                type="button"
                className="studio-btn studio-btn-primary"
                onClick={handleSend}
                disabled={!displayAnswer.trim() || loading}
              >
                <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                  {turnNumber >= 2 ? "fact_check" : "send"}
                </span>
                {loading
                  ? turnNumber >= 2
                    ? "Grading 3-Turn Defense..."
                    : "Panelist Preparing Follow-Up..."
                  : turnNumber >= 2
                    ? "Submit Final Turn & View Verdict"
                    : "Submit Defense"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ACT 3: FULL 3-TURN VERDICT & DEBRIEF */}
      {phase === "verdict" && scorecard && (
        <div className="studio-stage-flow studio-reveal">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: "0.75rem" }}>
            <h2 style={{ fontSize: "1.3rem", fontWeight: 600 }}>
              Hot-Seat Verdict · {selectedTopicLabel}
            </h2>
            {lastSpeechMetrics && (
              <span style={{ fontSize: "0.82rem", color: "var(--on-surface-variant)", fontVariantNumeric: "tabular-nums" }}>
                Fillers: {lastSpeechMetrics.filler_count ?? 0}
                {lastSpeechMetrics.wpm ? ` · Pace: ${lastSpeechMetrics.wpm} WPM` : ""}
              </span>
            )}
          </div>

          <div className="score-grid">
            <div className="score-tile">
              <div className="score-tile-label">Overall Score</div>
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
                <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: "0.8rem", fontWeight: 600, color: "var(--error)", background: "var(--error-container)", padding: "5px 11px", borderRadius: 8 }}>
                  <span className="material-symbols-outlined" style={{ fontSize: 16 }}>warning</span>
                  Defensive or Apologetic Tone Flagged
                </span>
              )}
              {scorecard.bluff_detected && (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: "0.8rem", fontWeight: 600, color: "var(--error)", background: "var(--error-container)", padding: "5px 11px", borderRadius: 8 }}>
                  <span className="material-symbols-outlined" style={{ fontSize: 16 }}>warning</span>
                  Speculative Bluff Flagged
                </span>
              )}
            </div>
          )}

          <div className="studio-panel">
            <h3 style={{ fontSize: "0.95rem", fontWeight: 700 }}>Panel Assessment</h3>
            <p style={{ fontSize: "0.92rem", lineHeight: 1.6 }}>{scorecard.summary}</p>
          </div>

          <div className="feedback-columns">
            {Array.isArray(scorecard.what_worked) && scorecard.what_worked.length > 0 && (
              <div className="studio-panel">
                <h3 style={{ fontSize: "0.9rem", fontWeight: 700, color: "var(--accent-success)" }}>
                  What Worked
                </h3>
                <ul className="feedback-list">
                  {scorecard.what_worked.map((pt: string, i: number) => (
                    <li key={i}>{pt}</li>
                  ))}
                </ul>
              </div>
            )}

            {Array.isArray(scorecard.what_to_fix) && scorecard.what_to_fix.length > 0 && (
              <div className="studio-panel">
                <h3 style={{ fontSize: "0.9rem", fontWeight: 700, color: "var(--error)" }}>
                  What To Fix Next Time
                </h3>
                <ul className="feedback-list">
                  {scorecard.what_to_fix.map((pt: string, i: number) => (
                    <li key={i}>{pt}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {scorecard.model_defense && (
            <div className="studio-panel">
              <h3 style={{ fontSize: "0.92rem", fontWeight: 700, color: "var(--primary)" }}>
                9/10 Resume-Grounded Model Defense
              </h3>
              <p style={{ fontSize: "0.9rem", lineHeight: 1.65 }}>{scorecard.model_defense}</p>
            </div>
          )}

          {history.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "0.55rem" }}>
              <h3 style={{ fontSize: "0.92rem", fontWeight: 700 }}>Full 3-Turn Exchange</h3>
              {history.map((msg, i) => (
                <div
                  key={i}
                  className={`exchange-turn ${msg.role === "candidate" ? "exchange-turn-user" : ""}`}
                >
                  <div style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--on-surface-variant)", marginBottom: 3 }}>
                    {msg.role === "interviewer" ? "Panelist" : "Your Defense"}
                  </div>
                  {msg.content}
                </div>
              ))}
            </div>
          )}

          <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
            <button
              type="button"
              className="studio-btn studio-btn-primary"
              onClick={() => void launchHotSeat()}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                radar
              </span>
              Lock Next Fresh Angle
            </button>
            <button
              type="button"
              className="studio-btn studio-btn-secondary"
              onClick={handleClose}
            >
              Return to Practice Arena
            </button>
          </div>
        </div>
      )}

      {(error || voiceError) && (
        <p style={{ color: "var(--error)", fontSize: "0.86rem", maxWidth: "65ch", margin: "0 auto" }}>
          {error || voiceError}
        </p>
      )}
    </FocusStudioDialog>
  );
}
