export interface Message {
  role: "interviewer" | "candidate";
  content: string;
  stage?: string;
  turnNumber?: number;
  timestamp?: string;
}

export function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const sec = seconds % 60;
  return `${m.toString().padStart(2, "0")}:${sec.toString().padStart(2, "0")}`;
}
