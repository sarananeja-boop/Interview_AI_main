"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { evaluateExtemporeDrill, getExtemporeTopic } from "@/lib/api";
import { LOCAL_PRIVACY_NOTE } from "@/lib/localAudioStore";
import { useDrillVoice } from "../hooks/useDrillVoice";
import {
  playCountdownPulse,
  playLockInChime,
  playRouletteTick,
} from "../utils/studioSound";
import FocusStudioDialog from "./FocusStudioDialog";

export type ExtemporeStyle = "fms" | "iim_indore" | "kira";

interface ExtemporeDrillProps {
  profileId: string | null;
  isOpen: boolean;
  style: ExtemporeStyle;
  prepSeconds: 60 | 30;
  onClose: () => void;
  onCompleted: () => void;
}

type Phase = "spinning" | "prep" | "speaking" | "review";

const WHEEL_SEGMENTS = [
  "I", "II", "III", "IV", "V", "VI",
  "VII", "VIII", "IX", "X", "XI", "XII",
];

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function buildWheelWedgePath(index: number, total: number, radius: number): string {
  const step = (2 * Math.PI) / total;
  const startAngle = index * step - Math.PI / 2;
  const endAngle = startAngle + step;
  const cx = radius;
  const cy = radius;
  const x1 = cx + radius * Math.cos(startAngle);
  const y1 = cy + radius * Math.sin(startAngle);
  const x2 = cx + radius * Math.cos(endAngle);
  const y2 = cy + radius * Math.sin(endAngle);
  return `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${radius} ${radius} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
}

export default function ExtemporeDrill({
  profileId,
  isOpen,
  style,
  prepSeconds,
  onClose,
  onCompleted,
}: ExtemporeDrillProps) {
  const [phase, setPhase] = useState<Phase>("spinning");
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [topicData, setTopicData] = useState<{
    topic: string;
    category: string;
    context: string;
    speak_seconds: number;
  } | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(prepSeconds);
  const [totalPhaseSeconds, setTotalPhaseSeconds] = useState<number>(prepSeconds);
  const [transcript, setTranscript] = useState("");
  const [hookNote, setHookNote] = useState("");
  const [pillarsNote, setPillarsNote] = useState("");
  const [closeNote, setCloseNote] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<any | null>(null);
  const [localReplayUrl, setLocalReplayUrl] = useState<string | null>(null);

  const wheelRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const speakStartedAtRef = useRef<number | null>(null);
  const transcriptRef = useRef("");
  const soundEnabledRef = useRef(soundEnabled);
  const spinTimersRef = useRef<number[]>([]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  const handleFinalTranscript = useCallback((chunk: string) => {
    setTranscript((prev) => (prev ? `${prev} ${chunk}` : chunk));
  }, []);

  const {
    isListening,
    interimText,
    voiceError,
    startListening,
    stopListening,
    toggleListening,
  } = useDrillVoice({
    onFinalTranscript: handleFinalTranscript,
  });

  useEffect(() => {
    transcriptRef.current = interimText ? `${transcript} ${interimText}`.trim() : transcript;
  }, [interimText, transcript]);

  const clearSpinTimers = useCallback(() => {
    spinTimersRef.current.forEach((id) => window.clearTimeout(id));
    spinTimersRef.current = [];
  }, []);

  const stopMedia = useCallback(() => {
    clearSpinTimers();
    stopListening();
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      try {
        recorderRef.current.stop();
      } catch {
        /* ignore */
      }
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, [clearSpinTimers, stopListening]);

  useEffect(() => {
    return () => {
      stopMedia();
      if (localReplayUrl) URL.revokeObjectURL(localReplayUrl);
    };
  }, [localReplayUrl, stopMedia]);

  const spinAndDrawTopic = useCallback(async () => {
    stopMedia();
    setPhase("spinning");
    setError("");
    setResult(null);
    setTopicData(null);
    setTranscript("");
    setHookNote("");
    setPillarsNote("");
    setCloseNote("");
    setLocalReplayUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const minSpinMs = reducedMotion ? 220 : 2350;
    const started = performance.now();

    // Start WAAPI wheel deceleration animation + decelerating mechanical ticks
    if (!reducedMotion && wheelRef.current) {
      const targetSlot = Math.floor(Math.random() * WHEEL_SEGMENTS.length);
      const finalDeg = 1440 + targetSlot * 30 + 15;
      wheelRef.current.getAnimations().forEach((a) => a.cancel());
      wheelRef.current.animate(
        [
          { transform: "rotate(0deg)" },
          { transform: `rotate(${finalDeg}deg)` },
        ],
        {
          duration: minSpinMs,
          easing: "cubic-bezier(0.12, 0.85, 0.18, 1)",
          fill: "forwards",
        }
      );

      // 14 decelerating mechanical detent ticks matching wheel slowdown
      const tickOffsets = [
        80, 170, 270, 380, 505, 645, 800, 975, 1170, 1385, 1620, 1870, 2110,
      ];
      tickOffsets.forEach((ms, idx) => {
        const tid = window.setTimeout(() => {
          playRouletteTick(soundEnabledRef.current, 0.92 + (idx % 3) * 0.06);
        }, ms);
        spinTimersRef.current.push(tid);
      });
    }

    try {
      const data = await getExtemporeTopic(profileId, style);
      const elapsed = performance.now() - started;
      const remaining = Math.max(0, minSpinMs - elapsed);
      if (remaining > 0) {
        await new Promise((resolve) => {
          const tid = window.setTimeout(resolve, remaining);
          spinTimersRef.current.push(tid);
        });
      }

      playLockInChime(soundEnabledRef.current);
      setTopicData({
        topic: data.topic,
        category: data.category || "Extempore",
        context: data.context || "",
        speak_seconds: data.speak_seconds || (style === "fms" ? 60 : 90),
      });
      setTotalPhaseSeconds(prepSeconds);
      setSecondsLeft(prepSeconds);
      setPhase("prep");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not draw extempore topic");
      setPhase("review");
    }
  }, [prepSeconds, profileId, stopMedia, style]);

  // Auto-launch spin every time the Focus Studio opens
  useEffect(() => {
    if (isOpen) {
      void spinAndDrawTopic();
    } else {
      stopMedia();
    }
  }, [isOpen, spinAndDrawTopic, stopMedia]);

  const startSpeakingPhase = useCallback(
    async (speakSecs: number) => {
      setPhase("speaking");
      setTotalPhaseSeconds(speakSecs);
      setSecondsLeft(speakSecs);
      speakStartedAtRef.current = performance.now();
      chunksRef.current = [];
      setLocalReplayUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });

      // Local-only webcam mirror + local audio self-audit recording (NEVER uploaded)
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
          audio: true,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }

        if (typeof MediaRecorder !== "undefined") {
          const audioOnlyStream = new MediaStream(stream.getAudioTracks());
          const rec = new MediaRecorder(audioOnlyStream);
          recorderRef.current = rec;
          rec.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
          };
          rec.onstop = () => {
            if (chunksRef.current.length > 0) {
              const blob = new Blob(chunksRef.current, {
                type: rec.mimeType || "audio/webm",
              });
              setLocalReplayUrl(URL.createObjectURL(blob));
            }
          };
          rec.start(500);
        }
      } catch {
        /* Camera/mic unavailable — user can still speak/type */
      }

      // Zero-cost browser SpeechRecognition for live transcript
      startListening();
    },
    [startListening]
  );

  const finishSpeakingAndGrade = useCallback(async () => {
    stopMedia();
    setPhase("review");
    if (!topicData) return;

    const finalText = transcriptRef.current.trim();
    if (finalText.length < 5) {
      setError(
        "No speech captured yet — type or paste what you delivered below and click Grade Speech."
      );
      return;
    }

    const durationSec = speakStartedAtRef.current
      ? Math.max(5, (performance.now() - speakStartedAtRef.current) / 1000)
      : topicData.speak_seconds;

    setLoading(true);
    setError("");
    try {
      const res = await evaluateExtemporeDrill({
        profile_id: profileId,
        topic: topicData.topic,
        transcript: finalText,
        duration_seconds: durationSec,
      });
      setTranscript(finalText);
      setResult(res);
      onCompleted();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Evaluation failed");
    } finally {
      setLoading(false);
    }
  }, [onCompleted, profileId, stopMedia, topicData]);

  // Countdown tick for Prep and Speaking stages
  useEffect(() => {
    if (!isOpen || (phase !== "prep" && phase !== "speaking")) return;
    const interval = window.setInterval(() => {
      setSecondsLeft((prev) => {
        const next = prev - 1;
        if (next > 0 && next <= 5) {
          playCountdownPulse(soundEnabledRef.current, false);
        }
        if (next <= 0) {
          playCountdownPulse(soundEnabledRef.current, true);
          if (phase === "prep" && topicData) {
            void startSpeakingPhase(topicData.speak_seconds);
          } else if (phase === "speaking") {
            void finishSpeakingAndGrade();
          }
          return 0;
        }
        return next;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [finishSpeakingAndGrade, isOpen, phase, startSpeakingPhase, topicData]);

  const handleClose = useCallback(() => {
    stopMedia();
    onClose();
  }, [onClose, stopMedia]);

  const phaseLabel =
    phase === "spinning"
      ? "Spinning Blind Roulette"
      : phase === "prep"
        ? `Prep · ${formatClock(secondsLeft)}`
        : phase === "speaking"
          ? `Speaking Live · ${formatClock(secondsLeft)}`
          : "Debrief & Self-Audit";

  const progressRatio =
    totalPhaseSeconds > 0 ? Math.max(0, Math.min(1, secondsLeft / totalPhaseSeconds)) : 0;

  const timerToneClass =
    secondsLeft <= 10
      ? "studio-timer-urgent"
      : secondsLeft <= 20
        ? "studio-timer-warn"
        : "";

  const displayTranscript = interimText
    ? `${transcript}${transcript ? " " : ""}${interimText}`
    : transcript;

  return (
    <FocusStudioDialog
      isOpen={isOpen}
      title="Extempore Roulette Studio"
      statusText={phaseLabel}
      soundEnabled={soundEnabled}
      onToggleSound={() => setSoundEnabled((v) => !v)}
      onClose={handleClose}
    >
      {/* ACT 1: BLIND MYSTERY ROULETTE */}
      {phase === "spinning" && (
        <div className="studio-stage-center">
          <div className="roulette-stage" aria-label="Spinning blind topic roulette">
            <div className="roulette-pointer" aria-hidden="true" />
            <div ref={wheelRef} className="roulette-wheel-wrap">
              <svg viewBox="0 0 280 280" width="280" height="280" aria-hidden="true">
                {WHEEL_SEGMENTS.map((numeral, idx) => {
                  const isEven = idx % 2 === 0;
                  const angleDeg = idx * 30 + 15 - 90;
                  const rad = (angleDeg * Math.PI) / 180;
                  const tx = 140 + 98 * Math.cos(rad);
                  const ty = 140 + 98 * Math.sin(rad);
                  return (
                    <g key={numeral}>
                      <path
                        d={buildWheelWedgePath(idx, WHEEL_SEGMENTS.length, 140)}
                        fill={isEven ? "#154539" : "#1f352e"}
                        stroke="rgba(188, 237, 220, 0.28)"
                        strokeWidth="1.2"
                      />
                      <text
                        x={tx}
                        y={ty}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill={isEven ? "#bceddc" : "#d8c7a8"}
                        fontSize="11"
                        fontWeight="700"
                        letterSpacing="0.08em"
                      >
                        {numeral}
                      </text>
                    </g>
                  );
                })}
                <circle
                  cx="140"
                  cy="140"
                  r="137"
                  fill="none"
                  stroke="#a0d1c0"
                  strokeOpacity="0.45"
                  strokeWidth="2.5"
                />
              </svg>
            </div>
            <div className="roulette-hub">
              <span className="material-symbols-outlined" style={{ fontSize: 28 }}>
                casino
              </span>
            </div>
          </div>

          <p className="roulette-caption">Drawing an unseen blind extempore prompt...</p>
          <p className="roulette-subcaption">
            Topics stay sealed until the wheel locks in. You will get {prepSeconds} seconds to outline
            your hook, two MECE pillars, and closing line.
          </p>
        </div>
      )}

      {/* ACT 2: TOPIC LOCK-IN & PREP STAGE */}
      {phase === "prep" && topicData && (
        <div className="studio-stage-flow studio-reveal">
          <div className="topic-hero-card">
            <div style={{ flex: 1 }}>
              <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", marginBottom: 8, flexWrap: "wrap" }}>
                <span className="drill-pill">{topicData.category}</span>
                <span style={{ fontSize: "0.8rem", color: "var(--on-surface-variant)" }}>
                  {prepSeconds}s Prep · {topicData.speak_seconds}s Live Speech
                </span>
              </div>
              <h2 className="topic-hero-text">{topicData.topic}</h2>
            </div>
            <div style={{ textAlign: "right" }}>
              <div className={`studio-timer-readout ${timerToneClass}`}>
                {formatClock(secondsLeft)}
              </div>
              <div style={{ fontSize: "0.76rem", color: "var(--on-surface-variant)", marginTop: 4 }}>
                Prep Countdown
              </div>
            </div>
          </div>

          <div className="timer-bar-track" aria-hidden="true">
            <div
              className="timer-bar-fill"
              style={{
                transform: `scaleX(${progressRatio})`,
                backgroundColor: secondsLeft <= 10 ? "var(--error)" : undefined,
              }}
            />
          </div>

          <div className="scratchpad-grid">
            <div className="scratchpad-field">
              <label htmlFor="extempore-hook">1. Opening Hook / Stance</label>
              <input
                id="extempore-hook"
                type="text"
                placeholder="One crisp framing line or thesis..."
                value={hookNote}
                onChange={(e) => setHookNote(e.target.value)}
                autoFocus
              />
            </div>
            <div className="scratchpad-field">
              <label htmlFor="extempore-pillars">2. Two MECE Pillars</label>
              <input
                id="extempore-pillars"
                type="text"
                placeholder="Economic vs. Social · Short-term vs. Long-term..."
                value={pillarsNote}
                onChange={(e) => setPillarsNote(e.target.value)}
              />
            </div>
            <div className="scratchpad-field">
              <label htmlFor="extempore-close">3. Crisp Closing Line</label>
              <input
                id="extempore-close"
                type="text"
                placeholder="Memorable takeaway before the buzzer..."
                value={closeNote}
                onChange={(e) => setCloseNote(e.target.value)}
              />
            </div>
          </div>

          <div className="studio-privacy-strip">
            <span className="material-symbols-outlined" style={{ fontSize: 17, color: "var(--primary)", flexShrink: 0 }}>
              lock
            </span>
            <span>{LOCAL_PRIVACY_NOTE}</span>
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
            <button
              type="button"
              className="studio-btn studio-btn-secondary"
              onClick={() => void spinAndDrawTopic()}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                refresh
              </span>
              Re-Spin Blind Wheel
            </button>
            <button
              type="button"
              className="studio-btn studio-btn-primary"
              onClick={() => void startSpeakingPhase(topicData.speak_seconds)}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                mic
              </span>
              Ready Early — Start Speaking Now
            </button>
          </div>
        </div>
      )}

      {/* ACT 3: LIVE BROADCAST SPEAKING STAGE */}
      {phase === "speaking" && topicData && (
        <div className="studio-stage-flow studio-reveal">
          <div className="topic-hero-card">
            <div style={{ flex: 1 }}>
              <h2 className="topic-hero-text">{topicData.topic}</h2>
              {(hookNote || pillarsNote || closeNote) && (
                <p style={{ fontSize: "0.82rem", color: "var(--on-surface-variant)", marginTop: 8 }}>
                  <strong>Your Cue Card:</strong>{" "}
                  {[hookNote, pillarsNote, closeNote].filter(Boolean).join(" · ")}
                </p>
              )}
            </div>
            <div style={{ textAlign: "right" }}>
              <div className={`studio-timer-readout ${timerToneClass}`}>
                {formatClock(secondsLeft)}
              </div>
              <div style={{ fontSize: "0.76rem", color: "var(--on-surface-variant)", marginTop: 4 }}>
                Remaining Speech Time
              </div>
            </div>
          </div>

          <div className="timer-bar-track" aria-hidden="true">
            <div
              className="timer-bar-fill"
              style={{
                transform: `scaleX(${progressRatio})`,
                backgroundColor: secondsLeft <= 10 ? "var(--error)" : undefined,
              }}
            />
          </div>

          <div className="broadcast-grid">
            <div style={{ display: "flex", flexDirection: "column", gap: "0.7rem" }}>
              <div className="broadcast-cam-frame">
                <video ref={videoRef} className="broadcast-cam-video" playsInline muted />
                <div className="on-air-badge">
                  <span className="on-air-dot" aria-hidden="true" />
                  ON AIR · LOCAL
                </div>
              </div>
              <div className="studio-privacy-strip">
                <span className="material-symbols-outlined" style={{ fontSize: 16, color: "var(--primary)", flexShrink: 0 }}>
                  lock
                </span>
                <span>Local mirror &amp; audio replay only — never uploaded or used for AI training.</span>
              </div>
            </div>

            <div className="voice-dock">
              <div className="voice-dock-top">
                <button
                  type="button"
                  className={`voice-mic-cta ${isListening ? "voice-mic-cta-live" : ""}`}
                  onClick={toggleListening}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                    {isListening ? "mic_off" : "mic"}
                  </span>
                  {isListening ? "Mic Capturing (Click to Pause)" : "Resume Browser Mic"}
                </button>
                <span style={{ fontSize: "0.76rem", color: "var(--on-surface-variant)" }}>
                  Free on-browser voice capture
                </span>
              </div>

              <textarea
                className="studio-textarea"
                rows={6}
                placeholder="Live voice transcript appears here as you speak (editable anytime)..."
                value={displayTranscript}
                onChange={(e) => setTranscript(e.target.value)}
              />

              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="studio-btn studio-btn-primary"
                  onClick={() => void finishSpeakingAndGrade()}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                    stop_circle
                  </span>
                  Finish &amp; Grade My Extempore
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ACT 4: STUDIO DEBRIEF SCORECARD */}
      {phase === "review" && (
        <div className="studio-stage-flow studio-reveal">
          {topicData && (
            <div className="studio-panel">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.75rem" }}>
                <h2 style={{ fontSize: "1.2rem", fontWeight: 600 }}>{topicData.topic}</h2>
                <span className="drill-pill">{topicData.category}</span>
              </div>
              {localReplayUrl && (
                <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
                  <span style={{ fontSize: "0.82rem", fontWeight: 600, color: "var(--on-surface-variant)" }}>
                    On-Device Audio Self-Audit:
                  </span>
                  <audio controls src={localReplayUrl} style={{ height: 34 }} />
                </div>
              )}
            </div>
          )}

          {!result && !loading && topicData && (
            <div className="voice-dock">
              <textarea
                className="studio-textarea"
                rows={5}
                placeholder="Edit or paste your extempore speech to grade..."
                value={transcript}
                onChange={(e) => setTranscript(e.target.value)}
              />
              <div>
                <button
                  type="button"
                  className="studio-btn studio-btn-primary"
                  onClick={() => void finishSpeakingAndGrade()}
                >
                  Grade Speech
                </button>
              </div>
            </div>
          )}

          {loading && (
            <div className="studio-panel">
              <p style={{ color: "var(--on-surface-variant)" }}>
                Grading MECE structure, opening hook, pacing, and filler density...
              </p>
            </div>
          )}

          {result && (
            <>
              <div className="score-grid">
                <div className="score-tile">
                  <div className="score-tile-label">Overall Score</div>
                  <div className="score-tile-val">{Number(result.overall_score).toFixed(1)} / 10</div>
                </div>
                <div className="score-tile">
                  <div className="score-tile-label">MECE Structure</div>
                  <div className="score-tile-val">{Number(result.structure_score).toFixed(1)}</div>
                </div>
                <div className="score-tile">
                  <div className="score-tile-label">Clarity</div>
                  <div className="score-tile-val">{Number(result.clarity_score).toFixed(1)}</div>
                </div>
                <div className="score-tile">
                  <div className="score-tile-label">Pace &amp; Fillers</div>
                  <div className="score-tile-val" style={{ fontSize: "1.1rem" }}>
                    {result.speech_metrics?.wpm ? `${result.speech_metrics.wpm} WPM` : "Typed"} ·{" "}
                    {result.speech_metrics?.filler_count ?? 0} fillers
                  </div>
                </div>
              </div>

              <div className="studio-panel" style={{ fontSize: "0.9rem", lineHeight: 1.6 }}>
                <p><strong>Opening Hook:</strong> {result.opening_hook_feedback}</p>
                <p><strong>MECE Structure:</strong> {result.mece_structure_feedback}</p>
                <p><strong>Conclusion:</strong> {result.conclusion_feedback}</p>
              </div>

              {Array.isArray(result.improved_outline) && result.improved_outline.length > 0 && (
                <div className="studio-panel">
                  <h3 style={{ fontSize: "0.95rem", fontWeight: 700, color: "var(--primary)" }}>
                    9/10 Timed Outline
                  </h3>
                  <ul className="feedback-list">
                    {result.improved_outline.map((pt: string, i: number) => (
                      <li key={i}>{pt}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="studio-btn studio-btn-primary"
                  onClick={() => void spinAndDrawTopic()}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                    casino
                  </span>
                  Spin Next Blind Topic
                </button>
                <button
                  type="button"
                  className="studio-btn studio-btn-secondary"
                  onClick={handleClose}
                >
                  Return to Practice Arena
                </button>
              </div>
            </>
          )}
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
