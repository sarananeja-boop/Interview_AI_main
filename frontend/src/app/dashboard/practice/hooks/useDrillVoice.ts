"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface UseDrillVoiceOptions {
  onFinalTranscript: (chunk: string) => void;
}

/**
 * Zero-Cost Browser Voice Hook for Practice Drills.
 *
 * Intentionally uses native browser Web Speech API (SpeechRecognition + speechSynthesis)
 * instead of Deepgram STT/TTS so Practice Drills spend $0 of Deepgram credits,
 * reserving paid Deepgram Nova-2 & Aura exclusively for flagship Live Mock Interviews.
 */
export function useDrillVoice({ onFinalTranscript }: UseDrillVoiceOptions) {
  const [isListening, setIsListening] = useState(false);
  const [interimText, setInterimText] = useState("");
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [speechSupported, setSpeechSupported] = useState(true);

  const onFinalRef = useRef(onFinalTranscript);
  const recognitionRef = useRef<any>(null);
  const intentionalStopRef = useRef(false);

  useEffect(() => {
    onFinalRef.current = onFinalTranscript;
  }, [onFinalTranscript]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const win = window as unknown as {
      SpeechRecognition?: new () => any;
      webkitSpeechRecognition?: new () => any;
    };
    setSpeechSupported(Boolean(win.SpeechRecognition || win.webkitSpeechRecognition));
  }, []);

  const stopSpeaking = useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
  }, []);

  const stopListening = useCallback(() => {
    intentionalStopRef.current = true;
    setIsListening(false);
    setInterimText("");
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        /* ignore */
      }
      recognitionRef.current = null;
    }
  }, []);

  const startListening = useCallback(() => {
    if (recognitionRef.current) return;
    stopSpeaking();
    setVoiceError(null);
    setInterimText("");

    const win = window as unknown as {
      SpeechRecognition?: new () => any;
      webkitSpeechRecognition?: new () => any;
    };
    const SR = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SR) {
      setSpeechSupported(false);
      setVoiceError(
        "Browser voice recognition isn't supported in this browser (works best in Chrome, Edge, or Safari) — type your answer below."
      );
      return;
    }

    try {
      intentionalStopRef.current = false;
      const rec = new SR();
      recognitionRef.current = rec;
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = "en-IN";

      rec.onstart = () => {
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
        setInterimText(interim);
      };

      rec.onerror = (ev: any) => {
        if (ev.error === "not-allowed" || ev.error === "service-not-allowed") {
          setVoiceError(
            "Microphone permission denied — allow mic access in your browser bar or type below."
          );
          intentionalStopRef.current = true;
          setIsListening(false);
          recognitionRef.current = null;
        } else if (ev.error === "audio-capture") {
          setVoiceError("No microphone detected — check your audio input or type below.");
          intentionalStopRef.current = true;
          setIsListening(false);
          recognitionRef.current = null;
        }
      };

      rec.onend = () => {
        if (!intentionalStopRef.current && recognitionRef.current === rec) {
          try {
            rec.start();
          } catch {
            setIsListening(false);
            recognitionRef.current = null;
          }
        } else {
          setIsListening(false);
          if (recognitionRef.current === rec) {
            recognitionRef.current = null;
          }
        }
      };

      rec.start();
    } catch {
      setIsListening(false);
      recognitionRef.current = null;
      setVoiceError("Could not start browser voice input — please type your answer below.");
    }
  }, [stopSpeaking]);

  const toggleListening = useCallback(() => {
    if (isListening) {
      stopListening();
    } else {
      startListening();
    }
  }, [isListening, startListening, stopListening]);

  const speakPrompt = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (!clean || typeof window === "undefined" || !("speechSynthesis" in window)) {
        return;
      }
      stopSpeaking();
      const utterance = new SpeechSynthesisUtterance(clean);
      const voices = window.speechSynthesis.getVoices();
      const preferred =
        voices.find(
          (v) =>
            /en-(IN|GB|US)/i.test(v.lang) &&
            /natural|google|samantha|daniel|rishi|veena|moira/i.test(v.name)
        ) || voices.find((v) => v.lang.toLowerCase().startsWith("en"));

      if (preferred) utterance.voice = preferred;
      utterance.lang = preferred?.lang || "en-IN";
      utterance.rate = 1.02;
      utterance.pitch = 1.0;

      utterance.onstart = () => setIsSpeaking(true);
      utterance.onend = () => setIsSpeaking(false);
      utterance.onerror = () => setIsSpeaking(false);

      setIsSpeaking(true);
      window.speechSynthesis.speak(utterance);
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
    interimText,
    voiceError,
    isSpeaking,
    speechSupported,
    startListening,
    stopListening,
    toggleListening,
    speakPrompt,
    stopSpeaking,
  };
}
