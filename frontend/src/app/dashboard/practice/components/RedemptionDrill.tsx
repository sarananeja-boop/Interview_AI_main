"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { evaluateRedemptionDrill } from "@/lib/api";
import { useDrillVoice } from "../hooks/useDrillVoice";
import { playLockInChime } from "../utils/studioSound";
import FocusStudioDialog from "./FocusStudioDialog";

export interface UnresolvedWeakness {
  interview_id?: string;
  turn_number?: number;
  question: string;
  original_answer: string;
  issue: string;
  suggested_rewrite?: string;
  prior_score?: number;
  redeemed?: boolean;
}

interface RedemptionDrillProps {
  profileId: string;
  weaknesses: UnresolvedWeakness[];
  selectedIndex: number;
  isOpen: boolean;
  onSelectIndex: (idx: number) => void;
  onClose: () => void;
  onCompleted: () => void;
}

export default function RedemptionDrill({
  profileId,
  weaknesses,
  selectedIndex,
  isOpen,
  onSelectIndex,
  onClose,
  onCompleted,
}: RedemptionDrillProps) {
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [answer, setAnswer] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<any | null>(null);

  const startedAtRef = useRef<number | null>(null);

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

  useEffect(() => {
    if (!isOpen) {
      stopListening();
      stopSpeaking();
      return;
    }
    setAnswer("");
    setResult(null);
    setError("");
    startedAtRef.current = null;
  }, [isOpen, selectedIndex, stopListening, stopSpeaking]);

  const current = weaknesses[selectedIndex];
  const displayAnswer = interimText
    ? `${answer}${answer ? " " : ""}${interimText}`
    : answer;

  const handleSubmit = async () => {
    const combined = displayAnswer.trim();
    if (!current || !combined || submitting) return;
    stopListening();
    stopSpeaking();
    setError("");
    setSubmitting(true);
    const durationSec = startedAtRef.current
      ? Math.max(2, (performance.now() - startedAtRef.current) / 1000)
      : null;

    try {
      const res = await evaluateRedemptionDrill({
        profile_id: profileId,
        interview_id: current.interview_id,
        turn_number: current.turn_number,
        question: current.question,
        original_answer: current.original_answer,
        prior_issue: current.issue,
        new_answer: combined,
        duration_seconds: durationSec,
      });
      setAnswer(combined);
      setResult(res);
      if (res.redeemed || Number(res.score) >= 7) {
        playLockInChime(soundEnabled);
      }
      onCompleted();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Evaluation failed");
    } finally {
      setSubmitting(false);
    }
  };

  const handleClose = useCallback(() => {
    stopListening();
    stopSpeaking();
    onClose();
  }, [onClose, stopListening, stopSpeaking]);

  const newScore = result ? Number(result.score ?? 0) : null;
  const hasNext = selectedIndex + 1 < weaknesses.length;

  return (
    <FocusStudioDialog
      isOpen={isOpen}
      title="Redemption Round Studio"
      statusText={
        weaknesses.length > 0
          ? `Rep ${selectedIndex + 1} of ${weaknesses.length} · Beat 7.0+`
          : "Queue Empty"
      }
      soundEnabled={soundEnabled}
      onToggleSound={() => {
        if (soundEnabled) stopSpeaking();
        setSoundEnabled((v) => !v);
      }}
      onClose={handleClose}
    >
      {!current ? (
        <div className="studio-stage-center">
          <p className="roulette-caption">All queued interview weaknesses are cleared.</p>
          <p className="roulette-subcaption">
            Complete a Full Mock Interview and open its Evaluation Report to populate new Redemption Rounds.
          </p>
          <button type="button" className="studio-btn studio-btn-primary" onClick={handleClose}>
            Return to Practice Arena
          </button>
        </div>
      ) : (
        <div className="studio-stage-flow studio-reveal">
          <div className="redemption-split">
            {/* LEFT: PRIOR WEAK ANSWER REFERENCE */}
            <div className="studio-panel">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                <span className="drill-pill">Prior Interview Prompt</span>
                <button
                  type="button"
                  className="studio-btn studio-btn-secondary"
                  style={{ padding: "0.3rem 0.65rem", fontSize: "0.75rem" }}
                  onClick={() => (isSpeaking ? stopSpeaking() : speakPrompt(current.question))}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 15 }}>
                    {isSpeaking ? "stop" : "volume_up"}
                  </span>
                  {isSpeaking ? "Stop" : "Listen"}
                </button>
              </div>

              <h2 style={{ fontSize: "1.18rem", fontWeight: 600, lineHeight: 1.4, textWrap: "balance" }}>
                {current.question}
              </h2>

              <div style={{ padding: "0.75rem 0.9rem", borderRadius: 10, background: "var(--surface)", border: "var(--border-subtle)" }}>
                <div style={{ fontSize: "0.74rem", fontWeight: 700, color: "var(--error)", marginBottom: 4 }}>
                  Flagged Weakness
                </div>
                <p style={{ fontSize: "0.86rem", lineHeight: 1.5 }}>{current.issue}</p>
              </div>

              {current.original_answer && (
                <div style={{ fontSize: "0.84rem", color: "var(--on-surface-variant)", lineHeight: 1.55 }}>
                  <strong>Your Previous Attempt:</strong> &ldquo;{current.original_answer}&rdquo;
                </div>
              )}

              <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 4 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.76rem", color: "var(--on-surface-variant)" }}>
                  <span>Redemption Threshold</span>
                  <strong style={{ color: "var(--primary)", fontVariantNumeric: "tabular-nums" }}>
                    7.0 / 10 to Clear
                  </strong>
                </div>
                <div className="target-meter-track">
                  <div
                    className="target-meter-fill"
                    style={{
                      width: `${Math.min(100, Math.max(0, (newScore ?? 0) * 10))}%`,
                      background:
                        newScore != null && newScore >= 7
                          ? "var(--accent-success)"
                          : undefined,
                    }}
                  />
                  <div className="target-meter-marker" title="7.0 Redemption Threshold" />
                </div>
              </div>
            </div>

            {/* RIGHT: LIVE VOICE-FIRST REDEMPTION DELIVERY */}
            <div className="voice-dock">
              <div className="voice-dock-top">
                <button
                  type="button"
                  className={`voice-mic-cta ${isListening ? "voice-mic-cta-live" : ""}`}
                  disabled={submitting}
                  onClick={() => {
                    if (!startedAtRef.current && !isListening) {
                      startedAtRef.current = performance.now();
                    }
                    toggleListening();
                  }}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                    {isListening ? "mic_off" : "mic"}
                  </span>
                  {isListening ? "Stop Mic (Listening Live)" : "Speak Improved Answer"}
                </button>
                <span style={{ fontSize: "0.76rem", color: "var(--on-surface-variant)" }}>
                  Free browser mic · Editable below
                </span>
              </div>

              <textarea
                className="studio-textarea"
                rows={7}
                placeholder="Deliver a structured, metric-backed answer (or calm 'I don't know' pivot) to beat 7.0..."
                value={displayAnswer}
                onChange={(e) => {
                  if (!startedAtRef.current && e.target.value.trim()) {
                    startedAtRef.current = performance.now();
                  }
                  setAnswer(e.target.value);
                }}
                disabled={submitting}
              />

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="studio-btn studio-btn-primary"
                  onClick={handleSubmit}
                  disabled={!displayAnswer.trim() || submitting}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                    task_alt
                  </span>
                  {submitting ? "Grading Redemption..." : "Grade My Redemption"}
                </button>
                {hasNext && (
                  <button
                    type="button"
                    className="studio-btn studio-btn-secondary"
                    onClick={() => onSelectIndex(selectedIndex + 1)}
                    disabled={submitting}
                  >
                    Next Queued Answer
                  </button>
                )}
              </div>
            </div>
          </div>

          {result && (
            <div className="studio-stage-flow studio-reveal" style={{ paddingTop: "0.5rem" }}>
              <div className="score-grid">
                <div className="score-tile">
                  <div className="score-tile-label">New Score</div>
                  <div className="score-tile-val">{Number(result.score).toFixed(1)} / 10</div>
                </div>
                <div className="score-tile">
                  <div className="score-tile-label">Redemption Status</div>
                  <div
                    className="score-tile-val"
                    style={{
                      fontSize: "1.12rem",
                      color: result.redeemed ? "var(--accent-success)" : "var(--accent-warning)",
                    }}
                  >
                    {result.redeemed
                      ? "Weakness Cleared"
                      : result.improved
                        ? "Improved"
                        : "Needs Another Rep"}
                  </div>
                </div>
                <div className="score-tile">
                  <div className="score-tile-label">Fillers &amp; Pace</div>
                  <div className="score-tile-val" style={{ fontSize: "1.08rem" }}>
                    {result.speech_metrics?.filler_count ?? 0} fillers
                    {result.speech_metrics?.wpm ? ` · ${result.speech_metrics.wpm} WPM` : ""}
                  </div>
                </div>
              </div>

              <div className="studio-panel">
                <p style={{ fontSize: "0.92rem", lineHeight: 1.6 }}>
                  <strong>Coach Verdict:</strong> {result.verdict}
                </p>
                {result.bluff_detected && (
                  <p style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "0.86rem", color: "var(--error)", fontWeight: 600 }}>
                    <span className="material-symbols-outlined" style={{ fontSize: 17 }}>warning</span>
                    Bluff Warning: Speculative guessing detected instead of grounded proof or an honest pivot.
                  </p>
                )}
              </div>

              {result.model_answer && (
                <div className="studio-panel">
                  <h3 style={{ fontSize: "0.92rem", fontWeight: 700, color: "var(--primary)" }}>
                    9/10 Resume-Grounded Model Delivery
                  </h3>
                  <p style={{ fontSize: "0.9rem", lineHeight: 1.65 }}>{result.model_answer}</p>
                </div>
              )}
            </div>
          )}

          {(error || voiceError) && (
            <p style={{ color: "var(--error)", fontSize: "0.86rem" }}>{error || voiceError}</p>
          )}
        </div>
      )}
    </FocusStudioDialog>
  );
}
