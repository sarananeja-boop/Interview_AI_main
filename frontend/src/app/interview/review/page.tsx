"use client";
import SettingsModal from "@/app/components/SettingsModal";
import { useEffect, useRef, useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { getEvaluation, ensureAuth, getUser } from "@/lib/api";
import {
  clearInterviewLocalAudios,
  listLocalTurnAudios,
  LOCAL_PRIVACY_NOTE,
} from "@/lib/localAudioStore";

import ThemeToggle from "../../components/ThemeToggle";
import AppSidebar from "@/app/components/AppSidebar";
interface DimensionScore {
  dimension: string;
  score: number;
  reasoning: string;
}

function ReviewContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const interviewId = searchParams.get("id");

  const [evaluation, setEvaluation] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [verbosity, setVerbosity] = useState<"detailed" | "concise">("detailed");
  const [expandAllDetails, setExpandAllDetails] = useState(false);
  const [error, setError] = useState("");
  const [activeTab, setActiveTab] = useState<"overview" | "coaching" | "speech" | "roadmap">("overview");
  const [localClips, setLocalClips] = useState<Record<number, Blob>>({});
  const [playingTurn, setPlayingTurn] = useState<number | null>(null);
  const replayAudioRef = useRef<HTMLAudioElement | null>(null);
  const replayUrlRef = useRef<string | null>(null);
  const user = getUser();

  useEffect(() => {
    if (!interviewId) return;
    listLocalTurnAudios(interviewId).then(setLocalClips).catch(() => {});
    return () => {
      if (replayAudioRef.current) {
        replayAudioRef.current.pause();
        replayAudioRef.current = null;
      }
      if (replayUrlRef.current) {
        URL.revokeObjectURL(replayUrlRef.current);
        replayUrlRef.current = null;
      }
    };
  }, [interviewId]);

  const togglePlayLocalClip = (turnNumber: number) => {
    const blob = localClips[turnNumber];
    if (!blob) return;

    if (playingTurn === turnNumber && replayAudioRef.current) {
      replayAudioRef.current.pause();
      replayAudioRef.current = null;
      if (replayUrlRef.current) {
        URL.revokeObjectURL(replayUrlRef.current);
        replayUrlRef.current = null;
      }
      setPlayingTurn(null);
      return;
    }

    if (replayAudioRef.current) {
      replayAudioRef.current.pause();
      replayAudioRef.current = null;
    }
    if (replayUrlRef.current) {
      URL.revokeObjectURL(replayUrlRef.current);
    }

    const url = URL.createObjectURL(blob);
    replayUrlRef.current = url;
    const audio = new Audio(url);
    replayAudioRef.current = audio;
    setPlayingTurn(turnNumber);

    const done = () => {
      setPlayingTurn(null);
      replayAudioRef.current = null;
      if (replayUrlRef.current === url) {
        URL.revokeObjectURL(url);
        replayUrlRef.current = null;
      }
    };
    audio.onended = done;
    audio.onerror = done;
    audio.play().catch(done);
  };

  const handleClearLocalClips = async () => {
    if (!interviewId) return;
    if (replayAudioRef.current) {
      replayAudioRef.current.pause();
      replayAudioRef.current = null;
    }
    setPlayingTurn(null);
    await clearInterviewLocalAudios(interviewId);
    setLocalClips({});
  };

  useEffect(() => {
    const readSettings = () => {
      if (typeof window === "undefined") return;
      const saved = localStorage.getItem("app_settings");
      if (!saved) return;
      try {
        const parsed = JSON.parse(saved);
        setVerbosity(parsed.verbosity === "concise" ? "concise" : "detailed");
      } catch {
        /* ignore */
      }
    };
    readSettings();
    window.addEventListener("settingsChanged", readSettings);
    return () => window.removeEventListener("settingsChanged", readSettings);
  }, []);

  useEffect(() => {
    async function init() {
      await ensureAuth();
      if (!interviewId) return;

      getEvaluation(interviewId)
        .then((data) => {
          setEvaluation(data);
          setLoading(false);
        })
        .catch((err: unknown) => {
          setError(err instanceof Error ? err.message : "Failed to load evaluation");
          setLoading(false);
        });
    }
    init();
  }, [interviewId, router]);

  const formatDimension = (d: string) => d.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

  const getScoreColor = (score: number) => {
    if (score >= 8) return "var(--accent-success)";
    if (score >= 6) return "var(--accent-info)";
    if (score >= 4) return "var(--accent-warning)";
    return "var(--accent-danger)";
  };

  if (loading) {
    return (
      <div className="review-loading">
        <div className="spinner-lg" />
        <h2 style={{ marginTop: "var(--space-lg)" }}>Generating Evaluation...</h2>
        <p className="text-muted" style={{ marginTop: "var(--space-sm)" }}>
          The AI is scoring your interview across 12 dimensions
        </p>

        <style jsx>{`
          .review-loading {
            min-height: 100vh;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            background: var(--bg-primary);
          }
          .spinner-lg {
            width: 48px;
            height: 48px;
            border: 4px solid rgba(99, 102, 241, 0.2);
            border-top-color: var(--accent-primary);
            border-radius: 50%;
            animation: spin 0.8s linear infinite;
          }
          @keyframes spin { to { transform: rotate(360deg); } }
        `}</style>
      <SettingsModal isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
    </div>
  );
}

  if (error) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "var(--bg-primary)", flexDirection: "column", gap: "var(--space-md)" }}>
        <p style={{ color: "var(--accent-danger)" }}>{error}</p>
        <button className="btn btn-secondary" onClick={() => router.push("/dashboard")}>Back to Dashboard</button>
      </div>
    );
  }

  if (!evaluation) return null;

  const dimensions = (evaluation.dimension_scores || []) as DimensionScore[];
  const overallScore = (evaluation.overall_score as number) || 0;
  const weakAnswers = (evaluation.weak_answers || []) as Record<string, unknown>[];
  const strengths = (evaluation.strengths || []) as Record<string, unknown>[];
  const improvementPlan = (evaluation.improvement_plan || []) as string[];
  const panelPerception = evaluation.panel_perception as string;
  const candidatePotential = evaluation.candidate_potential as string;
  const overallAssessment = evaluation.overall_assessment as string;
  const behavioralMetrics = evaluation.behavioral_metrics as Record<string, any> | undefined;
  const speechAnalytics = behavioralMetrics?.speech_analytics as Record<string, any> | undefined;
  const skillState = evaluation.skill_state as Record<string, any> | undefined;
  const profileId = evaluation.profile_id as string | undefined;
  const hasBehavioralMetrics =
    behavioralMetrics &&
    Object.keys(behavioralMetrics).filter((k) => k !== "speech_analytics").length > 0;
  const localClipCount = Object.keys(localClips).length;

  return (
    <div className="dashboard-layout">
      {/* ── Sidebar ── */}
      <AppSidebar activePage="review" user={user} />

      {/* ── Main Content ── */}
      <main className="main-content">
        <div style={{ display: "flex", gap: "1rem", marginBottom: "2rem", justifyContent: "space-between", alignItems: "center" }} className="no-print">
          <button className="btn-ghost" onClick={() => router.push("/dashboard/history")}>
            <span className="material-symbols-outlined" style={{ fontSize: 20 }}>arrow_back</span>
            Back to Archive
          </button>
          <div style={{ display: "flex", gap: "1rem", alignItems: "center" }}>
            <ThemeToggle />
            <button
              className="btn-ghost"
              onClick={() => setIsSettingsOpen(true)}
              title="Control Center Settings"
              style={{ padding: "0.5rem" }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 20 }}>settings</span>
            </button>
            <button className="btn-ghost" onClick={() => window.print()} style={{ background: "var(--surface-container-high)", color: "var(--primary)" }}>
              <span className="material-symbols-outlined" style={{ fontSize: 20 }}>download</span>
              Download PDF
            </button>
          </div>
        </div>

        {/* 1. Persistent Executive Verdict Hero */}
        <section className="glass-card hero-card">
          <div className="hero-bg-decoration" />
          <div className="hero-content">
            {/* Score */}
            <div className="score-container">
              <svg className="circular-chart" viewBox="0 0 36 36">
                <path className="circle-bg" d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" />
                <path className="circle" style={{ strokeDasharray: `${overallScore * 10}, 100`, stroke: getScoreColor(overallScore) }} d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" />
              </svg>
              <div className="score-text">
                <span className="score-value" style={{ color: getScoreColor(overallScore), fontVariantNumeric: "tabular-nums" }}>{overallScore.toFixed(1)}</span>
                <span className="score-label">Overall Index</span>
              </div>
            </div>

            {/* Executive Summary */}
            <div className="executive-summary">
              <div className="status-badge">
                <span className="material-symbols-outlined" style={{ fontSize: 14 }}>bolt</span>
                Analysis Complete
              </div>
              <h1 className="hero-title">Interview Assessment</h1>

              <p className="assessment-text">
                {overallAssessment || "No overall assessment available."}
              </p>

              {candidatePotential && (
                <p className="potential-text mt-4">
                  <strong>Candidate Potential:</strong> {candidatePotential}
                </p>
              )}
              {panelPerception && (
                <p className="perception-text mt-2">
                  <strong>Panel Perception:</strong> &ldquo;{panelPerception}&rdquo;
                </p>
              )}
              {skillState && (
                <div
                  style={{
                    marginTop: "0.75rem",
                    padding: "0.75rem 1rem",
                    borderRadius: "0.85rem",
                    background: "var(--surface-container)",
                    border: "1px solid var(--outline-variant)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "1rem",
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                    <span className="material-symbols-outlined" style={{ fontSize: 18, color: "var(--primary)" }}>
                      military_tech
                    </span>
                    <span style={{ fontSize: "0.86rem", fontWeight: 600, color: "var(--on-surface)" }}>
                      Current Difficulty Level: {skillState.tier_label || `Tier ${skillState.current_tier}`}
                    </span>
                  </div>
                  <span style={{ fontSize: "0.8rem", color: "var(--on-surface-variant)" }}>
                    {skillState.unlock_next}
                  </span>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* 4-Tab Executive Dossier Bar */}
        <div className="tab-switcher no-print" role="tablist" aria-label="Evaluation report sections">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "overview"}
            className={`tab-btn ${activeTab === "overview" ? "active" : ""}`}
            onClick={() => setActiveTab("overview")}
          >
            <span className="material-symbols-outlined" style={{ fontSize: 18 }}>analytics</span>
            Score Matrix &amp; Presence
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "coaching"}
            className={`tab-btn ${activeTab === "coaching" ? "active" : ""}`}
            onClick={() => setActiveTab("coaching")}
          >
            <span className="material-symbols-outlined" style={{ fontSize: 18 }}>rate_review</span>
            Coaching &amp; Rewrites ({weakAnswers.length + strengths.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "speech"}
            className={`tab-btn ${activeTab === "speech" ? "active" : ""}`}
            onClick={() => setActiveTab("speech")}
          >
            <span className="material-symbols-outlined" style={{ fontSize: 18 }}>graphic_eq</span>
            Speech &amp; Transcript
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "roadmap"}
            className={`tab-btn ${activeTab === "roadmap" ? "active" : ""}`}
            onClick={() => setActiveTab("roadmap")}
          >
            <span className="material-symbols-outlined" style={{ fontSize: 18 }}>trending_up</span>
            Action Plan ({improvementPlan.length})
          </button>
        </div>

        <div className="evaluation-layout">
          {/* TAB 1: SCORE MATRIX & NON-VERBAL PRESENCE */}
          {activeTab === "overview" && (
            <>
              <section className="matrix-section">
                <div className="glass-card matrix-card">
                  <div className="section-header">
                    <div>
                      <h2 className="section-title">Performance Matrix</h2>
                      <p className="section-subtitle">Dimensional vector analysis of your interview performance.</p>
                    </div>
                  </div>

                  <div className="dimensions-list">
                    {dimensions.map((d, i) => (
                      <div key={i} className="dimension-item">
                        <div className="dimension-header">
                          <span className="dimension-name">{formatDimension(d.dimension)}</span>
                          <span className="dimension-score" style={{ color: getScoreColor(d.score), fontVariantNumeric: "tabular-nums" }}>
                            {d.score.toFixed(1)}/10
                          </span>
                        </div>
                        <div className="dimension-bar">
                          <div className="dimension-bar-fill" style={{ width: `${d.score * 10}%`, background: getScoreColor(d.score) }} />
                        </div>
                        <p className={`dimension-reason ${verbosity === "concise" && !expandAllDetails ? "concise-clamp" : ""}`}>{d.reasoning}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </section>

              {hasBehavioralMetrics && (
                <section className="behavioral-section layered-card" style={{ padding: "2rem", borderRadius: "1.5rem" }}>
                  <div className="section-header">
                    <h2 className="section-title">Behavioral {"&"} Non-Verbal Analysis</h2>
                    <p className="section-subtitle">Real-time on-device webcam metrics captured during the interview.</p>
                  </div>
                  {behavioralMetrics.multiple_people_detected && (
                    <div className="warning-alert">
                      <span className="material-symbols-outlined icon-box danger" style={{ padding: "0.4rem" }}>warning</span>
                      <strong>Multiple people detected in the webcam frame during this session.</strong>
                    </div>
                  )}
                  {behavioralMetrics.inappropriate_gesture && (
                    <div className="warning-alert">
                      <span className="material-symbols-outlined icon-box danger" style={{ padding: "0.4rem" }}>warning</span>
                      <strong>An inappropriate gesture was detected during the interview. This is a severe professionalism violation.</strong>
                    </div>
                  )}
                  {behavioralMetrics.phone_violation && (
                    <div className="warning-alert">
                      <span className="material-symbols-outlined icon-box danger" style={{ padding: "0.4rem" }}>warning</span>
                      <strong>A cell phone was detected in the frame. Phone use is strictly prohibited.</strong>
                    </div>
                  )}
                  {Number(behavioralMetrics.tab_switch_count || 0) >= 2 && (
                    <div className="warning-alert">
                      <span className="material-symbols-outlined icon-box danger" style={{ padding: "0.4rem" }}>tab</span>
                      <strong>Switched away from the interview tab {Number(behavioralMetrics.tab_switch_count)} times during the session.</strong>
                    </div>
                  )}
                  {behavioralMetrics.paste_detected && (
                    <div className="warning-alert">
                      <span className="material-symbols-outlined icon-box danger" style={{ padding: "0.4rem" }}>content_paste</span>
                      <strong>Large clipboard paste detected into the answer box during this session.</strong>
                    </div>
                  )}
                  <div className="metrics-grid behavioral-metrics-grid">
                    <div className="metric-box">
                      <p className="metric-label">Face Visibility</p>
                      <p className="metric-value">{Math.round((behavioralMetrics.face_visible_pct || 0) * 100)}%</p>
                      <p className="dimension-reason" style={{ marginTop: "0.5rem" }}>Consistency of candidate framing within the camera view.</p>
                    </div>
                    <div className="metric-box">
                      <p className="metric-label">Eye Contact</p>
                      <p className="metric-value">{Math.round((behavioralMetrics.eye_contact_score || 0) * 100)}%</p>
                      <p className="dimension-reason" style={{ marginTop: "0.5rem" }}>Engagement and focus tracking relative to the lens.</p>
                    </div>
                    <div className="metric-box">
                      <p className="metric-label">Posture Stability</p>
                      <p className="metric-value">
                        {behavioralMetrics.posture_score !== undefined && behavioralMetrics.posture_score >= 0
                          ? `${Math.round(behavioralMetrics.posture_score * 100)}%`
                          : "N/A"}
                      </p>
                      <p className="dimension-reason" style={{ marginTop: "0.5rem" }}>Upright positioning and body language confidence.</p>
                      {behavioralMetrics.reclined_pct !== undefined && behavioralMetrics.reclined_pct > 0.1 && (
                        <span style={{ marginTop: "0.4rem", display: "inline-block", fontSize: "0.78rem", padding: "0.2rem 0.55rem", borderRadius: "6px", background: "rgba(239, 68, 68, 0.15)", color: "var(--error)", fontWeight: 600 }}>
                          Reclined {Math.round(behavioralMetrics.reclined_pct * 100)}% of session
                        </span>
                      )}
                    </div>
                    <div className="metric-box">
                      <p className="metric-label">Looking Down</p>
                      <p className="metric-value">{behavioralMetrics.looking_down_count || 0} times</p>
                      <p className="dimension-reason" style={{ marginTop: "0.5rem" }}>Instances of averting gaze or checking notes.</p>
                    </div>
                  </div>
                </section>
              )}
            </>
          )}

          {/* TAB 2: COACHING ANNOTATIONS, 9/10 REWRITES & REDEMPTION LINKS */}
          {activeTab === "coaching" && (
            <section className="coaching-section">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: "1.25rem", flexWrap: "wrap", gap: "0.75rem" }}>
                <h2 className="section-title">Coaching Annotations &amp; 9/10 Rewrites</h2>
                <span style={{ fontSize: "0.84rem", color: "var(--on-surface-variant)" }}>
                  Focus areas appear first so you can immediately redeem weak answers
                </span>
              </div>

              {strengths.length === 0 && weakAnswers.length === 0 ? (
                <div className="layered-card" style={{ padding: "2rem", textAlign: "center", borderRadius: "1.5rem" }}>
                  <span className="material-symbols-outlined" style={{ fontSize: "2.5rem", color: "var(--on-surface-variant)", marginBottom: "1rem", display: "block" }}>school</span>
                  <p style={{ color: "var(--on-surface-variant)", fontSize: "0.95rem", lineHeight: "1.6", maxWidth: "56ch", margin: "0 auto" }}>
                    No detailed coaching annotations were generated for this session. Try running a longer interview (5+ questions) for granular turn-by-turn rewrites.
                  </p>
                </div>
              ) : (
                <div className="coaching-grid">
                  {weakAnswers.map((wa, i) => {
                    const turnNum = typeof wa.turn_number === "number" ? wa.turn_number : undefined;
                    const hasClip = turnNum !== undefined && Boolean(localClips[turnNum]);
                    const isPlayingThis = turnNum !== undefined && playingTurn === turnNum;
                    const redeemParams = new URLSearchParams({
                      drill: "redemption",
                      ...(profileId ? { profileId } : {}),
                      ...(interviewId ? { interviewId } : {}),
                      ...(turnNum !== undefined ? { turn: String(turnNum) } : {}),
                    });
                    return (
                      <div key={`wa-${i}`} className="layered-card weakness-card">
                        <div className="critical-badge">CRITICAL FOCUS</div>
                        <div className="card-icon-header">
                          <span className="material-symbols-outlined icon-box danger">insights</span>
                          <h3 className="card-type-title">Primary Growth Area</h3>
                        </div>
                        {Boolean(wa.question) && (
                          <p style={{ fontSize: "0.85rem", color: "var(--on-surface-variant)", marginBottom: "0.5rem" }}>
                            <strong>Question:</strong> {String(wa.question)}
                          </p>
                        )}
                        <h4 className="card-focus-area">{(wa.issue as string) || "Area for Improvement"}</h4>
                        <div className="answer-block">
                          <span className="block-label">Your Answer</span>
                          <p className="block-text">&ldquo;{(wa.original as string)}&rdquo;</p>
                        </div>
                        <div className="rewrite-block">
                          <span className="block-label highlight">9/10 Resume-Grounded Rewrite</span>
                          <p className="block-text highlight">&ldquo;{(wa.suggested_rewrite as string)}&rdquo;</p>
                        </div>
                        <div
                          className="no-print"
                          style={{
                            display: "flex",
                            gap: "0.6rem",
                            marginTop: "1rem",
                            flexWrap: "wrap",
                            alignItems: "center",
                          }}
                        >
                          {hasClip && turnNum !== undefined && (
                            <button
                              className="btn-ghost"
                              onClick={() => togglePlayLocalClip(turnNum)}
                              style={{ fontSize: "0.82rem", padding: "0.45rem 0.85rem" }}
                            >
                              <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                                {isPlayingThis ? "stop_circle" : "play_circle"}
                              </span>
                              {isPlayingThis ? "Stop Replay" : "Play My Answer (Local)"}
                            </button>
                          )}
                          <button
                            className="btn-ghost"
                            onClick={() => router.push(`/dashboard/practice?${redeemParams.toString()}`)}
                            style={{
                              fontSize: "0.82rem",
                              padding: "0.45rem 0.95rem",
                              background: "var(--primary)",
                              color: "var(--on-primary)",
                              borderColor: "var(--primary)",
                            }}
                          >
                            <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                              replay
                            </span>
                            Redeem This Answer →
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {strengths.map((str, i) => (
                    <div key={`str-${i}`} className="layered-card strength-card">
                      <div className="card-icon-header">
                        <span className="material-symbols-outlined icon-box success">psychiatry</span>
                        <h3 className="card-type-title">Primary Strength</h3>
                      </div>
                      <h4 className="card-focus-area">{(str.strength as string) || "Key Strength"}</h4>
                      <div className="answer-block">
                        <span className="block-label">Your Answer</span>
                        <p className="block-text">&ldquo;{(str.original as string)}&rdquo;</p>
                      </div>
                      <p className="card-description">
                        <strong>Impact:</strong> {(str.impact as string) || "—"}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* TAB 3: SPEECH DELIVERY ANALYTICS & FULL TRANSCRIPT */}
          {activeTab === "speech" && (
            <>
              {(speechAnalytics || localClipCount > 0) && (
                <section className="behavioral-section layered-card" style={{ padding: "2rem", borderRadius: "1.5rem" }}>
                  <div className="section-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "1rem", flexWrap: "wrap" }}>
                    <div>
                      <h2 className="section-title">Speech Delivery &amp; Anti-Bluff Analytics</h2>
                      <p className="section-subtitle">Measured directly from your spoken responses (pacing, filler words, hedging, and honesty).</p>
                    </div>
                    {localClipCount > 0 && (
                      <button
                        className="btn-ghost no-print"
                        onClick={handleClearLocalClips}
                        style={{ fontSize: "0.8rem", color: "var(--error)" }}
                      >
                        <span className="material-symbols-outlined" style={{ fontSize: 16 }}>delete</span>
                        Clear {localClipCount} Local Audio Clip{localClipCount !== 1 ? "s" : ""}
                      </button>
                    )}
                  </div>

                  {speechAnalytics && (
                    <div className="metrics-grid behavioral-metrics-grid" style={{ marginTop: "1rem" }}>
                      <div className="metric-box">
                        <p className="metric-label">Avg Speaking Pace</p>
                        <p className="metric-value">
                          {speechAnalytics.avg_wpm ? `${speechAnalytics.avg_wpm} WPM` : "Typed"}
                        </p>
                        <p className="dimension-reason" style={{ marginTop: "0.5rem" }}>
                          Ideal MBA interview range: 110–155 WPM.
                        </p>
                      </div>
                      <div className="metric-box">
                        <p className="metric-label">Filler Words</p>
                        <p className="metric-value">{speechAnalytics.total_fillers ?? 0}</p>
                        <p className="dimension-reason" style={{ marginTop: "0.5rem" }}>
                          {speechAnalytics.top_fillers && Object.keys(speechAnalytics.top_fillers).length > 0
                            ? `Top: ${Object.entries(speechAnalytics.top_fillers).map(([k, v]) => `"${k}" (${v})`).join(", ")}`
                            : "Clean delivery — no filler clusters detected."}
                        </p>
                      </div>
                      <div className="metric-box">
                        <p className="metric-label">Self-Doubt Hedging</p>
                        <p className="metric-value">{speechAnalytics.hedging_instances ?? 0}</p>
                        <p className="dimension-reason" style={{ marginTop: "0.5rem" }}>
                          {speechAnalytics.hedging_phrases?.length
                            ? `Detected: ${speechAnalytics.hedging_phrases.join(", ")}`
                            : "No apologetic qualifiers detected."}
                        </p>
                      </div>
                      <div className="metric-box">
                        <p className="metric-label">Ramble / Honesty</p>
                        <p className="metric-value">
                          {speechAnalytics.ramble_turns ?? 0} rambles · {speechAnalytics.graceful_unknown_count ?? 0} honest pivots
                        </p>
                        <p className="dimension-reason" style={{ marginTop: "0.5rem" }}>
                          Calm &ldquo;I don&apos;t know&rdquo; pivots beat bluffing every time.
                        </p>
                      </div>
                    </div>
                  )}

                  <div
                    style={{
                      marginTop: "1.25rem",
                      padding: "0.85rem 1rem",
                      borderRadius: "0.85rem",
                      background: "var(--surface-container)",
                      border: "1px solid var(--outline-variant)",
                      display: "flex",
                      alignItems: "center",
                      gap: "0.65rem",
                      fontSize: "0.84rem",
                      color: "var(--on-surface-variant)",
                    }}
                  >
                    <span className="material-symbols-outlined" style={{ fontSize: 18, color: "var(--primary)", flexShrink: 0 }}>
                      verified_user
                    </span>
                    <span>{LOCAL_PRIVACY_NOTE}</span>
                  </div>
                </section>
              )}

              <div className="transcript-layout">
                <div className="glass-card transcript-card">
                  <h2 className="section-title transcript-heading">Session Transcript &amp; On-Device Replay</h2>
                  <div className="transcript-list">
                    {((evaluation.conversation_log as any[]) || []).map((turn: any, i: number) => (
                      <div
                        key={i}
                        className={`transcript-row ${turn.role === "interviewer" ? "transcript-row-interviewer" : "transcript-row-candidate"}`}
                      >
                        <div
                          className="transcript-avatar"
                          style={{
                            background: turn.role === "interviewer" ? "var(--primary-container)" : "var(--secondary-container)",
                            color: turn.role === "interviewer" ? "var(--on-primary-container)" : "var(--on-secondary-container)",
                          }}
                        >
                          {turn.role === "interviewer" ? "I" : "U"}
                        </div>
                        <div className="transcript-body">
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                            <h4 className="transcript-speaker">
                              {turn.role === "interviewer" ? "Interviewer" : "You"}
                            </h4>
                            {turn.role === "candidate" &&
                              typeof turn.turn_number === "number" &&
                              Boolean(localClips[turn.turn_number]) && (
                                <button
                                  className="btn-ghost no-print"
                                  onClick={() => togglePlayLocalClip(turn.turn_number)}
                                  style={{ fontSize: "0.78rem", padding: "0.28rem 0.7rem" }}
                                >
                                  <span className="material-symbols-outlined" style={{ fontSize: 15 }}>
                                    {playingTurn === turn.turn_number ? "stop_circle" : "play_circle"}
                                  </span>
                                  {playingTurn === turn.turn_number ? "Stop" : "Replay Local Audio"}
                                </button>
                              )}
                          </div>
                          <p className="transcript-text">
                            {String(turn.content || "").replace(/<\/?candidate_answer>\s*/g, "")}
                          </p>
                        </div>
                      </div>
                    ))}
                    {((evaluation.conversation_log as any[]) || []).length === 0 && (
                      <p className="text-muted">No transcript data available for this session.</p>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}

          {/* TAB 4: PRIORITIZED IMPROVEMENT ROADMAP */}
          {activeTab === "roadmap" && (
            <section className="improvement-section layered-card" style={{ padding: "2rem", borderRadius: "1.5rem" }}>
              <div className="improvement-header">
                <div className="improvement-header-left">
                  <span className="material-symbols-outlined improvement-icon">trending_up</span>
                  <h2 className="section-title">Improvement Roadmap</h2>
                </div>
                {verbosity === "concise" && (
                  <button
                    className="btn-ghost"
                    onClick={() => setExpandAllDetails((v) => !v)}
                    style={{ fontSize: "0.82rem" }}
                  >
                    {expandAllDetails ? "Switch to Concise" : "Show Full Details"}
                  </button>
                )}
              </div>
              {improvementPlan.length > 0 ? (
                <ol className="improvement-list">
                  {(verbosity === "concise" && !expandAllDetails ? improvementPlan.slice(0, 3) : improvementPlan).map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ol>
              ) : (
                <p style={{ color: "var(--on-surface-variant)" }}>No action plan items generated for this session.</p>
              )}

              <div className="no-print" style={{ display: "flex", gap: "0.75rem", marginTop: "1.75rem", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => router.push("/dashboard/practice")}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 18 }}>casino</span>
                  Practice Weak Spots in Arena
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => router.push("/interview/setup")}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 18 }}>play_arrow</span>
                  Start Next Mock Interview
                </button>
              </div>
            </section>
          )}
        </div>
      </main>

      <style jsx>{`
        /* ═══════════════════════════════════
           Layout Base & Sidebar
           ═══════════════════════════════════ */
        .dashboard-layout {
          display: flex;
          min-height: 100vh;
          background-color: var(--background);
          color: var(--on-background);
          width: 100vw;
          min-width: 100vw;
          overflow-x: hidden;
        }

        /* ═══════════════════════════════════
           Main Content Area
           ═══════════════════════════════════ */
        .main-content {
          margin-left: var(--sidebar-width, 260px);
          padding: 2.5rem 4rem 4rem 3rem;
          width: calc(100vw - 260px);
          display: flex;
          flex-direction: column;
          gap: 2rem;
        }

        .btn-ghost {
          display: flex;
          align-items: center;
          gap: 0.5rem;
          padding: 0.5rem 1rem;
          background: var(--surface-container);
          border: 1px solid var(--outline-variant);
          border-radius: 8px;
          color: var(--on-surface-variant);
          font-weight: 500;
          cursor: pointer;
          transition: all 0.2s ease;
        }

        .btn-ghost:hover {
          background: var(--surface-container-high);
          color: var(--primary);
          transform: translateX(-2px);
        }

        .tab-switcher {
          display: flex;
          gap: 0.65rem;
          flex-wrap: wrap;
        }

        .tab-btn {
          display: inline-flex;
          align-items: center;
          gap: 0.45rem;
          padding: 0.7rem 1.2rem;
          border-radius: 12px;
          background: var(--surface-container);
          border: 1px solid var(--outline-variant);
          color: var(--on-surface-variant);
          font-size: 0.88rem;
          font-weight: 600;
          cursor: pointer;
          transition: transform 150ms var(--ease-out), background-color 180ms ease, border-color 180ms ease, color 180ms ease;
          font-family: var(--font-sans);
        }

        .tab-btn:active {
          transform: scale(0.97);
        }

        .tab-btn:hover {
          background: var(--surface-container-high);
          color: var(--on-surface);
        }

        .tab-btn.active {
          background: var(--primary);
          border-color: var(--primary);
          color: var(--on-primary);
          box-shadow: var(--shadow-sm);
        }

        .evaluation-layout {
          display: flex;
          flex-direction: column;
          gap: 2rem;
        }

        .glass-card {
          background: var(--surface-container-low);
          border: 1px solid var(--outline-variant);
          box-shadow: var(--shadow-md);
        }

        .layered-card {
          background: var(--surface-container-lowest);
          box-shadow: var(--shadow-layer);
          border: 1px solid var(--outline-variant);
          transition: transform 0.3s ease, box-shadow 0.3s ease;
        }

        .layered-card:hover {
          transform: translateY(-4px);
          box-shadow: var(--shadow-lg);
        }

        /* Hero Card */
        .hero-card {
          border-radius: 1.5rem;
          padding: 3rem;
          position: relative;
          overflow: hidden;
        }

        .hero-bg-decoration {
          position: absolute;
          right: -5rem;
          top: -5rem;
          width: 24rem;
          height: 24rem;
          background: var(--primary-fixed);
          opacity: 0.2;
          border-radius: 50%;
          filter: blur(48px);
          pointer-events: none;
        }

        .hero-content {
          position: relative;
          z-index: 10;
          display: flex;
          gap: 3rem;
          align-items: center;
        }

        @media (max-width: 1024px) {
          .hero-content {
            flex-direction: column;
            text-align: center;
          }
        }

        .score-container {
          width: 16rem;
          height: 16rem;
          position: relative;
          flex-shrink: 0;
          display: flex;
          align-items: center;
          justify-content: center;
        }

        .circular-chart {
          position: absolute;
          inset: 0;
          width: 100%;
          height: 100%;
        }

        .circle-bg {
          fill: none;
          stroke: var(--outline-variant);
          stroke-width: 1.5;
        }

        .circle {
          fill: none;
          stroke-width: 1.5;
          stroke-linecap: round;
          animation: progress 1.5s cubic-bezier(0.4, 0, 0.2, 1) forwards;
        }

        @keyframes progress {
          0% { stroke-dasharray: 0 100; }
        }

        .score-text {
          display: flex;
          flex-direction: column;
          align-items: center;
        }

        .score-value {
          font-family: var(--font-display);
          font-size: 5rem;
          font-weight: 500;
          line-height: 1;
          letter-spacing: -0.02em;
        }

        .score-label {
          font-family: var(--font-sans);
          font-size: 0.75rem;
          font-weight: 600;
          color: var(--on-surface-variant);
          text-transform: uppercase;
          letter-spacing: 0.1em;
          margin-top: 0.5rem;
        }

        .executive-summary {
          flex: 1;
          display: flex;
          flex-direction: column;
          gap: 1rem;
        }

        .status-badge {
          display: inline-flex;
          align-items: center;
          gap: 0.5rem;
          padding: 0.25rem 0.75rem;
          background: var(--surface-container-lowest);
          border-radius: 999px;
          color: var(--primary);
          font-family: var(--font-sans);
          font-size: 0.65rem;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.1em;
          border: 1px solid var(--primary-fixed);
          align-self: flex-start;
        }

        .hero-title {
          font-family: var(--font-display);
          font-size: 3rem;
          font-weight: 500;
          color: var(--on-background);
          line-height: 1.1;
          letter-spacing: -0.01em;
        }

        .metrics-grid {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 1rem;
          margin-top: 0.5rem;
        }

        .behavioral-metrics-grid {
          grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
          gap: 1.5rem;
        }

        .metric-box {
          background: var(--surface-container);
          padding: 1rem;
          border-radius: 1rem;
          border: 1px solid var(--outline-variant);
        }

        .metric-label {
          font-family: var(--font-sans);
          font-size: 0.65rem;
          font-weight: 600;
          color: var(--primary);
          text-transform: uppercase;
          margin-bottom: 0.25rem;
        }

        .metric-value {
          font-family: var(--font-display);
          font-size: 1.5rem;
          color: var(--primary);
          font-weight: 500;
        }

        .assessment-text {
          font-family: var(--font-sans);
          font-size: 1.1rem;
          color: var(--on-surface-variant);
          line-height: 1.6;
          max-width: 48rem;
          margin-top: 0.5rem;
        }

        .potential-text, .perception-text {
          font-family: var(--font-sans);
          font-size: 0.95rem;
          color: var(--on-surface-variant);
          line-height: 1.55;
          padding: 1rem 1.15rem;
          background: var(--surface-container);
          border-radius: 0.75rem;
          border: 1px solid color-mix(in srgb, var(--primary) 28%, var(--outline-variant));
        }

        /* Warning Alert */
        .warning-alert {
          background: color-mix(in srgb, var(--error) 8%, var(--surface-container-low));
          border: 1px solid color-mix(in srgb, var(--error) 35%, var(--outline-variant));
          padding: 1rem 1.25rem;
          border-radius: 12px;
          margin-bottom: 1.5rem;
          color: var(--on-surface);
          display: flex;
          align-items: center;
          gap: 1rem;
          box-shadow: var(--shadow-sm);
        }

        /* Matrix Section */
        .matrix-card {
          border-radius: 1.5rem;
          padding: 2rem;
        }

        .section-header {
          margin-bottom: 2rem;
        }

        .section-title {
          font-family: var(--font-display);
          font-size: 1.5rem;
          font-weight: 500;
          color: var(--on-background);
        }

        .section-subtitle {
          font-family: var(--font-sans);
          font-size: 1rem;
          color: var(--on-surface-variant);
          margin-top: 0.25rem;
        }

        .dimensions-list {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
          gap: 1.5rem;
        }

        .dimension-item {
          background: var(--surface-container);
          padding: 1.25rem;
          border-radius: 1rem;
          border: 1px solid var(--outline-variant);
        }

        .dimension-header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 0.75rem;
        }

        .dimension-name {
          font-weight: 600;
          font-size: 0.95rem;
          color: var(--on-surface);
        }

        .dimension-score {
          font-weight: 700;
          font-family: var(--font-sans);
          font-size: 1.1rem;
        }

        .dimension-bar {
          height: 6px;
          background: var(--surface-variant);
          border-radius: 999px;
          overflow: hidden;
          margin-bottom: 0.75rem;
        }

        .dimension-bar-fill {
          height: 100%;
          border-radius: 999px;
          transition: width 1s ease-out;
        }

        .dimension-reason {
          font-size: 0.85rem;
          color: var(--on-surface-variant);
          line-height: 1.4;
        }

        /* Coaching Annotations */
        .coaching-grid {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
          gap: 2rem;
        }

        .strength-card {
          border-radius: 1.5rem;
          padding: 2rem;
          border: 1px solid color-mix(in srgb, var(--primary) 32%, var(--outline-variant));
        }

        .weakness-card {
          border-radius: 1.5rem;
          padding: 2rem;
          border: 1px solid color-mix(in srgb, var(--error) 35%, var(--outline-variant));
          position: relative;
        }

        .critical-badge {
          position: absolute;
          top: 0;
          right: 0;
          background: var(--error);
          color: var(--on-error);
          font-size: 0.65rem;
          font-weight: 700;
          letter-spacing: 0.1em;
          padding: 0.25rem 0.75rem;
          border-bottom-left-radius: 1rem;
          border-top-right-radius: 1.5rem;
        }

        .card-icon-header {
          display: flex;
          align-items: center;
          gap: 0.75rem;
          margin-bottom: 1.5rem;
        }

        .icon-box {
          padding: 0.5rem;
          border-radius: 0.75rem;
        }

        .icon-box.success {
          background: var(--primary-container);
          color: var(--primary);
        }

        .icon-box.danger {
          background: var(--error-container);
          color: var(--error);
        }

        .card-type-title {
          font-family: var(--font-display);
          font-size: 1.25rem;
          font-weight: 500;
          color: var(--on-surface);
        }

        .card-focus-area {
          font-weight: 700;
          font-size: 1.1rem;
          margin-bottom: 1rem;
          color: var(--on-surface);
        }

        .answer-block {
          background: var(--surface-container-low);
          padding: 1rem;
          border-radius: 0.75rem;
          margin-bottom: 1rem;
        }

        .rewrite-block {
          background: color-mix(in srgb, var(--primary) 7%, var(--surface-container));
          padding: 1rem 1.15rem;
          border-radius: 0.75rem;
          border: 1px solid color-mix(in srgb, var(--primary) 28%, var(--outline-variant));
        }

        .block-label {
          font-size: 0.7rem;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          color: var(--on-surface-variant);
          display: block;
          margin-bottom: 0.5rem;
        }

        .block-label.highlight {
          color: var(--primary);
        }

        .block-text {
          font-size: 0.95rem;
          line-height: 1.5;
          color: var(--on-surface-variant);
          font-style: italic;
        }

        .block-text.highlight {
          color: var(--primary);
          font-weight: 500;
          font-style: normal;
        }

        .card-description {
          font-size: 0.95rem;
          line-height: 1.6;
          color: var(--on-surface-variant);
        }

        /* Improvement List */
        .improvement-list {
          padding-left: 1.5rem;
          display: flex;
          flex-direction: column;
          gap: 1rem;
        }

        .improvement-list li {
          font-size: 1rem;
          line-height: 1.6;
          color: var(--on-surface-variant);
        }

        .improvement-list li::marker {
          color: var(--primary);
          font-weight: 700;
        }

        /* Transcript Row */
        .interactive-row {
          background: var(--surface-container-low);
          border: 1px solid var(--outline-variant);
          transition: all 0.2s ease;
          margin-bottom: 1rem;
        }

        .interactive-row:hover {
          background: var(--surface-container);
          transform: scale(1.01);
          box-shadow: var(--shadow-sm);
        }

        @media (max-width: 768px) {
          .sidebar { display: none; }
          .main-content { margin-left: 0; padding: 2rem 1.25rem 6rem; width: 100vw; }
          .coaching-grid { grid-template-columns: 1fr; }
        }

        /* ═══════════════════════════════════
           Print Styles (Download as PDF)
           ═══════════════════════════════════ */
        @media print {
          .no-print, .sidebar, .tab-switcher, .sidebar-cta, .sidebar-nav, .sidebar-footer {
            display: none !important;
          }
          
          .dashboard-layout {
            background: white !important;
            display: block;
          }
          
          .main-content {
            margin: 0 !important;
            padding: 0 !important;
            width: 100% !important;
          }
          
          .glass-card, .layered-card, .metric-box, .dimension-item, .answer-block, .rewrite-block {
            break-inside: avoid;
            background: white !important;
            border: 1px solid #ddd !important;
            box-shadow: none !important;
            color: black !important;
          }
          
          .text-gradient {
            background: none !important;
            color: black !important;
            -webkit-text-fill-color: black !important;
          }
          
          .circle-bg {
            stroke: #eee !important;
          }
          
          h1, h2, h3, h4, p, span {
            color: black !important;
          }
          
          .hero-bg-decoration {
            display: none !important;
          }

          .hero-card {
            padding: 1.5rem !important;
            margin-bottom: 2rem !important;
            break-inside: avoid;
          }
          
          .metrics-grid, .behavioral-metrics-grid, .dimensions-list, .coaching-grid {
            gap: 1rem !important;
            page-break-inside: avoid;
          }
          
          .dimension-bar {
            background: #eee !important;
          }
          
          /* Prevent page breaks inside important sections */
          section {
            page-break-inside: avoid;
            margin-bottom: 2rem !important;
          }
        }

        .concise-clamp {
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }

        .improvement-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          margin-bottom: 1.5rem;
        }

        .improvement-header-left {
          display: flex;
          align-items: center;
          gap: 12px;
        }

        .improvement-icon {
          background: var(--surface-variant);
          padding: 8px;
          border-radius: 12px;
          color: var(--primary);
        }

        .transcript-card {
          padding: 2rem;
          border-radius: 1.5rem;
        }

        .transcript-heading {
          margin-bottom: 1.75rem;
        }

        .transcript-list {
          display: flex;
          flex-direction: column;
          gap: 1rem;
        }

        .transcript-row {
          display: flex;
          gap: 1rem;
          padding: 1rem 1.25rem;
          border-radius: 1rem;
          background: var(--surface-container-low);
          border-left: 4px solid var(--primary);
        }

        .transcript-row-candidate {
          border-left-color: var(--secondary);
        }

        .transcript-avatar {
          width: 40px;
          height: 40px;
          border-radius: 9999px;
          display: flex;
          align-items: center;
          justify-content: center;
          font-weight: 700;
          flex-shrink: 0;
        }

        .transcript-body {
          flex: 1;
          min-width: 0;
        }

        .transcript-speaker {
          font-size: 0.9rem;
          font-weight: 600;
          color: var(--on-background);
          margin-bottom: 0.25rem;
        }

        .transcript-text {
          color: var(--on-surface-variant);
          font-size: 0.95rem;
          line-height: 1.6;
          white-space: pre-wrap;
        }
      `}</style>
      <SettingsModal isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
    </div>
  );
}

export default function ReviewPage() {
  return (
    <Suspense fallback={<div style={{ minHeight: "100vh", background: "var(--bg-primary)" }} />}>
      <ReviewContent />
    </Suspense>
  );
}
