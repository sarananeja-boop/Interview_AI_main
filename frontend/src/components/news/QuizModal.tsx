"use client";

import React, { useState, useEffect, useRef } from "react";
import { analyzeStory } from "@/lib/api";
import "./news-modals.css";

interface PracticeQuestion {
  type: string;
  question: string;
  modelAnswer?: string;
  keyPoints?: string[];
}

interface QuizModalProps {
  story: any; // The full headline object
  onClose: () => void;
}

interface AnswerRecord {
  question: string;
  answer: string;
  matchedPoints: string[];
  missedPoints: string[];
}

function evaluateKeyPoints(answer: string, points: string[]): { matched: string[]; missed: string[] } {
  const lowerAns = answer.toLowerCase();
  const matched: string[] = [];
  const missed: string[] = [];

  for (const pt of points) {
    const tokens = pt
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 4);
    const isHit =
      tokens.length > 0
        ? tokens.some((tok) => lowerAns.includes(tok))
        : lowerAns.includes(pt.toLowerCase().trim());
    if (isHit) {
      matched.push(pt);
    } else {
      missed.push(pt);
    }
  }
  return { matched, missed };
}

export default function QuizModal({ story, onClose }: QuizModalProps) {
  const [analysis, setAnalysis] = useState<any>(story?.ai_analysis || null);
  const [loading, setLoading] = useState<boolean>(!story?.ai_analysis);
  const [error, setError] = useState<string | null>(null);

  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [showAnswer, setShowAnswer] = useState(false);
  const [quizCompleted, setQuizCompleted] = useState(false);
  const [records, setRecords] = useState<AnswerRecord[]>([]);
  const [currentAnswer, setCurrentAnswer] = useState("");
  const [interimAnswer, setInterimAnswer] = useState("");

  const recognitionRef = useRef<any>(null);
  const [isRecording, setIsRecording] = useState(false);

  useEffect(() => {
    if (story && !story.ai_analysis) {
      setLoading(true);
      analyzeStory(story.title, story.summary, story.category)
        .then((res) => {
          setAnalysis(res.ai_analysis);
          story.ai_analysis = res.ai_analysis; // Cache for this session
        })
        .catch(() => setError("Failed to generate quiz questions. Please try again."))
        .finally(() => setLoading(false));
    }
    return () => {
      if (recognitionRef.current) {
        try { recognitionRef.current.stop(); } catch {}
      }
    };
  }, [story]);

  if (!story) return null;

  if (loading) {
    return (
      <div className="modal-overlay" onClick={onClose}>
        <div className="modal-content quiz-modal" onClick={(e) => e.stopPropagation()}>
          <button className="close-btn" onClick={onClose}>
            <span className="material-symbols-outlined">close</span>
          </button>
          <div className="loading-state">
            <div className="spinner" />
            <p className="loading-text">Generating customized quiz questions...</p>
          </div>
        </div>
      </div>
    );
  }

  if (error || !analysis || !analysis.practiceQuestions || analysis.practiceQuestions.length === 0) {
    return (
      <div className="modal-overlay" onClick={onClose}>
        <div className="modal-content quiz-modal" onClick={(e) => e.stopPropagation()}>
          <button className="close-btn" onClick={onClose}>
            <span className="material-symbols-outlined">close</span>
          </button>
          <div className="no-analysis">
            <p>{error || "Quiz is not available for this story."}</p>
          </div>
        </div>
      </div>
    );
  }

  const questions: PracticeQuestion[] = analysis.practiceQuestions;
  const question = questions[currentQuestionIndex];
  const fallbackPoints: string[] = Array.isArray(analysis.themeTags) ? analysis.themeTags : [];
  const activeKeyPoints =
    Array.isArray(question?.keyPoints) && question.keyPoints.length > 0
      ? question.keyPoints
      : fallbackPoints;

  const displayAnswer = currentAnswer + (interimAnswer ? (currentAnswer ? " " : "") + interimAnswer : "");
  const currentCheck = evaluateKeyPoints(displayAnswer, activeKeyPoints);
  const questionModelAnswer =
    (question?.modelAnswer && question.modelAnswer.trim()) ||
    analysis.modelAnswer30Sec ||
    "Focus on stating a clear thesis, citing 1-2 concrete facts from the story, and connecting to business or policy impact.";

  const handleReveal = () => {
    if (isRecording && recognitionRef.current) {
      try { recognitionRef.current.stop(); } catch {}
      setIsRecording(false);
    }
    const finalAns = displayAnswer.trim();
    setCurrentAnswer(finalAns);
    setInterimAnswer("");
    setShowAnswer(true);
  };

  const handleNext = () => {
    const finalAns = displayAnswer.trim();
    const check = evaluateKeyPoints(finalAns, activeKeyPoints);
    const nextRecords: AnswerRecord[] = [
      ...records,
      {
        question: question.question,
        answer: finalAns,
        matchedPoints: check.matched,
        missedPoints: check.missed,
      },
    ];
    setRecords(nextRecords);

    if (currentQuestionIndex < questions.length - 1) {
      setCurrentAnswer("");
      setInterimAnswer("");
      setShowAnswer(false);
      setCurrentQuestionIndex(currentQuestionIndex + 1);
    } else {
      setQuizCompleted(true);
    }
  };

  const toggleRecording = () => {
    if (isRecording) {
      if (recognitionRef.current) {
        recognitionRef.current.stop();
      }
      setIsRecording(false);
      setInterimAnswer("");
      return;
    }

    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      alert("Speech recognition is not supported in this browser.");
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-IN";

    recognition.onstart = () => {
      setIsRecording(true);
      setInterimAnswer("");
    };

    recognition.onresult = (event: any) => {
      let finalTranscript = "";
      let currentInterim = "";

      for (let i = event.resultIndex; i < event.results.length; ++i) {
        if (event.results[i].isFinal) {
          finalTranscript += event.results[i][0].transcript;
        } else {
          currentInterim += event.results[i][0].transcript;
        }
      }

      if (finalTranscript) {
        setCurrentAnswer((prev) => (prev ? prev + " " : "") + finalTranscript.trim());
      }
      setInterimAnswer(currentInterim);
    };

    recognition.onerror = (event: any) => {
      if (event.error !== "aborted") {
        console.warn("Speech recognition error", event.error);
      }
      setIsRecording(false);
      setInterimAnswer("");
    };

    recognition.onend = () => {
      setIsRecording(false);
      setInterimAnswer("");
    };

    recognitionRef.current = recognition;
    recognition.start();
  };

  if (quizCompleted) {
    const totalPoints = records.reduce((s, r) => s + r.matchedPoints.length + r.missedPoints.length, 0);
    const totalMatched = records.reduce((s, r) => s + r.matchedPoints.length, 0);
    const pct = totalPoints > 0 ? Math.round((totalMatched / totalPoints) * 100) : 100;

    return (
      <div className="modal-overlay" onClick={onClose}>
        <div className="modal-content quiz-modal" onClick={(e) => e.stopPropagation()}>
          <button className="close-btn" onClick={onClose}>
            <span className="material-symbols-outlined">close</span>
          </button>

          <div className="modal-header">
            <div className="quiz-progress">Practice Complete</div>
            <h2>Self-Check Summary</h2>
            <p className="quiz-story-title">{story.title}</p>
          </div>

          <div className="modal-body">
            <div style={{ padding: "16px", borderRadius: "12px", background: "var(--surface-container-low, #f3f4f1)", marginBottom: "16px" }}>
              <div style={{ fontSize: "1.4rem", fontWeight: 700, color: "var(--primary, #154539)" }}>
                {totalMatched}/{totalPoints} Key Talking Points Covered ({pct}%)
              </div>
              <p style={{ fontSize: "0.9rem", color: "var(--on-surface-variant, #404945)", marginTop: "6px" }}>
                Completed {records.length} of {questions.length} interview drill questions.
              </p>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "12px", maxHeight: "280px", overflowY: "auto", marginBottom: "16px" }}>
              {records.map((rec, idx) => (
                <div key={idx} style={{ padding: "12px", borderRadius: "10px", border: "1px solid var(--outline-variant, #c0c8c4)" }}>
                  <div style={{ fontWeight: 600, fontSize: "0.92rem", marginBottom: "6px" }}>
                    Q{idx + 1}: {rec.question}
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                    {rec.matchedPoints.map((pt, j) => (
                      <span key={`m-${j}`} style={{ fontSize: "0.75rem", padding: "2px 8px", borderRadius: "12px", background: "rgba(22, 163, 74, 0.14)", color: "#15803d", fontWeight: 600 }}>
                        ✓ {pt}
                      </span>
                    ))}
                    {rec.missedPoints.map((pt, j) => (
                      <span key={`x-${j}`} style={{ fontSize: "0.75rem", padding: "2px 8px", borderRadius: "12px", background: "rgba(217, 119, 6, 0.14)", color: "#b45309", fontWeight: 500 }}>
                        ○ Missed: {pt}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <button className="btn btn-primary" onClick={onClose} style={{ width: "100%" }}>
              Done
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content quiz-modal" onClick={(e) => e.stopPropagation()}>
        <button className="close-btn" onClick={onClose}>
          <span className="material-symbols-outlined">close</span>
        </button>

        <div className="modal-header">
          <div className="quiz-progress">
            Question {currentQuestionIndex + 1} of {questions.length}
          </div>
          <h2>Interview Drill</h2>
          <p className="quiz-story-title">Based on: {story.title}</p>
        </div>

        <div className="modal-body">
          <div className="quiz-question">
            <span className="question-type">{(question.type || "practice").toUpperCase()}</span>
            <h3>{question.question}</h3>
          </div>

          {!showAnswer ? (
            <div className="quiz-input-section">
              <div style={{ position: "relative", width: "100%", marginBottom: "16px" }}>
                <textarea
                  value={displayAnswer}
                  onChange={(e) => {
                    setCurrentAnswer(e.target.value);
                    if (isRecording) {
                      setInterimAnswer("");
                    }
                  }}
                  placeholder="Draft your answer here... or use the mic to speak."
                  rows={4}
                  style={{ width: "100%", paddingRight: "44px", display: "block", padding: "12px", border: "1px solid #ddd", borderRadius: "8px", fontSize: "15px" }}
                />
                <button
                  onClick={toggleRecording}
                  style={{
                    position: "absolute",
                    bottom: "12px",
                    right: "12px",
                    background: isRecording ? "#ff4d4f" : "#f0f0f0",
                    color: isRecording ? "white" : "#555",
                    border: "none",
                    borderRadius: "50%",
                    width: "36px",
                    height: "36px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                    transition: "all 0.2s ease",
                    boxShadow: isRecording ? "0 0 8px rgba(255, 77, 79, 0.6)" : "none",
                  }}
                  title={isRecording ? "Stop Recording" : "Start Recording"}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: "20px" }}>
                    {isRecording ? "mic_off" : "mic"}
                  </span>
                </button>
              </div>
              <button
                className="btn btn-primary"
                onClick={handleReveal}
                disabled={displayAnswer.trim().length === 0}
                style={{ width: "100%" }}
              >
                Check Answer & Compare
              </button>
            </div>
          ) : (
            <div className="quiz-answer-section">
              <div className="user-answer-display">
                <h4>Your Answer:</h4>
                <p>{currentAnswer}</p>
              </div>

              {activeKeyPoints.length > 0 && (
                <div style={{ margin: "12px 0", padding: "12px", borderRadius: "10px", background: "var(--surface-container-low, #f3f4f1)" }}>
                  <div style={{ fontSize: "0.85rem", fontWeight: 600, marginBottom: "8px" }}>
                    Key Point Coverage: {currentCheck.matched.length}/{activeKeyPoints.length}
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                    {currentCheck.matched.map((pt, i) => (
                      <span key={`hit-${i}`} style={{ fontSize: "0.78rem", padding: "3px 10px", borderRadius: "12px", background: "rgba(22, 163, 74, 0.14)", color: "#15803d", fontWeight: 600 }}>
                        ✓ {pt}
                      </span>
                    ))}
                    {currentCheck.missed.map((pt, i) => (
                      <span key={`miss-${i}`} style={{ fontSize: "0.78rem", padding: "3px 10px", borderRadius: "12px", background: "rgba(217, 119, 6, 0.14)", color: "#b45309", fontWeight: 500 }}>
                        ○ Consider mentioning: {pt}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="model-answer-display">
                <h4>Model Answer for This Question:</h4>
                <p>{questionModelAnswer}</p>
              </div>

              <button className="btn btn-primary" onClick={handleNext} style={{ width: "100%" }}>
                {currentQuestionIndex < questions.length - 1 ? "Next Question" : "View Summary"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
