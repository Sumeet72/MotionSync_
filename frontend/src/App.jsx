import { useState, useEffect } from 'react';
import DumbbellIcon from './components/DumbbellIcon';
import LoginPage from './components/LoginPage';
import PoseStudio from './components/PoseStudio';
import SessionHistory from './components/SessionHistory';

const API_BASE = 'http://127.0.0.1:8000/api';
const AUTH_STORAGE_KEY = 'motionsync_auth';

const features = [
  {
    number: '01',
    title: 'Live Pose Tracking',
    text: 'Track 33 body landmarks while performing yoga and exercises.',
    icon: '✦',
  },
  {
    number: '02',
    title: 'Real-Time Form Analysis',
    text: 'Evaluate joint alignment and identify incorrect movements.',
    icon: '◎',
  },
  {
    number: '03',
    title: 'Intelligent Coaching',
    text: 'Receive real-time visual and voice-based correction cues.',
    icon: '✧',
  },
];

function App() {
  const [auth, setAuth] = useState(() => {
    try {
      const saved = localStorage.getItem(AUTH_STORAGE_KEY);
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [checkingAuth, setCheckingAuth] = useState(Boolean(auth?.token));
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [historyRefresh, setHistoryRefresh] = useState(0);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, []);

  useEffect(() => {
    if (!auth?.token) {
      setCheckingAuth(false);
      return;
    }

    let cancelled = false;
    fetch(`${API_BASE}/auth/me`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((user) => {
        if (cancelled) return;
        if (!user) {
          localStorage.removeItem(AUTH_STORAGE_KEY);
          setAuth(null);
        } else {
          const updated = { token: auth.token, user };
          localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(updated));
          setAuth(updated);
        }
      })
      .catch(() => {
        // Keep current session if backend is temporarily unreachable
      })
      .finally(() => {
        if (!cancelled) setCheckingAuth(false);
      });

    return () => {
      cancelled = true;
    };
  }, [auth?.token]);

  const handleLoginSuccess = (authPayload) => {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(authPayload));
    setAuth(authPayload);
  };

  const handleLogout = async () => {
    if (auth?.token) {
      try {
        await fetch(`${API_BASE}/auth/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${auth.token}` },
        });
      } catch {
        // Ignore network errors during logout
      }
    }
    localStorage.removeItem(AUTH_STORAGE_KEY);
    setAuth(null);
  };

  async function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch (error) {
      console.error('Fullscreen error:', error);
    }
  }

  if (checkingAuth) {
    return (
      <main className="shell login-shell">
        <section className="login-wrapper">
          <div className="login-card">
            <p className="login-subtitle">Verifying session...</p>
          </div>
        </section>
      </main>
    );
  }

  if (!auth?.token) {
    return <LoginPage onLoginSuccess={handleLoginSuccess} />;
  }

  return (
    <main className="shell">

      {/* NAVIGATION */}
      <nav className="nav">
        <a className="brand" href="#">
          <span className="brand-mark">M</span>
          Motion<span>Sync</span>
        </a>

        <div className="nav-actions">
          <a href="#live-studio" className="nav-link">
            Studio
          </a>

          <a href="#progress" className="nav-link">
            Progress
          </a>

          <a href="#how-it-works" className="nav-link">
            How it works
          </a>

          <span className="user-pill">👤 {auth.user?.name}</span>

          <button
            type="button"
            className="logout-button"
            onClick={handleLogout}
          >
            Logout
          </button>

          <button
            className="fullscreen-button"
            onClick={toggleFullscreen}
          >
            {isFullscreen
              ? '✕ Exit Full Screen'
              : '⛶ Full Screen'}
          </button>
        </div>
      </nav>

      {/* HERO */}
      <section className="hero">
        <div className="hero-content">
          <div className="eyebrow">
            <span className="pulse"></span>
            YOUR PERSONAL FITNESS & POSTURE COACH
          </div>

          <h1>
            Move with purpose.
            <br />
            <span>Find your form.</span>
          </h1>

          <p className="hero-copy">
            Experience intelligent movement tracking and
            real-time posture analysis with MotionSync.
            Improve your yoga and exercise techniques with
            guided visual and voice feedback.
          </p>

          <div className="hero-actions">
            <a
              href="#live-studio"
              className="button primary"
            >
              Start Training ↗
            </a>
          </div>
        </div>

        <div className="hero-visual">
          <div className="glow-circle circle-one"></div>
          <div className="glow-circle circle-two"></div>
          <div className="glow-circle circle-three"></div>

          <div className="hero-orbit">
            <DumbbellIcon size={68} />
          </div>
        </div>
      </section>

      {/* POSE STUDIO */}
      <section
        id="live-studio"
        className="studio-section"
      >
        <div className="section-intro">
          <span className="eyebrow">
            REAL-TIME POSTURE TECHNOLOGY
          </span>

          <h2>Motion Studio</h2>

          <p>
            Your personal movement analysis workspace.
          </p>
        </div>

        <PoseStudio
          authToken={auth.token}
          onSessionSaved={() => setHistoryRefresh((prev) => prev + 1)}
        />
      </section>

      {/* WORKOUT HISTORY & STATS */}
      <SessionHistory authToken={auth.token} refreshSignal={historyRefresh} />

      {/* FEATURES */}
      <section
        className="feature-section"
        id="how-it-works"
      >
        <div className="section-heading">
          <span className="eyebrow">
            THE MOTIONSYNC APPROACH
          </span>

          <h2>
            Awareness in every movement.
          </h2>

          <p>
            Smart movement technology that helps you move better.
          </p>
        </div>

        <div className="feature-grid">
          {features.map((feature) => (
            <article
              className="feature-card"
              key={feature.number}
            >
              <div className="feature-icon">
                {feature.icon}
              </div>

              <span className="feature-number">
                {feature.number}
              </span>

              <h3>{feature.title}</h3>

              <p>{feature.text}</p>
            </article>
          ))}
        </div>
      </section>

      {/* FOOTER */}
      <footer>
        <span className="footer-brand">
          MotionSync
        </span>

        <span>
          Smart Movement Intelligence — Educational fitness aid, not a medical device.
        </span>
      </footer>

    </main>
  );
}

export default App;
