"use client";

import { useRef, useState } from "react";
import { respondProfileDefenseDrill, startProfileDefenseDrill } from "@/lib/api";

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

export default function ProfileDefenseDrill({
  profileId,
  modeInfo,
  onCompleted,
}: ProfileDefenseDrillProps) {
  const [focusMode, setFocusMode] = useState(modeInfo.mode);
  const [history, setHistory] = useState<{ role: string; content: string }[]>([]);
  const [answer, setAnswer] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [scorecard, setScorecard] = useState<any | null>(null);
  const [turnNumber, setTurnNumber] = useState(0);

  const startedAtRef = useRef<number | null>(null);

  const handleStart = async () => {
    setLoading(true);
    setError("");
    setScorecard(null);
    setAnswer("");
    setTurnNumber(0);
    startedAtRef.current = null;
    try {
      const data = await startProfileDefenseDrill(profileId);
      setFocusMode(data.focus_mode);
      setHistory([{ role: "interviewer", content: data.opening_question }]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not start drill");
    } finally {
      setLoading(false);
    }
  };

  const handleSend = async () => {
    if (!answer.trim() || loading) return;
    const text = answer.trim();
    const durationSec = startedAtRef.current
      ? Math.max(2, (performance.now() - startedAtRef.current) / 1000)
      : null;

    setLoading(true);
    setError("");
    const currentHist = [...history];
    setHistory([...currentHist, { role: "candidate", content: text }]);
    setAnswer("");
    startedAtRef.current = null;

    try {
      const res = await respondProfileDefenseDrill({
        profile_id: profileId,
        focus_mode: focusMode,
        history: currentHist,
        answer: text,
        duration_seconds: durationSec,
      });
      setTurnNumber(res.turn_number || turnNumber + 1);
      if (res.completed) {
        setScorecard(res.scorecard);
        onCompleted();
      } else if (res.followup_question) {
        setHistory((prev) => [
          ...prev,
          { role: "interviewer", content: res.followup_question },
        ]);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to submit turn");
    } finally {
      setLoading(false);
    }
  };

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
        <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
          {modeInfo.badges.map((b) => (
            <span key={b} className="drill-pill">{b}</span>
          ))}
        </div>
      </div>

      {history.length === 0 ? (
        <div>
          <p style={{ fontSize: "0.88rem", color: "var(--on-surface-variant)", marginBottom: "1rem", lineHeight: 1.55 }}>
            3 sharp back-to-back panel turns tailored automatically to your uploaded CV. Tests calm
            ownership (Acknowledge → Action → Proof), business-metric depth, and anti-bluff composure.
          </p>
          <button className="btn btn-primary" onClick={handleStart} disabled={loading}>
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
              <div style={{ fontSize: "0.7rem", fontWeight: 700, textTransform: "uppercase", color: "var(--outline)", marginBottom: 4 }}>
                {msg.role === "interviewer" ? "Panelist" : "Your Defense"}
              </div>
              {msg.content}
            </div>
          ))}

          {!scorecard && (
            <div style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
              <textarea
                className="input"
                rows={4}
                placeholder={`Turn ${Math.min(3, turnNumber + 1)} of 3 — respond concisely with evidence, no excuses...`}
                value={answer}
                onChange={(e) => {
                  if (!startedAtRef.current && e.target.value.trim()) {
                    startedAtRef.current = performance.now();
                  }
                  setAnswer(e.target.value);
                }}
                disabled={loading}
              />
              <button
                className="btn btn-primary"
                onClick={handleSend}
                disabled={!answer.trim() || loading}
                style={{ alignSelf: "flex-start" }}
              >
                {loading
                  ? "Panelist Reviewing..."
                  : turnNumber >= 2
                    ? "Submit Final Turn & Get Scorecard"
                    : "Submit Answer"}
              </button>
            </div>
          )}

          {scorecard && (
            <div style={{ display: "flex", flexDirection: "column", gap: "1rem", paddingTop: "0.75rem", borderTop: "var(--border-subtle)" }}>
              <div className="score-grid">
                <div className="score-tile">
                  <div className="score-tile-label">Overall</div>
                  <div className="score-tile-val">{Number(scorecard.overall_score).toFixed(1)} / 10</div>
                </div>
                <div className="score-tile">
                  <div className="score-tile-label">Ownership</div>
                  <div className="score-tile-val">{Number(scorecard.ownership_score).toFixed(1)}</div>
                </div>
                <div className="score-tile">
                  <div className="score-tile-label">Depth</div>
                  <div className="score-tile-val">{Number(scorecard.depth_score).toFixed(1)}</div>
                </div>
                <div className="score-tile">
                  <div className="score-tile-label">Composure</div>
                  <div className="score-tile-val">{Number(scorecard.composure_score).toFixed(1)}</div>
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

              <p style={{ fontSize: "0.92rem", lineHeight: 1.6 }}>{scorecard.summary}</p>

              {scorecard.model_defense && (
                <div className="prompt-box">
                  <div style={{ fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase", color: "var(--primary)", marginBottom: 4 }}>
                    9/10 Resume-Grounded Model Defense
                  </div>
                  <p style={{ fontSize: "0.9rem", lineHeight: 1.6 }}>{scorecard.model_defense}</p>
                </div>
              )}

              <button className="btn btn-secondary" onClick={handleStart} style={{ alignSelf: "flex-start" }}>
                Run Another 3-Turn Grill
              </button>
            </div>
          )}
        </div>
      )}

      {error && <p style={{ color: "var(--error)", fontSize: "0.85rem" }}>{error}</p>}
    </div>
  );
}
