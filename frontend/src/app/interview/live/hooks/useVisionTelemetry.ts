"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  consumePhoneViolation,
  initFaceLandmarker,
  initHandLandmarker,
  initObjectDetector,
  initPoseLandmarker,
  resetVisionSession,
  stepVisionPipeline,
} from "../vision";
import {
  AggregatedVisionPayload,
  aggregateVisionSnapshots,
  VisionMetricsSnapshot,
} from "../vision_aggregation";

interface UseVisionTelemetryOptions {
  isComplete: boolean;
  isCompleteRef: React.MutableRefObject<boolean>;
}

export function useVisionTelemetry({
  isComplete,
  isCompleteRef,
}: UseVisionTelemetryOptions) {
  const faceIndicatorRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const visionBufferRef = useRef<VisionMetricsSnapshot[]>([]);
  const animationFrameRef = useRef<number | null>(null);
  const visionEnabledRef = useRef(false);
  const videoStreamRef = useRef<MediaStream | null>(null);
  const strictMonitoringRef = useRef(true);
  const phoneDetectedRef = useRef(false);
  const tabSwitchDeltaRef = useRef(0);
  const pasteDetectedRef = useRef(false);

  const [visionActive, setVisionActive] = useState(false);
  const [webcamActive, setWebcamActive] = useState(false);
  const [tabSwitchTotal, setTabSwitchTotal] = useState(0);
  const [pasteFlagged, setPasteFlagged] = useState(false);
  const [phoneAlerted, setPhoneAlerted] = useState(false);

  // Sync monitoring mode with SettingsModal
  useEffect(() => {
    const applyMonitoringSettings = () => {
      if (typeof window === "undefined") return;
      const saved = localStorage.getItem("app_settings");
      if (!saved) return;
      try {
        const parsed = JSON.parse(saved);
        strictMonitoringRef.current = parsed.monitoring !== "standard";
      } catch {
        /* ignore invalid JSON */
      }
    };
    applyMonitoringSettings();
    window.addEventListener("settingsChanged", applyMonitoringSettings);
    return () => window.removeEventListener("settingsChanged", applyMonitoringSettings);
  }, []);

  // Track tab switches (visibilitychange) while interview is active
  useEffect(() => {
    if (isComplete) return;
    const onVisibilityChange = () => {
      if (document.hidden && !isCompleteRef.current) {
        tabSwitchDeltaRef.current += 1;
        setTabSwitchTotal((c) => c + 1);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [isComplete, isCompleteRef]);

  // Parallel MediaPipe initialization + 640x480 webcam capture
  useEffect(() => {
    let cancelled = false;

    async function startVision() {
      resetVisionSession();
      const [lm, pl, od, hl] = await Promise.all([
        initFaceLandmarker(),
        initPoseLandmarker(),
        initObjectDetector(),
        initHandLandmarker(),
      ]);

      if ((lm || od || pl || hl) && !cancelled) {
        visionEnabledRef.current = true;
        setVisionActive(true);
      }

      try {
        const camStream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
        });
        if (cancelled) {
          camStream.getTracks().forEach((t) => t.stop());
          return;
        }
        videoStreamRef.current = camStream;
        if (videoRef.current) {
          videoRef.current.srcObject = camStream;
          videoRef.current.onloadeddata = () => {
            if (!cancelled) setWebcamActive(true);
          };
          videoRef.current.play().catch((e) => console.warn("Video play failed:", e));
        }
      } catch (err) {
        console.warn("Webcam not available:", err);
      }
    }

    startVision();

    return () => {
      cancelled = true;
      if (videoStreamRef.current) {
        videoStreamRef.current.getTracks().forEach((t) => t.stop());
        videoStreamRef.current = null;
      }
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = null;
      }
    };
  }, []);

  // Staggered single-model-per-frame rAF loop
  const processVideoFrames = useCallback(() => {
    if (videoRef.current && visionEnabledRef.current) {
      try {
        const step = stepVisionPipeline(videoRef.current, performance.now());
        if (step.phoneConfirmed) {
          phoneDetectedRef.current = true;
        }
        if (step.metrics) {
          visionBufferRef.current.push(step.metrics);
          if (faceIndicatorRef.current) {
            if (step.metrics.face_visible) {
              faceIndicatorRef.current.textContent = "Face Detected";
              faceIndicatorRef.current.style.background = "rgba(22, 163, 74, 0.85)";
            } else {
              faceIndicatorRef.current.textContent =
                "No Face Detected (Keep laptop in front)";
              faceIndicatorRef.current.style.background = "rgba(220, 38, 38, 0.88)";
            }
          }
        }
      } catch (err) {
        console.warn("Vision pipeline step error:", err);
      }
    }
    animationFrameRef.current = requestAnimationFrame(processVideoFrames);
  }, []);

  useEffect(() => {
    animationFrameRef.current = requestAnimationFrame(processVideoFrames);
    return () => {
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = null;
      }
    };
  }, [processVideoFrames]);

  const markPasteFromClipboard = useCallback((pastedText: string) => {
    if (pastedText.trim().length >= 40) {
      pasteDetectedRef.current = true;
      setPasteFlagged(true);
    }
  }, []);

  const hasPendingVisionOrIntegrity = useCallback(() => {
    return (
      visionBufferRef.current.length > 0 ||
      phoneDetectedRef.current ||
      tabSwitchDeltaRef.current > 0 ||
      pasteDetectedRef.current
    );
  }, []);

  const flushVisionTelemetry = useCallback((): AggregatedVisionPayload | undefined => {
    const phoneViolation = phoneDetectedRef.current || consumePhoneViolation();
    const tabSwitchDelta = tabSwitchDeltaRef.current;
    const pasteDetected = pasteDetectedRef.current;

    const snapshots =
      visionBufferRef.current.length > 0 ? [...visionBufferRef.current] : [];
    if (snapshots.length > 0) {
      visionBufferRef.current = [];
    }

    const payload = aggregateVisionSnapshots(snapshots, {
      phoneViolation,
      tabSwitchDelta,
      pasteDetected,
      strictMonitoring: strictMonitoringRef.current,
    });

    if (payload) {
      phoneDetectedRef.current = false;
      tabSwitchDeltaRef.current = 0;
      pasteDetectedRef.current = false;
      if (phoneViolation) setPhoneAlerted(true);
    }
    return payload;
  }, []);

  return {
    videoRef,
    faceIndicatorRef,
    visionActive,
    webcamActive,
    phoneAlerted,
    tabSwitchTotal,
    pasteFlagged,
    hasPendingVisionOrIntegrity,
    flushVisionTelemetry,
    markPasteFromClipboard,
  };
}
