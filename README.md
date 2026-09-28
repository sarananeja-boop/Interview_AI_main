# Articuly — AI-Powered Executive & MBA Mock Interview Platform

Articuly is an adaptive, real-time voice and video mock interview platform designed for high-stakes management and executive admissions (IIMs, ISB, and top-tier B-schools) as well as corporate placement rounds.

It combines low-latency conversational voice AI, real-time behavioral telemetry, and structured multi-dimensional evaluation to simulate an authentic panel experience.

---

## Core Capabilities

- **Adaptive Multi-Stage Panel Simulation**
  Dynamic progression across interview stages—from rapport building and academic/work-experience deep-dives to stress testing and closing—tailored to the candidate's profile and target institution.
- **Ultra-Low-Latency Voice Pipeline (STT & Neural TTS)**
  Real-time bi-directional audio streaming with instant interruption support, natural turn-taking, and keyboard-first controls (`⌘M` Mute/Unmute, `⌘W` End Session, `⌘D` Audio Toggle).
- **Client-Side Non-Verbal & Behavioral Telemetry**
  Privacy-first, browser-native computer vision tracking (framing consistency, eye contact engagement, posture stability, and environment integrity) processed locally in WebAssembly.
- **Comprehensive Post-Interview Dossier**
  Granular evaluation reports covering dimension-level scoring, turn-by-turn coaching annotations, claim verification, and actionable improvement plans exportable as a formatted PDF report.
- **Personalized Current Affairs & Domain Briefings**
  Curated regional, national, and domain-specific briefing cards generated dynamically around the candidate's background and interests.

---

## Project Structure

```text
├── backend/                # FastAPI asynchronous service layer
│   ├── api/                # REST & WebSocket endpoints (auth, interview, evaluation, voice)
│   ├── core/               # Orchestration, session memory, and evaluation engines
│   ├── db/                 # Async SQLAlchemy models & database session management
│   ├── models/             # Pydantic request/response schemas
│   └── main.py             # Application entrypoint
├── frontend/               # Next.js (App Router) + TypeScript client application
│   ├── public/             # Static assets & WebAssembly runtime modules
│   └── src/
│       ├── app/            # Route pages (Dashboard, Setup, Live Session, Evaluation, News)
│       └── lib/            # API client & state utilities
└── README.md
```

---

## Local Development Setup

### Prerequisites
- **Python** 3.11+
- **Node.js** 18+ and `npm`

### 1. Backend Setup
```bash
cd backend
python -m venv ../venv
source ../venv/bin/activate
pip install -r requirements.txt
```

Create a `.env` file in the project root (or `backend/.env`) with your local environment variables:
```env
# Server & Auth
JWT_SECRET=your_local_jwt_secret
DATABASE_URL=sqlite+aiosqlite:///./data/interview_ai.db

# AI & Voice Provider Keys (configure at least one LLM and speech provider)
GROQ_API_KEY=your_key_here
OPENROUTER_API_KEY=your_key_here
GEMINI_API_KEY=your_key_here
DEEPGRAM_API_KEY=your_key_here
```

Start the backend server:
```bash
uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```

### 2. Frontend Setup
```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000` in your browser.

---

## Security & Privacy Notes
- **Never commit `.env` files, cloud service credentials, or local SQLite databases (`data/`).** All sensitive files and telemetry logs are strictly excluded via `.gitignore`.
- Client webcam frames are analyzed in-memory inside the browser via WebAssembly and are never stored or uploaded as video files.

---

## License
Proprietary & Confidential. All rights reserved.
