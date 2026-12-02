import { describe, expect, it } from "vitest";
import {
  aggregateVisionSnapshots,
  VisionMetricsSnapshot,
} from "./vision_aggregation";

function makeSnapshot(
  overrides: Partial<VisionMetricsSnapshot> = {}
): VisionMetricsSnapshot {
  return {
    eye_contact_score: 0.9,
    head_yaw: 2,
    head_pitch: 3,
    posture_score: 0.85,
    face_visible: true,
    movement_stability: 0.95,
    looking_down: false,
    shoulder_alignment: 0.92,
    inappropriate_gesture: false,
    multiple_people_detected: false,
    head_roll: 1,
    reclined: false,
    shoulders_visible: true,
    ...overrides,
  };
}

describe("aggregateVisionSnapshots", () => {
  it("averages visible-face frames and computes percentages accurately", () => {
    const payload = aggregateVisionSnapshots(
      [
        makeSnapshot({ eye_contact_score: 0.8, posture_score: 0.7, head_yaw: 4 }),
        makeSnapshot({ eye_contact_score: 1.0, posture_score: 0.9, head_yaw: 0 }),
      ],
      {
        phoneViolation: false,
        tabSwitchDelta: 0,
        pasteDetected: false,
        strictMonitoring: true,
      }
    );

    expect(payload).toBeDefined();
    expect(payload!.eye_contact_score).toBeCloseTo(0.9, 5);
    expect(payload!.posture_score).toBeCloseTo(0.8, 5);
    expect(payload!.head_yaw).toBeCloseTo(2, 5);
    expect(payload!.face_visible).toBe(true);
    expect(payload!.face_in_frame_pct).toBe(1);
    expect(payload!.phone_violation).toBe(false);
  });

  it("emits -1 sentinels when no face or posture data is available", () => {
    const payload = aggregateVisionSnapshots(
      [
        makeSnapshot({
          face_visible: false,
          posture_score: -1,
          shoulder_alignment: -1,
          shoulders_visible: false,
        }),
      ],
      {
        phoneViolation: false,
        tabSwitchDelta: 0,
        pasteDetected: false,
        strictMonitoring: true,
      }
    );

    expect(payload).toBeDefined();
    expect(payload!.face_visible).toBe(false);
    expect(payload!.eye_contact_score).toBe(-1);
    expect(payload!.posture_score).toBe(-1);
    expect(payload!.movement_stability).toBe(-1);
    expect(payload!.shoulder_alignment).toBe(-1);
  });

  it("respects strictMonitoring setting for multiple_people_detected", () => {
    const frames = [makeSnapshot({ multiple_people_detected: true })];

    const standardPayload = aggregateVisionSnapshots(frames, {
      phoneViolation: false,
      tabSwitchDelta: 0,
      pasteDetected: false,
      strictMonitoring: false,
    });
    expect(standardPayload!.multiple_people_detected).toBe(false);

    const strictPayload = aggregateVisionSnapshots(frames, {
      phoneViolation: false,
      tabSwitchDelta: 0,
      pasteDetected: false,
      strictMonitoring: true,
    });
    expect(strictPayload!.multiple_people_detected).toBe(true);
  });

  it("flushes integrity-only violations even when webcam frame buffer is empty", () => {
    const payload = aggregateVisionSnapshots([], {
      phoneViolation: true,
      tabSwitchDelta: 2,
      pasteDetected: true,
      strictMonitoring: true,
    });

    expect(payload).toBeDefined();
    expect(payload!.phone_violation).toBe(true);
    expect(payload!.tab_switch_count).toBe(2);
    expect(payload!.paste_detected).toBe(true);
    expect(payload!.eye_contact_score).toBe(-1);
    expect(payload!.posture_score).toBe(-1);
  });

  it("returns undefined when both frame buffer and integrity flags are empty", () => {
    const payload = aggregateVisionSnapshots([], {
      phoneViolation: false,
      tabSwitchDelta: 0,
      pasteDetected: false,
      strictMonitoring: true,
    });
    expect(payload).toBeUndefined();
  });
});
