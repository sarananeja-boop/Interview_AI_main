"use client";

import SettingsModal from "@/app/components/SettingsModal";
import ThemeToggle from "@/app/components/ThemeToggle";
import AppSidebar from "@/app/components/AppSidebar";
import ActivityCalendar from "@/app/components/ActivityCalendar";
import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  deleteProfile,
  getActivePersonaId,
  getDrillsOverview,
  getUser,
  isAuthenticated,
  listInterviewHistory,
  listProfiles,
  setActivePersonaId,
  uploadResume,
} from "@/lib/api";
import { formatPersonaLabel } from "@/lib/constants";

interface Profile {
  id: string;
  resume_filename: string;
  persona_name?: string;
  name: string;
  created_at: string;
}

interface InterviewRecord {
  id: string;
  status: string;
  interview_type: string;
  started_at: string;
  overall_score?: number;
  persona: string;
}

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<{ name: string; email: string } | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [recentInterviews, setRecentInterviews] = useState<InterviewRecord[]>([]);
  const [allCompletedCount, setAllCompletedCount] = useState(0);
  const [activityData, setActivityData] = useState<Record<string, number>>({});
  const [skillState, setSkillState] = useState<any | null>(null);
  const [showUploadDrawer, setShowUploadDrawer] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  const loadProfiles = useCallback(async () => {
    try {
      const data: Profile[] = await listProfiles();
      setProfiles(data || []);
      const activeId = getActivePersonaId() || data?.[0]?.id;
      if (activeId) {
        getDrillsOverview(activeId)
          .then((ov) => setSkillState(ov?.skill_state || null))
          .catch(() => {});
      }
    } catch {
      /* ignore */
    }
  }, []);

  const loadRecentInterviews = useCallback(async () => {
    try {
      const data: InterviewRecord[] = await listInterviewHistory();
      setRecentInterviews(data.slice(0, 4));
      setAllCompletedCount(data.filter((i) => i.status === "completed").length);

      const counts: Record<string, number> = {};
      data.forEach((interview: InterviewRecord) => {
        if (interview.started_at) {
          const date = new Date(interview.started_at);
          const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
          counts[dateStr] = (counts[dateStr] || 0) + 1;
        }
      });
      setActivityData(counts);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated()) {
      router.push("/login");
      return;
    }
    setUser(getUser());
    void loadProfiles();
    void loadRecentInterviews();
  }, [router, loadProfiles, loadRecentInterviews]);

  const handleFileUpload = async (file: File) => {
    setUploadError("");
    setUploading(true);
    try {
      const created = await uploadResume(file);
      if (created?.id) {
        setActivePersonaId(created.id);
      }
      await loadProfiles();
      setShowUploadDrawer(false);
    } catch (err: unknown) {
      setUploadError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteProfile = async (id: string) => {
    if (!confirm("Are you sure you want to delete this profile?")) return;
    try {
      await deleteProfile(id);
      await loadProfiles();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to delete profile");
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files[0];
    if (file) void handleFileUpload(file);
  };

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void handleFileUpload(file);
  };

  if (!user) return null;

  const firstName = user.name?.split(" ")[0] || "Candidate";
  const hasProfiles = profiles.length > 0;
  const activeProfileId = getActivePersonaId() || profiles[0]?.id;
  const activeProfile = profiles.find((p) => p.id === activeProfileId) || profiles[0];
  const unredeemedCount = (skillState?.unresolved_weaknesses || []).length;

  return (
    <div className="dashboard-layout">
      <AppSidebar activePage="dashboard" user={user} />

      <main className="main-content">
        <header className="page-header">
          <div>
            <h1 className="page-title">
              Welcome back, <span className="name-highlight">{firstName}</span>
            </h1>
            <p className="page-subtitle">
              {hasProfiles
                ? "Your personal IIM prep desk — pick up your next mock, spin an extempore, or sharpen your weak answers."
                : "Upload your resume once to unlock personalized panel grilling, adaptive drills, and real-time coaching."}
            </p>
          </div>
          <div className="header-actions">
            {hasProfiles && (
              <button
                type="button"
                className="btn btn-secondary upload-toggle-btn"
                onClick={() => setShowUploadDrawer((v) => !v)}
              >
                <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                  {showUploadDrawer ? "close" : "upload_file"}
                </span>
                {showUploadDrawer ? "Close Upload" : "Upload Resume"}
              </button>
            )}
            <ThemeToggle />
            <button
              type="button"
              className="settings-top-btn"
              onClick={() => setIsSettingsOpen(true)}
              title="Control Center Settings"
              aria-label="Open settings"
            >
              <span className="material-symbols-outlined" style={{ fontSize: 22 }}>
                settings
              </span>
            </button>
          </div>
        </header>

        {/* ── Returning Student Readiness Hero ── */}
        {hasProfiles && (
          <section className="readiness-hero">
            <div className="readiness-left">
              <div className="readiness-meta-row">
                <span className="tier-pill">
                  <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                    military_tech
                  </span>
                  {skillState?.tier_label || "Tier 1 · Baseline"}
                </span>
                <span className="readiness-dot-sep">
                  {activeProfile?.persona_name || activeProfile?.name || "Active Persona"}
                </span>
              </div>
              <h2 className="readiness-heading">
                Ready for your next panel room?
              </h2>
              <p className="readiness-sub">
                {unredeemedCount > 0
                  ? `You have ${unredeemedCount} flagged answer${unredeemedCount > 1 ? "s" : ""} queued for redemption and ${allCompletedCount} completed mock${allCompletedCount !== 1 ? "s" : ""}.`
                  : `${allCompletedCount} mock interview${allCompletedCount !== 1 ? "s" : ""} logged so far. Warm up with a 5-minute drill or jump straight into a full simulated panel.`}
              </p>
              <div className="readiness-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() =>
                    router.push(
                      activeProfile ? `/interview/setup?profile=${activeProfile.id}` : "/interview/setup"
                    )
                  }
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 19 }}>
                    play_arrow
                  </span>
                  Start Mock Interview
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => router.push("/dashboard/practice")}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 19 }}>
                    casino
                  </span>
                  Open Practice Arena
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => router.push("/dashboard/news")}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                    newspaper
                  </span>
                  Today&apos;s Brief
                </button>
              </div>
            </div>

            <div className="readiness-stats">
              <div className="mini-stat">
                <span className="mini-stat-label">Completed Mocks</span>
                <span className="mini-stat-value">{allCompletedCount}</span>
              </div>
              <div className="mini-stat">
                <span className="mini-stat-label">Active Personas</span>
                <span className="mini-stat-value">{profiles.length}</span>
              </div>
              <div className="mini-stat">
                <span className="mini-stat-label">Redemptions Queued</span>
                <span className="mini-stat-value">{unredeemedCount}</span>
              </div>
            </div>
          </section>
        )}

        {/* ── Upload Zone (Expanded automatically for first-time users, collapsible drawer for returning users) ── */}
        {(!hasProfiles || showUploadDrawer) && (
          <section className="section-card">
            <h2 className="section-title">
              <span className="material-symbols-outlined" style={{ fontSize: 20 }}>
                upload_file
              </span>
              {hasProfiles ? "Upload Another Resume Persona" : "Upload Your Resume to Begin"}
            </h2>

            <div
              className={`upload-zone ${dragActive ? "upload-zone-active" : ""} ${uploading ? "upload-zone-uploading" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
            >
              {uploading ? (
                <div className="upload-loading">
                  <div className="spinner" />
                  <p style={{ fontWeight: 600 }}>Parsing your resume with AI...</p>
                  <p className="upload-hint">This usually takes 15–30 seconds</p>
                </div>
              ) : (
                <>
                  <div style={{ marginBottom: "0.75rem" }}>
                    <span className="material-symbols-outlined" style={{ fontSize: 44, color: "var(--primary)" }}>
                      cloud_upload
                    </span>
                  </div>
                  <p style={{ fontWeight: 600, color: "var(--on-surface)" }}>
                    Drop your resume here or click to browse
                  </p>
                  <p className="upload-hint">
                    PDF, DOCX, or TXT — max 10MB · Encrypted privately in your account
                  </p>
                  <input
                    type="file"
                    accept=".pdf,.docx,.txt"
                    onChange={handleFileInput}
                    className="upload-input"
                    id="resume-upload"
                  />
                  <label htmlFor="resume-upload" className="upload-btn">
                    Choose File
                  </label>
                </>
              )}
            </div>

            {uploadError && <div className="error-msg">{uploadError}</div>}
          </section>
        )}

        {/* ── Activity Calendar ── */}
        <section className="section-card">
          <h2 className="section-title">
            <span className="material-symbols-outlined" style={{ fontSize: 20 }}>
              calendar_month
            </span>
            Practice Consistency
          </h2>
          <ActivityCalendar data={activityData} weeks={52} />
        </section>

        {/* ── Bottom Two-Column Desk: Personas + Recent Activity ── */}
        <div className="desk-grid">
          {profiles.length > 0 && (
            <section className="section-card">
              <div className="section-title-row">
                <h2 className="section-title">
                  <span className="material-symbols-outlined" style={{ fontSize: 20 }}>
                    folder_open
                  </span>
                  Your Personas
                </h2>
                <Link href="/dashboard/personas" className="view-all-link">
                  Manage All
                  <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                    arrow_forward
                  </span>
                </Link>
              </div>
              <div className="profiles-list">
                {profiles.map((p) => (
                  <div key={p.id} className="profile-card">
                    <div className="profile-icon">
                      <span className="material-symbols-outlined" style={{ fontSize: 20, color: "var(--primary)" }}>
                        person
                      </span>
                    </div>
                    <div className="profile-info">
                      <div className="profile-name">
                        {p.persona_name || p.name || "Unnamed Profile"}
                      </div>
                      <div className="profile-meta">
                        {p.resume_filename} · {new Date(p.created_at).toLocaleDateString()}
                      </div>
                    </div>
                    <div className="profile-actions">
                      <button
                        type="button"
                        className="start-interview-btn"
                        onClick={() => router.push(`/interview/setup?profile=${p.id}`)}
                      >
                        <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                          play_arrow
                        </span>
                        Interview
                      </button>
                      <button
                        type="button"
                        className="delete-icon-btn"
                        onClick={() => handleDeleteProfile(p.id)}
                        title="Delete Persona"
                        aria-label="Delete persona"
                      >
                        <span className="material-symbols-outlined" style={{ fontSize: 17 }}>
                          delete
                        </span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {recentInterviews.length > 0 && (
            <section className="section-card">
              <div className="section-title-row">
                <h2 className="section-title">
                  <span className="material-symbols-outlined" style={{ fontSize: 20 }}>
                    schedule
                  </span>
                  Recent Interviews
                </h2>
                <Link href="/dashboard/history" className="view-all-link">
                  View History
                  <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                    arrow_forward
                  </span>
                </Link>
              </div>
              <div className="recent-list">
                {recentInterviews.map((interview) => (
                  <div key={interview.id} className="recent-item">
                    <div
                      className={`recent-score ${interview.status === "completed" ? "score-completed" : "score-pending"}`}
                    >
                      {interview.status === "completed" && interview.overall_score != null
                        ? interview.overall_score.toFixed(1)
                        : "—"}
                    </div>
                    <div className="recent-info">
                      <div className="recent-title">
                        {formatPersonaLabel(interview.persona, true)}
                      </div>
                      <div className="recent-meta">
                        {new Date(interview.started_at).toLocaleDateString(undefined, {
                          month: "short",
                          day: "numeric",
                        })}
                        {" · "}
                        {interview.status === "completed" ? "Completed" : "In Progress"}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="recent-action-btn"
                      onClick={() =>
                        router.push(
                          interview.status === "completed"
                            ? `/interview/review?id=${interview.id}`
                            : `/interview/live?id=${interview.id}`
                        )
                      }
                      aria-label={interview.status === "completed" ? "View evaluation report" : "Resume interview"}
                    >
                      <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                        {interview.status === "completed" ? "visibility" : "play_arrow"}
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </main>

      <style jsx>{`
        .dashboard-layout {
          display: flex;
          min-height: 100vh;
          background-color: var(--background);
          background-image:
            radial-gradient(at 0% 0%, color-mix(in srgb, var(--primary) 6%, transparent) 0px, transparent 50%),
            radial-gradient(at 100% 100%, color-mix(in srgb, var(--primary) 7%, transparent) 0px, transparent 52%);
          background-attachment: fixed;
          width: 100vw;
          min-width: 100vw;
          overflow-x: hidden;
        }

        .main-content {
          margin-left: var(--sidebar-width, 260px);
          padding: 2.25rem 3.5rem 4.5rem;
          width: calc(100vw - 260px);
          display: flex;
          flex-direction: column;
          gap: 1.5rem;
        }

        .page-header {
          display: flex;
          justify-content: space-between;
          align-items: flex-end;
          gap: 1rem;
          flex-wrap: wrap;
        }

        .page-title {
          font-family: var(--font-display);
          font-size: clamp(1.85rem, 2.5vw, 2.3rem);
          font-weight: 600;
          letter-spacing: -0.025em;
          color: var(--on-background);
          line-height: 1.15;
          margin-bottom: 0.3rem;
        }

        .name-highlight {
          color: var(--primary);
        }

        .page-subtitle {
          font-size: 0.94rem;
          color: var(--on-surface-variant);
          max-width: 64ch;
        }

        .header-actions {
          display: flex;
          gap: 0.65rem;
          align-items: center;
        }

        .upload-toggle-btn {
          padding: 0.55rem 1rem;
          font-size: 0.84rem;
        }

        .settings-top-btn {
          display: flex;
          align-items: center;
          justify-content: center;
          width: 42px;
          height: 42px;
          border-radius: 50%;
          border: var(--border-subtle);
          background: var(--surface);
          color: var(--on-surface-variant);
          cursor: pointer;
          transition: transform 150ms var(--ease-out), color 150ms ease, border-color 150ms ease;
        }

        .settings-top-btn:active {
          transform: scale(0.95);
        }

        /* ── Returning Student Readiness Hero ── */
        .readiness-hero {
          display: grid;
          grid-template-columns: minmax(0, 1.5fr) minmax(240px, 0.85fr);
          gap: 1.5rem;
          padding: 1.85rem 2rem;
          border-radius: 20px;
          background:
            radial-gradient(ellipse at 100% 0%, color-mix(in srgb, var(--primary) 14%, transparent), transparent 55%),
            var(--surface);
          border: 1px solid color-mix(in srgb, var(--primary) 24%, var(--outline-variant));
          box-shadow: var(--shadow-md);
          align-items: center;
        }

        .readiness-meta-row {
          display: flex;
          align-items: center;
          gap: 0.7rem;
          flex-wrap: wrap;
          margin-bottom: 0.7rem;
        }

        .tier-pill {
          display: inline-flex;
          align-items: center;
          gap: 0.38rem;
          padding: 0.32rem 0.85rem;
          border-radius: 999px;
          background: var(--primary-fixed);
          color: var(--on-primary-fixed);
          font-size: 0.78rem;
          font-weight: 700;
        }

        .readiness-dot-sep {
          font-size: 0.84rem;
          font-weight: 600;
          color: var(--on-surface-variant);
        }

        .readiness-heading {
          font-family: var(--font-display);
          font-size: clamp(1.35rem, 2.1vw, 1.7rem);
          font-weight: 600;
          letter-spacing: -0.02em;
          color: var(--on-surface);
          margin-bottom: 0.4rem;
        }

        .readiness-sub {
          font-size: 0.92rem;
          color: var(--on-surface-variant);
          line-height: 1.55;
          margin-bottom: 1.2rem;
          max-width: 58ch;
        }

        .readiness-actions {
          display: flex;
          gap: 0.7rem;
          flex-wrap: wrap;
          align-items: center;
        }

        .readiness-stats {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 0.75rem;
        }

        .mini-stat {
          padding: 1rem 0.9rem;
          border-radius: 14px;
          background: var(--surface-container-low);
          border: var(--border-subtle);
          display: flex;
          flex-direction: column;
          gap: 0.25rem;
        }

        .mini-stat-label {
          font-size: 0.74rem;
          color: var(--on-surface-variant);
          font-weight: 600;
        }

        .mini-stat-value {
          font-family: var(--font-display);
          font-size: 1.65rem;
          font-weight: 600;
          color: var(--primary);
          font-variant-numeric: tabular-nums;
          line-height: 1.1;
        }

        /* ── Section Cards ── */
        .section-card {
          background: var(--surface);
          border: var(--border-subtle);
          border-radius: 18px;
          padding: 1.6rem 1.75rem;
          box-shadow: var(--shadow-sm);
        }

        .desk-grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 1.35rem;
          align-items: start;
        }

        .section-title {
          display: flex;
          align-items: center;
          gap: 0.5rem;
          font-family: var(--font-display);
          font-size: 1.15rem;
          font-weight: 600;
          color: var(--on-background);
          margin-bottom: 1.15rem;
        }

        .section-title-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 1.15rem;
        }

        .section-title-row .section-title {
          margin-bottom: 0;
        }

        .view-all-link {
          display: inline-flex;
          align-items: center;
          gap: 0.25rem;
          font-size: 0.82rem;
          font-weight: 600;
          color: var(--primary);
          text-decoration: none;
        }

        /* ── Upload Zone ── */
        .upload-zone {
          border: 1.5px dashed var(--outline-variant);
          border-radius: 14px;
          padding: 2.2rem 1.5rem;
          text-align: center;
          transition: border-color 180ms ease, background-color 180ms ease;
          cursor: pointer;
          position: relative;
          background: var(--surface-container-low);
        }

        .upload-zone:hover,
        .upload-zone-active {
          border-color: var(--primary);
          background: color-mix(in srgb, var(--primary) 6%, var(--surface-container-low));
        }

        .upload-input {
          position: absolute;
          inset: 0;
          opacity: 0;
          cursor: pointer;
        }

        .upload-loading {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 0.5rem;
        }

        .upload-hint {
          font-size: 0.82rem;
          color: var(--on-surface-variant);
          margin-top: 0.25rem;
        }

        .upload-btn {
          display: inline-flex;
          align-items: center;
          padding: 0.6rem 1.25rem;
          background: var(--primary);
          color: var(--on-primary);
          border-radius: 9px;
          font-size: 0.86rem;
          font-weight: 600;
          cursor: pointer;
          margin-top: 1rem;
        }

        .spinner {
          width: 30px;
          height: 30px;
          border: 3px solid color-mix(in srgb, var(--primary) 20%, transparent);
          border-top-color: var(--primary);
          border-radius: 50%;
          animation: spin 0.8s linear infinite;
        }

        @keyframes spin {
          to {
            transform: rotate(360deg);
          }
        }

        .error-msg {
          margin-top: 0.75rem;
          padding: 0.65rem 1rem;
          background: color-mix(in srgb, var(--error) 8%, var(--surface-container-low));
          border: 1px solid color-mix(in srgb, var(--error) 35%, transparent);
          border-radius: 10px;
          color: var(--error);
          font-size: 0.86rem;
          font-weight: 500;
        }

        /* ── Profiles & Recent Activity ── */
        .profiles-list,
        .recent-list {
          display: flex;
          flex-direction: column;
          gap: 0.65rem;
        }

        .profile-card,
        .recent-item {
          display: flex;
          align-items: center;
          gap: 0.9rem;
          padding: 0.9rem 1rem;
          border: var(--border-subtle);
          border-radius: 12px;
          background: var(--surface-container-low);
          transition: border-color 160ms ease, transform 160ms var(--ease-out);
        }

        .profile-card:hover,
        .recent-item:hover {
          border-color: color-mix(in srgb, var(--primary) 40%, var(--outline-variant));
        }

        .profile-icon {
          width: 40px;
          height: 40px;
          border-radius: 10px;
          background: color-mix(in srgb, var(--primary) 12%, var(--surface));
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }

        .profile-info,
        .recent-info {
          flex: 1;
          min-width: 0;
        }

        .profile-name,
        .recent-title {
          font-size: 0.94rem;
          font-weight: 600;
          color: var(--on-surface);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .profile-meta,
        .recent-meta {
          font-size: 0.78rem;
          color: var(--on-surface-variant);
          margin-top: 2px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .profile-actions {
          display: flex;
          gap: 0.45rem;
          align-items: center;
        }

        .start-interview-btn {
          display: inline-flex;
          align-items: center;
          gap: 0.3rem;
          padding: 0.45rem 0.85rem;
          background: color-mix(in srgb, var(--primary) 14%, var(--surface));
          color: var(--primary);
          border: 1px solid color-mix(in srgb, var(--primary) 28%, transparent);
          border-radius: 8px;
          font-family: var(--font-sans);
          font-size: 0.8rem;
          font-weight: 600;
          cursor: pointer;
          transition: transform 140ms var(--ease-out), background-color 150ms ease;
          white-space: nowrap;
        }

        .start-interview-btn:active {
          transform: scale(0.96);
        }

        .delete-icon-btn {
          width: 34px;
          height: 34px;
          border-radius: 8px;
          border: var(--border-subtle);
          background: transparent;
          color: var(--on-surface-variant);
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          transition: color 150ms ease, border-color 150ms ease;
        }

        .delete-icon-btn:hover {
          color: var(--error);
          border-color: color-mix(in srgb, var(--error) 45%, transparent);
        }

        .recent-score {
          width: 42px;
          height: 42px;
          border-radius: 11px;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 0.9rem;
          font-weight: 700;
          font-variant-numeric: tabular-nums;
          flex-shrink: 0;
        }

        .score-completed {
          background: color-mix(in srgb, var(--primary) 15%, var(--surface));
          color: var(--primary);
        }

        .score-pending {
          background: color-mix(in srgb, var(--accent-warning) 15%, var(--surface));
          color: var(--accent-warning);
        }

        .recent-action-btn {
          display: flex;
          align-items: center;
          justify-content: center;
          width: 36px;
          height: 36px;
          border-radius: 9px;
          border: var(--border-subtle);
          background: var(--surface);
          color: var(--primary);
          cursor: pointer;
          flex-shrink: 0;
          transition: transform 140ms var(--ease-out), border-color 150ms ease;
        }

        .recent-action-btn:active {
          transform: scale(0.95);
        }

        @media (max-width: 980px) {
          .main-content {
            margin-left: 0;
            padding: 1.5rem 1.25rem 3.5rem;
            width: 100vw;
          }

          .readiness-hero,
          .desk-grid {
            grid-template-columns: 1fr;
          }
        }
      `}</style>
      <SettingsModal isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
    </div>
  );
}
