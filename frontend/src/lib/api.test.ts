import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "./api";
import {
  DEEPGRAM_VOICES,
  formatPersonaLabel,
  INDIAN_STATES,
} from "./constants";

describe("apiFetch resilience & auth handling", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    // Clean up mocked browser globals if attached
    delete (globalThis as Record<string, unknown>).window;
    delete (globalThis as Record<string, unknown>).localStorage;
  });

  it("retries transient 503 once and returns successful retry response", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await apiFetch("/api/health", {}, { timeoutMs: 5000, retries: 1 });
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("clears stored user and redirects to /login on HTTP 401", async () => {
    const removeItem = vi.fn();
    const mockWindow = { location: { pathname: "/dashboard", href: "/dashboard" } };
    (globalThis as Record<string, unknown>).window = mockWindow;
    (globalThis as Record<string, unknown>).localStorage = {
      removeItem,
      getItem: vi.fn(),
      setItem: vi.fn(),
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await apiFetch("/api/profile/", {}, { retries: 0 });
    expect(res.status).toBe(401);
    expect(removeItem).toHaveBeenCalledWith("user");
    expect(mockWindow.location.href).toBe("/login");
  });

  it("converts AbortError into a descriptive timeout error", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new DOMException("Aborted", "AbortError"));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      apiFetch("/api/interview/abc/respond", {}, { timeoutMs: 2000, retries: 0 })
    ).rejects.toThrow("timed out after 2s");
  });
});

describe("shared constants & formatters", () => {
  it("formats known and fallback persona labels consistently", () => {
    expect(formatPersonaLabel("iim_a", true)).toBe("IIM Ahmedabad Panel");
    expect(formatPersonaLabel("iim_c", false)).toBe("IIM Calcutta");
    expect(formatPersonaLabel("custom_panel", true)).toBe("Custom panel Panel");
    expect(formatPersonaLabel(null, true)).toBe("Mock Interview");
  });

  it("exposes allowlisted Deepgram Aura voices and complete state list", () => {
    expect(DEEPGRAM_VOICES.length).toBe(5);
    expect(DEEPGRAM_VOICES.every((v) => v.id.startsWith("aura-"))).toBe(true);
    expect(INDIAN_STATES).toContain("Maharashtra");
    expect(INDIAN_STATES).toContain("Delhi");
    expect(INDIAN_STATES).toContain("International");
  });
});
