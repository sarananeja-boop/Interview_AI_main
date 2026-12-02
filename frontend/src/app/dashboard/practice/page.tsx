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
import RedemptionDrill from "./components/RedemptionDrill";
import ExtemporeDrill from "./components/ExtemporeDrill";
import ProfileDefenseDrill from "./components/ProfileDefenseDrill";
import "./practice.css";

type DrillKey = "redemption" | "extempore" | "profile_defense";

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

function PracticeContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialDrill = (searchParams.get("drill") as DrillKey) || "redemption";
  const initialProfileId = searchParams.get("profileId");
  const initialInterviewId = searchParams.get("interviewId");
  const initialTurn = searchParams.get("turn") ? Number(searchParams.get("turn")) : null;

  const [user, setUser] = useState<{ name: string; email: string } | null>(null);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(initialProfileId);
  const [overview, setOverview] = useState<any | null>(null);
  const [activeDrill, setActiveDrill] = useState<DrillKey>(
    ["redemption", "extempore", "profile_defense"].includes(initialDrill)
      ? initialDrill
      : "redemption"
  );
  const [loading, setLoading] = useState(true);
  const [expandedAttemptId, setExpandedAttemptId] = useState<string | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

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

  if (!user) return null;

  const skill = overview?.skill_state;
  const currentTier = Number(skill?.current_tier || 1);
  const weaknesses = skill?.unresolved_weaknesses || [];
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
            <h1 className="page-title">Practice Drills</h1>
            <p className="page-subtitle">
              Focused 5-minute reps targeting your exact weak spots, timed extempore composure, and profile defense.
            </p>
          </div>
          <div className="header-controls">
            {profiles.length > 0 && (
              <select
                className="persona-select"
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
              className="settings-top-btn"
              onClick={() => setIsSettingsOpen(true)}
              title="Settings"
            >
              <span className="material-symbols-outlined" style={{ fontSize: 22 }}>
                settings
              </span>
            </button>
          </div>
        </header>

        {/* 5-Tier Earned Progressive Challenge Banner */}
        <section className="tier-banner">
          <div className="tier-top-row">
            <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
              <span className="tier-badge-lg">
                <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                  military_tech
                </span>
                {skill?.tier_label || "Tier 1 · Baseline"}
              </span>
              <span style={{ fontSize: "0.85rem", color: "var(--on-surface-variant)" }}>
                {skill?.completed_sessions || 0} completed mock{(skill?.completed_sessions || 0) !== 1 ? "s" : ""} ·{" "}
                {weaknesses.length} unredeemed weak answer{weaknesses.length !== 1 ? "s" : ""}
              </span>
            </div>
            <span style={{ fontSize: "0.82rem", color: "var(--outline)" }}>
              {skill?.unlock_next || "Complete a mock interview to start earning higher panel tiers."}
            </span>
          </div>

          <div className="tier-steps">
            {TIER_MILESTONES.map((m) => (
              <div
                key={m.tier}
                className={`tier-step ${m.tier <= currentTier ? "tier-step-reached" : ""}`}
              >
                <span className="tier-step-title">
                  {m.tier <= currentTier ? "✓ " : ""}
                  {m.title}
                </span>
                <span>{m.subtitle}</span>
              </div>
            ))}
          </div>
        </section>

        {/* Top 3 High-Impact Drills Selector */}
        <section className="drill-tabs">
          <button
            className={`drill-tab-card ${activeDrill === "redemption" ? "drill-tab-active" : ""}`}
            onClick={() => setActiveDrill("redemption")}
          >
            <div className="drill-tab-head">
              <span className="drill-tab-title">1. Redemption Round</span>
              <span className="drill-pill">{weaknesses.length} queued</span>
            </div>
            <p className="drill-tab-desc">
              Re-attempt your lowest-scoring answers from past mocks and clear them with a 7.0+ delivery.
            </p>
          </button>

          <button
            className={`drill-tab-card ${activeDrill === "extempore" ? "drill-tab-active" : ""}`}
            onClick={() => setActiveDrill("extempore")}
          >
            <div className="drill-tab-head">
              <span className="drill-tab-title">2. Extempore / Video Sprint</span>
              <span className="drill-pill">30s → 60-90s</span>
            </div>
            <p className="drill-tab-desc">
              FMS, IIM Indore &amp; Kira single-take pressure with MECE structure, WPM, filler, and local replay audit.
            </p>
          </button>

          <button
            className={`drill-tab-card ${activeDrill === "profile_defense" ? "drill-tab-active" : ""}`}
            onClick={() => setActiveDrill("profile_defense")}
          >
            <div className="drill-tab-head">
              <span className="drill-tab-title">3. Profile-Defense Grill</span>
              <span className="drill-pill">3-Turn Adaptive</span>
            </div>
            <p className="drill-tab-desc">
              Auto-rotates across your full CV: academics, internships, leadership, certifications, and Why MBA.
            </p>
          </button>
        </section>

        {/* Active Drill Body — silent refresh on completion keeps results mounted! */}
        {loading ? (
          <div className="drill-workspace">
            <p style={{ color: "var(--on-surface-variant)" }}>Loading your progression state...</p>
          </div>
        ) : activeDrill === "redemption" ? (
          selectedProfileId ? (
            <RedemptionDrill
              profileId={selectedProfileId}
              weaknesses={weaknesses}
              initialInterviewId={initialInterviewId}
              initialTurn={initialTurn}
              onCompleted={() => void loadOverview(selectedProfileId, true)}
            />
          ) : (
            <div className="drill-workspace">
              <p>Upload a resume persona first to unlock Redemption Round.</p>
            </div>
          )
        ) : activeDrill === "extempore" ? (
          <ExtemporeDrill
            profileId={selectedProfileId}
            onCompleted={() => void loadOverview(selectedProfileId, true)}
          />
        ) : selectedProfileId ? (
          <ProfileDefenseDrill
            profileId={selectedProfileId}
            modeInfo={defenseMode}
            onCompleted={() => void loadOverview(selectedProfileId, true)}
          />
        ) : (
          <div className="drill-workspace">
            <p>Upload a resume persona first to launch your auto-tailored Profile-Defense Drill.</p>
          </div>
        )}

        {/* Recent Completed Drill Reviews (Always Accessible) */}
        {recentAttempts.length > 0 && (
          <section className="drill-workspace" style={{ marginTop: "1.25rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ fontSize: "1.02rem", fontWeight: 700 }}>
                Recent Drill Reviews ({recentAttempts.length})
              </h3>
              <span style={{ fontSize: "0.78rem", color: "var(--outline)" }}>
                Click any completed drill to view your answers &amp; scorecard
              </span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
              {recentAttempts.map((att) => {
                const isOpen = expandedAttemptId === att.id;
                const ev = att.evaluation || {};
                const transcript: any[] = Array.isArray(att.transcript) ? att.transcript : [];
                return (
                  <div
                    key={att.id}
                    style={{
                      border: "var(--border-subtle)",
                      borderRadius: "12px",
                      background: "var(--surface-container-low)",
                      overflow: "hidden",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedAttemptId(isOpen ? null : att.id)}
                      style={{
                        width: "100%",
                        textAlign: "left",
                        padding: "0.85rem 1rem",
                        background: "transparent",
                        border: "none",
                        cursor: "pointer",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: "1rem",
                        color: "var(--on-surface)",
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", marginBottom: 4, flexWrap: "wrap" }}>
                          <span className="drill-pill">
                            {DRILL_LABELS[att.drill_type] || att.drill_type}
                          </span>
                          <span style={{ fontSize: "0.76rem", color: "var(--outline)" }}>
                            {att.created_at ? new Date(att.created_at).toLocaleString() : ""}
                          </span>
                        </div>
                        <div style={{ fontSize: "0.86rem", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {att.prompt_text}
                        </div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: "0.65rem", flexShrink: 0 }}>
                        <span style={{ fontWeight: 700, color: "var(--primary)", fontSize: "0.95rem" }}>
                          {att.score != null ? `${Number(att.score).toFixed(1)} / 10` : "—"}
                        </span>
                        <span className="material-symbols-outlined" style={{ fontSize: 18, color: "var(--outline)" }}>
                          {isOpen ? "expand_less" : "expand_more"}
                        </span>
                      </div>
                    </button>

                    {isOpen && (
                      <div style={{ padding: "0 1rem 1rem", borderTop: "var(--border-subtle)", display: "flex", flexDirection: "column", gap: "0.85rem", paddingTop: "0.85rem" }}>
                        {transcript.length > 0 && (
                          <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
                            {transcript.map((turn, idx) => (
                              <div
                                key={idx}
                                className={`chat-bubble ${turn.role === "interviewer" ? "chat-bubble-panel" : "chat-bubble-user"}`}
                                style={{ fontSize: "0.86rem", padding: "0.7rem 0.9rem" }}
                              >
                                <div style={{ fontSize: "0.68rem", fontWeight: 700, textTransform: "uppercase", color: "var(--outline)", marginBottom: 3 }}>
                                  {turn.role === "interviewer" ? "Panelist" : "Your Answer"}
                                </div>
                                {turn.content}
                              </div>
                            ))}
                          </div>
                        )}

                        {(ev.summary || ev.verdict) && (
                          <p style={{ fontSize: "0.88rem", lineHeight: 1.55 }}>
                            <strong>Verdict:</strong> {ev.summary || ev.verdict}
                          </p>
                        )}

                        {Array.isArray(ev.what_to_fix) && ev.what_to_fix.length > 0 && (
                          <div style={{ fontSize: "0.84rem" }}>
                            <strong style={{ color: "var(--error)" }}>What To Fix:</strong>
                            <ul style={{ paddingLeft: "1.1rem", marginTop: 4, display: "flex", flexDirection: "column", gap: 3 }}>
                              {ev.what_to_fix.map((pt: string, i: number) => (
                                <li key={i}>{pt}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {(ev.model_defense || ev.model_answer) && (
                          <div className="prompt-box" style={{ padding: "0.8rem 1rem" }}>
                            <div style={{ fontSize: "0.7rem", fontWeight: 700, textTransform: "uppercase", color: "var(--primary)", marginBottom: 4 }}>
                              9/10 Model Answer
                            </div>
                            <p style={{ fontSize: "0.86rem", lineHeight: 1.55 }}>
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
