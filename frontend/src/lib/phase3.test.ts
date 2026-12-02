import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { respondToInterviewerStream } from "./api";
import {
  clearInterviewLocalAudios,
  listLocalTurnAudios,
  LOCAL_PRIVACY_NOTE,
  saveLocalTurnAudio,
} from "./localAudioStore";

function makeChunkedSseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("Phase 3: On-device audio privacy store", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete (globalThis as Record<string, unknown>).window;
  });

  it("publishes clear privacy copy covering video, audio, no server storage, and no AI training", () => {
    const note = LOCAL_PRIVACY_NOTE.toLowerCase();
    expect(note).toContain("webcam video");
    expect(note).toContain("audio");
    expect(note).toContain("never uploaded");
    expect(note).toContain("never stored");
    expect(note).toContain("never used for ai training");
  });

  it("stays strictly local and degrades safely without IndexedDB or network calls", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const clip = new Blob(["audio-bytes"], { type: "audio/webm" });
    const saved = await saveLocalTurnAudio("int-123", 1, clip);
    const clips = await listLocalTurnAudios("int-123");
    await clearInterviewLocalAudios("int-123");

    expect(saved).toBe(false);
    expect(clips).toEqual({});
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("Phase 3: SSE streaming interview response parser", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete (globalThis as Record<string, unknown>).window;
  });

  it("parses split-chunk SSE sentence events in order and resolves final done payload", async () => {
    const chunks = [
      'event: sentence\ndata: {"index": 0, "text": "That margin claim needs ',
      'verification.", "voice_id": "aura-orion-en"}\n\n',
      'event: sentence\ndata: {"index": 1, "text": "Walk me through the denominator.", "voice_id": "aura-asteria-en"}\n\n',
      'event: done\ndata: {"interviewer_message": "That margin claim needs verification. Walk me through the denominator.", "voice_id": "aura-asteria-en", "tier": 5, "turn_number": 3}\n\n',
    ];

    const fetchMock = vi.fn().mockResolvedValueOnce(makeChunkedSseResponse(chunks));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const sentences: Array<{ text: string; index: number; voiceId?: string | null }> = [];
    const result = await respondToInterviewerStream("int-42", "Revenue grew 30%", {
      durationSeconds: 18.45,
      onSentence: (text, index, voiceId) => {
        sentences.push({ text, index, voiceId });
      },
    });

    expect(sentences).toEqual([
      {
        text: "That margin claim needs verification.",
        index: 0,
        voiceId: "aura-orion-en",
      },
      {
        text: "Walk me through the denominator.",
        index: 1,
        voiceId: "aura-asteria-en",
      },
    ]);
    expect(result.tier).toBe(5);
    expect(result.turn_number).toBe(3);

    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({
      answer: "Revenue grew 30%",
      duration_seconds: 18.4,
    });
  });

  it("throws descriptive error when SSE emits an error event", async () => {
    const chunks = [
      'event: error\ndata: {"detail": "Upstream LLM rate limited"}\n\n',
    ];
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(makeChunkedSseResponse(chunks)) as unknown as typeof fetch;

    await expect(
      respondToInterviewerStream("int-42", "Hello")
    ).rejects.toThrow("Upstream LLM rate limited");
  });

  it("throws when SSE stream closes before sending a done event", async () => {
    const chunks = [
      'event: sentence\ndata: {"index": 0, "text": "Partial reply."}\n\n',
    ];
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(makeChunkedSseResponse(chunks)) as unknown as typeof fetch;

    await expect(
      respondToInterviewerStream("int-42", "Hello")
    ).rejects.toThrow("Stream closed before completion");
  });
});
