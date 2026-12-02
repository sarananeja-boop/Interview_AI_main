import {
  FaceLandmarker,
  PoseLandmarker,
  HandLandmarker,
  FilesetResolver,
  ObjectDetector,
} from "@mediapipe/tasks-vision";
import { computePostureFrame, LandmarkPoint } from "./posture";
import {
  BoundingBox,
  evaluatePhoneDetections,
  PhoneViolationTracker,
  RawDetection,
} from "./phone_detection";
import type { VisionMetricsSnapshot } from "./vision_aggregation";

export type { VisionMetricsSnapshot };

// Globally intercept console.error/console.warn to block MediaPipe WASM internal logs from triggering Next.js error overlays in development
if (typeof window !== "undefined") {
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    if (args[0] && typeof args[0] === "string") {
      const msg = args[0].toLowerCase();
      if (
        msg.includes("xnnpack") ||
        msg.includes("delegate") ||
        msg.includes("opengl") ||
        msg.includes("feedback manager")
      ) {
        return;
      }
    }
    originalError(...args);
  };

  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    if (args[0] && typeof args[0] === "string") {
      const msg = args[0].toLowerCase();
      if (
        msg.includes("xnnpack") ||
        msg.includes("delegate") ||
        msg.includes("opengl") ||
        msg.includes("feedback manager")
      ) {
        return;
      }
    }
    originalWarn(...args);
  };
}

let faceLandmarker: FaceLandmarker | null = null;
let poseLandmarker: PoseLandmarker | null = null;
let objectDetector: ObjectDetector | null = null;
let handLandmarker: HandLandmarker | null = null;
let faceLandmarkerPromise: Promise<FaceLandmarker | null> | null = null;
let poseLandmarkerPromise: Promise<PoseLandmarker | null> | null = null;
let objectDetectorPromise: Promise<ObjectDetector | null> | null = null;
let handLandmarkerPromise: Promise<HandLandmarker | null> | null = null;
let filesetResolver: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>> | null = null;
let filesetResolverPromise: Promise<Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>> | null> | null = null;

async function createTaskWithGpuFallback<T>(
  factory: (delegate: "GPU" | "CPU") => Promise<T>
): Promise<T> {
  try {
    return await factory("GPU");
  } catch {
    return await factory("CPU");
  }
}

async function getFilesetResolver() {
  if (typeof window === "undefined") return null;
  if (filesetResolver) return filesetResolver;
  if (filesetResolverPromise) return filesetResolverPromise;

  filesetResolverPromise = (async () => {
    try {
      filesetResolver = await FilesetResolver.forVisionTasks("/mediapipe/wasm");
      return filesetResolver;
    } catch (e) {
      console.error("Failed to resolve fileset resolver:", e);
      return null;
    } finally {
      filesetResolverPromise = null;
    }
  })();

  return filesetResolverPromise;
}

export async function initFaceLandmarker() {
  if (faceLandmarker) return faceLandmarker;
  if (faceLandmarkerPromise) return faceLandmarkerPromise;

  faceLandmarkerPromise = (async () => {
    try {
      const resolver = await getFilesetResolver();
      if (!resolver) return null;
      faceLandmarker = await createTaskWithGpuFallback((delegate) =>
        FaceLandmarker.createFromOptions(resolver, {
          baseOptions: {
            modelAssetPath: "/mediapipe/face_landmarker.task",
            delegate,
          },
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: false,
          runningMode: "VIDEO",
          numFaces: 2,
        })
      );
      return faceLandmarker;
    } catch (error: unknown) {
      console.error("Failed to initialize Face Landmarker:", error);
      return null;
    } finally {
      faceLandmarkerPromise = null;
    }
  })();

  return faceLandmarkerPromise;
}

