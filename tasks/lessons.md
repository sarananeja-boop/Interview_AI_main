# Lessons Learned

## Cache Invalidation and Background Warmup
- **Symptom**: Cold-booting services that persist local JSON/SQLite caches can serve severely outdated data if background refresh jobs rely on fixed sleep delays without inspecting cache age.
- **Rule**: Always check cache timestamps (`fetched_at` / TTL) on application startup. If the cache is stale (>TTL) or missing, initiate a fast refresh immediately rather than sleeping a default calibration window.
## Vision Metric Calibration & Composite Metric Coupling
- **Symptom**: When decomposing a metric like "Posture Stability" into sub-signals (shoulder tilt, roll, neck angle), starting at 1.0 and applying small isolated penalties allowed a candidate with 42% shoulder alignment to still receive an 80% posture score. Furthermore, over-stringent multi-signal thresholds (`shoulder > 18°`, `roll > 25°`, `signals >= 2`) caused obvious real-world side-lying (at 14.5° tilt) to escape recline classification.
- **Rule**:
  1. Primary physical metrics (like shoulder alignment) must directly weight the composite score rather than functioning as tiny penalty deductions.
  2. Sub-signal thresholds must match real anatomy: in professional interviews, normal upright sitting shoulder tilt is 0°–3°; anything >8° is already a pronounced lean and must immediately trigger recline penalties.
  3. Recline states must strictly cap the overall score (e.g. `<= 0.38`) so a reclined or side-lying frame can never mathematically score in the 70%–80% range.

## LLM Temporal Grounding & Voice-First Drill UX
- **Symptom**:
  1. LLM calls (`analyze_profile`, `drills.py`, etc.) lacked today's calendar date, causing models anchored to a 2024/2025 training cutoff to accuse completed March 2026 internships of being "future-dated / scheduled" — and stale hallucinated `pressure_points` persisted in SQLite.
  2. Profile-Defense Drill shipped with a text-only textarea (no microphone input), and other drills relied solely on browser `SpeechRecognition` instead of the platform's Deepgram Nova-2 proxy.
- **Rule**:
  1. Inject live `CURRENT DATE` centrally inside `LLMProvider` (`_with_temporal_context`) so **every** LLM call across the platform is temporally grounded, and sanitize persisted `pressure_points`/`weaknesses` against false-future hallucinations.
  2. Every spoken interview or drill surface on Articuly MUST ship with microphone voice input backed by `/api/stt/stream` (Deepgram Nova-2 with filler words + automatic browser SpeechRecognition fallback) alongside typing.

## Never Unmount Child Result State on Parent Refresh & Rotate Resume Focus Angles
- **Symptom**:
  1. Calling `onCompleted={() => loadOverview(pid)}` in `practice/page.tsx` set `loading = true`, which conditionally unmounted `<ProfileDefenseDrill />` / `<RedemptionDrill />` / `<ExtemporeDrill />` right after completion, wiping out the user's answers and scorecard immediately.
  2. Dumping full resume JSON without topic rotation (and omitting `achievements`, `extracurriculars`, `certifications`, `projects` from `_build_profile_section`) caused LLM primacy bias to obsess over `internships[0]` / `pressure_points[0]` on every single interview and drill.
- **Rule**:
  1. Background parent refreshes triggered by child completion callbacks must run silently (`silent: true`) without toggling a loading gate that unmounts the active child workspace, and completed attempts must also be reviewable from a persistent history list.
  2. Expose the full resume (education, all roles/internships, certifications, leadership/extracurriculars, achievements, projects) in prompts and deterministically rotate drill focus angles against recent `DrillAttempt` + `AskedQuestionHistory` prompts so no single company/internship can dominate repeated runs.

## Token Pairing Discipline & Respecting Incumbent Brand Typography
- **Symptom**:
  1. Switching Articuly's clean sans-serif to Fraunces serif clashed with the user's preferred modern aesthetic; adding `radial-gradient` card glows felt like cliché AI templates.
  2. Hardcoding `color: white` on `background: var(--primary)` or `color: var(--primary)` on `background: var(--primary-fixed)` caused invisible mint-on-mint / white-on-mint buttons and badges in Dark Mode (`--primary` flips to light mint `#a8d9c8`).
- **Rule**:
  1. Keep Articuly's clean sans-serif typography (`Helvetica Neue` / system sans + `JetBrains Mono`) unless the user explicitly asks for a serif; avoid decorative `radial-gradient` card glows.
  2. ALWAYS pair semantic foreground tokens with their matching background token (`var(--primary)` → `var(--on-primary)`, `var(--primary-fixed)` → `var(--on-primary-fixed)`, `var(--primary-container)` → `var(--on-primary-container)`, `var(--error)` → `var(--on-error)`). Never hardcode `color: white` on theme-adaptive backgrounds.
