"use client";

import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import "./live-interview.css";
import { useInterviewSession } from "./hooks/useInterviewSession";
import LiveHeader from "./components/LiveHeader";
import TelemetrySidebar from "./components/TelemetrySidebar";
import CenterStageOrb from "./components/CenterStageOrb";
import TranscriptPanel from "./components/TranscriptPanel";

function LiveContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const interviewId = searchParams.get("id");

  const session = useInterviewSession(interviewId);
  const { voice, vision } = session;

  return (
    <div className="live-page">
      <div className="bg-shader" />
      <div className="texture-overlay" />

      {voice.sttError && (
        <div className="stt-error-banner">
          <span className="material-symbols-outlined">error</span>
          <span>{voice.sttError}</span>
          <button
            className="error-close-btn"
            onClick={() => voice.setSttError(null)}
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>
      )}

      <LiveHeader
        visionActive={vision.visionActive}
        currentStage={session.currentStage}
        tierLabel={session.tierLabel}
        isComplete={session.isComplete}
      />

      <main className="main-workspace">
        <TelemetrySidebar
          videoRef={vision.videoRef}
          faceIndicatorRef={vision.faceIndicatorRef}
          webcamActive={vision.webcamActive}
          pressureLevel={session.pressureLevel}
          turnCount={session.turnCount}
          contradictions={session.contradictions}
          weakAnswers={session.weakAnswers}
          currentStage={session.currentStage}
          sttConnected={voice.sttConnected}
          voiceEnabled={voice.voiceEnabled}
          phoneAlerted={vision.phoneAlerted}
          tabSwitchTotal={vision.tabSwitchTotal}
          pasteFlagged={vision.pasteFlagged}
          sending={session.sending}
          loadingText={session.loadingText}
        />

        <CenterStageOrb
          isSpeaking={voice.isSpeaking}
          isListening={voice.isListening}
          sending={session.sending}
          isComplete={session.isComplete}
          voiceEnabled={voice.voiceEnabled}
          selectedVoice={voice.selectedVoice}
          countdown={session.countdown}
          onToggleMic={voice.toggleMic}
          onEnd={session.handleEnd}
          onToggleVoice={voice.toggleVoiceEnabled}
          onVoiceChange={voice.setSelectedVoice}
        />

        <TranscriptPanel
          messages={session.messages}
          input={session.input}
          transcript={voice.transcript}
          streamingReply={session.streamingReply}
          sending={session.sending}
          isComplete={session.isComplete}
          canRetry={session.canRetry}
          onInputChange={session.handleInputChange}
          onPasteText={vision.markPasteFromClipboard}
          onSend={session.handleSend}
          onRetry={session.handleRetry}
          onViewEvaluation={() =>
            router.push(`/interview/review?id=${interviewId}`)
          }
        />
      </main>
    </div>
  );
}

export default function LivePage() {
  return (
    <Suspense
      fallback={
        <div style={{ minHeight: "100vh", background: "var(--background)" }} />
      }
    >
      <LiveContent />
    </Suspense>
  );
}
