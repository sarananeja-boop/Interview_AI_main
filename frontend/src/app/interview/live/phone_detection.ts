export interface BoundingBox {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

export interface RawDetection {
  label: string;
  score: number;
  bbox?: BoundingBox;
}

export interface PhoneEvaluationResult {
  detected: boolean;
  confidence: number;
  reason: "handheld" | "ear_held" | "none";
}

export const HANDHELD_PHONE_SCORE_THRESHOLD = 0.45;
export const EAR_HELD_PHONE_SCORE_THRESHOLD = 0.22;

export function isPhoneLabel(label: string): boolean {
  const norm = label.trim().toLowerCase();
  return (
    norm.includes("phone") ||
    norm === "cell phone" ||
    norm === "mobile phone" ||
    norm === "telephone"
  );
}

/**
 * Evaluate raw MediaPipe ObjectDetector detections for a smartphone in frame.
 *
 * Uses a two-tier rule calibrated for EfficientDet-Lite on 640x480 webcam frames:
 *  1. Handheld / unoccluded phone anywhere in frame: score >= 0.45
 *  2. Ear-held / cheek-occluded phone adjacent to candidate face: score >= 0.22
 *     with horizontal proximity <= 0.55 * faceWidth and vertical overlap >= 40%.
 */
export function evaluatePhoneDetections(
  detections: RawDetection[],
  faceBox: BoundingBox | null
): PhoneEvaluationResult {
  let best: PhoneEvaluationResult = { detected: false, confidence: 0, reason: "none" };

  for (const det of detections) {
    if (!isPhoneLabel(det.label)) continue;

    if (det.score >= HANDHELD_PHONE_SCORE_THRESHOLD) {
      if (!best.detected || det.score > best.confidence) {
        best = { detected: true, confidence: det.score, reason: "handheld" };
      }
      continue;
    }

    if (det.score >= EAR_HELD_PHONE_SCORE_THRESHOLD && faceBox && det.bbox) {
      const faceW = Math.max(1, faceBox.xMax - faceBox.xMin);
      const faceH = Math.max(1, faceBox.yMax - faceBox.yMin);
      const phoneH = Math.max(1, det.bbox.yMax - det.bbox.yMin);

      const horizGap = Math.max(
        0,
        det.bbox.xMin - faceBox.xMax,
        faceBox.xMin - det.bbox.xMax
      );

      const bandMin = faceBox.yMin - 0.15 * faceH;
      const bandMax = faceBox.yMax + 0.35 * faceH;
      const vertOverlap = Math.max(
        0,
        Math.min(det.bbox.yMax, bandMax) - Math.max(det.bbox.yMin, bandMin)
      );

      if (horizGap <= 0.55 * faceW && vertOverlap / phoneH >= 0.40) {
        if (!best.detected || det.score > best.confidence) {
          best = { detected: true, confidence: det.score, reason: "ear_held" };
        }
      }
    }
  }

  return best;
}

/**
 * Sliding-window temporal debouncer to eliminate single-frame false positives.
 * At 500ms polling cadence, 3-of-5 requires ~1.5s-2.5s of sustained presence.
 */
export class PhoneViolationTracker {
  private readonly windowSize: number;
  private readonly minHits: number;
  private window: boolean[] = [];
  private latchedViolation = false;

  constructor(windowSize = 5, minHits = 3) {
    this.windowSize = windowSize;
    this.minHits = minHits;
  }

  recordCheck(detected: boolean): boolean {
    this.window.push(detected);
    if (this.window.length > this.windowSize) {
      this.window.shift();
    }
    const hits = this.window.reduce((acc, val) => acc + (val ? 1 : 0), 0);
    if (hits >= this.minHits) {
      this.latchedViolation = true;
    }
    return this.latchedViolation;
  }

  hasViolation(): boolean {
    return this.latchedViolation;
  }

  consumeViolation(): boolean {
    const val = this.latchedViolation;
    this.latchedViolation = false;
    return val;
  }

  reset(): void {
    this.window = [];
    this.latchedViolation = false;
  }
}
