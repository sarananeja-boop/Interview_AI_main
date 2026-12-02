# Task: Fix News Staleness & Add Manual Refresh

## Root Cause Analysis
- On server startup, `current_affairs_engine.py` loaded `data/.tmp/current_affairs_cache.json` which contained old data from Sept 28.
- `start_news_refresh_loop()` had a hardcoded `await asyncio.sleep(120)` delay on startup.
- During those 120 seconds, the frontend received the stale Sept 28 cache.
- The background task finished at 02:01:30 and successfully updated the cache with fresh Oct 10 headlines.
- However, if the cache is stale (>6 hours old), waiting 120s leads to stale data being served. Also, there was no manual refresh endpoint or UI button.

## Todo List
- [x] 1. Check cache freshness on startup in `backend/core/current_affairs_engine.py` (if stale >6h, refresh promptly after 5s; if fresh, wait remaining interval).
- [x] 2. Add `POST /api/news/refresh` endpoint in `backend/api/news.py` and expose `fetched_at` in `GET /api/news`.
- [x] 3. Update frontend `api.ts` with `refreshDailyNews()`.
- [x] 4. Add "Refresh" button and "Last updated" indicator in `frontend/src/app/dashboard/news/page.tsx`.
- [x] 5. Test backend endpoint and verify frontend UI compiles and runs cleanly.

## Review & Findings
- **Why it was stuck at Sept 28**: On server boot, `backend/core/current_affairs_engine.py` loaded `data/.tmp/current_affairs_cache.json`, which had last been saved on Sept 28. It also had a hardcoded `await asyncio.sleep(120)` delay on startup before running its live RSS fetch and LLM Big Picture synthesis.
- Navigating to the page within the first 2 minutes served that cached Sept 28 file.
- The background task successfully triggered at 02:01:30 and retrieved 669 live headlines from RSS feeds for Oct 10/11.
- We modified `is_cache_stale()` so stale caches (>6h) trigger immediate updates within 5s of startup instead of waiting 2 minutes.
- Added a `POST /api/news/refresh` endpoint, exposed `fetched_at`, and added a live "Refresh" button with a spinning animation and last-updated badge in the News UI.



---

# Task: Fix Posture Stability (lying down scored 82%) — PLANNED, awaiting approval
Full plan: brain artifact `posture_plan.md`

- [x] 1. New pure `frontend/src/app/interview/live/posture.ts` (head roll, shoulder angle, neck vector, camera-below pitch, shoulder visibility cap)
- [x] 2. `vision.ts`: enable facial transformation matrix, use `computePostureFrame`, no default 1.0 shoulder_alignment, add reclined/head_roll fields
- [x] 3. `live/page.tsx`: aggregate posture over all frames with posture data; add reclined_pct, shoulders_visible_pct (no live popups per user request)
- [x] 4. Backend: models, memory_engine aggregation + reclined cap (>30% reclined caps posture at 0.35), scoring_engine context/rules (soft-penalise professionalism)
- [x] 5. `review/page.tsx`: N/A handling + reclined chip
- [x] 6. Unit tests (5/5 passed in `posture.test.ts`), backend aggregation test passed, `npm run build` passed.


## Profile-Aware Interviewing (2026-10-11)
- [x] Fix #1: stop persona tag leakage (personas.py rule + `_strip_speaker_tags` in interview_engine.py) — tested
- [x] Step 1: `build_candidate_status()` in profile_engine.py (student / fresh_graduate / fresher_with_gap / experienced / unknown + gaps) — tested
- [x] Step 2: interview_prompts.py — education years, split internships vs full-time, stage-aware CANDIDATE STATUS block — tested
- [x] Step 3: question_engine.classify_profile — use status instead of `len(work_experience)` — tested
- [x] Step 4: parse_profile hint & analyze_profile alignment — tested
- [x] Verify: 100% passed on DB profile (Sarandeep), edge-case fixtures (gaps, experienced, drop year), tag stripper, and live server logs.
