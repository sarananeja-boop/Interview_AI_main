"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { evaluateRedemptionDrill } from "@/lib/api";
import { useDrillVoice } from "../hooks/useDrillVoice";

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
  initialInterviewId?: string | null;
  initialTurn?: number | null;
  onCompleted: () => void;
}

export default function RedemptionDrill({
  profileId,
  weaknesses,
  initialInterviewId,
  initialTurn,
  onCompleted,
}: RedemptionDrillProps) {
  const [selectedIdx, setSelectedIdx] = useState(0);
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

  // Pre-select matching weakness if deep-linked from Review Report
  useEffect(() => {
    if (!initialInterviewId || weaknesses.length === 0) return;
    const matchIdx = weaknesses.findIndex(
      (w) =>
        w.interview_id === initialInterviewId &&
        (initialTurn == null || w.turn_number === initialTurn)
    );
    if (matchIdx >= 0) setSelectedIdx(matchIdx);
  }, [initialInterviewId, initialTurn, weaknesses]);

  const current = weaknesses[selectedIdx];
  const displayAnswer = interimText ? `${answer}${answer ? " " : ""}${interimText}` : answer;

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
      onCompleted();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Evaluation failed");
    } finally {
      setSubmitting(false);
    }
  };

  if (weaknesses.length === 0) {
    return (
      <div className="drill-workspace">
        <h3 style={{ fontSize: "1.15rem", fontWeight: 700 }}>Redemption Round</h3>
        <p style={{ color: "var(--on-surface-variant)", fontSize: "0.92rem", lineHeight: 1.6 }}>
          No unresolved weak answers queued for this persona yet. Complete a mock interview and
          open your Evaluation Report — any flagged weak answers automatically appear here so
          you can re-attempt them and beat your old score.
        </p>
      </div>
    );
  }

  return (
    <div className="drill-workspace">
      <div>
        <h3 style={{ fontSize: "1.15rem", fontWeight: 700, marginBottom: 4 }}>
          Redemption Round — Beat Your Weakest Past Answers
        </h3>
        <p style={{ fontSize: "0.86rem", color: "var(--on-surface-variant)" }}>
          Score <strong>7.0+ / 10</strong> on a re-attempt to clear the weakness from your panel carry-forward queue.
        </p>
      </div>

      <div className="weakness-selector">
        {weaknesses.slice(0, 5).map((w, idx) => (
          <button
            key={`${w.interview_id || idx}-${w.turn_number || idx}`}
            className={`weakness-item ${idx === selectedIdx ? "weakness-item-active" : ""}`}
            onClick={() => {
              stopListening();
              stopSpeaking();
              setSelectedIdx(idx);
              setAnswer("");
              setResult(null);
              startedAtRef.current = null;
            }}
          >
            <div style={{ fontSize: "0.85rem", fontWeight: 600, color: "var(--on-surface)", marginBottom: 4 }}>
              {w.question}
            </div>
            <div style={{ fontSize: "0.78rem", color: "var(--error)" }}>
              Prior Flag: {w.issue}
            </div>
          </button>
        ))}
      </div>

      {current && (
        <div className="prompt-box">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
            <span style={{ fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase", color: "var(--primary)" }}>
              Interviewer Question
            </span>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => (isSpeaking ? stopSpeaking() : void speakPrompt(current.question))}
              style={{ padding: "0.2rem 0.55rem", fontSize: "0.74rem" }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 15 }}>
                {isSpeaking ? "stop" : "volume_up"}
              </span>
              {isSpeaking ? "Stop" : "Listen"}
            </button>
          </div>
          <p style={{ fontSize: "1.02rem", fontWeight: 600, marginBottom: 10 }}>
            {current.question}
          </p>
          {current.original_answer && (
            <p style={{ fontSize: "0.84rem", color: "var(--on-surface-variant)", fontStyle: "italic" }}>
              Your prior answer: &ldquo;{current.original_answer}&rdquo;
            </p>
          )}
        </div>
      )}

      <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, gap: "0.75rem", flexWrap: "wrap" }}>
          <label className="label" style={{ margin: 0, color: isListening ? "var(--primary)" : undefined }}>
            {isListening ? "● Listening via microphone..." : "Your Improved Delivery"}
          </label>
          <button
            type="button"
            className={`btn ${isListening ? "btn-primary" : "btn-secondary"}`}
            onClick={() => {
              if (!startedAtRef.current && !isListening) {
                startedAtRef.current = performance.now();
              }
              toggleListening();
            }}
            style={{
              padding: "0.42rem 0.9rem",
              fontSize: "0.82rem",
              background: isListening ? "#dc2626" : undefined,
              borderColor: isListening ? "#dc2626" : undefined,
              color: isListening ? "#fff" : undefined,
            }}
          >
            <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
              {isListening ? "mic_off" : "mic"}
            </span>
            {isListening ? "Stop Mic" : isConnecting ? "Starting Mic..." : "Speak Answer"}
          </button>
        </div>
        <textarea
          className="input"
          rows={5}
          placeholder="Click 'Speak Answer' or type a crisp, structured answer grounded in specific metrics..."
          value={displayAnswer}
          onChange={(e) => {
            if (!startedAtRef.current && e.target.value.trim()) {
              startedAtRef.current = performance.now();
            }
            setAnswer(e.target.value);
          }}
        />
      </div>

      {(error || voiceError) && (
        <p style={{ color: "var(--error)", fontSize: "0.85rem" }}>{error || voiceError}</p>
      )}

      <div style={{ display: "flex", gap: "0.75rem" }}>
        <button
          className="btn btn-primary"
          onClick={handleSubmit}
          disabled={!displayAnswer.trim() || submitting}
        >
          {submitting ? "Grading Re-Attempt..." : "Grade My Redemption"}
        </button>
      </div>

      {result && (
        <div style={{ display: "flex", flexDirection: "column", gap: "1rem", paddingTop: "0.5rem", borderTop: "var(--border-subtle)" }}>
          <div className="score-grid">
            <div className="score-tile">
              <div className="score-tile-label">New Score</div>
              <div className="score-tile-val">{Number(result.score).toFixed(1)} / 10</div>
            </div>
            <div className="score-tile">
              <div className="score-tile-label">Status</div>
              <div className="score-tile-val" style={{ fontSize: "1.1rem", color: result.redeemed ? "#16a34a" : "var(--accent-warning)" }}>
                {result.redeemed ? "Redeemed!" : result.improved ? "Improved" : "Needs Another Rep"}
              </div>
            </div>
            <div className="score-tile">
              <div className="score-tile-label">Fillers / Pace</div>
              <div className="score-tile-val" style={{ fontSize: "1.05rem" }}>
                {result.speech_metrics?.filler_count ?? 0} fillers
                {result.speech_metrics?.wpm ? ` · ${result.speech_metrics.wpm} WPM` : ""}
              </div>
            </div>
          </div>

          <p style={{ fontSize: "0.92rem", lineHeight: 1.6 }}>
            <strong>Verdict:</strong> {result.verdict}
          </p>

          {result.bluff_detected && (
            <p style={{ fontSize: "0.86rem", color: "var(--error)", fontWeight: 600 }}>
              ⚠ Bluff Warning: The evaluator detected speculative guessing instead of a clean factual answer or calm &ldquo;I don&apos;t know&rdquo; pivot.
            </p>
          )}

          {result.model_answer && (
            <div className="prompt-box">
              <div style={{ fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase", color: "var(--primary)", marginBottom: 4 }}>
                9/10 Resume-Grounded Model Delivery
              </div>
              <p style={{ fontSize: "0.9rem", lineHeight: 1.6 }}>{result.model_answer}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
