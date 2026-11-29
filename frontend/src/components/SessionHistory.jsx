import { useEffect, useState } from "react";

const API_BASE = "http://127.0.0.1:8000/api";

export default function SessionHistory({ authToken, refreshSignal }) {
  const [sessions, setSessions] = useState([]);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const authHeaders = authToken ? { Authorization: `Bearer ${authToken}` } : {};

  const fetchHistory = async () => {
    setLoading(true);
    setError("");
    try {
      const [sessionsRes, statsRes] = await Promise.all([
        fetch(`${API_BASE}/sessions?limit=12`, { headers: authHeaders }),
        fetch(`${API_BASE}/stats`, { headers: authHeaders }),
      ]);

      if (!sessionsRes.ok || !statsRes.ok) {
        throw new Error("Unable to fetch workout history.");
      }

      const [sessionsData, statsData] = await Promise.all([
        sessionsRes.json(),
        statsRes.json(),
      ]);

      setSessions(sessionsData);
      setStats(statsData);
    } catch (err) {
      console.error("History fetch error:", err);
      setError("Connect the FastAPI backend to track and view saved workouts.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal, authToken]);

  const handleDelete = async (id) => {
    try {
      const res = await fetch(`${API_BASE}/sessions/${id}`, {
        method: "DELETE",
        headers: authHeaders,
      });
      if (res.ok) {
        fetchHistory();
      }
    } catch (err) {
      console.error("Delete session error:", err);
    }
  };

  const handleExportCsv = async () => {
    try {
      const res = await fetch(`${API_BASE}/sessions/export`, {
        headers: authHeaders,
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "motionsync_sessions.csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error("Export CSV error:", err);
    }
  };

  return (
    <section className="history-section" id="progress">
      <div className="history-header">
        <div>
          <span className="eyebrow">WORKOUT PERSISTENCE & ANALYTICS</span>
          <h2>Progress & Recent Sessions</h2>
        </div>

        <div className="history-actions">
          <button
            type="button"
            onClick={handleExportCsv}
            className="button secondary export-csv-button"
          >
            ⬇ Export CSV
          </button>

          <button
            type="button"
            className="button secondary refresh-history-button"
            onClick={fetchHistory}
            disabled={loading}
          >
            {loading ? "Refreshing..." : "↻ Refresh"}
          </button>
        </div>
      </div>

      {error && <p className="history-notice">{error}</p>}

      {stats && (
        <>
          <div className="stats-overview-grid">
            <div className="stat-overview-card">
              <span>TOTAL WORKOUTS</span>
              <strong>{stats.total_sessions}</strong>
            </div>
            <div className="stat-overview-card">
              <span>TOTAL REPS</span>
              <strong>{stats.total_reps}</strong>
            </div>
            <div className="stat-overview-card">
              <span>TOTAL HOLD TIME</span>
              <strong>{stats.total_hold_seconds}s</strong>
            </div>
            <div className="stat-overview-card">
              <span>AVG FORM SCORE</span>
              <strong>{stats.average_form_score}%</strong>
            </div>
          </div>

          <div className="personal-bests-grid">
            <div className="best-stat-card">
              <span>BEST FORM SCORE</span>
              <strong>{stats.best_form_score ?? 0}%</strong>
            </div>
            <div className="best-stat-card">
              <span>MAX REPS / SESSION</span>
              <strong>{stats.max_reps_session ?? 0}</strong>
            </div>
            <div className="best-stat-card">
              <span>LONGEST HOLD</span>
              <strong>{stats.longest_hold_seconds ?? 0}s</strong>
            </div>
            <div className="best-stat-card">
              <span>ACTIVE STREAK</span>
              <strong>
                {stats.current_streak_days ?? 0} day
                {(stats.current_streak_days ?? 0) === 1 ? "" : "s"}
              </strong>
            </div>
          </div>

          {stats.recent_trend && stats.recent_trend.length > 0 && (
            <div className="trend-chart-card">
              <div className="trend-chart-header">
                <span className="rep-label">FORM SCORE TREND</span>
                <small>Last {stats.recent_trend.length} saved sessions</small>
              </div>
              <div className="trend-bars">
                {stats.recent_trend.map((pt) => (
                  <div className="trend-bar-item" key={pt.id}>
                    <span className="trend-bar-value">{pt.avg_form_score}%</span>
                    <div className="trend-bar-track">
                      <div
                        className="trend-bar-fill"
                        style={{ height: `${Math.max(8, pt.avg_form_score)}%` }}
                      />
                    </div>
                    <small className="trend-bar-label">{pt.exercise_name}</small>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {!error && sessions.length === 0 && !loading && (
        <div className="history-empty">
          <p>
            No saved sessions yet. Complete a workout in Motion Studio above and click{" "}
            <strong>Save Session</strong>.
          </p>
        </div>
      )}

      {sessions.length > 0 && (
        <div className="session-list">
          {sessions.map((session) => (
            <article className="session-card" key={session.id}>
              <div className="session-card-top">
                <div>
                  <span className="session-category">{session.category}</span>
                  <h3>{session.exercise_name}</h3>
                </div>
                <span className="session-score-badge">
                  {session.avg_form_score}% Form
                </span>
              </div>

              <p className="session-summary">{session.feedback_summary}</p>

              <div className="session-card-footer">
                <span>
                  {session.reps > 0
                    ? `${session.reps} reps`
                    : `${session.hold_seconds}s hold`}{" "}
                  • {session.duration_seconds}s total •{" "}
                  {new Date(session.created_at).toLocaleString()}
                </span>
                <button
                  type="button"
                  className="delete-session-button"
                  onClick={() => handleDelete(session.id)}
                >
                  Delete
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
