"use client";

import { useEffect, useRef } from "react";
import { Message } from "../types";

interface TranscriptPanelProps {
  messages: Message[];
  input: string;
  transcript: string;
  streamingReply?: string;
  sending: boolean;
  isComplete: boolean;
  canRetry: boolean;
  onInputChange: (value: string) => void;
  onPasteText: (pasted: string) => void;
  onSend: () => void;
  onRetry: () => void;
  onViewEvaluation: () => void;
}

export default function TranscriptPanel({
  messages,
  input,
  transcript,
  streamingReply,
  sending,
  isComplete,
  canRetry,
  onInputChange,
  onPasteText,
  onSend,
  onRetry,
  onViewEvaluation,
}: TranscriptPanelProps) {
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      onSend();
    }
  };

  return (
    <div className="transcript-col">
      <h2 className="transcript-title">Live Session</h2>
      <div className="transcript-scroll" id="transcript-container">
        {messages.map((msg, i) =>
          msg.role === "interviewer" ? (
            <div key={i} className="ai-msg">
              <div className="msg-header">
                <div className="msg-avatar msg-avatar-ai">
                  <span
                    className="material-symbols-outlined"
                    style={{ fontSize: 16, fontVariationSettings: "'wght' 400" }}
                  >
                    smart_toy
                  </span>
                </div>
                <span className="msg-name">Mentor</span>
                <span className="msg-time">{msg.timestamp}</span>
              </div>
              <p className="ai-msg-text">{msg.content}</p>
            </div>
          ) : (
            <div key={i} className="user-msg">
              <div className="msg-header msg-header-right">
                <span className="msg-time" style={{ marginRight: "auto" }}>
                  {msg.timestamp}
                </span>
                <span className="msg-name">You</span>
                <div className="msg-avatar msg-avatar-user">
                  <span
                    className="material-symbols-outlined"
                    style={{ fontSize: 16, fontVariationSettings: "'wght' 400" }}
                  >
                    person
                  </span>
                </div>
              </div>
              <div className="user-bubble layer-shadow">
                <p className="user-msg-text">{msg.content}</p>
              </div>
            </div>
          )
        )}

        {(transcript || input) && (
          <div className="user-msg" style={{ opacity: 0.7 }}>
            <div className="msg-header msg-header-right">
              <span className="msg-name">You</span>
              <div className="msg-avatar msg-avatar-user">
                <span
                  className="material-symbols-outlined"
                  style={{ fontSize: 16, fontVariationSettings: "'wght' 400" }}
                >
                  person
                </span>
              </div>
            </div>
            <div className="user-bubble layer-shadow">
              <p className="user-msg-text">
                {input}
                {transcript && (
                  <span style={{ fontStyle: "italic" }}> {transcript}</span>
                )}
                <span className="typing-cursor" />
              </p>
            </div>
          </div>
        )}

        {sending && (
          <div className="ai-msg">
            <div className="msg-header">
              <div className="msg-avatar msg-avatar-ai">
                <span
                  className="material-symbols-outlined"
                  style={{ fontSize: 16, fontVariationSettings: "'wght' 400" }}
                >
                  smart_toy
                </span>
              </div>
              <span className="msg-name">Mentor</span>
            </div>
            {streamingReply ? (
              <p className="ai-msg-text">
                {streamingReply}
                <span className="typing-cursor" />
              </p>
            ) : (
              <p
                className="ai-msg-text"
                style={{ display: "flex", alignItems: "center", gap: 4 }}
              >
                <span className="bounce-dot" />
                <span className="bounce-dot" style={{ animationDelay: "0.2s" }} />
                <span className="bounce-dot" style={{ animationDelay: "0.4s" }} />
              </p>
            )}
          </div>
        )}

        <div ref={chatEndRef} />
      </div>

      {!isComplete && (
        <div className="input-row">
          {canRetry ? (
            <button className="retry-btn" onClick={onRetry}>
              🔄 Retry Last Answer
            </button>
          ) : (
            <>
              <textarea
                className="chat-textarea"
                style={{
                  background: "var(--surface-container)",
                  color: "var(--on-surface)",
                  border: "1px solid var(--outline-variant)",
                }}
                placeholder="Type or use mic..."
                value={input}
                onChange={(e) => onInputChange(e.target.value)}
                onPaste={(e) => {
                  const pasted = e.clipboardData?.getData("text") || "";
                  onPasteText(pasted);
                }}
                onKeyDown={handleKeyDown}
                disabled={sending}
                rows={2}
              />
              <button
                className="send-btn"
                style={{ color: "var(--on-primary)" }}
                onClick={onSend}
                disabled={!input.trim() || sending}
              >
                {sending ? (
                  "..."
                ) : (
                  <span className="material-symbols-outlined">send</span>
                )}
              </button>
            </>
          )}
        </div>
      )}

      {isComplete && (
        <div className="complete-box">
          <p className="complete-text">✅ Interview Complete</p>
          <button
            className="complete-btn"
            style={{ color: "var(--on-primary)" }}
            onClick={onViewEvaluation}
          >
            View Evaluation →
          </button>
        </div>
      )}

      <div className="transcript-fade" />
    </div>
  );
}
