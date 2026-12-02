import { describe, expect, it } from "vitest";
import {
  BoundingBox,
  evaluatePhoneDetections,
  PhoneViolationTracker,
} from "./phone_detection";

describe("phone detection & temporal debouncing", () => {
  const faceBox: BoundingBox = {
    xMin: 280.4,
    yMin: 121.6,
    xMax: 383.2,
    yMax: 242.6,
  };

  it("detects handheld chest-level smartphone (score 0.73)", () => {
    const res = evaluatePhoneDetections(
      [
        { label: "person", score: 0.9471 },
        {
          label: "cell phone",
          score: 0.7308,
          bbox: { xMin: 262, yMin: 347, xMax: 372, yMax: 428 },
        },
      ],
      { xMin: 259.2, yMin: 109.2, xMax: 377.0, yMax: 244.8 }
    );
    expect(res.detected).toBe(true);
    expect(res.reason).toBe("handheld");
  });

  it("detects handheld face-level smartphone (score 0.69)", () => {
    const res = evaluatePhoneDetections(
      [
        { label: "person", score: 0.9666 },
        {
          label: "cell phone",
          score: 0.6914,
          bbox: { xMin: 416, yMin: 185, xMax: 527, yMax: 373 },
        },
      ],
      { xMin: 205.0, yMin: 107.2, xMax: 331.5, yMax: 260.4 }
    );
    expect(res.detected).toBe(true);
    expect(res.reason).toBe("handheld");
  });

  it("detects ear-held occluded smartphone adjacent to face (score 0.24)", () => {
    const res = evaluatePhoneDetections(
      [
        { label: "person", score: 0.9582 },
        {
          label: "potted plant",
          score: 0.4364,
          bbox: { xMin: 395, yMin: 211, xMax: 472, yMax: 267 },
        },
        {
          label: "cell phone",
          score: 0.2379,
          bbox: { xMin: 250, yMin: 160, xMax: 282, yMax: 239 },
        },
      ],
      faceBox
    );
    expect(res.detected).toBe(true);
    expect(res.reason).toBe("ear_held");
  });

  it("rejects distant low-confidence false alarm far from face", () => {
    const res = evaluatePhoneDetections(
      [
        {
          label: "cell phone",
          score: 0.25,
          bbox: { xMin: 10, yMin: 380, xMax: 45, yMax: 440 },
        },
      ],
      faceBox
    );
    expect(res.detected).toBe(false);
  });

  it("ignores non-phone objects", () => {
    const res = evaluatePhoneDetections(
      [
        { label: "person", score: 0.9239 },
        { label: "book", score: 0.2861 },
        { label: "potted plant", score: 0.4364 },
      ],
      faceBox
    );
    expect(res.detected).toBe(false);
  });

  it("does not trigger on transient single-frame or 2-of-5 spikes", () => {
    const tracker = new PhoneViolationTracker(5, 3);
    expect(tracker.recordCheck(true)).toBe(false);
    expect(tracker.recordCheck(false)).toBe(false);
    expect(tracker.recordCheck(true)).toBe(false);
    expect(tracker.recordCheck(false)).toBe(false);
    expect(tracker.recordCheck(false)).toBe(false);
    expect(tracker.consumeViolation()).toBe(false);
  });

  it("triggers and consumes cleanly on sustained 3-of-5 hits", () => {
    const tracker = new PhoneViolationTracker(5, 3);
    tracker.recordCheck(true);
    tracker.recordCheck(false);
    tracker.recordCheck(true);
    expect(tracker.recordCheck(true)).toBe(true);
    expect(tracker.consumeViolation()).toBe(true);
    expect(tracker.consumeViolation()).toBe(false);
  });
});
