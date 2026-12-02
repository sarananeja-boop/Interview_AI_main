"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface UseDrillVoiceOptions {
  profileId?: string | null;
  onFinalTranscript: (chunk: string) => void;
}

/**
 * Shared Voice Hook for Practice Drills.
 *
 * - Primary Mic STT: Backend Deepgram Nova-2 WebSocket proxy (`/api/stt/stream?mode=drill`),
 *   which preserves filler words (um/uh/like) and works across all browsers.
 * - Fallback Mic STT: Browser Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`).
 * - Optional Panelist Readout: Deepgram Aura TTS (`/api/tts/`) with instant barge-in cancel.
 */
export function useDrillVoice({ profileId, onFinalTranscript }: UseDrillVoiceOptions) {
  const [isListening, setIsListening] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [interimText, setInterimText] = useState("");
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);

  const onFinalRef = useRef(onFinalTranscript);
  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const recognitionRef = useRef<any>(null);
  const intentionalCloseRef = useRef(false);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    onFinalRef.current = onFinalTranscript;
  }, [onFinalTranscript]);

  const stopSpeaking = useCallback(() => {
    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.onended = null;
      audioElRef.current.onerror = null;
      audioElRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
  }, []);

  const releaseMicResources = useCallback(() => {
    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
      } catch {
        /* ignore */
      }
      processorRef.current = null;
    }
    if (audioCtxRef.current) {
      try {
        void audioCtxRef.current.close();
      } catch {
        /* ignore */
      }
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  const stopListening = useCallback(() => {
    intentionalCloseRef.current = true;
    setIsListening(false);
    setIsConnecting(false);
    setInterimText("");

    if (wsRef.current) {
      try {
        if (wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: "CloseStream" }));
        }
        wsRef.current.close();
      } catch {
        /* ignore */
      }
      wsRef.current = null;
    }

    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        /* ignore */
      }
      recognitionRef.current = null;
    }

    releaseMicResources();
  }, [releaseMicResources]);

  const startBrowserFallback = useCallback(() => {
    const win = window as unknown as {
      SpeechRecognition?: new () => any;
      webkitSpeechRecognition?: new () => any;
    };
    const SR = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SR) {
      setIsListening(false);
      setIsConnecting(false);
      setVoiceError("Voice input unavailable in this browser. You can type your answer below.");
      return;
    }

    try {
      intentionalCloseRef.current = false;
      const rec = new SR();
      recognitionRef.current = rec;
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = "en-IN";

      rec.onstart = () => {
        setIsConnecting(false);
        setIsListening(true);
        setVoiceError(null);
      };

      rec.onresult = (event: any) => {
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const piece = event.results[i][0]?.transcript || "";
          if (event.results[i].isFinal) {
            if (piece.trim()) {
              onFinalRef.current(piece.trim());
            }
            setInterimText("");
          } else {
            interim += piece;
          }
        }
        if (interim) setInterimText(interim);
      };

      rec.onerror = (ev: any) => {
        if (ev.error === "not-allowed" || ev.error === "service-not-allowed") {
          setVoiceError("Microphone permission denied. Allow mic access or type below.");
          intentionalCloseRef.current = true;
          setIsListening(false);
          setIsConnecting(false);
        }
      };

      rec.onend = () => {
        if (!intentionalCloseRef.current && recognitionRef.current === rec) {
          try {
            rec.start();
          } catch {
            setIsListening(false);
          }
        } else {
          setIsListening(false);
          setIsConnecting(false);
        }
      };

      rec.start();
    } catch {
      setIsListening(false);
      setIsConnecting(false);
      setVoiceError("Could not start microphone. Please type your answer below.");
    }
  }, []);

  const startListening = useCallback(async () => {
    if (wsRef.current || recognitionRef.current) return;

    stopSpeaking();
    intentionalCloseRef.current = false;
    setVoiceError(null);
    setInterimText("");
    setIsConnecting(true);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: 16000,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      streamRef.current = stream;

      const audioCtx = new AudioContext({ sampleRate: 16000 });
      audioCtxRef.current = audioCtx;

      const baseUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
      const qs = new URLSearchParams({ mode: "drill" });
      if (profileId) qs.set("profile_id", profileId);
      const wsUrl = `${baseUrl.replace(/^http/, "ws")}/api/stt/stream?${qs.toString()}`;

      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      let opened = false;

      ws.onopen = async () => {
        opened = true;
        if (intentionalCloseRef.current || wsRef.current !== ws) {
          ws.close();
          return;
        }
        setIsConnecting(false);
        setIsListening(true);

        if (audioCtx.state === "suspended") {
          await audioCtx.resume();
        }

        const source = audioCtx.createMediaStreamSource(stream);
        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        processorRef.current = processor;

        processor.onaudioprocess = (ev) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          const input = ev.inputBuffer.getChannelData(0);
          const pcm16 = new Int16Array(input.length);
          for (let i = 0; i < input.length; i++) {
            const s = Math.max(-1, Math.min(1, input[i]));
            pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
          }
          ws.send(pcm16.buffer);
        };

        source.connect(processor);
        processor.connect(audioCtx.destination);
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "transcript") {
            const text = String(msg.transcript || "").trim();
            if (!text) return;
            if (msg.is_final) {
              onFinalRef.current(text);
              setInterimText("");
            } else {
              setInterimText(text);
            }
          } else if (msg.type === "error") {
            console.warn("Drill Deepgram STT error:", msg.message);
            ws.close();
          }
        } catch {
          /* ignore non-JSON frames */
        }
      };

      ws.onerror = () => {
        if (!intentionalCloseRef.current) {
          wsRef.current = null;
          releaseMicResources();
          startBrowserFallback();
        }
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        releaseMicResources();
        if (!intentionalCloseRef.current && !opened) {
          startBrowserFallback();
        } else {
          setIsListening(false);
          setIsConnecting(false);
          setInterimText("");
        }
      };
    } catch (err: unknown) {
      releaseMicResources();
      const name = err instanceof DOMException ? err.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        setIsConnecting(false);
        setIsListening(false);
        setVoiceError("Microphone permission denied. Enable mic access or type below.");
      } else {
        startBrowserFallback();
      }
    }
  }, [profileId, releaseMicResources, startBrowserFallback, stopSpeaking]);

  const toggleListening = useCallback(() => {
    if (isListening || isConnecting) {
      stopListening();
    } else {
      void startListening();
    }
  }, [isConnecting, isListening, startListening, stopListening]);

  const speakPrompt = useCallback(
    async (text: string, voice: string = "aura-orion-en") => {
      const clean = text.trim();
      if (!clean) return;
      stopSpeaking();
      setIsSpeaking(true);

      const controller = new AbortController();
      ttsAbortRef.current = controller;

      try {
        const res = await fetch(
          `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000"}/api/tts/`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: clean, voice }),
            credentials: "include",
            signal: controller.signal,
          }
        );
        if (!res.ok) throw new Error("TTS unavailable");
        const raw = await res.blob();
        const url = URL.createObjectURL(new Blob([raw], { type: "audio/mpeg" }));
        const audio = new Audio(url);
        audioElRef.current = audio;
        audio.onended = () => {
          URL.revokeObjectURL(url);
          setIsSpeaking(false);
        };
        audio.onerror = () => {
          URL.revokeObjectURL(url);
          setIsSpeaking(false);
        };
        await audio.play();
      } catch {
        setIsSpeaking(false);
      }
    },
    [stopSpeaking]
  );

  useEffect(() => {
    return () => {
      stopListening();
      stopSpeaking();
    };
  }, [stopListening, stopSpeaking]);

  return {
    isListening,
    isConnecting,
    interimText,
    voiceError,
    isSpeaking,
    startListening,
    stopListening,
    toggleListening,
    speakPrompt,
    stopSpeaking,
  };
}
