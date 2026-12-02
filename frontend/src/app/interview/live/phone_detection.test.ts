import {
  evaluatePhoneDetections,
  PhoneViolationTracker,
  BoundingBox,
} from "./phone_detection";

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

  console.log("--- Running Phone Detection Unit Tests ---");

  const faceBox: BoundingBox = { xMin: 280.4, yMin: 121.6, xMax: 383.2, yMax: 242.6 };

  // 1. Handheld chest-level smartphone (live benchmark score 0.7308)
  {
    const res = evaluatePhoneDetections(
      [
        { label: "person", score: 0.9471 },
        { label: "cell phone", score: 0.7308, bbox: { xMin: 262, yMin: 347, xMax: 372, yMax: 428 } },
      ],
      { xMin: 259.2, yMin: 109.2, xMax: 377.0, yMax: 244.8 }
    );
    assert(res.detected && res.reason === "handheld", "Handheld chest-level phone (0.73) detected", JSON.stringify(res));
  }

  // 2. Handheld face-level smartphone (live benchmark score 0.6914)
  {
    const res = evaluatePhoneDetections(
      [
        { label: "person", score: 0.9666 },
        { label: "cell phone", score: 0.6914, bbox: { xMin: 416, yMin: 185, xMax: 527, yMax: 373 } },
      ],
      { xMin: 205.0, yMin: 107.2, xMax: 331.5, yMax: 260.4 }
    );
    assert(res.detected && res.reason === "handheld", "Handheld face-level phone (0.69) detected", JSON.stringify(res));
  }

  // 3. Ear-held occluded smartphone adjacent to face (live benchmark score 0.2379)
  {
    const res = evaluatePhoneDetections(
      [
        { label: "person", score: 0.9582 },
        { label: "potted plant", score: 0.4364, bbox: { xMin: 395, yMin: 211, xMax: 472, yMax: 267 } },
        { label: "cell phone", score: 0.2379, bbox: { xMin: 250, yMin: 160, xMax: 282, yMax: 239 } },
      ],
      faceBox
    );
    assert(res.detected && res.reason === "ear_held", "Ear-held occluded phone (0.24) near face detected", JSON.stringify(res));
  }

  // 4. Distant low-confidence false alarm far from face rejected
  {
    const res = evaluatePhoneDetections(
      [{ label: "cell phone", score: 0.25, bbox: { xMin: 10, yMin: 380, xMax: 45, yMax: 440 } }],
      faceBox
    );
    assert(!res.detected, "Distant low-confidence detection (0.25) far from face rejected", JSON.stringify(res));
  }

  // 5. Non-phone objects ignored
  {
    const res = evaluatePhoneDetections(
      [
        { label: "person", score: 0.9239 },
        { label: "book", score: 0.2861 },
        { label: "potted plant", score: 0.4364 },
      ],
      faceBox
    );
    assert(!res.detected, "Non-phone objects (person, book, potted plant) ignored", JSON.stringify(res));
  }

  // 6. Temporal debouncer: single-frame spike does not trigger
  {
    const tracker = new PhoneViolationTracker(5, 3);
    assert(!tracker.recordCheck(true), "Single-frame spike (1/5) does not trigger");
    assert(!tracker.recordCheck(false), "1/2 does not trigger");
    assert(!tracker.recordCheck(true), "2/3 does not trigger");
    assert(!tracker.recordCheck(false), "2/4 does not trigger");
    assert(!tracker.recordCheck(false), "2/5 does not trigger");
    assert(tracker.consumeViolation() === false, "No violation latched on 2/5");
  }

  // 7. Temporal debouncer: sustained 3-of-5 triggers and consumes cleanly
  {
    const tracker = new PhoneViolationTracker(5, 3);
    tracker.recordCheck(true);
    tracker.recordCheck(false);
    tracker.recordCheck(true);
    assert(tracker.recordCheck(true), "3/4 sustained hits latches violation");
    assert(tracker.consumeViolation() === true, "consumeViolation returns true once");
    assert(tracker.consumeViolation() === false, "consumeViolation clears latch");
  }

  console.log(`\nPhone Detection Tests Completed: ${passed}/${total} passed.`);
  if (passed !== total) process.exit(1);
}

runTests();