export async function initPoseLandmarker() {
  if (poseLandmarker) return poseLandmarker;
  if (poseLandmarkerPromise) return poseLandmarkerPromise;

  poseLandmarkerPromise = (async () => {
    try {
      const resolver = await getFilesetResolver();
      if (!resolver) return null;
      poseLandmarker = await createTaskWithGpuFallback((delegate) =>
        PoseLandmarker.createFromOptions(resolver, {
          baseOptions: {
            modelAssetPath: "/mediapipe/pose_landmarker_lite.task",
            delegate,
          },
          runningMode: "VIDEO",
          numPoses: 1,
        })
      );
      return poseLandmarker;
    } catch (error: unknown) {
      console.error("Failed to initialize Pose Landmarker:", error);
      return null;
    } finally {
      poseLandmarkerPromise = null;
    }
  })();

  return poseLandmarkerPromise;
}

export async function initHandLandmarker() {
  if (handLandmarker) return handLandmarker;
  if (handLandmarkerPromise) return handLandmarkerPromise;

  handLandmarkerPromise = (async () => {
    try {
      const resolver = await getFilesetResolver();
      if (!resolver) return null;
      handLandmarker = await createTaskWithGpuFallback((delegate) =>
        HandLandmarker.createFromOptions(resolver, {
          baseOptions: {
            modelAssetPath: "/mediapipe/hand_landmarker.task",
            delegate,
          },
          runningMode: "VIDEO",
          numHands: 2,
        })
      );
      return handLandmarker;
    } catch (error: unknown) {
      console.error("Failed to initialize Hand Landmarker:", error);
      return null;
    } finally {
      handLandmarkerPromise = null;
    }
  })();

  return handLandmarkerPromise;
}

export async function initObjectDetector() {
  if (objectDetector) return objectDetector;
  if (objectDetectorPromise) return objectDetectorPromise;

  objectDetectorPromise = (async () => {
    try {
      const resolver = await getFilesetResolver();
      if (!resolver) return null;
      objectDetector = await createTaskWithGpuFallback((delegate) =>
        ObjectDetector.createFromOptions(resolver, {
          baseOptions: {
            modelAssetPath: "/mediapipe/efficientdet.tflite",
            delegate,
          },
          runningMode: "VIDEO",
          scoreThreshold: 0.15,
        })
      );
      return objectDetector;
    } catch (error: unknown) {
      console.error("Failed to initialize Object Detector:", error);
      return null;
    } finally {
      objectDetectorPromise = null;
    }
  })();

  return objectDetectorPromise;
}

// Per-session state for stability, phone context, and staggered inference cache
let lastBboxCenter: { x: number; y: number } | null = null;
let lastFaceBox: BoundingBox | null = null;
let cachedPoseLandmarks: LandmarkPoint[] | null = null;
let cachedInappropriateGesture = false;
let lastFaceRunMs = 0;
let lastPoseRunMs = 0;
let lastHandRunMs = 0;
let lastPhoneRunMs = 0;
let lastMonotonicTimestamp = 0;
const phoneTracker = new PhoneViolationTracker(5, 3);

// Diagnostic counter for face detection failures
let faceDetectionFailCount = 0;
const MAX_FACE_FAIL_LOGS = 10;

function nextMonotonicTimestamp(rawTimestamp: number): number {
  const floored = Math.floor(rawTimestamp);
  lastMonotonicTimestamp = Math.max(floored, lastMonotonicTimestamp + 1);
  return lastMonotonicTimestamp;
}

function isVideoFrameReady(videoElement: HTMLVideoElement): boolean {
  return (
    videoElement.readyState >= 2 &&
    videoElement.videoWidth > 0 &&
    videoElement.videoHeight > 0
  );
}

export function resetVisionSession() {
  lastBboxCenter = null;
  lastFaceBox = null;
  cachedPoseLandmarks = null;
  cachedInappropriateGesture = false;
  lastFaceRunMs = 0;
  lastPoseRunMs = 0;
  lastHandRunMs = 0;
  lastPhoneRunMs = 0;
  faceDetectionFailCount = 0;
  phoneTracker.reset();
}

