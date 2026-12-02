/**
 * Backend API client for the IIM Interview Simulator.
 * All API calls go through this module.
 */

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

/** Get stored user */
function getUserFromStorage(): any | null {
  if (typeof window === "undefined") return null;
  const raw = localStorage.getItem("user");
  if (!raw || raw === "undefined") return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    console.error("Failed to parse user from localStorage", e);
    return null;
  }
}

/** Default request timeout in milliseconds */
const REQUEST_TIMEOUT_MS = 45_000;

/** Transient HTTP status codes worth retrying */
const RETRYABLE_STATUSES = [503, 504];

/** Make authenticated API request with timeout and retry logic */
export async function apiFetch(
  endpoint: string,
  options: RequestInit = {},
  { timeoutMs = REQUEST_TIMEOUT_MS, retries = 1 } = {}
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };

  // Ensure cookies are sent with every request
  const fetchOptions: RequestInit = {
    ...options,
    headers,
    credentials: "include",
  };

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(`${API_BASE}${endpoint}`, {
        ...fetchOptions,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (res.status === 401) {
        // Token expired or invalid — clear and redirect
        if (typeof window !== "undefined" && !window.location.pathname.includes("/login")) {
          localStorage.removeItem("user");
          window.location.href = "/login";
        }
      }

      // Retry on transient server errors
      if (RETRYABLE_STATUSES.includes(res.status) && attempt < retries) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        continue;
      }

      return res;
    } catch (err: unknown) {
      clearTimeout(timeoutId);

      if (err instanceof DOMException && err.name === "AbortError") {
        lastError = new Error(
          `Request to ${endpoint} timed out after ${timeoutMs / 1000}s. The server may be overloaded.`
        );
      } else {
        lastError = err instanceof Error ? err : new Error(String(err));
      }

      // Retry on network errors
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        continue;
      }
    }
  }

  throw lastError ?? new Error(`Request to ${endpoint} failed after retries`);
}

// ============ Auth ============

export async function logout() {
  try {
    await apiFetch("/api/auth/logout", { method: "POST" });
  } catch (e) {
    // Ignore error on logout
  }
  localStorage.removeItem("user");
  window.location.href = "/";
}

export function ensureAuth() {
  if (!isAuthenticated()) {
    if (typeof window !== "undefined") {
      window.location.href = "/login";
    }
    throw new Error("Not authenticated");
  }
}

export function getUser() {
  return getUserFromStorage();
}

export function isAuthenticated(): boolean {
  return !!getUser();
}

// ============ Profile ============

export async function uploadResume(file: File) {
  const formData = new FormData();
  formData.append("file", file);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 60_000);

  try {
    const res = await fetch(`${API_BASE}/api/profile/upload`, {
      method: "POST",
      body: formData,
      credentials: "include",
      signal: controller.signal,
    });
    if (res.status === 401) {
      if (typeof window !== "undefined" && !window.location.pathname.includes("/login")) {
        localStorage.removeItem("user");
        window.location.href = "/login";
      }
      throw new Error("Session expired. Please log in again.");
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.detail || "Upload failed");
    }
    return res.json();
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new Error("Resume upload timed out after 60s. Please try again.");
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function pasteResume(text: string, name: string = "Pasted Resume") {
  const res = await apiFetch("/api/profile/paste", {
    method: "POST",
    body: JSON.stringify({ text, name }),
  });
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.detail || "Paste failed");
  }
  return res.json();
}

export async function getProfile(profileId: string) {
  const res = await apiFetch(`/api/profile/${profileId}`);
  if (!res.ok) throw new Error("Failed to fetch profile");
  return res.json();
}

export async function listProfiles() {
  const res = await apiFetch("/api/profile/");
  if (!res.ok) throw new Error("Failed to list profiles");
  return res.json();
}

export async function deleteProfile(profileId: string) {
  const res = await apiFetch(`/api/profile/${profileId}`, {
    method: "DELETE",
  });
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.detail || "Failed to delete profile");
  }
  return res.json();
}

// ============ Interview ============

export async function startInterview(
  profileId: string,
  persona: string = "skeptic",
  interviewType: string = "iim_general",
  targetIim?: string,
  hometown?: string,
  state?: string,
  interests?: string[]
) {
  const res = await apiFetch("/api/interview/start", {
    method: "POST",
    body: JSON.stringify({
      profile_id: profileId,
      persona,
      interview_type: interviewType,
      target_iim: targetIim,
      hometown: hometown || null,
      state: state || null,
      interests: interests || [],
    }),
  });
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.detail || "Failed to start interview");
  }
  return res.json();
}

