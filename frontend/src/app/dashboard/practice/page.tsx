"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import AppSidebar from "@/app/components/AppSidebar";
import SettingsModal from "@/app/components/SettingsModal";
import ThemeToggle from "@/app/components/ThemeToggle";
import {
  getActivePersonaId,
  getDrillsOverview,
  getUser,
  isAuthenticated,
  listProfiles,
  setActivePersonaId,
} from "@/lib/api";
import ExtemporeDrill, { ExtemporeStyle } from "./components/ExtemporeDrill";
import ProfileDefenseDrill from "./components/ProfileDefenseDrill";
import RedemptionDrill, { UnresolvedWeakness } from "./components/RedemptionDrill";
import "./practice.css";

type ActiveStudio = null | "extempore" | "profile_defense" | "redemption";

const TIER_MILESTONES = [
  { tier: 1, title: "Tier 1", subtitle: "Baseline" },
  { tier: 2, title: "Tier 2", subtitle: "Standard Panel" },
  { tier: 3, title: "Tier 3", subtitle: "Cold Open" },
  { tier: 4, title: "Tier 4", subtitle: "BLACKI Stress" },
  { tier: 5, title: "Tier 5", subtitle: "Multi-Panelist" },
];

const DRILL_LABELS: Record<string, string> = {
  redemption: "Redemption Round",
  extempore: "Extempore Sprint",
  profile_defense: "Profile-Defense Grill",
};

const TOPIC_FOCUS_OPTIONS = [
  { id: "auto", label: "Auto-Rotate" },
  { id: "academics", label: "Academics" },
  { id: "experience", label: "Internships / Work-Ex" },
  { id: "leadership", label: "Leadership" },
  { id: "achievements", label: "Certs & Achievements" },
  { id: "mba_motivation", label: "Why MBA" },
] as const;

function PracticeContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialDrill = searchParams.get("drill");
  const initialProfileId = searchParams.get("profileId");
  const initialInterviewId = searchParams.get("interviewId");
  const initialTurn = searchParams.get("turn") ? Number(searchParams.get("turn")) : null;

  const [user, setUser] = useState<{ name: string; email: string } | null>(null);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(initialProfileId);
  const [overview, setOverview] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  // Full-Screen Focus Studio Launch State
  const [activeStudio, setActiveStudio] = useState<ActiveStudio>(null);
  const [extemporeStyle, setExtemporeStyle] = useState<ExtemporeStyle>("fms");
  const [extemporePrepSec, setExtemporePrepSec] = useState<60 | 30>(60);
  const [defenseTopicFocus, setDefenseTopicFocus] = useState<string>("auto");
  const [redemptionIdx, setRedemptionIdx] = useState<number>(0);
  const [expandedAttemptId, setExpandedAttemptId] = useState<string | null>(null);

  const loadOverview = useCallback(async (pid?: string | null, silent: boolean = false) => {
    if (!silent) {
      setLoading(true);
    }
    try {
      const data = await getDrillsOverview(pid);
      setOverview(data);
      if (!pid && data?.profile_id) {
        setSelectedProfileId(data.profile_id);
      }
    } catch {
      if (!silent) {
        setOverview(null);
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated()) {
      router.push("/login");
      return;
    }
    setUser(getUser());
    const storedPid = initialProfileId || getActivePersonaId();
    setSelectedProfileId(storedPid);
    listProfiles()
      .then((list) => {
        setProfiles(list || []);
        const effectivePid = storedPid || list?.[0]?.id || null;
        setSelectedProfileId(effectivePid);
        void loadOverview(effectivePid, false);
      })
      .catch(() => {
        void loadOverview(storedPid, false);
      });
  }, [initialProfileId, loadOverview, router]);

  // Auto-open Redemption Studio if deep-linked from an Interview Evaluation Report
  useEffect(() => {
    if (initialDrill !== "redemption" || !overview) return;
    const list: UnresolvedWeakness[] = overview?.skill_state?.unresolved_weaknesses || [];
    if (list.length === 0) return;
    const matchIdx = initialInterviewId
      ? list.findIndex(
          (w) =>
            w.interview_id === initialInterviewId &&
            (initialTurn == null || w.turn_number === initialTurn)
        )
      : 0;
    setRedemptionIdx(matchIdx >= 0 ? matchIdx : 0);
    setActiveStudio("redemption");
  }, [initialDrill, initialInterviewId, initialTurn, overview]);

  if (!user) return null;

  const skill = overview?.skill_state;
  const currentTier = Number(skill?.current_tier || 1);
  const weaknesses: UnresolvedWeakness[] = skill?.unresolved_weaknesses || [];
  const recentAttempts: any[] = overview?.recent_attempts || [];
  const defenseMode = overview?.profile_defense_mode || {
    mode: "fresher_gap_acads",
    title: "Profile-Defense Pressure Drill",
    subtitle: "Upload a resume persona to auto-calibrate Work-Ex vs. Fresher grilling.",
    badges: ["Adaptive"],
  };

  return (
    <div className="dashboard-layout practice-page">
      <SettingsModal isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
      <AppSidebar activePage="practice" user={user} />

      <main className="main-content">
        <header className="page-header">
          <div>
            <h1 className="page-title">Practice Arena</h1>
            <p className="page-subtitle">
              Step into a distraction-free studio for blind extempore sprints, 3-turn profile grilling,
              and targeted redemption reps.
            </p>
          </div>
          <div className="header-controls">
            {profiles.length > 0 && (
              <select
                className="persona-select"
                aria-label="Select candidate persona"
                value={selectedProfileId || ""}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSelectedProfileId(nextId);
                  setActivePersonaId(nextId);
                  void loadOverview(nextId, false);
                }}
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.persona_name || p.name || "Unnamed Persona"}
                  </option>
                ))}
              </select>
            )}
            <ThemeToggle />
            <button
              type="button"
              className="settings-top-btn"
              onClick={() => setIsSettingsOpen(true)}
              title="Settings"
              aria-label="Open settings"
            >
              <span className="material-symbols-outlined" style={{ fontSize: 21 }}>
                settings
              </span>
            </button>
          </div>
        </header>

        {/* 5-Tier Earned Progression Ladder */}
        <section className="tier-banner">
          <div className="tier-top-row">
            <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
              <span className="tier-badge-lg">
                <span className="material-symbols-outlined" style={{ fontSize: 17 }}>
                  military_tech
                </span>
                {skill?.tier_label || "Tier 1 · Baseline"}
              </span>
              <span style={{ fontSize: "0.84rem", color: "var(--on-surface-variant)" }}>
                {skill?.completed_sessions || 0} completed mock{(skill?.completed_sessions || 0) !== 1 ? "s" : ""} ·{" "}
                {weaknesses.length} queued interview redemption{weaknesses.length !== 1 ? "s" : ""}
              </span>
            </div>
            <span style={{ fontSize: "0.82rem", color: "var(--on-surface-variant)" }}>
              {skill?.unlock_next || "Complete a mock interview to unlock higher panel tiers."}
            </span>
          </div>

          <div className="tier-steps">
            {TIER_MILESTONES.map((m) => (
              <div
                key={m.tier}
                className={`tier-step ${m.tier <= currentTier ? "tier-step-reached" : ""}`}
              >
                <span className="tier-step-title">
                  {m.tier <= currentTier && (
                    <span className="material-symbols-outlined" style={{ fontSize: 14 }}>
                      check_circle
                    </span>
                  )}
                  {m.title}
                </span>
                <span>{m.subtitle}</span>
              </div>
            ))}
          </div>
        </section>

        {/* Studio Launch Modules */}
        {loading ? (
          <section className="reviews-section">
            <p style={{ color: "var(--on-surface-variant)" }}>Loading your practice arena...</p>
          </section>
        ) : (
          <section className="arena-grid">
            {/* STUDIO 1: BLIND EXTEMPORE ROULETTE */}
            <article className="arena-card">
              <div style={{ display: "flex", flexDirection: "column", gap: "1.1rem" }}>
                <div className="arena-card-head">
                  <div>
                    <h2 className="arena-card-title">Timed Extempore &amp; Video Sprint</h2>
                    <p className="arena-card-desc">
                      Spin a blind topic roulette wheel, outline your structure under the countdown,
                      and deliver live on camera with local-only self-audit replay.
                    </p>
                  </div>
                  <div className="arena-emblem" aria-hidden="true">
                    <span className="material-symbols-outlined" style={{ fontSize: 24 }}>
                      casino
                    </span>
                  </div>
                </div>

                <div className="arena-controls-group">
                  <div className="arena-control-row">
                    <span className="arena-control-label">Format:</span>
                    {(
                      [
                        { id: "fms", label: "FMS (60s)" },
                        { id: "iim_indore", label: "IIM Indore (90s)" },
                        { id: "kira", label: "Kira Video (90s)" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`chip-btn ${extemporeStyle === opt.id ? "chip-btn-active" : ""}`}
                        onClick={() => setExtemporeStyle(opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div className="arena-control-row">
                    <span className="arena-control-label">Prep Time:</span>
                    {([60, 30] as const).map((secs) => (
                      <button
                        key={secs}
                        type="button"
                        className={`chip-btn ${extemporePrepSec === secs ? "chip-btn-active" : ""}`}
                        onClick={() => setExtemporePrepSec(secs)}
                      >
                        {secs === 60 ? "1 min (Default)" : "30 sec (Rapid)"}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="arena-footer">
                <span className="arena-meta-note">
                  <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                    lock
                  </span>
                  On-device video &amp; free browser voice
                </span>
                <button
                  type="button"
                  className="studio-btn studio-btn-primary"
                  onClick={() => setActiveStudio("extempore")}
                >
                  <span>Spin Topic Roulette</span>
                  <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                    arrow_forward
                  </span>
                </button>
              </div>
            </article>

            {/* STUDIO 2: PROFILE-DEFENSE HOT SEAT */}
            <article className="arena-card">
              <div style={{ display: "flex", flexDirection: "column", gap: "1.1rem" }}>
                <div className="arena-card-head">
                  <div>
                    <h2 className="arena-card-title">Profile-Defense Hot Seat</h2>
                    <p className="arena-card-desc">
                      3 rapid back-to-back panel turns that lock onto an untouched sector of your CV
                      — testing calm ownership, business depth, and anti-bluff composure.
                    </p>
                  </div>
                  <div className="arena-emblem" aria-hidden="true">
                    <span className="material-symbols-outlined" style={{ fontSize: 24 }}>
                      radar
                    </span>
                  </div>
                </div>

                <div className="arena-controls-group">
                  <div className="arena-control-row">
                    <span className="arena-control-label">Grill Angle:</span>
                    {TOPIC_FOCUS_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`chip-btn ${defenseTopicFocus === opt.id ? "chip-btn-active" : ""}`}
                        onClick={() => setDefenseTopicFocus(opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="arena-footer">
                <span className="arena-meta-note">
                  <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                    record_voice_over
                  </span>
                  {defenseMode.title}
                </span>
                <button
                  type="button"
                  className="studio-btn studio-btn-primary"
                  disabled={!selectedProfileId}
                  onClick={() => setActiveStudio("profile_defense")}
                >
                  <span>Enter the Hot Seat</span>
                  <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                    arrow_forward
                  </span>
                </button>
              </div>
            </article>

            {/* STUDIO 3: REDEMPTION ROUND (FULL-WIDTH QUEUE MODULE) */}
            <article className="arena-card arena-card-wide">
              <div className="arena-card-head">
                <div>
                  <h2 className="arena-card-title">Redemption Round</h2>
                  <p className="arena-card-desc">
                    Re-attempt weak answers flagged in your Full Mock Interview Evaluation Reports
                    and beat a 7.0/10 threshold to clear them from future panel carry-forward memory.
                  </p>
                </div>
                <span className="drill-pill">{weaknesses.length} queued</span>
              </div>

              {weaknesses.length === 0 ? (
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
                  <p style={{ fontSize: "0.86rem", color: "var(--on-surface-variant)", maxWidth: "66ch", lineHeight: 1.55 }}>
                    No interview weak answers queued for this persona yet. Complete a Full Mock
                    Interview and open its Evaluation Report — flagged weak answers automatically
                    land here for targeted redemption reps.
                  </p>
                  <button
                    type="button"
                    className="studio-btn studio-btn-secondary"
                    onClick={() => router.push("/interview/setup")}
                  >
                    Start a Mock Interview
                  </button>
                </div>
              ) : (
                <div className="redemption-list">
                  {weaknesses.slice(0, 4).map((w, idx) => (
                    <button
                      key={`${w.interview_id || idx}-${w.turn_number || idx}`}
                      type="button"
                      className="redemption-row"
                      onClick={() => {
                        setRedemptionIdx(idx);
                        setActiveStudio("redemption");
                      }}
                    >
                      <span style={{ fontSize: "0.86rem", fontWeight: 600, color: "var(--on-surface)" }}>
                        {w.question}
                      </span>
                      <span style={{ fontSize: "0.78rem", color: "var(--error)" }}>
                        Flagged: {w.issue}
                      </span>
                      <span style={{ fontSize: "0.76rem", fontWeight: 700, color: "var(--primary)", marginTop: 2 }}>
                        Launch Redemption Rep →
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </article>
          </section>
        )}

        {/* Recent Completed Drill Reviews */}
        {recentAttempts.length > 0 && (
          <section className="reviews-section">
            <div className="reviews-header">
              <h2 className="reviews-title">Recent Drill Reviews ({recentAttempts.length})</h2>
              <span style={{ fontSize: "0.8rem", color: "var(--on-surface-variant)" }}>
                Expand any completed session to inspect your full Q&amp;A transcript and scorecard
              </span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
              {recentAttempts.map((att) => {
                const isOpen = expandedAttemptId === att.id;
                const ev = att.evaluation || {};
                const transcript: any[] = Array.isArray(att.transcript) ? att.transcript : [];
                return (
                  <div key={att.id} className="review-item">
                    <button
                      type="button"
                      className="review-trigger"
                      onClick={() => setExpandedAttemptId(isOpen ? null : att.id)}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", gap: "0.55rem", alignItems: "center", marginBottom: 4, flexWrap: "wrap" }}>
                          <span className="drill-pill">
                            {DRILL_LABELS[att.drill_type] || att.drill_type}
                          </span>
                          <span style={{ fontSize: "0.76rem", color: "var(--on-surface-variant)" }}>
                            {att.created_at ? new Date(att.created_at).toLocaleString() : ""}
                          </span>
                        </div>
                        <div style={{ fontSize: "0.88rem", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {att.prompt_text}
                        </div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexShrink: 0 }}>
                        <span className="review-score">
                          {att.score != null ? `${Number(att.score).toFixed(1)} / 10` : "—"}
                        </span>
                        <span className="material-symbols-outlined" style={{ fontSize: 18, color: "var(--on-surface-variant)" }}>
                          {isOpen ? "expand_less" : "expand_more"}
                        </span>
                      </div>
                    </button>

                    {isOpen && (
                      <div className="review-body">
                        {transcript.length > 0 && (
                          <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
                            {transcript.map((turn, idx) => (
                              <div
                                key={idx}
                                className={`exchange-turn ${turn.role === "candidate" ? "exchange-turn-user" : ""}`}
                              >
                                <div style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--on-surface-variant)", marginBottom: 3 }}>
                                  {turn.role === "interviewer" ? "Panelist" : "Your Answer"}
                                </div>
                                {turn.content}
                              </div>
                            ))}
                          </div>
                        )}

                        {(ev.summary || ev.verdict) && (
                          <p style={{ fontSize: "0.88rem", lineHeight: 1.6 }}>
                            <strong>Verdict:</strong> {ev.summary || ev.verdict}
                          </p>
                        )}

                        {Array.isArray(ev.what_to_fix) && ev.what_to_fix.length > 0 && (
                          <div style={{ fontSize: "0.85rem" }}>
                            <strong style={{ color: "var(--error)" }}>What To Fix:</strong>
                            <ul className="feedback-list" style={{ marginTop: 4 }}>
                              {ev.what_to_fix.map((pt: string, i: number) => (
                                <li key={i}>{pt}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {(ev.model_defense || ev.model_answer) && (
                          <div className="studio-panel" style={{ padding: "0.85rem 1rem" }}>
                            <strong style={{ fontSize: "0.82rem", color: "var(--primary)" }}>
                              9/10 Model Answer
                            </strong>
                            <p style={{ fontSize: "0.86rem", lineHeight: 1.6 }}>
                              {ev.model_defense || ev.model_answer}
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </main>

      {/* Dedicated Full-Screen Focus Studios (Native Top-Layer <dialog>) */}
      <ExtemporeDrill
        profileId={selectedProfileId}
        isOpen={activeStudio === "extempore"}
        style={extemporeStyle}
        prepSeconds={extemporePrepSec}
        onClose={() => setActiveStudio(null)}
        onCompleted={() => void loadOverview(selectedProfileId, true)}
      />

      {selectedProfileId && (
        <ProfileDefenseDrill
          profileId={selectedProfileId}
          modeInfo={defenseMode}
          topicFocus={defenseTopicFocus}
          isOpen={activeStudio === "profile_defense"}
          onClose={() => setActiveStudio(null)}
          onCompleted={() => void loadOverview(selectedProfileId, true)}
        />
      )}

      {selectedProfileId && (
        <RedemptionDrill
          profileId={selectedProfileId}
          weaknesses={weaknesses}
          selectedIndex={redemptionIdx}
          isOpen={activeStudio === "redemption"}
          onSelectIndex={setRedemptionIdx}
          onClose={() => setActiveStudio(null)}
          onCompleted={() => void loadOverview(selectedProfileId, true)}
        />
      )}
    </div>
  );
}

export default function PracticePage() {
  return (
    <Suspense fallback={<div style={{ minHeight: "100vh", background: "var(--background)" }} />}>
      <PracticeContent />
    </Suspense>
  );
}
