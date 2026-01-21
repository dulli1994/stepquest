import { Ionicons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect } from "expo-router";
import { Pedometer } from "expo-sensors";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AppState,
  AppStateStatus,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import { unlockAchievementsIfNeeded } from "../../src/services/achievements";
import {
  getCurrentStreak,
  getDailyGoal,
  getWeeklySteps,
  updateHighscoreIfBetter,
  upsertDailyStepsAndDetectGoal,
} from "../../src/services/db";
import { auth } from "../../src/services/firebase";
import { readTodayStepsFromHealthConnect } from "../../src/services/healthConnect";
import { playDailyGoalReachedFeedback } from "../../src/services/feedback";
import { useToast } from "../../src/components/ToastProvider";

/**
 * AsyncStorage Keys:
 * - STORAGE_DAY_KEY / STORAGE_STEPS_KEY müssen zu anderen Stellen (z. B. BackgroundTask) passen.
 * - STORAGE_GOAL_KEY dient als lokaler Cache, damit die UI auch ohne Firestore sauber bleibt.
 */
const STORAGE_DAY_KEY = "stepquest.today.dayKey";
const STORAGE_STEPS_KEY = "stepquest.today.steps";
const STORAGE_GOAL_KEY = "stepquest.today.cachedGoal";

/**
 * Hilfsfunktion: Tages-Key im Format YYYY-MM-DD.
 */
function getDayKey(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Hilfsfunktion: Start des Tages (00:00:00.000).
 */
function getStartOfDay(d: Date) {
  const start = new Date(d);
  start.setHours(0, 0, 0, 0);
  return start;
}

/**
 * Labels für die letzten 7 Tage (Anzeige im Diagramm).
 */
function getLast7DaysLabels() {
  const days = ["S", "M", "D", "M", "D", "F", "S"];
  const labels: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    labels.push(days[d.getDay()]);
  }
  return labels;
}

/**
 * Begrenzung eines Zahlenwerts auf einen Wertebereich.
 */
function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

/**
 * Home Screen
 *
 * Ziel der Offline-Anforderung:
 * - Keine Crashes bei Internetverlust.
 * - Benutzerfreundliche Meldungen (Toast) statt technischer Firebase-Fehler.
 * - Offline muss die App nicht voll funktionieren, aber sauber reagieren.
 *
 * In diesem Screen passieren die meisten Reads/Writes (Goal, weekly, streak, dailySteps, highscore, achievements).
 * Daher:
 * - Netzwerkstatus per NetInfo verfolgen
 * - Firestore-Aufrufe bei Offline vermeiden
 * - Fehler abfangen und sinnvoll kommunizieren
 */
