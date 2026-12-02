"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  endInterview,
  ensureAuth,
  getInterview,
  respondToInterviewer,
  respondToInterviewerStream,
  sendTelemetry,
} from "@/lib/api";
import { saveLocalTurnAudio } from "@/lib/localAudioStore";
import { Message } from "../types";
import { useVisionTelemetry } from "./useVisionTelemetry";
import { useVoicePipeline } from "./useVoicePipeline";

const LOADING_STEPS = [
  "Analyzing your answer...",
  "Cross-checking resume...",
  "Evaluating against profile...",
  "Formulating response...",
  "Interviewer is thinking...",
];

export function useInterviewSession(interviewId: string | null) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [streamingReply, setStreamingReply] = useState("");
  const [loadingText, setLoadingText] = useState("");
  const [pressureLevel, setPressureLevel] = useState(0.3);
  const [currentStage, setCurrentStage] = useState("warmup");
  const [tierLabel, setTierLabel] = useState("Tier 1 · Baseline");
  const [isComplete, setIsComplete] = useState(false);
  const [contradictions, setContradictions] = useState(0);
  const [weakAnswers, setWeakAnswers] = useState(0);
  const [turnCount, setTurnCount] = useState(0);
  const [countdown, setCountdown] = useState(1200);
  const [respondError, setRespondError] = useState(false);

  const isCompleteRef = useRef(false);
  const hasEndedRef = useRef(false);
  const lastAnswerRef = useRef("");
  const transcriptRef = useRef("");
  const telemetryTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const handleFinalTranscriptChunk = useCallback((chunk: string) => {
    setInput((prev) => {
      const next = prev + (prev && !prev.endsWith(" ") ? " " : "") + chunk;
      transcriptRef.current = next;
      return next;
    });
  }, []);

  const voice = useVoicePipeline({
    interviewId,
    sending,
    isCompleteRef,
    transcriptRef,
    onFinalTranscriptChunk: handleFinalTranscriptChunk,
  });

  const vision = useVisionTelemetry({
    isComplete,
    isCompleteRef,
  });

  const handleInputChange = useCallback(
    (value: string) => {
      if (value.trim()) voice.markTurnInputStarted();
      setInput(value);
      voice.transcriptRef.current = value;
    },
    [voice]
  );

  const handleEnd = useCallback(async () => {
    if (!interviewId || hasEndedRef.current) return;
    hasEndedRef.current = true;
    isCompleteRef.current = true;
    voice.stopSTT();
    voice.stopAllAudio();

    try {
      const visionAgg = vision.flushVisionTelemetry();
      if (visionAgg) {
        await sendTelemetry(
          interviewId,
          voice.transcriptRef.current,
          voice.stutterRef.current,
          false,
          visionAgg
        );
      }
    } catch (err) {
      console.warn("Failed to flush telemetry on end:", err);
    }

    try {
      await endInterview(interviewId);
      setIsComplete(true);
    } catch {
      /* ignore */
    }
  }, [interviewId, vision, voice]);

  const handleEndRef = useRef(handleEnd);
  useEffect(() => {
    handleEndRef.current = handleEnd;
  }, [handleEnd]);

  useEffect(() => {
    if (isComplete) return;
    const timer = setInterval(() => {
      setCountdown((t) => {
        if (t <= 1) {
          handleEndRef.current();
          return 0;
        }
        return t - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [isComplete]);

  useEffect(() => {
    if (isComplete) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isComplete]);

  useEffect(() => {
    if (!sending) return;
    let i = 0;
    setLoadingText(LOADING_STEPS[0]);
    const interval = setInterval(() => {
      i = (i + 1) % LOADING_STEPS.length;
      setLoadingText(LOADING_STEPS[i]);
    }, 3000);
    return () => clearInterval(interval);
  }, [sending]);

  useEffect(() => {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let isMounted = true;
    hasEndedRef.current = false;

    async function init() {
      await ensureAuth();
      if (!interviewId) return;

      try {
        const data = await getInterview(interviewId);
        if (!isMounted) return;

        if (data.tier_label) {
          setTierLabel(data.tier_label);
        }

        if (data.conversation_log?.length > 0) {
          const mapped: Message[] = data.conversation_log.map(
            (t: Record<string, unknown>) => ({
              role: t.role as "interviewer" | "candidate",
              content: t.content as string,
              stage: t.stage as string,
              turnNumber: t.turn_number as number,
              timestamp: new Date().toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              }),
            })
          );
          setMessages(mapped);
          setPressureLevel(data.pressure_level ?? 0.3);
          setCurrentStage(data.current_stage ?? "warmup");
          setTurnCount(data.turn_count ?? 0);
          setContradictions(data.contradiction_count ?? 0);
          setWeakAnswers(data.weak_answer_count ?? 0);

          const lastInterviewer = [...mapped]
            .reverse()
            .find((m) => m.role === "interviewer");
          if (lastInterviewer) {
            const meta = (
              data.conversation_log[data.conversation_log.length - 1] as Record<
                string,
                any
              >
            )?.metadata;
            timeoutId = setTimeout(
              () => voice.speakRef.current(lastInterviewer.content, meta?.voice_id),
              500
            );
          }
        }
      } catch (err) {
        console.warn(err);
      }
    }
    init();

    return () => {
      isMounted = false;
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [interviewId, voice.speakRef]);

  useEffect(() => {
    if ((!voice.isListening && !vision.webcamActive) || !interviewId) return;

    telemetryTimerRef.current = setInterval(async () => {
      const text = voice.transcriptRef.current;
      const stutters = voice.stutterRef.current;

      if (
        text.trim().length > 20 ||
        stutters > 2 ||
        vision.hasPendingVisionOrIntegrity()
      ) {
        try {
          const visionAgg = vision.flushVisionTelemetry();
          const res = await sendTelemetry(
            interviewId,
            text,
            stutters,
            false,
            visionAgg
          );
          if (res.should_interject && res.interjection_message) {
            voice.stopSTT();
            setMessages((prev) => [
              ...prev,
              {
                role: "interviewer",
                content: `[INTERRUPTED]: ${res.interjection_message}`,
                stage: currentStage,
                timestamp: new Date().toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              },
            ]);
            voice.speak(res.interjection_message);
          }
        } catch {
          /* ignore non-critical telemetry blips */
        }
      }
    }, 4000);

    return () => {
      if (telemetryTimerRef.current) {
        clearInterval(telemetryTimerRef.current);
        telemetryTimerRef.current = null;
      }
    };
  }, [
    voice.isListening,
    vision.webcamActive,
    interviewId,
    currentStage,
    vision,
    voice,
  ]);

  const handleSend = useCallback(async () => {
    if (!input.trim() || sending || isComplete || !interviewId) return;

    const answer = input.trim();
    const durationSeconds = voice.getTurnDurationSeconds();
    const candidateTurnNumber = turnCount + 1;

    setInput("");
    setSending(true);
    setStreamingReply("");

    // Stop mic & capture local-only replay clip strictly on-device (never uploaded)
    voice.stopSTT();
    const localAudioClip = await voice.finalizeLocalClip();
    if (localAudioClip && localAudioClip.size > 0) {
      void saveLocalTurnAudio(interviewId, candidateTurnNumber, localAudioClip);
    }
    voice.resetTurnTranscript();

    setMessages((prev) => [
      ...prev,
      {
        role: "candidate",
        content: answer,
        stage: currentStage,
        turnNumber: candidateTurnNumber,
        timestamp: new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
      },
    ]);

    try {
      const visionAgg = vision.flushVisionTelemetry();
      if (visionAgg) {
        try {
          const telRes = await sendTelemetry(interviewId, answer, 0, false, visionAgg);
          if (telRes?.should_interject && telRes.interjection_message) {
            setMessages((prev) => [
              ...prev,
              {
                role: "interviewer",
                content: `[INTERRUPTED]: ${telRes.interjection_message}`,
                stage: currentStage,
                timestamp: new Date().toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              },
            ]);
          }
        } catch {
          /* non-blocking telemetry flush */
        }
      }

      setRespondError(false);
      voice.stopAllAudio();

      let streamedAnySentence = false;
      let response: any;
      try {
        response = await respondToInterviewerStream(interviewId, answer, {
          durationSeconds,
          onSentence: (sentence, _index, voiceId) => {
            streamedAnySentence = true;
            setStreamingReply((prev) => (prev ? `${prev} ${sentence}` : sentence));
            voice.enqueueSentence(sentence, voiceId);
          },
        });
      } catch (streamErr) {
        if (streamedAnySentence) throw streamErr;
        console.warn("Streaming endpoint unavailable, falling back to JSON respond:", streamErr);
        response = await respondToInterviewer(interviewId, answer, durationSeconds);
        voice.speak(response.interviewer_message, response.voice_id);
      }

      setStreamingReply("");
      setMessages((prev) => [
        ...prev,
        {
          role: "interviewer",
          content: response.interviewer_message,
          stage: response.current_stage,
          turnNumber: response.turn_number,
          timestamp: new Date().toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
        },
      ]);

      lastAnswerRef.current = "";
      if (response.tier_label) setTierLabel(response.tier_label);
      setPressureLevel((prev) => response.pressure_level ?? prev);
      setCurrentStage((prev) => response.current_stage ?? prev);
      setTurnCount((prev) => response.turn_number ?? prev);
      setContradictions((prev) => response.metadata?.contradiction_count ?? prev);
      setWeakAnswers((prev) => response.metadata?.weak_answer_count ?? prev);

      if (response.is_complete) {
        isCompleteRef.current = true;
        setIsComplete(true);
        handleEnd();
      }
    } catch (err) {
      setStreamingReply("");
      console.warn("respond error:", err instanceof Error ? err.message : err);
      const isTimeout =
        err instanceof Error &&
        (err.message.includes("timed out") || err.message.includes("504"));
      lastAnswerRef.current = answer;
      setRespondError(true);
      setMessages((prev) => [
        ...prev,
        {
          role: "interviewer",
          content: isTimeout
            ? "⏱ The interviewer is taking too long. Click 'Retry' below to resend your answer."
            : "⚠ Connection error. Click 'Retry' below to try again.",
          stage: currentStage,
        },
      ]);
    } finally {
      setSending(false);
    }
  }, [
    currentStage,
    handleEnd,
    input,
    interviewId,
    isComplete,
    sending,
    turnCount,
    vision,
    voice,
  ]);

  const handleSendRef = useRef(handleSend);
  useEffect(() => {
    handleSendRef.current = handleSend;
  }, [handleSend]);

  const handleRetry = useCallback(() => {
    if (!lastAnswerRef.current || !interviewId) return;
    const retryAnswer = lastAnswerRef.current;
    setInput(retryAnswer);
    voice.transcriptRef.current = retryAnswer;
    setRespondError(false);
    setMessages((prev) => {
      const cleaned = prev.filter(
        (m) => !m.content.startsWith("⏱") && !m.content.startsWith("⚠")
      );
      if (
        cleaned.length > 0 &&
        cleaned[cleaned.length - 1].role === "candidate" &&
        cleaned[cleaned.length - 1].content === retryAnswer
      ) {
        return cleaned.slice(0, -1);
      }
      return cleaned;
    });
    setTimeout(() => handleSendRef.current(), 50);
  }, [interviewId, voice.transcriptRef]);

  const toggleMicRef = useRef(voice.toggleMic);
  useEffect(() => {
    toggleMicRef.current = voice.toggleMic;
  }, [voice.toggleMic]);

  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (isCompleteRef.current) return;
      const isCmdOrCtrl = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      if ((isCmdOrCtrl && !e.shiftKey && key === "m") || (e.altKey && key === "m")) {
        e.preventDefault();
        e.stopPropagation();
        toggleMicRef.current();
        return;
      }

      if (
        (isCmdOrCtrl && (key === "w" || key === "e")) ||
        (e.altKey && key === "w")
      ) {
        e.preventDefault();
        e.stopPropagation();
        handleEndRef.current();
        return;
      }

      if ((isCmdOrCtrl && key === "d") || (isCmdOrCtrl && e.shiftKey && key === "m")) {
        e.preventDefault();
        e.stopPropagation();
        voice.toggleVoiceEnabled();
      }
    };

    window.addEventListener("keydown", onGlobalKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onGlobalKeyDown, { capture: true });
  }, [voice]);

  return {
    messages,
    input,
    handleInputChange,
    sending,
    streamingReply,
    loadingText,
    pressureLevel,
    currentStage,
    tierLabel,
    isComplete,
    contradictions,
    weakAnswers,
    turnCount,
    countdown,
    respondError,
    canRetry: respondError && Boolean(lastAnswerRef.current),
    handleSend,
    handleRetry,
    handleEnd,
    voice,
    vision,
  };
}
