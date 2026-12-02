import { describe, expect, it } from "vitest";
import { computePostureFrame, LandmarkPoint } from "./posture";

function createLandmarks(options: {
  eyeRollDeg?: number;
  pitchRatio?: number;
  shouldersVisible?: boolean;
  shoulderAngleDeg?: number;
}): { face: LandmarkPoint[]; pose: LandmarkPoint[] } {
  const {
    eyeRollDeg = 0,
    pitchRatio = 0.4,
    shouldersVisible = true,
    shoulderAngleDeg = 0,
  } = options;

  const face: LandmarkPoint[] = Array(468).fill({ x: 0.5, y: 0.5, z: 0 });
  const rad = (eyeRollDeg * Math.PI) / 180;
  const eyeDist = 0.1;

  face[33] = {
    x: 0.5 - (Math.cos(rad) * eyeDist) / 2,
    y: 0.35 - (Math.sin(rad) * eyeDist) / 2,
    z: 0,
  };
  face[263] = {
    x: 0.5 + (Math.cos(rad) * eyeDist) / 2,
    y: 0.35 + (Math.sin(rad) * eyeDist) / 2,
    z: 0,
  };

  const faceHeight = 0.15;
  face[1] = { x: 0.5, y: 0.35 + pitchRatio * faceHeight, z: 0 };
  face[13] = { x: 0.5, y: 0.35 + faceHeight, z: 0 };
  face[10] = { x: 0.5, y: 0.2, z: 0 };
  face[152] = { x: 0.5, y: 0.5, z: 0 };

  const pose: LandmarkPoint[] = Array(33).fill({ x: 0.5, y: 0.5, z: 0, visibility: 0 });
  if (shouldersVisible) {
    const sRad = (shoulderAngleDeg * Math.PI) / 180;
    const sDist = 0.3;
    pose[11] = {
      x: 0.5 - (Math.cos(sRad) * sDist) / 2,
      y: 0.7 - (Math.sin(sRad) * sDist) / 2,
      z: 0,
      visibility: 0.9,
    };
    pose[12] = {
      x: 0.5 + (Math.cos(sRad) * sDist) / 2,
      y: 0.7 + (Math.sin(sRad) * sDist) / 2,
      z: 0,
      visibility: 0.9,
    };
  }

  return { face, pose };
}

describe("computePostureFrame", () => {
  it("Scenario 1: upright posture scores >= 0.8 and is not reclined", () => {
    const { face, pose } = createLandmarks({});
    const res = computePostureFrame(face, pose);
    expect(res.posture_score).toBeGreaterThanOrEqual(0.8);
    expect(res.reclined).toBe(false);
  });

  it("Scenario 2: side-lying on bed scores <= 0.3 and reclined = true", () => {
    const { face, pose } = createLandmarks({ eyeRollDeg: 70, shoulderAngleDeg: 45 });
    const res = computePostureFrame(face, pose);
    expect(res.posture_score).toBeLessThanOrEqual(0.3);
    expect(res.reclined).toBe(true);
  });

  it("Scenario 3: lying on back with laptop on chest scores <= 0.35 and reclined = true", () => {
    const { face, pose } = createLandmarks({
      pitchRatio: 0.1,
      shouldersVisible: false,
    });
    const res = computePostureFrame(face, pose);
    expect(res.posture_score).toBeLessThanOrEqual(0.35);
    expect(res.reclined).toBe(true);
  });

  it("Scenario 4: shoulders not visible is capped at <= 0.45", () => {
    const { face, pose } = createLandmarks({ shouldersVisible: false });
    const res = computePostureFrame(face, pose);
    expect(res.posture_score).toBeLessThanOrEqual(0.45);
  });

  it("Scenario 5: slight natural tilt (5° roll, 2° shoulder) scores >= 0.85 and not reclined", () => {
    const { face, pose } = createLandmarks({ eyeRollDeg: 5, shoulderAngleDeg: 2 });
    const res = computePostureFrame(face, pose);
    expect(res.posture_score).toBeGreaterThanOrEqual(0.85);
    expect(res.reclined).toBe(false);
  });

  it("Scenario 6: side-leaning (15° roll, 14.5° shoulder tilt) scores <= 0.45 and reclined = true", () => {
    const { face, pose } = createLandmarks({ eyeRollDeg: 15, shoulderAngleDeg: 14.5 });
    const res = computePostureFrame(face, pose);
    expect(res.posture_score).toBeLessThanOrEqual(0.45);
    expect(res.reclined).toBe(true);
  });
});