export async function respondToInterviewer(
  interviewId: string,
  answer: string,
  durationSeconds?: number | null
) {
  const payload: Record<string, unknown> = { answer };
  if (typeof durationSeconds === "number" && durationSeconds > 0) {
    payload.duration_seconds = Number(durationSeconds.toFixed(1));
  }
  const res = await apiFetch(`/api/interview/${interviewId}/respond`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.detail || "Failed to process response");
  }
  return res.json();
}

export async function respondToInterviewerStream(
  interviewId: string,
  answer: string,
  options: {
    durationSeconds?: number | null;
    onSentence?: (sentence: string, index: number, voiceId?: string | null) => void;
  } = {}
) {
  const payload: Record<string, unknown> = { answer };
  if (typeof options.durationSeconds === "number" && options.durationSeconds > 0) {
    payload.duration_seconds = Number(options.durationSeconds.toFixed(1));
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 90_000);

  try {
    const res = await fetch(`${API_BASE}/api/interview/${interviewId}/respond/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      credentials: "include",
      signal: controller.signal,
    });

    if (res.status === 401) {
      if (typeof window !== "undefined" && !window.location.pathname.includes("/login")) {
        localStorage.removeItem("user");
        window.location.href = "/login";
      }
      throw new Error("Session expired");
    }

    if (!res.ok || !res.body) {
      throw new Error(`Stream unavailable (${res.status})`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let finalPayload: any = null;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() || "";

      for (const block of blocks) {
        let eventName = "message";
        let dataLine = "";
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLine += line.slice(5).trim();
          }
        }
        if (!dataLine) continue;
        const parsed = JSON.parse(dataLine);
        if (eventName === "sentence" && parsed.text) {
          options.onSentence?.(parsed.text, parsed.index ?? 0, parsed.voice_id ?? null);
        } else if (eventName === "done") {
          finalPayload = parsed;
        } else if (eventName === "error") {
          throw new Error(parsed.detail || "Stream error");
        }
      }
    }

    if (!finalPayload) {
      throw new Error("Stream closed before completion");
    }
    return finalPayload;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function endInterview(interviewId: string) {
  const res = await apiFetch(`/api/interview/${interviewId}/end`, {
    method: "POST",
  });
  if (!res.ok) throw new Error("Failed to end interview");
  return res.json();
}

export async function getInterview(interviewId: string) {
  const res = await apiFetch(`/api/interview/${interviewId}`);
  if (!res.ok) throw new Error("Failed to get interview");
  return res.json();
}

export async function listInterviewHistory() {
  const res = await apiFetch("/api/interview/user/history");
  if (!res.ok) throw new Error("Failed to get interview history");
  return res.json();
}

// ============ Evaluation ============

const _inFlightEvaluations = new Map<string, Promise<any>>();

export async function getEvaluation(interviewId: string) {
  const existing = _inFlightEvaluations.get(interviewId);
  if (existing) return existing;

  const promise = (async () => {
    try {
      const res = await apiFetch(`/api/evaluation/${interviewId}`, {}, { timeoutMs: 90_000, retries: 1 });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.detail || "Failed to get evaluation");
      }
      return await res.json();
    } finally {
      _inFlightEvaluations.delete(interviewId);
    }
  })();

  _inFlightEvaluations.set(interviewId, promise);
  return promise;
}

export async function deleteInterview(interviewId: string) {
  const res = await apiFetch(`/api/interview/${interviewId}`, {
    method: "DELETE",
  });
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.detail || "Failed to delete interview");
  }
  return res.json();
}

export async function deleteAllInterviews() {
  const res = await apiFetch("/api/interview/user/history/all", {
    method: "DELETE",
  });
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.detail || "Failed to delete all interviews");
  }
  return res.json();
}

export async function sendTelemetry(interviewId: string, interimText: string, stutterCount: number, mumbling: boolean, visionMetrics?: any) {
  try {
    const res = await apiFetch(
      `/api/interview/${interviewId}/telemetry`,
      {
        method: "POST",
        body: JSON.stringify({
          interim_text: interimText,
          stutter_count: stutterCount,
          mumbling: mumbling,
          vision_metrics: visionMetrics || null,
        }),
      },
      { timeoutMs: 5_000, retries: 0 }
    );
    if (!res.ok) {
      return { should_interject: false }; // Fail silently for telemetry
    }
    return await res.json();
  } catch {
    return { should_interject: false }; // Fail silently on network blips / server restarts
  }
}

// ============ Personas / Profiles ============

export async function updateProfile(
  profileId: string,
  profileData: {
    persona_name?: string;
    name?: string;
    hometown?: string;
    state?: string;
    interests?: string[];
  }
) {
  const res = await apiFetch(`/api/profile/${profileId}`, {
    method: "PATCH",
    body: JSON.stringify(profileData),
  });
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.detail || "Failed to update persona");
  }
  return res.json();
}

export async function getProfileHistory(profileId: string) {
  const res = await apiFetch(`/api/profile/${profileId}/history`);
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.detail || "Failed to get persona history");
  }
  return res.json();
}

/** Fetch aggregated analytics for a persona (score history, SWOT, dimension averages). Pure DB — no LLM. */
export async function getPersonaAnalytics(profileId: string) {
  const res = await apiFetch(`/api/profile/${profileId}/analytics`);
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.detail || "Failed to get persona analytics");
  }
  return res.json();
}

// ---------- Active Persona (localStorage) ----------

/** Get the currently active persona ID (site-wide). */
export function getActivePersonaId(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("active_profile_id");
}

/** Set the active persona site-wide. Persisted until user changes it. */
export function setActivePersonaId(profileId: string) {
  if (typeof window !== "undefined") {
    localStorage.setItem("active_profile_id", profileId);
  }
}

/** Clear the active persona (e.g., when the active persona is deleted). */
export function clearActivePersonaId() {
  if (typeof window !== "undefined") {
    localStorage.removeItem("active_profile_id");
  }
}

// ============ News ============

export async function getDailyNews(categories: string[]) {
  const query = categories.length > 0 ? `?categories=${encodeURIComponent(categories.join(","))}` : "";
  const res = await apiFetch(`/api/news/${query}`);
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.detail || "Failed to fetch news");
  }
  return res.json();
}

export async function refreshDailyNews() {
  const res = await apiFetch("/api/news/refresh", {
    method: "POST",
  });
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.detail || "Failed to refresh news");
  }
  return res.json();
}

export async function analyzeStory(title: string, summary: string, category: string) {

  const res = await apiFetch("/api/news/analyze", {
    method: "POST",
    body: JSON.stringify({ title, summary, category }),
  });
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.detail || "Failed to analyze story");
  }
  return res.json();
}

// ============ Practice Drills & Progression ============

export async function getDrillsOverview(profileId?: string | null) {
  const qs = profileId ? `?profile_id=${encodeURIComponent(profileId)}` : "";
  const res = await apiFetch(`/api/drills/overview${qs}`);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.detail || "Failed to load practice drills overview");
  }
  return res.json();
}

export async function evaluateRedemptionDrill(payload: {
  profile_id: string;
  interview_id?: string | null;
  turn_number?: number | null;
  question: string;
  original_answer?: string;
  prior_issue?: string;
  new_answer: string;
  duration_seconds?: number | null;
}) {
  const res = await apiFetch("/api/drills/redemption/evaluate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.detail || "Failed to evaluate redemption attempt");
  }
  return res.json();
}

export async function getExtemporeTopic(profileId?: string | null, style: string = "fms") {
  const res = await apiFetch("/api/drills/extempore/topic", {
    method: "POST",
    body: JSON.stringify({ profile_id: profileId || null, style }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.detail || "Failed to generate extempore topic");
  }
  return res.json();
}

export async function evaluateExtemporeDrill(payload: {
  profile_id?: string | null;
  topic: string;
  transcript: string;
  duration_seconds: number;
  eye_contact_pct?: number | null;
  posture_pct?: number | null;
}) {
  const res = await apiFetch("/api/drills/extempore/evaluate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.detail || "Failed to evaluate extempore");
  }
  return res.json();
}

export async function startProfileDefenseDrill(
  profileId: string,
  topicFocus: string = "auto"
) {
  const res = await apiFetch("/api/drills/profile-defense/start", {
    method: "POST",
    body: JSON.stringify({ profile_id: profileId, topic_focus: topicFocus }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.detail || "Failed to start profile defense drill");
  }
  return res.json();
}

export async function respondProfileDefenseDrill(payload: {
  profile_id: string;
  focus_mode: string;
  history: { role: string; content: string }[];
  answer: string;
  duration_seconds?: number | null;
}) {
  const res = await apiFetch("/api/drills/profile-defense/respond", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.detail || "Failed to submit profile defense turn");
  }
  return res.json();
}

