export interface LandmarkPoint {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

export interface PostureFrameResult {
  posture_score: number;       // 0 to 1, or -1 if no tracking at all
  shoulder_alignment: number;  // 0 to 1, or -1 if shoulders not visible
  head_roll: number;           // degrees (0 to 90 tilt from horizontal)
  reclined: boolean;           // true if user detected lying down, side-lying, or heavily reclined
  shoulders_visible: boolean;
  signals: {
    head_roll_deg: number;
    shoulder_angle_deg: number;
    neck_angle_deg: number;
    camera_below_face: boolean;
    framing_score: number;
  };
}

/**
 * Compute posture metrics for a single video frame based on face and pose landmarks.
 * 
 * Accurately detects side-lying, bed-lying, laptop-on-chest reclining, and slouching.
 */
export function computePostureFrame(
  faceLandmarks?: LandmarkPoint[] | null,
  poseLandmarks?: LandmarkPoint[] | null,
  _transformationMatrix?: any | null
): PostureFrameResult {
  const hasFace = !!(faceLandmarks && faceLandmarks.length > 0);
  const hasPose = !!(poseLandmarks && poseLandmarks.length > 0);

  if (!hasFace && !hasPose) {
    return {
      posture_score: -1,
      shoulder_alignment: -1,
      head_roll: 0,
      reclined: false,
      shoulders_visible: false,
      signals: {
        head_roll_deg: 0,
        shoulder_angle_deg: 0,
        neck_angle_deg: 0,
        camera_below_face: false,
        framing_score: 0,
      },
    };
  }

  let headRollDeg = 0;
  let headPitchDeg = 0;
  let cameraBelowFace = false;
  let nosePoint: LandmarkPoint | null = null;
  let headUprightScore = 1.0;

  if (hasFace && faceLandmarks) {
    nosePoint = faceLandmarks[1] || null;
    const leftEye = faceLandmarks[33];
    const rightEye = faceLandmarks[263];
    const forehead = faceLandmarks[10];
    const chin = faceLandmarks[152];

    if (leftEye && rightEye) {
      // Invariant acute angle of the eye-line relative to horizontal (0° is level, 90° is completely sideways)
      const eyeDy = Math.abs(rightEye.y - leftEye.y);
      const eyeDx = Math.abs(rightEye.x - leftEye.x);
      headRollDeg = (Math.atan2(eyeDy, Math.max(0.0001, eyeDx)) * 180) / Math.PI;

      // 0°-5° is level. Normal natural head movements up to 8° score high.
      // Above 8°, score declines. At 30°+ tilt (e.g. resting head sideways on pillow), drops to 0.
      headUprightScore = Math.max(0, Math.min(1.0, 1.0 - Math.max(0, headRollDeg - 5) / 22.0));
    }

    if (leftEye && rightEye && nosePoint) {
      const eyesCenterY = (leftEye.y + rightEye.y) / 2;
      const mouthY = faceLandmarks[13]?.y ?? (eyesCenterY + 0.1);
      const faceHeight = Math.max(0.01, Math.abs(mouthY - eyesCenterY));
      const pitchRatio = (nosePoint.y - eyesCenterY) / faceHeight;
      // Normal baseline is ~0.4.
      // Negative (< -14°) indicates camera pointing upward from chest/bed
      headPitchDeg = (pitchRatio - 0.4) * 100;
    }

    // Camera below face:
    // When laptop is resting on chest/bed, webcam points upward into the chin/nostrils.
    if (headPitchDeg < -14) {
      cameraBelowFace = true;
    } else if (chin && forehead && chin.z !== undefined && forehead.z !== undefined) {
      if (chin.z < forehead.z - 0.05) {
        cameraBelowFace = true;
      }
    }
  }

  // Check shoulders from pose
  let shouldersVisible = false;
  let shoulderAngleDeg = 0;
  let shoulderAlignmentScore = -1;
  let neckAngleDeg = 0;
  let neckScore = 1.0;

  if (hasPose && poseLandmarks) {
    const ls = poseLandmarks[11];
    const rs = poseLandmarks[12];
    const lsVis = ls?.visibility ?? 0;
    const rsVis = rs?.visibility ?? 0;

    if (ls && rs && lsVis > 0.5 && rsVis > 0.5) {
      shouldersVisible = true;

      // Acute angle of shoulders relative to horizontal
      const sDy = Math.abs(rs.y - ls.y);
      const sDx = Math.abs(rs.x - ls.x);
      shoulderAngleDeg = (Math.atan2(sDy, Math.max(0.0001, sDx)) * 180) / Math.PI;

      // 0°-3° is level (1.0). Normal minor breathing/shifting up to 5° scores ~0.88+.
      // An angle of 10° drops to ~0.59. At 14.5° (side-leaning), drops to ~0.32.
      // At 20°+, drops to 0.0.
      shoulderAlignmentScore = Math.max(0, Math.min(1.0, 1.0 - Math.max(0, shoulderAngleDeg - 3) / 17.0));

      // Neck vector: angle of shoulder-midpoint -> head relative to vertical
      const midShoulderX = (ls.x + rs.x) / 2;
      const midShoulderY = (ls.y + rs.y) / 2;
      const headRef = nosePoint || (poseLandmarks[0]?.visibility && poseLandmarks[0].visibility > 0.5 ? poseLandmarks[0] : null);

      if (headRef) {
        const neckDx = Math.abs(headRef.x - midShoulderX);
        const neckDy = midShoulderY - headRef.y;
        if (neckDy > 0.02) {
          neckAngleDeg = (Math.atan2(neckDx, neckDy) * 180) / Math.PI;
          neckScore = Math.max(0, Math.min(1.0, 1.0 - Math.max(0, neckAngleDeg - 5) / 20.0));
        } else {
          // Head is level with or below shoulders (collapsed or side-lying)
          neckAngleDeg = 60;
          neckScore = 0.1;
        }
      }
    }
  }

  // Framing score (optimal nose Y is ~0.35 - 0.45)
  let framingScore = 1.0;
  if (nosePoint) {
    const yDist = Math.abs(nosePoint.y - 0.4);
    framingScore = Math.max(0, 1.0 - yDist * 1.5);
  }

  // --- Compute Integrated Posture Score ---
  let score = 1.0;
  if (shouldersVisible) {
    // When shoulders are visible, posture directly combines shoulder alignment,
    // head uprightness, and neck alignment.
    score = (
      shoulderAlignmentScore * 0.50 +
      headUprightScore * 0.30 +
      neckScore * 0.20
    );

    // Apply framing factor
    score *= (0.75 + 0.25 * framingScore);

    // Camera pointing up from chest penalty
    if (cameraBelowFace) {
      score = Math.max(0, score - 0.30);
    }
  } else {
    // Shoulders NOT visible:
    // Lying in bed or bad framing hiding the body caps posture strictly at 0.35 max.
    score = Math.min(0.35, headUprightScore * 0.35);
    if (cameraBelowFace) {
      score = Math.max(0, score - 0.20);
    }
  }

  // --- Reclined / Lying Down Detection ---
  // Flagged when shoulders are tilted > 8°, head tilted > 12°, camera is below face,
  // shoulders hidden in bed, or posture score is low.
  const reclined = (
    shoulderAngleDeg > 8 ||
    headRollDeg > 12 ||
    cameraBelowFace ||
    (!shouldersVisible && headRollDeg > 6) ||
    score < 0.55
  );

  // If candidate is reclined or side-lying on bed, cap posture score at 0.38 max
  let finalPostureScore = Math.max(0, Math.min(1.0, score));
  if (reclined) {
    finalPostureScore = Math.min(finalPostureScore, 0.38);
  }

  return {
    posture_score: finalPostureScore,
    shoulder_alignment: shouldersVisible ? shoulderAlignmentScore : -1,
    head_roll: headRollDeg,
    reclined,
    shoulders_visible: shouldersVisible,
    signals: {
      head_roll_deg: headRollDeg,
      shoulder_angle_deg: shoulderAngleDeg,
      neck_angle_deg: neckAngleDeg,
      camera_below_face: cameraBelowFace,
      framing_score: framingScore,
    },
  };
}