export function consumePhoneViolation(): boolean {
  return phoneTracker.consumeViolation();
}

function runPoseDetector(videoElement: HTMLVideoElement, ts: number): LandmarkPoint[] | null {
  if (!poseLandmarker) return null;
  try {
    const poseResults = poseLandmarker.detectForVideo(videoElement, ts);
    if (poseResults && poseResults.landmarks && poseResults.landmarks.length > 0) {
      return poseResults.landmarks[0] as LandmarkPoint[];
    }
  } catch (e) {
    console.warn("Pose detection error:", e);
  }
  return null;
}

function runHandDetector(videoElement: HTMLVideoElement, ts: number): boolean {
  if (!handLandmarker) return false;
  try {
    const handResults = handLandmarker.detectForVideo(videoElement, ts);
    if (handResults && handResults.landmarks && handResults.landmarks.length > 0) {
      for (const hand of handResults.landmarks) {
        const wrist = hand[0];
        const indexKnuckle = hand[5];
        const indexTip = hand[8];
        const middleKnuckle = hand[9];
        const middleTip = hand[12];
        const ringKnuckle = hand[13];
        const ringTip = hand[16];
        const pinkyKnuckle = hand[17];
        const pinkyTip = hand[20];

        const isUpright = wrist.y > middleKnuckle.y + 0.1;
        const isMiddleUp = middleTip.y < middleKnuckle.y - 0.08;
        const isIndexCurled = indexTip.y > indexKnuckle.y;
        const isRingCurled = ringTip.y > ringKnuckle.y;
        const isPinkyCurled = pinkyTip.y > pinkyKnuckle.y;

        if (
          isUpright &&
          isMiddleUp &&
          isIndexCurled &&
          isRingCurled &&
          isPinkyCurled
        ) {
          console.warn("Inappropriate gesture detected.");
          return true;
        }
      }
    }
  } catch (e) {
    console.warn("Hand detection error:", e);
  }
  return false;
}

