import { computePostureFrame, LandmarkPoint } from "./posture";

function createLandmarks(options: {
  eyeRollDeg?: number;
  pitchRatio?: number;
  shouldersVisible?: boolean;
  shoulderAngleDeg?: number;
  noseY?: number;
}): { face: LandmarkPoint[]; pose: LandmarkPoint[] } {
  const {
    eyeRollDeg = 0,
    pitchRatio = 0.4,
    shouldersVisible = true,
    shoulderAngleDeg = 0,
    noseY = 0.4,
  } = options;

  // Face landmarks
  const face: LandmarkPoint[] = Array(468).fill({ x: 0.5, y: 0.5, z: 0 });
  const rad = (eyeRollDeg * Math.PI) / 180;
  const eyeDist = 0.1;

  // Center between eyes is at (0.5, 0.35)
  face[33] = { x: 0.5 - (Math.cos(rad) * eyeDist) / 2, y: 0.35 - (Math.sin(rad) * eyeDist) / 2, z: 0 };
  face[263] = { x: 0.5 + (Math.cos(rad) * eyeDist) / 2, y: 0.35 + (Math.sin(rad) * eyeDist) / 2, z: 0 };

  const faceHeight = 0.15;
  face[1] = { x: 0.5, y: 0.35 + pitchRatio * faceHeight, z: 0 }; // Nose
  face[13] = { x: 0.5, y: 0.35 + faceHeight, z: 0 }; // Lips
  face[10] = { x: 0.5, y: 0.2, z: 0 }; // Forehead
  face[152] = { x: 0.5, y: 0.5, z: 0 }; // Chin

  // Pose landmarks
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

function runTests() {
  let passed = 0;
  let total = 0;

  function assert(condition: boolean, name: string, detail?: string) {
    total++;
    if (condition) {
      console.log(`✓ ${name}`);
      passed++;
    } else {
      console.error(`✗ FAIL: ${name} — ${detail}`);
    }
  }

  console.log("--- Running Posture Stability Unit Tests ---");

  // Test 1: Upright candidate
  {
    const { face, pose } = createLandmarks({});
    const res = computePostureFrame(face, pose);
    assert(
      res.posture_score >= 0.8 && !res.reclined,
      "Scenario 1: Upright posture scores >= 0.8 and not reclined",
      `Score: ${res.posture_score}, Reclined: ${res.reclined}`
    );
  }

  // Test 2: Side-lying in bed (70° head roll, tilted shoulders)
  {
    const { face, pose } = createLandmarks({ eyeRollDeg: 70, shoulderAngleDeg: 45 });
    const res = computePostureFrame(face, pose);
    assert(
      res.posture_score <= 0.3 && res.reclined,
      "Scenario 2: Side-lying on bed scores <= 0.3 and reclined = true",
      `Score: ${res.posture_score}, Reclined: ${res.reclined}`
    );
  }

  // Test 3: Lying on back with laptop on chest (camera pointing up, pitch < -15°, shoulders hidden)
  {
    const { face, pose } = createLandmarks({
      pitchRatio: 0.1, // nose close to eyes -> camera pointing up at face
      shouldersVisible: false,
    });
    const res = computePostureFrame(face, pose);
    assert(
      res.posture_score <= 0.35 && res.reclined,
      "Scenario 3: Lying on back with laptop on chest scores <= 0.35 and reclined = true",
      `Score: ${res.posture_score}, Reclined: ${res.reclined}`
    );
  }

  // Test 4: Shoulders hidden under blanket/out-of-frame but face upright
  {
    const { face, pose } = createLandmarks({ shouldersVisible: false });
    const res = computePostureFrame(face, pose);
    assert(
      res.posture_score <= 0.45,
      "Scenario 4: Shoulders not visible is capped at <= 0.45",
      `Score: ${res.posture_score}`
    );
  }

  // Test 5: Slight natural head tilt (5° roll)
  {
    const { face, pose } = createLandmarks({ eyeRollDeg: 5, shoulderAngleDeg: 2 });
    const res = computePostureFrame(face, pose);
    assert(
      res.posture_score >= 0.85 && !res.reclined,
      "Scenario 5: Slight natural tilt (5° roll, 2° shoulder) not penalized, scores >= 0.85",
      `Score: ${res.posture_score}, Reclined: ${res.reclined}`
    );
  }

  // Test 6: User's actual interview scenario (side-leaning on bed, shoulders slanted at 14.5°)
  {
    const { face, pose } = createLandmarks({ eyeRollDeg: 15, shoulderAngleDeg: 14.5 });
    const res = computePostureFrame(face, pose);
    assert(
      res.posture_score <= 0.45 && res.reclined,
      "Scenario 6: User interview scenario (side-leaning, 14.5° shoulder tilt) scores <= 0.45 and reclined = true",
      `Score: ${res.posture_score}, Reclined: ${res.reclined}`
    );
  }

  console.log(`\nTests Completed: ${passed}/${total} passed.`);
  if (passed !== total) process.exit(1);
}

runTests();
