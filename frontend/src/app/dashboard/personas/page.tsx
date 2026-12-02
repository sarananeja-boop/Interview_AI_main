"use client";

import SettingsModal from "@/app/components/SettingsModal";
import ThemeToggle from "@/app/components/ThemeToggle";
import AppSidebar from "@/app/components/AppSidebar";
import "./personas.css";

import { useEffect, useState, useCallback, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  isAuthenticated,
  getUser,
  listProfiles,
  uploadResume,
  deleteProfile,
  pasteResume,
  updateProfile,
  getActivePersonaId,
  setActivePersonaId,
  clearActivePersonaId,
} from "@/lib/api";

interface PersonaProfile {
  id: string;
  persona_name?: string;
  name?: string;
  candidate_type?: string;
  created_at: string;
}

export default function PersonasPage() {
  const router = useRouter();
  const [user, setUser] = useState<{ name: string; email: string } | null>(null);
  const [profiles, setProfiles] = useState<PersonaProfile[]>([]);
  const [uploading, setUploading] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const [activeTab, setActiveTab] = useState<"upload" | "paste">("upload");
  const [pasteText, setPasteText] = useState("");
  const [pasteName, setPasteName] = useState("");
  const [activePersonaId, setActivePersonaIdState] = useState<string | null>(null);

  const [namingModal, setNamingModal] = useState<{
    show: boolean;
    profileId: string;
    suggestedName: string;
  } | null>(null);
  const [personaNameInput, setPersonaNameInput] = useState("");
  const [namingSaving, setNamingSaving] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const loadProfiles = useCallback(async () => {
    try {
      const data = await listProfiles();
      setProfiles(data);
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
    setActivePersonaIdState(getActivePersonaId());
    loadProfiles();
  }, [router, loadProfiles]);

  useEffect(() => {
    if (namingModal?.show) {
      setTimeout(() => nameInputRef.current?.focus(), 100);
    }
  }, [namingModal?.show]);

  const handleFileUpload = async (file: File) => {
    if (profiles.length >= 5) {
      setUploadError("Maximum 5 personas allowed.");
      return;
    }
    setUploadError("");
    setUploading(true);
    try {
      const result = await uploadResume(file);
      await loadProfiles();
      const suggestedName =
        result?.parsed_profile?.name || file.name.replace(/\.[^.]+$/, "");
      setPersonaNameInput(suggestedName);
      setNamingModal({ show: true, profileId: result.id, suggestedName });
    } catch (err: unknown) {
      setUploadError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const f = e.dataTransfer.files[0];
    if (f) handleFileUpload(f);
  };

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) handleFileUpload(f);
  };

  const handlePasteSubmit = async () => {
    if (profiles.length >= 5) {
      setUploadError("Maximum 5 personas allowed.");
      return;
    }
    if (!pasteText.trim()) {
      setUploadError("Paste text first.");
      return;
    }
    setUploadError("");
    setUploading(true);
    try {
      const result = await pasteResume(pasteText, pasteName || "Pasted Resume");
      setPasteText("");
      setPasteName("");
      await loadProfiles();
      const suggestedName = result?.parsed_profile?.name || pasteName || "My Persona";
      setPersonaNameInput(suggestedName);
      setNamingModal({ show: true, profileId: result.id, suggestedName });
    } catch (err: unknown) {
      setUploadError(err instanceof Error ? err.message : "Paste failed");
    } finally {
      setUploading(false);
    }
  };

  const handleNamingSave = async () => {
    if (!namingModal) return;
    setNamingSaving(true);
    try {
      await updateProfile(namingModal.profileId, {
        persona_name: personaNameInput || namingModal.suggestedName,
      });
      await loadProfiles();
      setNamingModal(null);
    } catch {
      setNamingModal(null);
    } finally {
      setNamingSaving(false);
    }
  };

  const handleDeleteProfile = async (id: string) => {
    if (
      !window.confirm(
        "Delete persona? This also deletes all its interviews and evaluations."
      )
    ) {
      return;
    }
    try {
      await deleteProfile(id);
      if (getActivePersonaId() === id) {
        clearActivePersonaId();
        setActivePersonaIdState(null);
      }
      await loadProfiles();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Delete failed");
    }
  };

  const handleSetActive = (id: string) => {
    setActivePersonaId(id);
    setActivePersonaIdState(id);
  };

  if (!user) return null;

  return (
    <div className="dashboard-layout personas-page">
      <SettingsModal isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
      <AppSidebar activePage="personas" user={user} />

      <main className="main-content">
        <header className="hero-section">
          <div>
            <h1 className="hero-heading">Manage Personas</h1>
            <p className="hero-subtitle">Upload and customize up to 5 Candidate Personas.</p>
          </div>
          <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
            <ThemeToggle />
            <button
              className="settings-top-btn"
              onClick={() => setIsSettingsOpen(true)}
              title="Settings"
            >
              <span className="material-symbols-outlined" style={{ fontSize: 24 }}>
                settings
              </span>
            </button>
          </div>
        </header>

        {profiles.length < 5 && (
          <section className="upload-card">
            <div className="upload-card-header">
              <h3 className="upload-card-title">Add Persona from Resume</h3>
              <div className="tab-switcher">
                <button
                  className={`tab-btn ${activeTab === "upload" ? "tab-active" : ""}`}
                  onClick={() => setActiveTab("upload")}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                    upload_file
                  </span>
                  Upload File
                </button>
                <button
                  className={`tab-btn ${activeTab === "paste" ? "tab-active" : ""}`}
                  onClick={() => setActiveTab("paste")}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                    content_paste
                  </span>
                  Paste Text
                </button>
              </div>
            </div>

            {activeTab === "upload" ? (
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
                    <p className="loading-text">Parsing...</p>
                  </div>
                ) : (
                  <>
                    <div className="upload-icon-wrap">
                      <span
                        className="material-symbols-outlined"
                        style={{ fontSize: 40, color: "var(--primary)" }}
                      >
                        cloud_upload
                      </span>
                    </div>
                    <p className="upload-main-text">
                      Drop your resume here or click to upload
                    </p>
                    <p className="upload-sub-text">PDF, DOCX, or TXT — max 10MB</p>
                    <input
                      type="file"
                      accept=".pdf,.docx,.txt"
                      onChange={handleFileInput}
                      className="upload-input"
                      id="resume-upload"
                    />
                    <label htmlFor="resume-upload" className="upload-btn">
                      <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                        folder_open
                      </span>
                      Choose File
                    </label>
                  </>
                )}
              </div>
            ) : (
              <div className="paste-zone">
                {uploading ? (
                  <div className="upload-loading">
                    <div className="spinner" />
                    <p className="loading-text">Parsing...</p>
                  </div>
                ) : (
                  <div className="paste-form">
                    <input
                      type="text"
                      className="input"
                      placeholder="Candidate Name"
                      value={pasteName}
                      onChange={(e) => setPasteName(e.target.value)}
                    />
                    <textarea
                      className="input"
                      placeholder="Paste resume text..."
                      rows={8}
                      style={{ resize: "vertical", fontSize: "0.9rem" }}
                      value={pasteText}
                      onChange={(e) => setPasteText(e.target.value)}
                    />
                    <button
                      className="btn btn-primary paste-submit-btn"
                      onClick={handlePasteSubmit}
                    >
                      <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                        play_arrow
                      </span>
                      Process Resume
                    </button>
                  </div>
                )}
              </div>
            )}
            {uploadError && <div className="auth-error">{uploadError}</div>}
          </section>
        )}

        <section className="profiles-section">
          <div className="profiles-header">
            <div className="profiles-title-row">
              <span
                className="material-symbols-outlined"
                style={{ color: "var(--primary)", fontSize: 22 }}
              >
                folder_shared
              </span>
              <h3 className="profiles-title">Your Personas</h3>
            </div>
            <span className="profile-count">
              {profiles.length} profile{profiles.length !== 1 ? "s" : ""}
            </span>
          </div>
          <div className="profiles-list">
            {profiles.map((p) => {
              const isPersonaActive = activePersonaId === p.id;
              const displayName = p.persona_name || p.name || "Unnamed Profile";
              return (
                <div
                  key={p.id}
                  className={`profile-card ${isPersonaActive ? "profile-card-active" : ""}`}
                >
                  <div className="profile-icon-wrap">
                    <span
                      className="material-symbols-outlined"
                      style={{ fontSize: 22, color: "var(--on-primary-container)" }}
                    >
                      description
                    </span>
                    {isPersonaActive && (
                      <span title="Active Persona" className="active-dot" />
                    )}
                  </div>
                  <div className="profile-info">
                    <div className="profile-name">
                      {displayName}
                      {isPersonaActive && <span className="active-pill">ACTIVE</span>}
                    </div>
                    <div className="profile-meta">
                      {p.candidate_type || "Candidate"} •{" "}
                      {new Date(p.created_at).toLocaleDateString()}
                    </div>
                  </div>
                  <div className="profile-actions">
                    {!isPersonaActive && (
                      <button
                        className="action-btn set-active-btn"
                        onClick={() => handleSetActive(p.id)}
                        title="Set as active persona"
                      >
                        <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                          radio_button_unchecked
                        </span>
                        Set Active
                      </button>
                    )}
                    <button
                      className="action-btn delete-btn"
                      onClick={() => handleDeleteProfile(p.id)}
                      title="Delete"
                    >
                      <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                        delete
                      </span>
                    </button>
                    <Link
                      href={`/dashboard/personas/${p.id}`}
                      className="action-btn start-btn"
                    >
                      <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                        open_in_new
                      </span>{" "}
                      Open
                    </Link>
                  </div>
                </div>
              );
            })}
            {profiles.length === 0 && !uploading && (
              <div
                className="auth-error"
                style={{ background: "transparent", color: "var(--outline)", margin: 0 }}
              >
                No personas yet. Create one above.
              </div>
            )}
          </div>
        </section>
      </main>

      {namingModal?.show && (
        <div className="naming-backdrop">
          <div className="naming-card">
            <div className="naming-badge">
              <span
                className="material-symbols-outlined"
                style={{ fontSize: 28, color: "#22c55e" }}
              >
                check_circle
              </span>
            </div>
            <h2 className="naming-title">Persona Created!</h2>
            <p className="naming-subtitle">
              Your CV has been parsed. Give this persona a name so you can find it easily.
            </p>
            <div style={{ marginBottom: "1.5rem" }}>
              <label className="naming-label">Persona Name</label>
              <input
                ref={nameInputRef}
                value={personaNameInput}
                onChange={(e) => setPersonaNameInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleNamingSave()}
                placeholder="e.g. Sarandeep — Finance 2026"
                className="naming-input"
              />
            </div>
            <div className="naming-actions">
              <button
                onClick={() => setNamingModal(null)}
                className="naming-skip-btn"
              >
                Skip
              </button>
              <button
                onClick={handleNamingSave}
                disabled={namingSaving}
                className="naming-save-btn"
                style={{ cursor: namingSaving ? "wait" : "pointer" }}
              >
                {namingSaving ? (
                  <span className="naming-spinner" />
                ) : (
                  <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                    save
                  </span>
                )}
                Save Name
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
