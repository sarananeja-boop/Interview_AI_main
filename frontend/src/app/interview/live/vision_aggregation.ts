export interface VisionMetricsSnapshot {
  eye_contact_score: number;
  head_yaw: number;
  head_pitch: number;
  posture_score: number;
  face_visible: boolean;
  movement_stability: number;
  looking_down: boolean;
  shoulder_alignment: number;
  inappropriate_gesture: boolean;
  multiple_people_detected: boolean;
  head_roll: number;
  reclined: boolean;
  shoulders_visible: boolean;
}

export interface IntegritySignals {
  phoneViolation: boolean;
  tabSwitchDelta: number;
  pasteDetected: boolean;
  strictMonitoring: boolean;
}

export interface AggregatedVisionPayload {
  eye_contact_score: number;
  head_yaw: number;
  head_pitch: number;
  head_roll: number;
  posture_score: number;
  face_visible: boolean;
  movement_stability: number;
  looking_down_while_speaking: boolean;
  face_in_frame_pct: number;
  shoulder_alignment: number;
  shoulders_visible_pct: number;
  reclined_pct: number;
  phone_violation: boolean;
  inappropriate_gesture: boolean;
  multiple_people_detected: boolean;
  tab_switch_count: number;
  paste_detected: boolean;
}

/**
 * Pure aggregator for buffered vision snapshots + browser integrity events.
 * Uses -1 sentinels whenever face/posture tracking is unavailable so backend
 * scoring never mistakes missing webcam frames for a fake 0.5/neutral score.
 */
export function aggregateVisionSnapshots(
  snapshots: VisionMetricsSnapshot[],
  integrity: IntegritySignals
): AggregatedVisionPayload | undefined {
  const { phoneViolation, tabSwitchDelta, pasteDetected, strictMonitoring } = integrity;

  if (snapshots.length > 0) {
    const len = snapshots.length;
    const faceVisibleBuf = snapshots.filter((b) => b.face_visible);
    const hasFaceData = faceVisibleBuf.length > 0;
    const faceLen = hasFaceData ? faceVisibleBuf.length : 1;

    const validPostureBuf = snapshots.filter((b) => b.posture_score >= 0);
    const validShoulderBuf = snapshots.filter((b) => b.shoulder_alignment >= 0);

    return {
      eye_contact_score: hasFaceData
        ? faceVisibleBuf.reduce((a, b) => a + b.eye_contact_score, 0) / faceLen
        : -1,
      head_yaw: hasFaceData
        ? faceVisibleBuf.reduce((a, b) => a + b.head_yaw, 0) / faceLen
        : 0,
      head_pitch: hasFaceData
        ? faceVisibleBuf.reduce((a, b) => a + b.head_pitch, 0) / faceLen
        : 0,
      head_roll: hasFaceData
        ? faceVisibleBuf.reduce((a, b) => a + (b.head_roll || 0), 0) / faceLen
        : 0,
      posture_score:
        validPostureBuf.length > 0
          ? validPostureBuf.reduce((a, b) => a + b.posture_score, 0) / validPostureBuf.length
          : -1,
      face_visible: hasFaceData && faceVisibleBuf.length > len / 2,
      movement_stability: hasFaceData
        ? faceVisibleBuf.reduce((a, b) => a + b.movement_stability, 0) / faceLen
        : -1,
      looking_down_while_speaking: snapshots.some((v) => v.looking_down),
      face_in_frame_pct: faceVisibleBuf.length / len,
      shoulder_alignment:
        validShoulderBuf.length > 0
          ? validShoulderBuf.reduce((sum, v) => sum + v.shoulder_alignment, 0) /
            validShoulderBuf.length
          : -1,
      shoulders_visible_pct: snapshots.filter((b) => b.shoulders_visible).length / len,
      reclined_pct: snapshots.filter((b) => b.reclined).length / len,
      phone_violation: phoneViolation,
      inappropriate_gesture: snapshots.some((v) => v.inappropriate_gesture),
      multiple_people_detected:
        strictMonitoring && snapshots.some((v) => v.multiple_people_detected),
      tab_switch_count: tabSwitchDelta,
      paste_detected: pasteDetected,
    };
  }

  if (phoneViolation || tabSwitchDelta > 0 || pasteDetected) {
    return {
      eye_contact_score: -1,
      head_yaw: 0,
      head_pitch: 0,
      head_roll: 0,
      posture_score: -1,
      face_visible: false,
      movement_stability: -1,
      looking_down_while_speaking: false,
      face_in_frame_pct: 0,
      shoulder_alignment: -1,
      shoulders_visible_pct: 0,
      reclined_pct: 0,
      phone_violation: phoneViolation,
      inappropriate_gesture: false,
      multiple_people_detected: false,
      tab_switch_count: tabSwitchDelta,
      paste_detected: pasteDetected,
    };
  }

  return undefined;
}