function runFaceDetectorAndBuildSnapshot(
  videoElement: HTMLVideoElement,
  ts: number,
  poseLandmarks: LandmarkPoint[] | null,
  inappropriateGesture: boolean
): VisionMetricsSnapshot | null {
  if (!faceLandmarker) return null;

  let results;
  try {
    results = faceLandmarker.detectForVideo(videoElement, ts);
  } catch (err) {
    console.warn("MediaPipe detect error:", err);
    return null;
  }

  let faceVisible = false;
  let head_yaw = 0;
  let head_pitch = 0;
  let looking_down = false;
  let eye_contact_score = 0.5;
  let movement_stability = 0.5;
  let multiple_people_detected = false;

  if (results && results.faceLandmarks && results.faceLandmarks.length > 0) {
    faceDetectionFailCount = 0;
    faceVisible = true;
    if (results.faceLandmarks.length > 1) {
      multiple_people_detected = true;
    }
    const landmarks = results.faceLandmarks[0];

    let minX = 1,
      minY = 1,
      maxX = 0,
      maxY = 0;
    for (const pt of landmarks) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
    lastFaceBox = {
      xMin: minX * videoElement.videoWidth,
      yMin: minY * videoElement.videoHeight,
      xMax: maxX * videoElement.videoWidth,
      yMax: maxY * videoElement.videoHeight,
    };

    const nose = landmarks[1];
    const leftEye = landmarks[33];
    const rightEye = landmarks[263];

    const leftDist = Math.abs(nose.x - leftEye.x);
    const rightDist = Math.abs(nose.x - rightEye.x);
    const yawRatio = leftDist / (rightDist + 0.0001);
    head_yaw = Math.max(-45, Math.min(45, (1 - yawRatio) * 45));

    const eyesCenterY = (leftEye.y + rightEye.y) / 2;
    const mouthCenterY = (landmarks[13].y + landmarks[14].y) / 2;
    const faceHeight = Math.abs(mouthCenterY - eyesCenterY);

    const pitchRatio = (nose.y - eyesCenterY) / (faceHeight + 0.0001);
    head_pitch = Math.max(-45, Math.min(45, (pitchRatio - 0.4) * 100));
    looking_down = head_pitch > 15;

    eye_contact_score = 1.0;
    if (results.faceBlendshapes && results.faceBlendshapes.length > 0) {
      const shapes = results.faceBlendshapes[0].categories;
      const eyeLookDownL =
        shapes.find((s) => s.categoryName === "eyeLookDownLeft")?.score || 0;
      const eyeLookUpL =
        shapes.find((s) => s.categoryName === "eyeLookUpLeft")?.score || 0;
      const eyeLookInL =
        shapes.find((s) => s.categoryName === "eyeLookInLeft")?.score || 0;
      const eyeLookOutL =
        shapes.find((s) => s.categoryName === "eyeLookOutLeft")?.score || 0;

      const eyeLookDownR =
        shapes.find((s) => s.categoryName === "eyeLookDownRight")?.score || 0;
      const eyeLookUpR =
        shapes.find((s) => s.categoryName === "eyeLookUpRight")?.score || 0;
      const eyeLookInR =
        shapes.find((s) => s.categoryName === "eyeLookInRight")?.score || 0;
      const eyeLookOutR =
        shapes.find((s) => s.categoryName === "eyeLookOutRight")?.score || 0;

      const leftPenalty = Math.max(eyeLookDownL, eyeLookUpL, eyeLookInL, eyeLookOutL);
      const rightPenalty = Math.max(eyeLookDownR, eyeLookUpR, eyeLookInR, eyeLookOutR);
      eye_contact_score = 1.0 - (leftPenalty + rightPenalty) / 2;
    } else if (Math.abs(head_yaw) > 15 || head_pitch > 15) {
      eye_contact_score = 0;
    }

    movement_stability = 1.0;
    if (lastBboxCenter) {
      const dx = nose.x - lastBboxCenter.x;
      const dy = nose.y - lastBboxCenter.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      movement_stability = 1.0 - Math.min(1.0, dist * 10);
    }
    lastBboxCenter = { x: nose.x, y: nose.y };
  } else {
    faceDetectionFailCount++;
    if (faceDetectionFailCount <= MAX_FACE_FAIL_LOGS) {
      console.warn(
        `[Vision] Face not detected (${faceDetectionFailCount}/${MAX_FACE_FAIL_LOGS}). ` +
          `Video: ${videoElement.videoWidth}x${videoElement.videoHeight}, readyState=${videoElement.readyState}.`
      );
    }
    lastBboxCenter = null;
    lastFaceBox = null;
  }

  const postureData = computePostureFrame(
    faceVisible && results?.faceLandmarks
      ? (results.faceLandmarks[0] as LandmarkPoint[])
      : null,
    poseLandmarks,
    null
  );

  return {
    eye_contact_score: Math.max(0, eye_contact_score),
    head_yaw,
    head_pitch,
    posture_score: postureData.posture_score,
    face_visible: faceVisible,
    movement_stability: Math.max(0, movement_stability),
    looking_down,
    shoulder_alignment: postureData.shoulder_alignment,
    inappropriate_gesture: inappropriateGesture,
    multiple_people_detected,
    head_roll: postureData.head_roll,
    reclined: postureData.reclined,
    shoulders_visible: postureData.shoulders_visible,
  };
}