export default function Home() {
  /**
   * Toast-Funktion aus dem globalen Provider.
   */
  const { showToast } = useToast();

  /**
   * Netzwerkstatus:
   * Best effort Erkennung über NetInfo.
   * Wichtig: Bei Offline werden Firestore Calls vermieden.
   */
  const [isOnline, setIsOnline] = useState(true);

  /**
   * UI-State und Daten-State.
   */
  const [steps, setSteps] = useState(0);
  const [showBatteryHint, setShowBatteryHint] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  /**
   * Wochen-Daten (für Diagramm):
   * - weeklySteps: rohe Schrittzahlen
   * - weeklyHeights: prozentuale Höhen (0..100)
   * - weekLabels: Wochentags-Kürzel
   */
  const [weeklySteps, setWeeklySteps] = useState<number[]>([0, 0, 0, 0, 0, 0, 0]);
  const [weeklyHeights, setWeeklyHeights] = useState<number[]>([0, 0, 0, 0, 0, 0, 0]);
  const [weekLabels, setWeekLabels] = useState<string[]>(getLast7DaysLabels());

  /**
   * Auswahl im Diagramm (Tooltip).
   */
  const [selectedBarIndex, setSelectedBarIndex] = useState<number | null>(null);

  /**
   * Streak-Anzeige.
   */
  const [streakDays, setStreakDays] = useState(0);

  /**
   * Daily Goal:
   * - goal: State für die UI
   * - goalRef: aktueller Goal-Wert für Berechnungen in Callbacks
   * - goalReadyRef: signalisiert, ob Goal sauber geladen ist (aus Firestore oder Cache)
   */
  const [goal, setGoal] = useState(10000);
  const goalRef = useRef(10000);
  const goalReadyRef = useRef(false);

  /**
   * Refs für schnelle Updates ohne Re-Render:
   * - stepsRef: aktueller Schrittstand
   * - dayKeyRef: aktueller Tag (YYYY-MM-DD)
   * - startOfDayRef: Startdatum für iOS StepCount Query
   */
  const stepsRef = useRef(0);
  const dayKeyRef = useRef<string>(getDayKey(new Date()));
  const startOfDayRef = useRef<Date>(getStartOfDay(new Date()));

  /**
   * Sensor-Handling:
   * - pedometerSubRef: Subscription von watchStepCount
   * - pollingTimerRef: Timer für periodische Checks
   */
  const pedometerSubRef = useRef<{ remove: () => void } | null>(null);
  const pollingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  /**
   * Stabilität / Plausibilitäts-Logik:
   * - lastSensorStepsRef: letzter Sensorwert, um Delta zu berechnen
   * - lastAnyUpdateMsRef: wann zuletzt irgendein Update kam (Sensor oder System)
   * - lastSystemStepsRef / lastSystemChangedMsRef: um stagnierende Systemwerte zu erkennen (iOS)
   */
  const lastSensorStepsRef = useRef<number | null>(null);
  const lastAnyUpdateMsRef = useRef<number>(Date.now());
  const lastSystemStepsRef = useRef<number | null>(null);
  const lastSystemChangedMsRef = useRef<number>(0);

  /**
   * Backend-Sync Drosselung:
   * - lastSyncedStepsRef / lastSyncAtMsRef werden NUR nach erfolgreichem Sync aktualisiert,
   *   damit Fehler/Offline nicht zu "stillen" Sync-Ausfällen führen.
   */
  const lastSyncedStepsRef = useRef(0);
  const lastSyncAtMsRef = useRef(0);

  /**
   * Offline-Toast Drosselung:
   * Verhindert, dass bei häufigen Events (z. B. syncBackendIfNeeded) permanent Toasts erscheinen.
   */
  const lastOfflineToastMsRef = useRef(0);

  /**
   * Konfiguration:
   * - SYNC_INTERVAL_MS: spätestens alle X ms versuchen zu syncen
   * - SYNC_MIN_STEP_DELTA: oder bei X Schritten Delta
   * - POLL_INTERVAL_MS: iOS / Resubscribe Polling
   * - RESUBSCRIBE_AFTER_MS: wenn zu lange kein Sensor-Update, Subscription neu starten
   */
  const SYNC_INTERVAL_MS = 30_000;
  const SYNC_MIN_STEP_DELTA = 300;
  const POLL_INTERVAL_MS = 2_000;
  const RESUBSCRIBE_AFTER_MS = 30_000;

  /**
   * UI-Berechnungen:
   * progress ist im Bereich 0..1.
   */
  const progress = useMemo(() => Math.min(steps / Math.max(1, goal), 1), [steps, goal]);

  /**
   * Netzwerkstatus initialisieren und abonnieren.
   */
  useEffect(() => {
    let alive = true;

    NetInfo.fetch()
      .then((state) => {
        const online = (state.isInternetReachable ?? state.isConnected ?? true) === true;
        if (alive) setIsOnline(online);
      })
      .catch(() => {
        if (alive) setIsOnline(true);
      });

    const unsub = NetInfo.addEventListener((state) => {
      const online = (state.isInternetReachable ?? state.isConnected ?? true) === true;
      if (alive) setIsOnline(online);
    });

    return () => {
      alive = false;
      unsub();
    };
  }, []);

  /**
   * Zeigt einen offline Hinweis (gedrosselt), um die UX ruhig zu halten.
   */
  const maybeShowOfflineToast = useCallback(
    (message: string) => {
      const now = Date.now();
      if (now - lastOfflineToastMsRef.current < 10_000) return;
      lastOfflineToastMsRef.current = now;

      showToast({
        type: "info",
        title: "Keine Internetverbindung",
        message,
      });
    },
    [showToast]
  );

  /**
   * Lädt das Daily Goal:
   * - Wenn offline: aus Cache (AsyncStorage), falls vorhanden
   * - Wenn online: aus Firestore und zusätzlich in Cache speichern
   */
  const loadGoal = useCallback(async (): Promise<number> => {
    const uid = auth.currentUser?.uid;

    // Falls nicht eingeloggt: Standardwerte setzen.
    if (!uid) {
      goalReadyRef.current = false;
      goalRef.current = 10000;
      setGoal(10000);
      return 10000;
    }

    // Cache versuchen (egal ob online/offline), damit UI stabil bleibt.
    try {
      const cached = await AsyncStorage.getItem(STORAGE_GOAL_KEY);
      if (cached) {
        const n = Number(cached);
        if (Number.isFinite(n)) {
          const clamped = clamp(Math.round(n), 100, 50000);
          goalRef.current = clamped;
          setGoal(clamped);
          goalReadyRef.current = true;
        }
      }
    } catch {
      // Cache-Probleme sollen niemals den Screen crashen.
    }

    // Offline: keine Firestore-Abfrage.
    if (!isOnline) {
      goalReadyRef.current = true; // Goal ist zumindest aus Default/Cache vorhanden.
      return goalRef.current;
    }

    // Online: Firestore als Quelle der Wahrheit.
    try {
      const gRaw = await getDailyGoal(uid);
      const g = clamp(Math.round(gRaw), 100, 50000);

      goalRef.current = g;
      setGoal(g);
      goalReadyRef.current = true;

      // Cache aktualisieren (best effort).
      AsyncStorage.setItem(STORAGE_GOAL_KEY, String(g)).catch(() => {});

      return g;
    } catch {
      // Bei Fehler: kein Crash, vorhandenen Wert nutzen.
      goalReadyRef.current = true;
      return goalRef.current;
    }
  }, [isOnline]);

  /**
   * Lädt die aktuelle Streak.
   * Offline: keine Firestore-Abfrage.
   */
  const loadStreak = useCallback(async () => {
    const uid = auth.currentUser?.uid;
    if (!uid) {
      setStreakDays(0);
      return;
    }

    if (!isOnline) {
      // Offline: bestehende Anzeige beibehalten, nur informieren (gedrosselt).
      return;
    }

    try {
      const s = await getCurrentStreak(uid);
      setStreakDays(s);
    } catch {
      // Fehler still abfangen; optional könnte man hier einmalig einen Toast zeigen.
    }
  }, [isOnline]);

  /**
   * Lädt Wochen-Daten (Firestore).
   * Offline: keine Abfrage, UI bleibt stabil mit bestehenden Daten.
   */
  const loadWeeklyData = useCallback(
    async (goalForCalc = goalRef.current) => {
      const uid = auth.currentUser?.uid;
      if (!uid) return;

      if (!isOnline) {
        // Offline: keine Firestore-Abfrage.
        return;
      }

      try {
        const data = await getWeeklySteps(uid);

        setWeeklySteps(data);

        const mappedHeights = data.map((s: number) => {
          const p = (s / Math.max(1, goalForCalc)) * 100;
          return p > 100 ? 100 : p;
        });

        setWeeklyHeights(mappedHeights);
        setWeekLabels(getLast7DaysLabels());
      } catch {
        // Fehler still abfangen; optional Toast möglich, aber besser nicht bei jeder Kleinigkeit.
      }
    },
    [isOnline]
  );

  /**
   * Steps setzen + lokal persistieren, und Backend ggf. synchronisieren.
   *
   * Wichtig:
   * - Lokal speichern funktioniert offline.
   * - Backend-Sync wird bei Offline übersprungen.
   * - Feedback "Goal erreicht" soll nur bei erfolgreichem Backend-Write ausgelöst werden,
   *   daher liegt das Feedback in syncBackendIfNeeded().
   */
  const setStepsAndPersist = useCallback(
    (nextSteps: number, opts?: { forceSync?: boolean }) => {
      const prev = stepsRef.current;
      const g = goalRef.current;

      // UI und Ref aktualisieren.
      setSteps(nextSteps);
      stepsRef.current = nextSteps;

      // Lokal speichern (best effort).
      Promise.all([
        AsyncStorage.setItem(STORAGE_DAY_KEY, dayKeyRef.current),
        AsyncStorage.setItem(STORAGE_STEPS_KEY, String(nextSteps)),
      ]).catch(() => {});

      const uid = auth.currentUser?.uid;
      const goalCrossed = Boolean(uid && goalReadyRef.current && prev < g && nextSteps >= g);
      const force = Boolean(opts?.forceSync || goalCrossed);

      // Backend-Sync (best effort).
      syncBackendIfNeeded(nextSteps, force).catch(() => {});
    },
    []
  );

  /**
   * Pull-to-refresh:
   * - Offline: freundlich melden und abbrechen
   * - Online: Goal, Weekly, Streak neu laden
   */
  const onRefresh = useCallback(async () => {
    setRefreshing(true);

    try {
      if (!isOnline) {
        maybeShowOfflineToast("Aktualisieren ist offline nicht möglich. Bitte später erneut versuchen.");
        return;
      }

      const g = await loadGoal();
      await Promise.all([loadWeeklyData(g), loadStreak()]);
    } finally {
      setRefreshing(false);
    }
  }, [isOnline, loadGoal, loadWeeklyData, loadStreak, maybeShowOfflineToast]);

  /**
   * Lädt den heutigen Schrittstand aus dem lokalen Storage.
   * - Wenn der Tag gewechselt hat oder Werte ungültig sind: Reset auf 0.
   */
  const loadTodayFromStorage = useCallback(async () => {
    const todayKey = getDayKey(new Date());
    dayKeyRef.current = todayKey;
    startOfDayRef.current = getStartOfDay(new Date());

    const [storedDayKey, storedSteps] = await Promise.all([
      AsyncStorage.getItem(STORAGE_DAY_KEY),
      AsyncStorage.getItem(STORAGE_STEPS_KEY),
    ]);

    if (storedDayKey === todayKey && storedSteps) {
      const parsed = Number(storedSteps);
      if (Number.isFinite(parsed)) {
        setSteps(parsed);
        stepsRef.current = parsed;
        return;
      }
    }

    // Reset für neuen Tag oder ungültige Daten.
    setSteps(0);
    stepsRef.current = 0;

    await Promise.all([
      AsyncStorage.setItem(STORAGE_DAY_KEY, todayKey),
      AsyncStorage.setItem(STORAGE_STEPS_KEY, "0"),
    ]);
  }, []);

  /**
   * Prüft, ob ein Tageswechsel passiert ist.
   * Wenn ja:
   * - lokale Refs resetten
   * - Schritte auf 0 setzen (lokal)
   * - Backend-Sync nur dann versuchen, wenn online
   */
  const checkMidnightResetIfNeeded = useCallback(async () => {
    const nowKey = getDayKey(new Date());
    if (nowKey === dayKeyRef.current) return;

    dayKeyRef.current = nowKey;
    startOfDayRef.current = getStartOfDay(new Date());
    lastSensorStepsRef.current = null;
    lastSystemStepsRef.current = null;
    lastSystemChangedMsRef.current = 0;

    // Tageswechsel: lokal resetten.
    setStepsAndPersist(0, { forceSync: true });

    // Online: Daten neu laden.
    const g = await loadGoal();
    loadWeeklyData(g).catch(() => {});
    loadStreak().catch(() => {});
  }, [loadGoal, loadStreak, loadWeeklyData, setStepsAndPersist]);

  /**
   * Backend Sync:
   * - Drosselung über Zeit und Step-Delta
   * - Offline: sofort abbrechen (freundlich, gedrosselt)
   * - lastSyncAt / lastSyncedSteps werden erst nach erfolgreichem Sync gesetzt
   */
  const syncBackendIfNeeded = useCallback(
    async (currentSteps: number, force = false) => {
      const uid = auth.currentUser?.uid;
      if (!uid) return;

      if (!isOnline) {
        maybeShowOfflineToast("Deine Schritte werden lokal gespeichert und später synchronisiert.");
        return;
      }

      const nowMs = Date.now();
      const msSinceLast = nowMs - lastSyncAtMsRef.current;
      const stepDelta = currentSteps - lastSyncedStepsRef.current;

      const shouldSync = force || msSinceLast >= SYNC_INTERVAL_MS || stepDelta >= SYNC_MIN_STEP_DELTA;
      if (!shouldSync) return;

      try {
        /**
         * 1) Daily Steps + Goal-Reached Detection:
         * upsertDailyStepsAndDetectGoal soll atomar den Tageswert speichern und erkennen,
         * ob goalReached von false auf true gewechselt ist.
         */
        if (goalReadyRef.current) {
          const res = await upsertDailyStepsAndDetectGoal(uid, currentSteps, goalRef.current);
          if (res.goalJustReached) {
            await playDailyGoalReachedFeedback();
            showToast({
              type: "success",
              title: "Tagesziel erreicht",
              message: `Du hast ${goalRef.current.toLocaleString("de-DE")} Schritte geschafft.`,
            });
          }
        }

        /**
         * 2) Highscore:
         * Transaction-safe Update, damit Race Conditions vermieden werden.
         */
        await updateHighscoreIfBetter(uid, currentSteps);

        /**
         * 3) Achievements:
         * Unlocks per arrayUnion, am besten ebenfalls robust (idealerweise via Transaction/Union).
         */
        const ach = await unlockAchievementsIfNeeded(uid, currentSteps);

        if (ach.unlocked.length > 0) {
          // Bevorzugt Titel, sonst IDs.
          const names =
            (ach as any).unlockedTitles &&
            Array.isArray((ach as any).unlockedTitles) &&
            (ach as any).unlockedTitles.length > 0
              ? (ach as any).unlockedTitles
              : ach.unlocked;

          const shown = names.slice(0, 3);
          const rest = names.length - shown.length;

          showToast({
            type: "success",
            title: "Erfolg freigeschaltet",
            message:
              names.length === 1
                ? String(shown[0])
                : rest > 0
                  ? `${shown.join(" · ")}  +${rest} weitere`
                  : shown.join(" · "),
          });
        }

        /**
         * Nach erfolgreichem Sync:
         * Drosselungsmarker setzen, damit nicht permanent geschrieben wird.
         */
        lastSyncAtMsRef.current = nowMs;
        lastSyncedStepsRef.current = currentSteps;

        /**
         * UI-Daten nachladen (best effort).
         * Achtung: Diese Reads werden auch nur online ausgeführt (über loadWeeklyData/loadStreak).
         */
        loadWeeklyData(goalRef.current).catch(() => {});
        loadStreak().catch(() => {});
      } catch {
        // Fehler abfangen, damit die App nicht abstürzt.
        // Optional könnte man hier einmalig einen Toast zeigen, aber nicht bei jedem Sync-Versuch.
      }
    },
    [isOnline, loadStreak, loadWeeklyData, maybeShowOfflineToast, showToast]
  );

  /**
   * Stoppt Sensoren und Timer sauber.
   */
  const stopSensors = useCallback(() => {
    pedometerSubRef.current?.remove();
    pedometerSubRef.current = null;

    if (pollingTimerRef.current) {
      clearInterval(pollingTimerRef.current);
      pollingTimerRef.current = null;
    }
  }, []);

  /**
   * Startet watchStepCount (inkrementell via Delta).
   * - Plausibilitätschecks verhindern Sprünge und negative Deltas.
   */
  const startWatchStepCount = useCallback(async () => {
    pedometerSubRef.current?.remove();

    pedometerSubRef.current = Pedometer.watchStepCount((result) => {
      lastAnyUpdateMsRef.current = Date.now();

      if (lastSensorStepsRef.current === null) {
        lastSensorStepsRef.current = result.steps;
        return;
      }

      const delta = result.steps - lastSensorStepsRef.current;
      lastSensorStepsRef.current = result.steps;

      // Negative Werte oder unrealistische Sprünge ignorieren.
      if (delta <= 0 || delta > 5000) return;

      const next = stepsRef.current + delta;
      setStepsAndPersist(next);
    });
  }, [setStepsAndPersist]);

  /**
   * Startet die Subscription neu (z. B. nach Hintergrund/Foreground Wechsel).
   */
  const restartPedometerSubscription = useCallback(async () => {
    lastAnyUpdateMsRef.current = Date.now();
    await startWatchStepCount();
  }, [startWatchStepCount]);

  /**
   * Stellt sicher, dass der Pedometer verfügbar ist und Permission vorhanden ist.
   */
  const ensurePedometerPermission = useCallback(async () => {
    const available = await Pedometer.isAvailableAsync();
    if (!available) {
      Alert.alert(
        "Schrittzähler nicht verfügbar",
        "Dein Gerät unterstützt den Schrittzähler möglicherweise nicht."
      );
      return false;
    }

    const perm = await Pedometer.requestPermissionsAsync();
    if (!perm.granted) {
      Alert.alert("Berechtigung fehlt", "Bitte erlaube den Zugriff auf körperliche Aktivität.");
      return false;
    }

    return true;
  }, []);

  /**
   * Entscheidet, ob ein iOS-Systemwert akzeptiert werden soll.
   * - Nur übernehmen, wenn größer als unser lokaler Wert.
   * - Wenn der Systemwert lange nicht verändert wurde, wird er als veraltet betrachtet.
   */
  const shouldAcceptSystemValue = useCallback((systemSteps: number, nowMs: number) => {
    const current = stepsRef.current;
    if (systemSteps <= current) return false;

    if (lastSystemStepsRef.current === systemSteps) {
      const msStale = nowMs - lastSystemChangedMsRef.current;
      if (msStale > 20_000) return false;
    } else {
      lastSystemStepsRef.current = systemSteps;
      lastSystemChangedMsRef.current = nowMs;
    }

    return true;
  }, []);

  /**
   * Poll Loop:
   * - Tageswechsel prüfen
   * - Bei zu langer Stille: Subscription neu starten
   * - iOS: Systemwert gelegentlich nachziehen
   */
  const poll = useCallback(async () => {
    await checkMidnightResetIfNeeded();

    const nowMs = Date.now();

    // Wenn zu lange kein Update kam, Subscription erneuern.
    if (nowMs - lastAnyUpdateMsRef.current > RESUBSCRIBE_AFTER_MS) {
      lastAnyUpdateMsRef.current = nowMs;
      await startWatchStepCount();
    }

    // iOS: Systemwert nachziehen (History).
    if (Platform.OS === "ios") {
      try {
        const res = await Pedometer.getStepCountAsync(startOfDayRef.current, new Date());
        if (typeof res?.steps === "number" && shouldAcceptSystemValue(res.steps, nowMs)) {
          setStepsAndPersist(res.steps);
          lastAnyUpdateMsRef.current = nowMs;
        }
      } catch {
        // Ignorieren: keine Crashes
      }
    }
  }, [checkMidnightResetIfNeeded, setStepsAndPersist, shouldAcceptSystemValue, startWatchStepCount]);

  /**
   * Startet Sensoren + Polling Timer.
   */
  const start = useCallback(async () => {
    const ok = await ensurePedometerPermission();
    if (!ok) return;

    await startWatchStepCount();

    if (pollingTimerRef.current) clearInterval(pollingTimerRef.current);

    pollingTimerRef.current = setInterval(() => {
      poll().catch(() => {});
    }, POLL_INTERVAL_MS);

    poll().catch(() => {});
  }, [ensurePedometerPermission, poll, startWatchStepCount]);

  /**
   * Fokus-Refresh:
   * Beim Betreten des Tabs Goal/Weekly/Streak neu laden (nur online sinnvoll).
   */
  useFocusEffect(
    useCallback(() => {
      (async () => {
        if (!isOnline) return;
        const g = await loadGoal();
        await Promise.all([loadWeeklyData(g), loadStreak()]);
      })().catch(() => {});
    }, [isOnline, loadGoal, loadWeeklyData, loadStreak])
  );

  /**
   * Initialer Start:
   * - lokale Steps laden
   * - Goal/Weekly/Streak laden
   * - Sensoren starten
   */
  useEffect(() => {
    (async () => {
      await loadTodayFromStorage();

      const g = await loadGoal();
      await Promise.all([loadWeeklyData(g), loadStreak()]);

      await start();
    })().catch(() => {});

    return () => stopSensors();
  }, [loadGoal, loadStreak, loadTodayFromStorage, loadWeeklyData, start, stopSensors]);

  /**
   * AppState Handling:
   * Wenn App in den Vordergrund kommt:
   * - Pedometer Subscription neu starten
   * - Goal/Weekly/Streak neu laden (online)
   * - Android: Health Connect Wert nachziehen (kann auch offline funktionieren, je nach API/Permissions)
   */
  useEffect(() => {
    let prevState: AppStateStatus = AppState.currentState;

    const sub = AppState.addEventListener("change", (nextState) => {
      const wasBackground = prevState === "inactive" || prevState === "background";
      const isActive = nextState === "active";

      if (wasBackground && isActive) {
        restartPedometerSubscription().catch(() => {});

        if (isOnline) {
          loadGoal()
            .then((g) => {
              loadWeeklyData(g).catch(() => {});
              loadStreak().catch(() => {});
            })
            .catch(() => {});
        }

        if (Platform.OS === "android") {
          readTodayStepsFromHealthConnect()
            .then((hcSteps) => {
              if (typeof hcSteps === "number" && hcSteps > stepsRef.current) {
                setStepsAndPersist(hcSteps);
              }
            })
            .catch(() => {});
        }
      }

      prevState = nextState;
    });

    return () => sub.remove();
  }, [isOnline, loadGoal, loadStreak, loadWeeklyData, restartPedometerSubscription, setStepsAndPersist]);

  return (
    <ScrollView
      style={styles.container}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      <View style={styles.headerSpacer} />
      <Text style={styles.appTitle}>StepQuest</Text>

      {/* Optionaler Offline-Hinweis im UI (nicht zwingend, aber benutzerfreundlich) */}
      {!isOnline && (
        <View style={styles.offlineBanner}>
          <Ionicons name="cloud-offline-outline" size={16} color="#0f172a" />
          <Text style={styles.offlineBannerText}>Offline: Daten werden lokal gespeichert</Text>
        </View>
      )}

      {showBatteryHint && (
        <View style={styles.hintCard}>
          <View style={styles.hintHeader}>
            <Text style={styles.hintTitle}>Hinweis zur Schrittzählung</Text>
            <TouchableOpacity onPress={() => setShowBatteryHint(false)} hitSlop={10}>
              <Ionicons name="close" size={18} color="#334155" />
            </TouchableOpacity>
          </View>
          <Text style={styles.hintText}>
            Auf manchen Android-Geräten können Akkuoptimierung oder Stromsparmodus die Sensor-Updates drosseln.
          </Text>
        </View>
      )}

      <LinearGradient colors={["#5b72ff", "#8b5cf6"]} style={styles.mainCard}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardLabel}>Heutige Schritte</Text>
          <Ionicons name="stats-chart" size={20} color="white" style={{ opacity: 0.8 }} />
        </View>

        <Text style={styles.stepNumber}>{steps.toLocaleString("de-DE")}</Text>
        <Text style={styles.goalText}>von {goal.toLocaleString("de-DE")} Schritten</Text>

        <View style={styles.progressContainer}>
          <View style={styles.progressBarBg}>
            <View style={[styles.progressBarFill, { width: `${progress * 100}%` }]} />
          </View>
          <Text style={styles.progressPercent}>{Math.round(progress * 100)}% erreicht</Text>
        </View>
      </LinearGradient>

      <View style={styles.statsRow}>
        <View style={styles.miniCard}>
          <View style={[styles.miniIconBg, { backgroundColor: "#eff6ff" }]}>
            <Ionicons name="locate" size={18} color="#3b82f6" />
          </View>
          <Text style={styles.miniValue}>{Math.round(progress * 100)}%</Text>
          <Text style={styles.miniLabel}>Ziel Fortschritt</Text>
        </View>

        <View style={styles.miniCard}>
          <View style={[styles.miniIconBg, { backgroundColor: "#fff7ed" }]}>
            <Ionicons name="flame" size={18} color="#f97316" />
          </View>
          <Text style={styles.miniValue}>{streakDays} Tage</Text>
          <Text style={styles.miniLabel}>Serie</Text>
        </View>
      </View>

      <Text style={styles.sectionTitle}>Wochenübersicht</Text>
      <View style={styles.weeklyCard}>
        <View style={StyleSheet.absoluteFill}>
          <View style={styles.gridLineTop} />
          <View style={styles.gridLineMiddle} />
          <View style={styles.gridLineBottom} />
        </View>

        <View style={styles.chartContainer}>
          {weekLabels.map((day, i) => {
            const heightVal = Math.max(weeklyHeights[i] || 0, 5);
            const isSelected = selectedBarIndex === i;
            const rawSteps = weeklySteps[i] || 0;

            const barColor = weeklyHeights[i] >= 95 ? "#10b981" : "#8b5cf6";

            return (
              <TouchableOpacity
                key={i}
                style={styles.barColumn}
                activeOpacity={0.7}
                onPress={() => setSelectedBarIndex(isSelected ? null : i)}
              >
                {isSelected && (
                  <View style={styles.tooltipContainer}>
                    <Text style={styles.tooltipText}>{rawSteps.toLocaleString("de-DE")}</Text>
                    <View style={styles.tooltipArrow} />
                  </View>
                )}

                <View style={styles.barTrack}>
                  <View
                    style={[
                      styles.barFill,
                      {
                        height: `${heightVal}%`,
                        backgroundColor: barColor,
                        opacity: isSelected ? 1 : 0.85,
                      },
                    ]}
                  />
                </View>
                <Text style={[styles.dayLabel, isSelected && styles.dayLabelSelected]}>{day}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      <View style={{ height: 40 }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#fcfcfc" },
  headerSpacer: { height: 60 },
  appTitle: { fontSize: 28, fontWeight: "900", color: "#1e293b", marginLeft: 22, marginBottom: 10 },

  offlineBanner: {
    marginHorizontal: 20,
    marginBottom: 10,
    backgroundColor: "#fff",
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  offlineBannerText: { color: "#0f172a", fontWeight: "700", fontSize: 12 },

  hintCard: {
    marginHorizontal: 20,
    marginBottom: 10,
    backgroundColor: "white",
    borderRadius: 18,
    padding: 14,
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  hintHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 },
  hintTitle: { fontSize: 14, fontWeight: "800", color: "#0f172a" },
  hintText: { fontSize: 13, color: "#64748b", lineHeight: 18 },

  mainCard: { marginHorizontal: 20, borderRadius: 24, padding: 20, marginBottom: 20 },
  cardHeader: { flexDirection: "row", justifyContent: "space-between", marginBottom: 8 },
  cardLabel: { color: "rgba(255,255,255,0.9)", fontSize: 14, fontWeight: "600" },
  stepNumber: { fontSize: 42, fontWeight: "900", color: "white", marginBottom: 2, textAlign: "center" },
  goalText: { color: "rgba(255,255,255,0.8)", fontSize: 13, marginBottom: 18, textAlign: "center" },
  progressContainer: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  progressBarBg: { flex: 1, height: 8, backgroundColor: "rgba(255,255,255,0.2)", borderRadius: 4, marginRight: 10 },
  progressBarFill: { height: 8, backgroundColor: "white", borderRadius: 4 },
  progressPercent: { color: "white", fontWeight: "700", fontSize: 12 },

  statsRow: { flexDirection: "row", justifyContent: "space-between", marginHorizontal: 20, marginBottom: 20 },
  miniCard: {
    flex: 0.48,
    backgroundColor: "white",
    padding: 16,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "#f1f5f9",
    alignItems: "center",
  },
  miniIconBg: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", marginBottom: 8 },
  miniValue: { fontSize: 16, fontWeight: "800", color: "#1e293b", marginBottom: 2 },
  miniLabel: { fontSize: 12, color: "#64748b", fontWeight: "500" },

  sectionTitle: { fontSize: 18, fontWeight: "700", color: "#1e293b", marginLeft: 22, marginBottom: 12 },

  weeklyCard: {
    marginHorizontal: 20,
    backgroundColor: "white",
    padding: 20,
    paddingTop: 30,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: "#f1f5f9",
    position: "relative",
  },
  gridLineTop: {
    position: "absolute",
    top: 30,
    left: 20,
    right: 20,
    height: 1,
    backgroundColor: "#e2e8f0",
    borderStyle: "dashed",
  },
  gridLineMiddle: {
    position: "absolute",
    top: 105,
    left: 20,
    right: 20,
    height: 1,
    backgroundColor: "#f1f5f9",
  },
  gridLineBottom: {
    position: "absolute",
    bottom: 40,
    left: 20,
    right: 20,
    height: 1,
    backgroundColor: "#e2e8f0",
  },

  chartContainer: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", height: 150 },
  barColumn: { alignItems: "center", flex: 1, zIndex: 10 },
  barTrack: { width: 10, height: "100%", backgroundColor: "transparent", justifyContent: "flex-end" },
  barFill: { width: "100%", borderRadius: 4 },
  dayLabel: { marginTop: 8, fontSize: 12, color: "#94a3b8", fontWeight: "600" },
  dayLabelSelected: { color: "#5b72ff", fontWeight: "800" },

  tooltipContainer: {
    position: "absolute",
    top: -28,
    backgroundColor: "#1e293b",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    alignItems: "center",
    zIndex: 20,
    minWidth: 40,
  },
  tooltipText: { color: "white", fontSize: 10, fontWeight: "700" },
  tooltipArrow: {
    width: 0,
    height: 0,
    backgroundColor: "transparent",
    borderStyle: "solid",
    borderLeftWidth: 4,
    borderRightWidth: 4,
    borderTopWidth: 4,
    borderLeftColor: "transparent",
    borderRightColor: "transparent",
    borderTopColor: "#1e293b",
    marginTop: -1,
  },
});
