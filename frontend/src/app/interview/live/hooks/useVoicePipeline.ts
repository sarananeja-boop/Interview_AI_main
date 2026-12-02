"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { DEEPGRAM_VOICES } from "@/lib/constants";

interface UseVoicePipelineOptions {
  interviewId: string | null;
  sending: boolean;
  isCompleteRef: React.MutableRefObject<boolean>;
  transcriptRef: React.MutableRefObject<string>;
  onFinalTranscriptChunk: (chunk: string) => void;
}

const FILLER_WORDS = new Set([
  "um",
  "uh",
  "ah",
  "like",
  "basically",
  "you know",
]);

interface QueuedAudioItem {
  blobPromise: Promise<Blob | null>;
  text: string;
  voice: string;
}

export function useVoicePipeline({
  interviewId,
  sending,
  isCompleteRef,
  transcriptRef,
  onFinalTranscriptChunk,
}: UseVoicePipelineOptions) {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [sttConnected, setSttConnected] = useState(false);
  const [sttError, setSttError] = useState<string | null>(null);
  const [transcript, setTranscript] = useState("");
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [selectedVoice, setSelectedVoice] = useState<string>(DEEPGRAM_VOICES[0].id);

  const selectedVoiceRef = useRef<string>(DEEPGRAM_VOICES[0].id);
  const voiceEnabledRef = useRef(true);
  const intentionalCloseRef = useRef(false);
  const speakAbortControllerRef = useRef<AbortController | null>(null);
  const ttsQueueRef = useRef<QueuedAudioItem[]>([]);
  const ttsPlayingRef = useRef(false);
  const ttsGenerationRef = useRef(0);

  const wsRef = useRef<WebSocket | null>(null);
  const browserRecognitionRef = useRef<{ stop: () => void; start: () => void } | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<AudioNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const currentAudioRef = useRef<HTMLAudioElement | null>(null);
  const stutterRef = useRef(0);
  const onFinalRef = useRef(onFinalTranscriptChunk);
  const speakRef = useRef<(text: string, voiceOverride?: string | null) => void>(() => {});

  // On-device local MediaRecorder state (NEVER uploaded to server)
  const localRecorderRef = useRef<MediaRecorder | null>(null);
  const localChunksRef = useRef<Blob[]>([]);
  const lastCompletedClipRef = useRef<Blob | null>(null);
  const turnStartTimeRef = useRef<number | null>(null);

  useEffect(() => {
    onFinalRef.current = onFinalTranscriptChunk;
  }, [onFinalTranscriptChunk]);

  useEffect(() => {
    selectedVoiceRef.current = selectedVoice;
  }, [selectedVoice]);

  useEffect(() => {
    voiceEnabledRef.current = voiceEnabled;
  }, [voiceEnabled]);

  // Sync audio mode with SettingsModal
  useEffect(() => {
    const applyAudioSettings = () => {
      if (typeof window === "undefined") return;
      const saved = localStorage.getItem("app_settings");
      if (!saved) return;
      try {
        const parsed = JSON.parse(saved);
        if (parsed.audioMode === "text") {
          setVoiceEnabled(false);
        } else if (parsed.audioMode === "audio") {
          setVoiceEnabled(true);
        }
      } catch {
        /* ignore invalid settings JSON */
      }
    };
    applyAudioSettings();
    window.addEventListener("settingsChanged", applyAudioSettings);
    return () => window.removeEventListener("settingsChanged", applyAudioSettings);
  }, []);

  useEffect(() => {
    if (!sttError) return;
    const t = setTimeout(() => setSttError(null), 8000);
    return () => clearTimeout(t);
  }, [sttError]);

  const stopAllAudio = useCallback(() => {
    ttsGenerationRef.current += 1;
    ttsQueueRef.current = [];
    ttsPlayingRef.current = false;

    if (speakAbortControllerRef.current) {
      speakAbortControllerRef.current.abort();
      speakAbortControllerRef.current = null;
    }
    if (currentAudioRef.current) {
      currentAudioRef.current.pause();
      currentAudioRef.current.onended = null;
      currentAudioRef.current.onerror = null;
      currentAudioRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
  }, []);

  const fetchAuraBlob = useCallback(
    async (cleanText: string, voice: string, signal: AbortSignal): Promise<Blob | null> => {
      try {
        const res = await fetch(
          `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000"}/api/tts/`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: cleanText, voice }),
            credentials: "include",
            signal,
          }
        );
        if (!res.ok) return null;
        const rawBlob = await res.blob();
        return new Blob([rawBlob], { type: "audio/mpeg" });
      } catch {
        return null;
      }
    },
    []
  );

  const playBrowserSpeechFallback = useCallback((cleanText: string, voice: string): Promise<void> => {
    return new Promise((resolve) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        resolve();
        return;
      }
      const utterance = new SpeechSynthesisUtterance(cleanText);
      const voices = window.speechSynthesis.getVoices();
      const isMale = voice.includes("orion") || voice.includes("arcas");
      const preferredVoice = voices.find(
        (v) =>
          v.lang.startsWith("en") &&
          (isMale
            ? v.name.toLowerCase().includes("male") ||
              v.name.toLowerCase().includes("guy") ||
              v.name.toLowerCase().includes("daniel") ||
              v.name.toLowerCase().includes("aaron")
            : v.name.toLowerCase().includes("female") ||
              v.name.toLowerCase().includes("girl") ||
              v.name.toLowerCase().includes("samantha") ||
              v.name.toLowerCase().includes("karen"))
      );
      if (preferredVoice) utterance.voice = preferredVoice;
      utterance.onend = () => resolve();
      utterance.onerror = () => resolve();
      window.speechSynthesis.speak(utterance);
    });
  }, []);

  const drainTtsQueue = useCallback(
    async (gen: number) => {
      if (ttsPlayingRef.current) return;
      ttsPlayingRef.current = true;
      setIsSpeaking(true);

      try {
        while (ttsQueueRef.current.length > 0 && ttsGenerationRef.current === gen) {
          const item = ttsQueueRef.current.shift()!;
          const blob = await item.blobPromise;
          if (ttsGenerationRef.current !== gen || isCompleteRef.current) break;

          if (blob && blob.size > 0) {
            await new Promise<void>((resolve) => {
              const url = URL.createObjectURL(blob);
              const audio = new Audio(url);
              currentAudioRef.current = audio;

              const cleanup = () => {
                if (currentAudioRef.current === audio) {
                  currentAudioRef.current = null;
                }
                URL.revokeObjectURL(url);
                resolve();
              };

              audio.onended = cleanup;
              audio.onerror = cleanup;
              audio.play().catch(cleanup);
            });
          } else {
            await playBrowserSpeechFallback(item.text, item.voice);
          }
        }
      } finally {
        if (ttsGenerationRef.current === gen) {
          ttsPlayingRef.current = false;
          setIsSpeaking(false);
        }
      }
    },
    [isCompleteRef, playBrowserSpeechFallback]
  );

  /**
   * Low-latency sentence-streamed TTS queue:
   * Immediately starts prefetching Deepgram Aura audio for each streamed sentence
   * while playing queued sentences back-to-back with minimal pause.
   */
  const enqueueSentence = useCallback(
    (text: string, voiceOverride?: string | null) => {
      if (!voiceEnabledRef.current || isCompleteRef.current) return;
      const cleanText = text.replace(/\[.*?\]:\s*/g, "").trim();
      if (!cleanText) return;

      if (!speakAbortControllerRef.current) {
        speakAbortControllerRef.current = new AbortController();
      }
      const voice = voiceOverride || selectedVoiceRef.current;
      const gen = ttsGenerationRef.current;
      const blobPromise = fetchAuraBlob(
        cleanText,
        voice,
        speakAbortControllerRef.current.signal
      );

      ttsQueueRef.current.push({ blobPromise, text: cleanText, voice });
      void drainTtsQueue(gen);
    },
    [drainTtsQueue, fetchAuraBlob, isCompleteRef]
  );

  const speak = useCallback(
    async (text: string, voiceOverride?: string | null) => {
      if (!voiceEnabledRef.current || isCompleteRef.current) return;
      stopAllAudio();
      enqueueSentence(text, voiceOverride);
    },
    [enqueueSentence, isCompleteRef, stopAllAudio]
  );

  useEffect(() => {
    speakRef.current = speak;
  }, [speak]);

  // Local-only MediaRecorder helpers (strictly in-browser; zero network upload)
  const startLocalRecorder = useCallback((stream: MediaStream) => {
    if (typeof window === "undefined" || typeof MediaRecorder === "undefined") return;
    try {
      localChunksRef.current = [];
      lastCompletedClipRef.current = null;
      const preferredMime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
          ? "audio/webm"
          : "";
      const rec = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          localChunksRef.current.push(ev.data);
        }
      };
      rec.start(500);
      localRecorderRef.current = rec;
    } catch {
      /* browser does not support MediaRecorder on this stream */
    }
  }, []);

  const stopLocalRecorder = useCallback((): Promise<Blob | null> => {
    return new Promise((resolve) => {
      const rec = localRecorderRef.current;
      if (!rec) {
        resolve(lastCompletedClipRef.current);
        return;
      }
      localRecorderRef.current = null;

      if (rec.state === "inactive") {
        const blob =
          localChunksRef.current.length > 0
            ? new Blob(localChunksRef.current, { type: rec.mimeType || "audio/webm" })
            : lastCompletedClipRef.current;
        lastCompletedClipRef.current = blob;
        resolve(blob);
        return;
      }

      rec.onstop = () => {
        const blob =
          localChunksRef.current.length > 0
            ? new Blob(localChunksRef.current, { type: rec.mimeType || "audio/webm" })
            : null;
        localChunksRef.current = [];
        lastCompletedClipRef.current = blob;
        resolve(blob);
      };
      try {
        rec.stop();
      } catch {
        resolve(null);
      }
    });
  }, []);

  const finalizeLocalClip = useCallback(async (): Promise<Blob | null> => {
    const clip = await stopLocalRecorder();
    lastCompletedClipRef.current = null;
    return clip;
  }, [stopLocalRecorder]);

  const getTurnDurationSeconds = useCallback((): number | null => {
    if (!turnStartTimeRef.current) return null;
    const sec = (performance.now() - turnStartTimeRef.current) / 1000;
    return sec >= 1.5 ? Number(sec.toFixed(1)) : null;
  }, []);

  const markTurnInputStarted = useCallback(() => {
    if (!turnStartTimeRef.current) {
      turnStartTimeRef.current = performance.now();
    }
  }, []);

  const releaseMicPipeline = useCallback(() => {
    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
      } catch {
        /* ignore */
      }
      processorRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  const stopSTT = useCallback(() => {
    intentionalCloseRef.current = true;
    setIsListening(false);
    setSttConnected(false);
    setTranscript("");
    stutterRef.current = 0;
    transcriptRef.current = "";

    // Finalize local clip before stopping mic tracks
    void stopLocalRecorder();

    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        /* ignore */
      }
      wsRef.current = null;
    }
    if (browserRecognitionRef.current) {
      try {
        browserRecognitionRef.current.stop();
      } catch {
        /* ignore */
      }
      browserRecognitionRef.current = null;
    }
    releaseMicPipeline();
  }, [releaseMicPipeline, stopLocalRecorder, transcriptRef]);

  const startBrowserSTT = useCallback(() => {
    const win = window as unknown as {
      SpeechRecognition?: new () => any;
      webkitSpeechRecognition?: new () => any;
    };
    const SpeechRecognition = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setSttError("Voice streaming unavailable. Please type your answer.");
      return;
    }

    try {
      intentionalCloseRef.current = false;
      if (browserRecognitionRef.current) {
        try {
          browserRecognitionRef.current.stop();
        } catch {
          /* ignore */
        }
      }
      const recognition = new SpeechRecognition();
      browserRecognitionRef.current = recognition;
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = "en-IN";

      recognition.onstart = () => {
        setSttConnected(true);
        setIsListening(true);
        setSttError(null);
        markTurnInputStarted();
      };

      recognition.onresult = (event: any) => {
        let interimText = "";
        for (let i = event.resultIndex; i < event.results.length; ++i) {
          if (event.results[i].isFinal) {
            const finalWords = event.results[i][0].transcript;
            onFinalRef.current(finalWords);
            setTranscript("");
          } else {
            interimText += event.results[i][0].transcript;
          }
        }
        if (interimText) {
          setTranscript(interimText);
        }
      };

      recognition.onerror = (e: any) => {
        console.warn("Browser STT error:", e.error);
        if (e.error === "not-allowed" || e.error === "service-not-allowed") {
          setSttError(
            "Microphone permission denied. Please enable microphone or type your answer."
          );
        }
      };

      recognition.onend = () => {
        if (
          !intentionalCloseRef.current &&
          !isCompleteRef.current &&
          browserRecognitionRef.current === recognition
        ) {
          try {
            recognition.start();
          } catch {
            /* ignore */
          }
        } else {
          setSttConnected(false);
          setIsListening(false);
        }
      };

      recognition.start();
    } catch (err) {
      console.error("Failed to start browser STT:", err);
      setSttError("Voice recognition unavailable. Please type your answer.");
    }
  }, [isCompleteRef, markTurnInputStarted]);

  const startSTT = useCallback(async () => {
    if (wsRef.current || browserRecognitionRef.current) return;

    intentionalCloseRef.current = false;
    setIsListening(true);
    setSttError(null);
    stopAllAudio();
    markTurnInputStarted();

    try {
      releaseMicPipeline();

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: 16000,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      streamRef.current = stream;
      startLocalRecorder(stream);

      const audioContext = new AudioContext({ sampleRate: 16000 });
      audioContextRef.current = audioContext;

      const baseUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
      const wsUrl =
        baseUrl.replace(/^http/, "ws") + `/api/stt/stream?interview_id=${interviewId}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = async () => {
        if (intentionalCloseRef.current || wsRef.current !== ws) {
          ws.close();
          return;
        }
        setSttConnected(true);
        setIsListening(true);

        if (audioContext.state === "suspended") {
          await audioContext.resume();
        }

        try {
          await audioContext.audioWorklet.addModule("/audio-processor.js");
          if (intentionalCloseRef.current || wsRef.current !== ws) return;
          const source = audioContext.createMediaStreamSource(stream);
          const workletNode = new AudioWorkletNode(audioContext, "pcm-processor");
          processorRef.current = workletNode;

          workletNode.port.onmessage = (event) => {
            if (ws.readyState === WebSocket.OPEN && wsRef.current === ws) {
              ws.send(event.data);
            }
          };

          source.connect(workletNode);
          workletNode.connect(audioContext.destination);
        } catch (workletErr) {
          console.warn(
            "AudioWorklet unavailable, falling back to ScriptProcessor:",
            workletErr
          );
          const source = audioContext.createMediaStreamSource(stream);
          const processor = audioContext.createScriptProcessor(4096, 1, 1);
          processorRef.current = processor;

          processor.onaudioprocess = (e) => {
            if (ws.readyState === WebSocket.OPEN && wsRef.current === ws) {
              const inputData = e.inputBuffer.getChannelData(0);
              const int16 = new Int16Array(inputData.length);
              for (let i = 0; i < inputData.length; i++) {
                const s = Math.max(-1, Math.min(1, inputData[i]));
                int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
              }
              ws.send(int16.buffer);
            }
          };

          source.connect(processor);
          processor.connect(audioContext.destination);
        }
      };

      ws.onmessage = (event) => {
        const data = JSON.parse(event.data);
        if (data.type === "transcript") {
          if (data.is_final) {
            onFinalRef.current(data.transcript);
            setTranscript("");
          } else {
            setTranscript(data.transcript);
            const words: string[] = data.transcript
              .split(/\s+/)
              .filter((w: string) => w.length > 0);
            const fillers = words.filter((w) =>
              FILLER_WORDS.has(w.toLowerCase())
            ).length;
            let repeated = 0;
            for (let k = 1; k < words.length; k++) {
              if (words[k] && words[k].toLowerCase() === words[k - 1].toLowerCase()) {
                repeated++;
              }
            }
            stutterRef.current = fillers + repeated;
          }
        } else if (data.type === "error") {
          console.warn(
            "Deepgram STT error:",
            data.message,
            "— switching to browser speech recognition fallback."
          );
          stopSTT();
          setTimeout(() => startBrowserSTT(), 50);
        }
      };

      ws.onclose = () => {
        setSttConnected(false);
        if (!intentionalCloseRef.current && !isCompleteRef.current) {
          console.warn(
            "Deepgram WebSocket closed — switching to browser speech recognition fallback."
          );
          wsRef.current = null;
          releaseMicPipeline();
          startBrowserSTT();
        } else {
          setIsListening(false);
        }
      };

      ws.onerror = () => {
        setSttConnected(false);
      };
    } catch (err) {
      console.error("STT error:", err);
      setIsListening(false);
      setSttError("Could not access microphone. Please type your answers.");
    }
  }, [
    interviewId,
    isCompleteRef,
    markTurnInputStarted,
    releaseMicPipeline,
    startBrowserSTT,
    startLocalRecorder,
    stopAllAudio,
    stopSTT,
  ]);

  const toggleMic = useCallback(() => {
    if (sending || isCompleteRef.current) return;
    if (isListening || wsRef.current || browserRecognitionRef.current) {
      stopSTT();
    } else {
      startSTT();
    }
  }, [sending, isCompleteRef, isListening, stopSTT, startSTT]);

  const toggleVoiceEnabled = useCallback(() => {
    setVoiceEnabled((prev) => {
      if (prev) stopAllAudio();
      return !prev;
    });
  }, [stopAllAudio]);

  const resetTurnTranscript = useCallback(() => {
    setTranscript("");
    transcriptRef.current = "";
    stutterRef.current = 0;
    turnStartTimeRef.current = null;
  }, [transcriptRef]);

  useEffect(() => {
    return () => {
      stopAllAudio();
      stopSTT();
    };
  }, [stopAllAudio, stopSTT]);

  return {
    isSpeaking,
    isListening,
    sttConnected,
    sttError,
    setSttError,
    transcript,
    voiceEnabled,
    setVoiceEnabled,
    toggleVoiceEnabled,
    selectedVoice,
    setSelectedVoice,
    speak,
    speakRef,
    enqueueSentence,
    stopAllAudio,
    startSTT,
    stopSTT,
    toggleMic,
    stutterRef,
    transcriptRef,
    resetTurnTranscript,
    finalizeLocalClip,
    getTurnDurationSeconds,
    markTurnInputStarted,
  };
}