export function detectPhone(videoElement: HTMLVideoElement, timestamp: number): boolean {
  if (!objectDetector || !isVideoFrameReady(videoElement)) return false;

  const ts = nextMonotonicTimestamp(timestamp);
  try {
    const results = objectDetector.detectForVideo(videoElement, ts);
    const mapped: RawDetection[] = [];
    if (results && results.detections) {
      for (const detection of results.detections) {
        if (detection.categories && detection.categories.length > 0) {
          const category = detection.categories[0];
          const bb = detection.boundingBox;
          mapped.push({
            label: category.categoryName || "",
            score: category.score || 0,
            bbox: bb
              ? {
                  xMin: bb.originX,
                  yMin: bb.originY,
                  xMax: bb.originX + bb.width,
                  yMax: bb.originY + bb.height,
                }
              : undefined,
          });
        }
      }
    }

    const evalRes = evaluatePhoneDetections(mapped, lastFaceBox);
    const confirmed = phoneTracker.recordCheck(evalRes.detected);
    if (confirmed) {
      console.warn(
        `CELL PHONE CONFIRMED in webcam (${evalRes.reason}, score=${evalRes.confidence.toFixed(2)})`
      );
    }
    return confirmed;
  } catch (err) {
    console.warn("ObjectDetector runtime error:", err);
  }
  return false;
}

export interface VisionStepResult {
  metrics: VisionMetricsSnapshot | null;
  phoneConfirmed: boolean;
  ranTask: "face" | "pose" | "hand" | "phone" | null;
}

/**
 * Staggered single-model-per-frame vision scheduler.
 * Ensures at most ONE MediaPipe detector executes in any requestAnimationFrame
 * tick so main-thread UI interactions and audio capture never stall.
 */
export function stepVisionPipeline(
  videoElement: HTMLVideoElement,
  timestamp: number
): VisionStepResult {
  if (!isVideoFrameReady(videoElement)) {
    return { metrics: null, phoneConfirmed: false, ranTask: null };
  }

  if (objectDetector && timestamp - lastPhoneRunMs >= 500) {
    lastPhoneRunMs = timestamp;
    const phoneConfirmed = detectPhone(videoElement, timestamp);
    return { metrics: null, phoneConfirmed, ranTask: "phone" };
  }

  if (poseLandmarker && timestamp - lastPoseRunMs >= 350) {
    lastPoseRunMs = timestamp;
    cachedPoseLandmarks = runPoseDetector(
      videoElement,
      nextMonotonicTimestamp(timestamp)
    );
    return { metrics: null, phoneConfirmed: false, ranTask: "pose" };
  }

  if (handLandmarker && timestamp - lastHandRunMs >= 450) {
    lastHandRunMs = timestamp;
    cachedInappropriateGesture = runHandDetector(
      videoElement,
      nextMonotonicTimestamp(timestamp)
    );
    return { metrics: null, phoneConfirmed: false, ranTask: "hand" };
  }

  if (faceLandmarker && timestamp - lastFaceRunMs >= 150) {
    lastFaceRunMs = timestamp;
    const metrics = runFaceDetectorAndBuildSnapshot(
      videoElement,
      nextMonotonicTimestamp(timestamp),
      cachedPoseLandmarks,
      cachedInappropriateGesture
    );
    return { metrics, phoneConfirmed: false, ranTask: "face" };
  }

  return { metrics: null, phoneConfirmed: false, ranTask: null };
}

/**
 * Legacy synchronous extractor kept for backward compatibility.
 * Prefer stepVisionPipeline() inside requestAnimationFrame loops.
 */
export function extractVisionMetrics(
  videoElement: HTMLVideoElement,
  timestamp: number
): VisionMetricsSnapshot | null {
  if (!faceLandmarker || !isVideoFrameReady(videoElement)) return null;
  const poseLandmarks = runPoseDetector(
    videoElement,
    nextMonotonicTimestamp(timestamp)
  );
  const inappropriateGesture = runHandDetector(
    videoElement,
    nextMonotonicTimestamp(timestamp)
  );
  return runFaceDetectorAndBuildSnapshot(
    videoElement,
    nextMonotonicTimestamp(timestamp),
    poseLandmarks,
    inappropriateGesture
  );
}
