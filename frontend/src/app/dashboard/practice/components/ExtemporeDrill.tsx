"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { evaluateExtemporeDrill, getExtemporeTopic } from "@/lib/api";
import { LOCAL_PRIVACY_NOTE } from "@/lib/localAudioStore";
import { useDrillVoice } from "../hooks/useDrillVoice";

interface ExtemporeDrillProps {
  profileId: string | null;
  onCompleted: () => void;
}

type Phase = "idle" | "prep" | "speaking" | "review";

export default function ExtemporeDrill({
  profileId,
  onCompleted,
}: ExtemporeDrillProps) {
  const [style, setStyle] = useState<"fms" | "iim_indore" | "kira">("fms");
  const [phase, setPhase] = useState<Phase>("idle");
  const [topicData, setTopicData] = useState<{
    topic: string;
    category: string;
    context: string;
    prep_seconds: number;
    speak_seconds: number;
  } | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(30);
  const [transcript, setTranscript] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<any | null>(null);
  const [localReplayUrl, setLocalReplayUrl] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const speakStartedAtRef = useRef<number | null>(null);
  const transcriptRef = useRef("");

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
    profileId,
    onFinalTranscript: handleFinalTranscript,
  });

  useEffect(() => {
    transcriptRef.current = interimText ? `${transcript} ${interimText}`.trim() : transcript;
  }, [interimText, transcript]);

  const stopMedia = useCallback(() => {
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
  }, [stopListening]);

  useEffect(() => {
    return () => {
      stopMedia();
      if (localReplayUrl) URL.revokeObjectURL(localReplayUrl);
    };
  }, [localReplayUrl, stopMedia]);

  const startSpeakingPhase = useCallback(async (speakSecs: number) => {
    setPhase("speaking");
    setSecondsLeft(speakSecs);
    speakStartedAtRef.current = performance.now();
    chunksRef.current = [];
    setLocalReplayUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });

    // Local-only webcam + mic stream for on-device mirror & audio replay (NEVER uploaded)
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
            const blob = new Blob(chunksRef.current, { type: rec.mimeType || "audio/webm" });
            const url = URL.createObjectURL(blob);
            setLocalReplayUrl(url);
          }
        };
        rec.start(500);
      }
    } catch {
      /* webcam/mic unavailable — user can still type their structured speech */
    }

    // Start Deepgram Nova-2 live transcription (falls back to browser STT automatically)
    void startListening();
  }, [startListening]);

  const finishSpeakingAndGrade = useCallback(async () => {
    stopMedia();
    setPhase("review");
    if (!topicData) return;

    const finalText = transcriptRef.current.trim();
    if (finalText.length < 5) {
      setError("No speech captured yet — type or paste what you spoke below and click Grade Speech.");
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
      setResult(res);
      onCompleted();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Evaluation failed");
    } finally {
      setLoading(false);
    }
  }, [onCompleted, profileId, stopMedia, topicData]);

  // Countdown tick for Prep (30s) and Speaking (60-90s)
  useEffect(() => {
    if (phase !== "prep" && phase !== "speaking") return;
    const t = setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          if (phase === "prep" && topicData) {
            void startSpeakingPhase(topicData.speak_seconds);
          } else if (phase === "speaking") {
            void finishSpeakingAndGrade();
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [finishSpeakingAndGrade, phase, startSpeakingPhase, topicData]);

  const handleDrawTopic = async () => {
    stopMedia();
    setLoading(true);
    setError("");
    setResult(null);
    setTranscript("");
    try {
      const data = await getExtemporeTopic(profileId, style);
      setTopicData(data);
      setSecondsLeft(data.prep_seconds || 30);
      setPhase("prep");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not generate topic");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="drill-workspace">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "1rem", flexWrap: "wrap" }}>
        <div>
          <h3 style={{ fontSize: "1.15rem", fontWeight: 700, marginBottom: 4 }}>
            Timed Extempore / Video Essay Sprint
          </h3>
          <p style={{ fontSize: "0.86rem", color: "var(--on-surface-variant)" }}>
            Simulate FMS Delhi (30s think → 60s speak), IIM Indore, or Kira Talent single-take pressure.
          </p>
        </div>

        <div style={{ display: "flex", gap: "0.5rem" }}>
          {(
            [
              { id: "fms", label: "FMS (60s)" },
              { id: "iim_indore", label: "IIM Indore (90s)" },
              { id: "kira", label: "Kira Video (90s)" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              className={`btn ${style === opt.id ? "btn-primary" : "btn-secondary"}`}
              style={{ padding: "0.45rem 0.9rem", fontSize: "0.8rem" }}
              disabled={phase === "prep" || phase === "speaking"}
              onClick={() => setStyle(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="privacy-banner">
        <span className="material-symbols-outlined" style={{ fontSize: 18, color: "var(--primary)", flexShrink: 0 }}>
          lock
        </span>
        <span>{LOCAL_PRIVACY_NOTE}</span>
      </div>

      {phase === "idle" && (
        <div>
          <button className="btn btn-primary" onClick={handleDrawTopic} disabled={loading}>
            {loading ? "Drawing Fresh Topic..." : "Draw Extempore Topic & Start 30s Prep"}
          </button>
        </div>
      )}

      {topicData && phase !== "idle" && (
        <>
          <div className="prompt-box" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase", color: "var(--primary)", marginBottom: 4 }}>
                {topicData.category} · {phase === "prep" ? "PREP TIME — STRUCTURE HOOK + 2 PILLARS + CONCLUSION" : phase === "speaking" ? "SPEAKING LIVE" : "COMPLETED"}
              </div>
              <p style={{ fontSize: "1.1rem", fontWeight: 700 }}>{topicData.topic}</p>
            </div>
            {(phase === "prep" || phase === "speaking") && (
              <div className="timer-display" style={{ color: secondsLeft <= 10 ? "var(--error)" : "var(--primary)" }}>
                00:{String(secondsLeft).padStart(2, "0")}
              </div>
            )}
          </div>

          {phase === "prep" && (
            <div style={{ display: "flex", gap: "0.75rem", alignItems: "center" }}>
              <button
                className="btn btn-primary"
                onClick={() => void startSpeakingPhase(topicData.speak_seconds)}
              >
                Skip Prep &amp; Start Speaking Now
              </button>
              <span style={{ fontSize: "0.84rem", color: "var(--on-surface-variant)" }}>
                Tip: Pick 1 sharp opening line, 2 MECE points, and a 1-sentence conclusion.
              </span>
            </div>
          )}

          {phase === "speaking" && (
            <div className="extempore-grid">
              <div>
                <video ref={videoRef} className="extempore-cam" playsInline muted />
                <p style={{ fontSize: "0.75rem", color: "var(--outline)", marginTop: 6, textAlign: "center" }}>
                  Local mirror only — video never leaves your browser.
                </p>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                  <span style={{ fontSize: "0.78rem", fontWeight: 600, color: isListening ? "var(--primary)" : "var(--on-surface-variant)" }}>
                    {isListening ? "● Mic Live (Deepgram STT)" : "Mic Paused"}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={toggleListening}
                    style={{ padding: "0.3rem 0.7rem", fontSize: "0.76rem" }}
                  >
                    <span className="material-symbols-outlined" style={{ fontSize: 15 }}>
                      {isListening ? "mic_off" : "mic"}
                    </span>
                    {isListening ? "Pause Mic" : "Resume Mic"}
                  </button>
                </div>
                <textarea
                  className="input"
                  rows={6}
                  placeholder="Live voice transcript appears here (you may also type if mic is off)..."
                  value={interimText ? `${transcript}${transcript ? " " : ""}${interimText}` : transcript}
                  onChange={(e) => setTranscript(e.target.value)}
                />
                <button className="btn btn-primary" onClick={() => void finishSpeakingAndGrade()}>
                  Finish &amp; Grade My Extempore
                </button>
              </div>
            </div>
          )}

          {phase === "review" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              {localReplayUrl && (
                <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
                  <span style={{ fontSize: "0.82rem", fontWeight: 600 }}>Local Audio Self-Audit:</span>
                  <audio controls src={localReplayUrl} style={{ height: 34 }} />
                </div>
              )}

              {!result && !loading && (
                <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
                  <textarea
                    className="input"
                    rows={5}
                    placeholder="Edit or paste your extempore transcript to grade..."
                    value={transcript}
                    onChange={(e) => setTranscript(e.target.value)}
                  />
                  <button className="btn btn-primary" onClick={() => void finishSpeakingAndGrade()} style={{ alignSelf: "flex-start" }}>
                    Grade Speech
                  </button>
                </div>
              )}

              {loading && <p style={{ fontSize: "0.9rem", color: "var(--on-surface-variant)" }}>Evaluating MECE structure, pacing, and fillers...</p>}

              {result && (
                <>
                  <div className="score-grid">
                    <div className="score-tile">
                      <div className="score-tile-label">Overall</div>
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
                      <div className="score-tile-label">Pace / Fillers</div>
                      <div className="score-tile-val" style={{ fontSize: "1.05rem" }}>
                        {result.speech_metrics?.wpm ? `${result.speech_metrics.wpm} WPM` : "Typed"} · {result.speech_metrics?.filler_count ?? 0} fillers
                      </div>
                    </div>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", fontSize: "0.9rem", lineHeight: 1.55 }}>
                    <p><strong>Opening Hook:</strong> {result.opening_hook_feedback}</p>
                    <p><strong>MECE Structure:</strong> {result.mece_structure_feedback}</p>
                    <p><strong>Conclusion:</strong> {result.conclusion_feedback}</p>
                  </div>

                  {Array.isArray(result.improved_outline) && result.improved_outline.length > 0 && (
                    <div className="prompt-box">
                      <div style={{ fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase", color: "var(--primary)", marginBottom: 6 }}>
                        9/10 Timed Outline
                      </div>
                      <ul style={{ paddingLeft: "1.2rem", display: "flex", flexDirection: "column", gap: 4, fontSize: "0.88rem" }}>
                        {result.improved_outline.map((pt: string, i: number) => (
                          <li key={i}>{pt}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <button className="btn btn-secondary" onClick={handleDrawTopic} style={{ alignSelf: "flex-start" }}>
                    Draw Another Topic
                  </button>
                </>
              )}
            </div>
          )}
        </>
      )}

      {(error || voiceError) && (
        <p style={{ color: "var(--error)", fontSize: "0.85rem" }}>{error || voiceError}</p>
      )}
    </div>
  );
}
