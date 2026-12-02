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
