import { useEffect, useRef, useState } from "react";
import { FilesetResolver, PoseLandmarker } from "@mediapipe/tasks-vision";
import {
  CONNECTIONS,
  EXERCISES,
  evaluateExerciseForm,
  isVisible,
  smoothLandmarks,
} from "../utils/poseAnalysis";

const API_BASE = "http://127.0.0.1:8000/api";

export default function PoseStudio({ authToken, onSessionSaved }) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const landmarkerRef = useRef(null);
  const streamRef = useRef(null);
  const animationRef = useRef(null);

  const selectedExerciseRef = useRef(EXERCISES.Fitness[0]);
  const smoothedScreenRef = useRef(null);
  const smoothedWorldRef = useRef(null);

  const repRef = useRef(0);
  const phaseRef = useRef("UP");
  const lastRepTimeRef = useRef(0);

  const holdMsRef = useRef(0);
  const lastHoldTickRef = useRef(null);

  const sessionStartRef = useRef(null);
  const scoreSumRef = useRef(0);
  const scoreCountRef = useRef(0);

  const voiceEnabledRef = useRef(false);
  const lastSpokenTimeRef = useRef(0);
  const lastSpokenCueRef = useRef("");

  const [category, setCategory] = useState("Fitness");
  const [selectedExercise, setSelectedExercise] = useState(EXERCISES.Fitness[0]);
  const [cameraActive, setCameraActive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [landmarkCount, setLandmarkCount] = useState(0);
  const [status, setStatus] = useState("Camera is inactive");
  const [error, setError] = useState("");

  const [repCount, setRepCount] = useState(0);
  const [holdSeconds, setHoldSeconds] = useState(0);
  const [phase, setPhase] = useState("Ready");
  const [jointAngle, setJointAngle] = useState("--");
  const [formScore, setFormScore] = useState(0);
  const [formStatus, setFormStatus] = useState("waiting");
  const [coachingCue, setCoachingCue] = useState(
    "Activate the camera to receive live posture feedback."
  );

  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");
  const [routines, setRoutines] = useState([]);
  const [activeRoutine, setActiveRoutine] = useState(null);
  const [routineStepIdx, setRoutineStepIdx] = useState(0);
  const [routineCompleted, setRoutineCompleted] = useState(false);

  useEffect(() => {
    fetch(`${API_BASE}/routines`)
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (Array.isArray(data)) setRoutines(data);
      })
      .catch(() => {});
  }, []);

  const selectRoutineExercise = (step) => {
    const list = EXERCISES[step.category] || [];
    const match = list.find((ex) => ex.name === step.exercise_name);
    if (match) {
      setCategory(step.category);
      setSelectedExercise(match);
    }
  };

  const startRoutine = (routine) => {
    if (!routine?.steps?.length) return;
    setActiveRoutine(routine);
    setRoutineStepIdx(0);
    setRoutineCompleted(false);
    selectRoutineExercise(routine.steps[0]);
  };

  const advanceRoutineStep = () => {
    if (!activeRoutine) return;
    const nextIdx = routineStepIdx + 1;
    if (nextIdx >= activeRoutine.steps.length) {
      setRoutineCompleted(true);
      return;
    }
    setRoutineStepIdx(nextIdx);
    selectRoutineExercise(activeRoutine.steps[nextIdx]);
  };

  const exitRoutine = () => {
    setActiveRoutine(null);
    setRoutineStepIdx(0);
    setRoutineCompleted(false);
  };

  useEffect(() => {
    selectedExerciseRef.current = selectedExercise;
  }, [selectedExercise]);

  useEffect(() => {
    voiceEnabledRef.current = voiceEnabled;
    if (!voiceEnabled && typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }, [voiceEnabled]);

  const resetTracker = () => {
    repRef.current = 0;
    phaseRef.current = "UP";
    lastRepTimeRef.current = 0;

    holdMsRef.current = 0;
    lastHoldTickRef.current = null;

    scoreSumRef.current = 0;
    scoreCountRef.current = 0;
    sessionStartRef.current = cameraActive ? Date.now() : null;

    smoothedScreenRef.current = null;
    smoothedWorldRef.current = null;

    setRepCount(0);
    setHoldSeconds(0);
    setPhase("Ready");
    setJointAngle("--");
    setFormScore(0);
    setFormStatus("waiting");
    setSaveMessage("");
    setCoachingCue(
      cameraActive
        ? "Position yourself in frame to begin tracking."
        : "Activate the camera to receive live posture feedback."
    );
  };

  useEffect(() => {
    resetTracker();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedExercise]);

  useEffect(() => {
    return () => {
      cancelAnimationFrame(animationRef.current);

      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }

      if (landmarkerRef.current) {
        landmarkerRef.current.close();
      }

      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const selectCategory = (newCategory) => {
    setCategory(newCategory);
    setSelectedExercise(EXERCISES[newCategory][0]);
  };

  const maybeSpeakCue = (cue, currentStatus) => {
    if (
      !voiceEnabledRef.current ||
      currentStatus === "waiting" ||
      typeof window === "undefined" ||
      !("speechSynthesis" in window)
    ) {
      return;
    }

    const now = Date.now();
    const elapsed = now - lastSpokenTimeRef.current;
    if (elapsed < 4000) return;
    if (cue === lastSpokenCueRef.current && elapsed < 9000) return;

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(cue);
    utterance.rate = 1.02;
    utterance.pitch = 1.0;
    window.speechSynthesis.speak(utterance);

    lastSpokenTimeRef.current = now;
    lastSpokenCueRef.current = cue;
  };

  /**
   * Update repetition counter or good-form hold timer based on evaluated joint angles.
   * Logic:  Hold exercises accumulate time while formScore >= 70; rep exercises use a
   *         two-threshold hysteresis state machine (UP <-> DOWN) with a 700ms debounce.
   * Input:  exercise (object), evalResult ({ primaryAngle, formScore, status, cue })
   */
  const updateWorkoutMetrics = (exercise, evalResult) => {
    const { primaryAngle, formScore: score, status: currentStatus, cue } = evalResult;

    setFormScore(score);
    setFormStatus(currentStatus);
    setCoachingCue(cue);
    maybeSpeakCue(cue, currentStatus);

    if (currentStatus !== "waiting") {
      scoreSumRef.current += score;
      scoreCountRef.current += 1;
    }

    if (primaryAngle !== null) {
      setJointAngle(primaryAngle);
    }

    const nowMs = performance.now();

    if (exercise.mode === "hold") {
      if (currentStatus === "good" && score >= 70) {
        if (lastHoldTickRef.current !== null) {
          holdMsRef.current += Math.min(250, nowMs - lastHoldTickRef.current);
          const nextSeconds = Math.floor(holdMsRef.current / 1000);
          setHoldSeconds(nextSeconds);
        }
        lastHoldTickRef.current = nowMs;
        setPhase("Holding");
      } else {
        lastHoldTickRef.current = null;
        setPhase(currentStatus === "waiting" ? "Waiting" : "Adjusting");
      }
      return;
    }

    if (primaryAngle === null) return;

    const now = Date.now();
    if (exercise.name === "Bicep Curls") {
      if (primaryAngle < 65 && phaseRef.current === "UP") {
        phaseRef.current = "DOWN";
        setPhase("Contracted");
      } else if (primaryAngle > 150 && phaseRef.current === "DOWN") {
        if (now - lastRepTimeRef.current > 700) {
          repRef.current += 1;
          setRepCount(repRef.current);
          lastRepTimeRef.current = now;
        }
        phaseRef.current = "UP";
        setPhase("Extended");
      }
    } else if (exercise.name === "Shoulder Press") {
      if (primaryAngle > 155 && phaseRef.current === "UP") {
        phaseRef.current = "DOWN";
        setPhase("Pressed");
      } else if (primaryAngle < 105 && phaseRef.current === "DOWN") {
        if (now - lastRepTimeRef.current > 700) {
          repRef.current += 1;
          setRepCount(repRef.current);
          lastRepTimeRef.current = now;
        }
        phaseRef.current = "UP";
        setPhase("Lowered");
      }
    } else {
      const downThreshold =
        exercise.name === "Lunges"
          ? 105
          : exercise.name === "Push-ups"
          ? 95
          : 100;
      if (primaryAngle < downThreshold && phaseRef.current === "UP") {
        phaseRef.current = "DOWN";
        setPhase("Down");
      } else if (primaryAngle > 155 && phaseRef.current === "DOWN") {
        if (now - lastRepTimeRef.current > 700) {
          repRef.current += 1;
          setRepCount(repRef.current);
          lastRepTimeRef.current = now;
        }
        phaseRef.current = "UP";
        setPhase("Up");
      }
    }
  };

  /**
   * Smooth detected 33 landmarks, render the color-coded skeleton onto the canvas,
   * and trigger form evaluation & rep/hold tracking.
   * Input:  landmarks (2D normalized array), worldLandmarks (3D metric array)
   */
  const drawPose = (landmarks, worldLandmarks) => {
    const canvas = canvasRef.current;
    const video = videoRef.current;

    if (!canvas || !video) return;

    const ctx = canvas.getContext("2d");

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (!landmarks || landmarks.length === 0 || !landmarks[0]?.length) {
      setLandmarkCount(0);
      setFormStatus("waiting");
      setFormScore(0);
      setCoachingCue("No person detected. Step into the camera view.");
      return;
    }

    const smoothedScreen = smoothLandmarks(smoothedScreenRef.current, landmarks[0], 0.45);
    smoothedScreenRef.current = smoothedScreen;

    const hasWorld = Boolean(worldLandmarks && worldLandmarks[0]?.length === smoothedScreen.length);
    let anglePoints = smoothedScreen;
    if (hasWorld) {
      const smoothedWorld = smoothLandmarks(smoothedWorldRef.current, worldLandmarks[0], 0.45);
      smoothedWorldRef.current = smoothedWorld;
      anglePoints = smoothedWorld;
    }

    setLandmarkCount(smoothedScreen.length);

    const activeExercise = selectedExerciseRef.current;
    const evalResult = evaluateExerciseForm(
      activeExercise.name,
      anglePoints,
      smoothedScreen,
      hasWorld
    );

    const skeletonColor =
      evalResult.status === "good"
        ? "#5eead4"
        : evalResult.status === "adjust"
        ? "#fbbf24"
        : "#d68bff";

    ctx.lineWidth = 4;
    ctx.strokeStyle = skeletonColor;

    CONNECTIONS.forEach(([start, end]) => {
      const first = smoothedScreen[start];
      const second = smoothedScreen[end];

      if (isVisible(first, 0.3) && isVisible(second, 0.3)) {
        ctx.beginPath();
        ctx.moveTo(first.x * canvas.width, first.y * canvas.height);
        ctx.lineTo(second.x * canvas.width, second.y * canvas.height);
        ctx.stroke();
      }
    });

    smoothedScreen.forEach((point) => {
      if (isVisible(point, 0.3)) {
        ctx.beginPath();
        ctx.arc(
          point.x * canvas.width,
          point.y * canvas.height,
          5,
          0,
          2 * Math.PI
        );
        ctx.fillStyle = evalResult.status === "good" ? "#67e8f9" : "#ff83c8";
        ctx.fill();
      }
    });

    updateWorkoutMetrics(activeExercise, evalResult);
  };

  const detectPose = () => {
    const video = videoRef.current;
    const landmarker = landmarkerRef.current;

    if (!video || !landmarker) return;

    if (video.readyState >= 2) {
      const results = landmarker.detectForVideo(video, performance.now());
      drawPose(results.landmarks, results.worldLandmarks);
    }

    animationRef.current = requestAnimationFrame(detectPose);
  };

  const startCamera = async () => {
    try {
      setError("");
      setLoading(true);
      setStatus("Starting camera...");
      resetTracker();

      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Camera access is not supported by this browser.");
      }

      if (!landmarkerRef.current) {
        setStatus("Loading pose detection...");

        const vision = await FilesetResolver.forVisionTasks(
          "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
        );

        landmarkerRef.current = await PoseLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath:
              "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
            delegate: "CPU",
          },
          runningMode: "VIDEO",
          numPoses: 1,
          minPoseDetectionConfidence: 0.3,
          minPosePresenceConfidence: 0.3,
          minTrackingConfidence: 0.3,
        });
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "user",
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      streamRef.current = stream;

      const video = videoRef.current;
      video.srcObject = stream;

      await new Promise((resolve) => {
        video.onloadedmetadata = resolve;
      });

      await video.play();

      sessionStartRef.current = Date.now();
      setCameraActive(true);
      setStatus("Camera is active");
      setCoachingCue("Camera active — perform your movement in frame.");

      animationRef.current = requestAnimationFrame(detectPose);
    } catch (err) {
      console.error("Camera error:", err);
      setError(err.message || "Unable to start the camera.");
      setStatus("Camera could not start");
    } finally {
      setLoading(false);
    }
  };

  const stopCamera = () => {
    cancelAnimationFrame(animationRef.current);

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }

    if (canvasRef.current) {
      const ctx = canvasRef.current.getContext("2d");
      ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
    }

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }

    lastHoldTickRef.current = null;
    setCameraActive(false);
    setLandmarkCount(0);
    setStatus("Camera is inactive");
    setPhase("Ready");
    setJointAngle("--");
    setFormStatus("waiting");
  };

  const saveWorkoutSession = async () => {
    const avgScore =
      scoreCountRef.current > 0
        ? Math.round(scoreSumRef.current / scoreCountRef.current)
        : formScore;
    const durationSeconds = sessionStartRef.current
      ? Math.max(1, Math.round((Date.now() - sessionStartRef.current) / 1000))
      : Math.max(holdSeconds, repCount * 2, 1);

    setSaving(true);
    setSaveMessage("");

    try {
      const headers = { "Content-Type": "application/json" };
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }
      const response = await fetch(`${API_BASE}/sessions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          category,
          exercise_name: selectedExercise.name,
          reps: selectedExercise.mode === "reps" ? repCount : 0,
          hold_seconds: selectedExercise.mode === "hold" ? holdSeconds : 0,
          avg_form_score: avgScore,
          duration_seconds: durationSeconds,
        }),
      });

      if (!response.ok) {
        throw new Error("Could not save session to backend.");
      }

      const saved = await response.json();
      setSaveMessage("Workout session saved!");
      onSessionSaved?.(saved);
    } catch (err) {
      console.error("Save error:", err);
      setSaveMessage("Backend offline — start FastAPI to save sessions.");
    } finally {
      setSaving(false);
    }
  };

  const isRepExercise = selectedExercise.mode === "reps";
  const canSave = repCount > 0 || holdSeconds > 0 || scoreCountRef.current > 0;
  const currentRoutineStep = activeRoutine ? activeRoutine.steps[routineStepIdx] : null;

  useEffect(() => {
    if (!activeRoutine || routineCompleted || !currentRoutineStep) return;
    const progress =
      currentRoutineStep.mode === "reps" ? repCount : holdSeconds;
    if (progress >= currentRoutineStep.target) {
      advanceRoutineStep();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repCount, holdSeconds, activeRoutine, routineCompleted, routineStepIdx]);

  return (
    <section className="pose-studio" id="studio">
      <div className="studio-heading">
        <span className="section-label">YOUR PERSONAL TRAINER</span>
        <h2>
          Motion <span>Studio</span>
        </h2>
        <p>Select an exercise and track your body movements and posture form.</p>
      </div>

      <div className="exercise-selection">
        {routines.length > 0 && (
          <div className="guided-routines-bar">
            <div className="guided-routines-header">
              <span className="rep-label">GUIDED WORKOUT ROUTINES</span>
              {activeRoutine && (
                <button
                  type="button"
                  className="routine-exit-button"
                  onClick={exitRoutine}
                >
                  ✕ Exit Routine
                </button>
              )}
            </div>

            <div className="routine-pills">
              {routines.map((routine) => (
                <button
                  key={routine.id}
                  type="button"
                  className={`routine-pill ${
                    activeRoutine?.id === routine.id ? "active" : ""
                  }`}
                  onClick={() => startRoutine(routine)}
                >
                  <strong>{routine.name}</strong>
                  <small>{routine.steps.length} steps</small>
                </button>
              ))}
            </div>

            {activeRoutine && (
              <div className="routine-progress-banner">
                {routineCompleted ? (
                  <p>
                    🎉 <strong>{activeRoutine.name} Complete!</strong> Great work finishing all {activeRoutine.steps.length} exercises.
                  </p>
                ) : (
                  <>
                    <p>
                      <strong>
                        Step {routineStepIdx + 1}/{activeRoutine.steps.length}:{" "}
                        {currentRoutineStep?.exercise_name}
                      </strong>{" "}
                      — Target:{" "}
                      {currentRoutineStep?.mode === "reps"
                        ? `${currentRoutineStep.target} reps`
                        : `${currentRoutineStep?.target}s hold`}
                    </p>
                    <button
                      type="button"
                      className="routine-next-button"
                      onClick={advanceRoutineStep}
                    >
                      Next Step →
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        <h3>Choose Your Workout</h3>

        <div className="exercise-categories">
          {["Yoga", "Fitness"].map((item) => (
            <button
              key={item}
              className={`category-button ${category === item ? "active" : ""}`}
              onClick={() => selectCategory(item)}
            >
              {item === "Yoga" ? "🧘" : "🏋️"} {item}
            </button>
          ))}
        </div>

        <div className="exercise-grid">
          {EXERCISES[category].map((exercise) => (
            <button
              key={exercise.name}
              className={`exercise-card ${
                selectedExercise.name === exercise.name
                  ? "selected selected-exercise"
                  : ""
              }`}
              onClick={() => setSelectedExercise(exercise)}
            >
              <span className="exercise-icon">{exercise.emoji}</span>
              <strong className="exercise-name">{exercise.name}</strong>
              <small className="exercise-subtitle">{exercise.description}</small>
            </button>
          ))}
        </div>

        <div className="selected-exercise selected-exercise-info">
          <span className="rep-label">SELECTED EXERCISE</span>
          <h3>
            {selectedExercise.emoji} {selectedExercise.name}
          </h3>
          <p>{selectedExercise.instructions}</p>
          <p className="exercise-duration">{selectedExercise.targetHint}</p>
        </div>
      </div>

      <div className="camera-container">
        <div className="camera-header">
          <div>
            <h3>Live Pose Detection</h3>
            <p>Position yourself in front of your camera for 33-point tracking.</p>
          </div>

          <span className={`camera-status ${cameraActive ? "online" : ""}`}>
            <span className="status-dot"></span>
            {cameraActive ? "LIVE" : "OFFLINE"}
          </span>
        </div>

        <div className="camera-screen">
          <video
            ref={videoRef}
            className="camera-video"
            autoPlay
            muted
            playsInline
            style={{ display: cameraActive ? "block" : "none" }}
          />

          <canvas
            ref={canvasRef}
            className="pose-canvas"
            style={{ display: cameraActive ? "block" : "none" }}
          />

          {!cameraActive && (
            <div className="camera-placeholder">
              <div className="camera-icon">📷</div>
              <h3>Your camera preview will appear here</h3>
              <p>Allow camera access when your browser asks.</p>
            </div>
          )}
        </div>

        <div className="camera-controls">
          {!cameraActive ? (
            <button
              className="camera-button"
              onClick={startCamera}
              disabled={loading}
            >
              {loading ? "Starting..." : "▶ Activate Camera"}
            </button>
          ) : (
            <button className="stop-button" onClick={stopCamera}>
              ■ Stop Camera
            </button>
          )}

          <button
            type="button"
            className={`voice-toggle-button ${voiceEnabled ? "enabled" : ""}`}
            onClick={() => setVoiceEnabled((prev) => !prev)}
          >
            {voiceEnabled ? "🔊 Voice Coach: ON" : "🔇 Voice Coach: OFF"}
          </button>
        </div>

        <p className="camera-message">{status}</p>
        {error && <p className="camera-error">{error}</p>}

        <div className={`form-feedback-banner ${formStatus}`}>
          <div>
            <span className="feedback-tag">
              {formStatus === "good"
                ? "✓ GOOD FORM"
                : formStatus === "adjust"
                ? "! ADJUST FORM"
                : "• READY"}
            </span>
            <p className="feedback-cue">{coachingCue}</p>
          </div>
          <div className="feedback-score-pill">
            <strong>{formScore}%</strong>
            <span>FORM SCORE</span>
          </div>
        </div>

        <div className="pose-stats">
          <div className="pose-stat">
            <span>TRACKER STATUS</span>
            <strong>{cameraActive ? "Active" : "Inactive"}</strong>
          </div>

          <div className="pose-stat">
            <span>LANDMARKS</span>
            <strong>{landmarkCount}/33</strong>
          </div>

          <div className="pose-stat">
            <span>EXERCISE</span>
            <strong>{selectedExercise.name}</strong>
          </div>
        </div>

        <div className="rep-counter-panel">
          <div className="rep-counter-heading">
            <div>
              <span className="rep-label">WORKOUT TRACKER</span>
              <h3>{isRepExercise ? "Repetition Counter" : "Yoga & Hold Tracker"}</h3>
            </div>
            <span className="rep-icon">{isRepExercise ? "⚡" : "🧘"}</span>
          </div>

          <div className="rep-counter-content">
            <div className="rep-number">
              <strong>{isRepExercise ? repCount : holdSeconds}</strong>
              <span>{isRepExercise ? "REPS" : "SEC HOLD"}</span>
            </div>

            <div className="rep-details">
              <div>
                <span>Movement / Form</span>
                <strong>{phase}</strong>
              </div>

              <div>
                <span>Joint Angle</span>
                <strong>
                  {jointAngle}
                  {jointAngle !== "--" ? "°" : ""}
                </strong>
              </div>

              {!isRepExercise && (
                <div>
                  <span>Rep Count</span>
                  <strong>{repCount}</strong>
                </div>
              )}

              <div className="tracker-actions">
                <button
                  type="button"
                  className="reset-reps-button"
                  onClick={resetTracker}
                >
                  ↻ Reset
                </button>
                <button
                  type="button"
                  className="save-session-button"
                  onClick={saveWorkoutSession}
                  disabled={saving || !canSave}
                >
                  {saving ? "Saving..." : "💾 Save Session"}
                </button>
              </div>

              {saveMessage && <span className="save-feedback">{saveMessage}</span>}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
