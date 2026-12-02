"use client";

import { INTERVIEW_STAGES, STAGE_LABELS } from "@/lib/constants";

interface LiveHeaderProps {
  visionActive: boolean;
  currentStage: string;
  tierLabel?: string;
  isComplete: boolean;
}

const ALL_STAGES = [...INTERVIEW_STAGES, "completed"] as const;

export default function LiveHeader({
  visionActive,
  currentStage,
  tierLabel,
  isComplete,
}: LiveHeaderProps) {
  const currentIndex = ALL_STAGES.indexOf(
    currentStage as (typeof ALL_STAGES)[number]
  );

  return (
    <header className="live-header">
      <div className="status-pill glass-panel layer-shadow">
        <div className="ping-dot-wrapper">
          {visionActive && <span className="ping-ring" />}
          <span
            className="ping-dot"
            style={{ background: visionActive ? "var(--primary)" : "var(--outline)" }}
          />
        </div>
        <span className="label-caps">
          {visionActive ? "Vision Active" : "Vision Inactive"}
        </span>
      </div>

      <div className="milestones glass-panel layer-shadow">
        {INTERVIEW_STAGES.map((stage, idx) => {
          const myIndex = ALL_STAGES.indexOf(stage);
          const isPast = myIndex < currentIndex || isComplete;
          const isCurrent = myIndex === currentIndex && !isComplete;
          const isFuture = myIndex > currentIndex && !isComplete;

          return (
            <div key={stage} className="milestone-item">
              {isPast && (
                <span className="milestone-label milestone-past">
                  <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                    check_circle
                  </span>
                  {STAGE_LABELS[stage]}
                </span>
              )}
              {isCurrent && (
                <span className="milestone-label milestone-current">
                  <span className="current-dot-ring">
                    <span className="current-dot-inner" />
                  </span>
                  {STAGE_LABELS[stage]}
                </span>
              )}
              {isFuture && (
                <span className="milestone-label milestone-future">
                  <span className="future-dot" />
                  {STAGE_LABELS[stage]}
                </span>
              )}
              {idx < INTERVIEW_STAGES.length - 1 && (
                <span className="material-symbols-outlined milestone-chevron">
                  chevron_right
                </span>
              )}
            </div>
          );
        })}
      </div>

      <div
        className="status-pill glass-panel layer-shadow"
        title="Earned Cross-Session Difficulty Tier"
      >
        <span
          className="material-symbols-outlined"
          style={{ fontSize: 16, color: "var(--primary)" }}
        >
          military_tech
        </span>
        <span className="label-caps">{tierLabel || "Tier 1 · Baseline"}</span>
      </div>
    </header>
  );
}
