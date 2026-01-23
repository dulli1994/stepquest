import { Ionicons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { LinearGradient } from "expo-linear-gradient";
import * as Location from "expo-location";
import { useFocusEffect } from "expo-router";
import { Pedometer } from "expo-sensors";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import { useToast } from "../../src/components/ToastProvider";
import { unlockAchievementsIfNeeded } from "../../src/services/achievements";
import {
  getCurrentStreak,
  getDailyGoal,
  getWeeklySteps,
  updateHighscoreIfBetter,
  upsertDailyStepsAndDetectGoal,
} from "../../src/services/db";
import { playDailyGoalReachedFeedback } from "../../src/services/feedback";
import { auth } from "../../src/services/firebase";

/**
 * Lokale Cache Keys (Offline-freundlich)
 */
const STORAGE_DAY_KEY = "stepquest.today.dayKey";
const STORAGE_STEPS_KEY = "stepquest.today.steps";
const STORAGE_GOAL_KEY = "stepquest.today.cachedGoal";

/**
 * Settings Keys (müssen zu Profil-Switches passen!)
 * Profil sollte diese Keys setzen:
 * - stepquest.settings.gpsEnabled (boolean)
 * - stepquest.settings.pedometerEnabled (boolean)
 */
const STORAGE_GPS_ENABLED_KEY = "stepquest.settings.gpsEnabled";
const STORAGE_PEDOMETER_ENABLED_KEY = "stepquest.settings.pedometerEnabled";

/**
 * Haversine-Distanz in KM
 */
function getDistanceFromLatLonInKm(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371; // Erdradius km
  const dLat = deg2rad(lat2 - lat1);
  const dLon = deg2rad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(deg2rad(lat1)) *
      Math.cos(deg2rad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function deg2rad(deg: number) {
  return deg * (Math.PI / 180);
}

function getDayKey(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function getStartOfDay(d: Date) {
  const start = new Date(d);
  start.setHours(0, 0, 0, 0);
  return start;
}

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

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

export default function Home() {
  const { showToast } = useToast();

  /**
   * Online-State (best effort)
   */
  const [isOnline, setIsOnline] = useState(true);

  /**
   * Settings aus Profil (lokal):
   */
  const [gpsEnabled, setGpsEnabled] = useState(true);
  const [pedometerEnabled, setPedometerEnabled] = useState(true);

  /**
   * UI State
   */
  const [steps, setSteps] = useState(0);
  const [showBatteryHint, setShowBatteryHint] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  /**
   * GPS / Training State
   */
  const [isTracking, setIsTracking] = useState(false);
  const [gpsData, setGpsData] = useState<{ speed: number; distance: number; accuracy: number } | null>(null);

  // GPS Refs
  const gpsSubscriptionRef = useRef<Location.LocationSubscription | null>(null);
  const lastLocationRef = useRef<{ lat: number; lon: number } | null>(null);
  const totalDistanceRef = useRef(0);

  /**
   * Weekly Data
   */
  const [weeklySteps, setWeeklySteps] = useState<number[]>([0, 0, 0, 0, 0, 0, 0]);
  const [weeklyHeights, setWeeklyHeights] = useState<number[]>([0, 0, 0, 0, 0, 0, 0]);
  const [weekLabels, setWeekLabels] = useState<string[]>(getLast7DaysLabels());
  const [selectedBarIndex, setSelectedBarIndex] = useState<number | null>(null);

  /**
   * Streak & Goal
   */
  const [streakDays, setStreakDays] = useState(0);
  const [goal, setGoal] = useState(10000);

  const goalRef = useRef(10000);
  const goalReadyRef = useRef(false);

  /**
   * Refs für Steps/Day
   */
  const stepsRef = useRef(0);
  const dayKeyRef = useRef<string>(getDayKey(new Date()));
  const startOfDayRef = useRef<Date>(getStartOfDay(new Date()));

  /**
   * Pedometer Refs
   */
  const pedometerSubRef = useRef<{ remove: () => void } | null>(null);
  const pollingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastSensorStepsRef = useRef<number | null>(null);
  const lastAnyUpdateMsRef = useRef<number>(Date.now());
  const lastSystemStepsRef = useRef<number | null>(null);
  const lastSystemChangedMsRef = useRef<number>(0);
  const lastSyncedStepsRef = useRef(0);
  const lastSyncAtMsRef = useRef(0);
  const lastOfflineToastMsRef = useRef(0);

  /**
   * Sync Parameter
   */
  const SYNC_INTERVAL_MS = 30_000;
  const SYNC_MIN_STEP_DELTA = 300;
  const POLL_INTERVAL_MS = 2_000;

  /**
   * Progress
   */
  const progress = useMemo(() => Math.min(steps / Math.max(1, goal), 1), [steps, goal]);

  const totalWeeklySteps = weeklySteps.reduce((acc, curr) => acc + curr, 0);
  const totalWeeklyKm = (totalWeeklySteps * 0.00075).toFixed(1).replace(".", ",");

  /**
   * Settings laden (lokal).
   * Default: true, falls Key nicht gesetzt ist.
   */
  const loadLocalSettings = useCallback(async () => {
    try {
      const [gpsRaw, pedoRaw] = await Promise.all([
        AsyncStorage.getItem(STORAGE_GPS_ENABLED_KEY),
        AsyncStorage.getItem(STORAGE_PEDOMETER_ENABLED_KEY),
      ]);

      // Wenn noch nichts gesetzt: true (Default)
      const gps = gpsRaw == null ? true : gpsRaw === "true";
      const pedo = pedoRaw == null ? true : pedoRaw === "true";

      setGpsEnabled(gps);
      setPedometerEnabled(pedo);
    } catch {
      // Best effort: wenn AsyncStorage spinnt, lassen wir alles enabled
      setGpsEnabled(true);
      setPedometerEnabled(true);
    }
  }, []);

  /**
   * Offline Toast drosseln (nicht spammen)
   */
  const maybeShowOfflineToast = useCallback(
    (message: string) => {
      const now = Date.now();
      if (now - lastOfflineToastMsRef.current < 10_000) return;
      lastOfflineToastMsRef.current = now;
      showToast({ type: "info", title: "Keine Internetverbindung", message });
    },
    [showToast]
  );

  /**
   * GPS Tracking starten (nur wenn im Profil erlaubt)
   */
  const startGpsTracking = useCallback(async () => {
    if (isTracking) return;

    if (!gpsEnabled) {
      showToast({
        type: "info",
        title: "GPS deaktiviert",
        message: "Aktiviere GPS im Profil, um Strecken zu tracken.",
      });
      return;
    }

    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== "granted") {
      Alert.alert("GPS", "Zugriff auf Standort verweigert. Bitte in den Einstellungen erlauben.");
      return;
    }

    // Reset
    totalDistanceRef.current = 0;
    lastLocationRef.current = null;
    setGpsData(null);
    setIsTracking(true);

    try {
      const sub = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.High,
          timeInterval: 1000,
          distanceInterval: 2, // weniger “zittern”
        },
        (location) => {
          const { latitude, longitude, speed, accuracy } = location.coords;

          if (lastLocationRef.current) {
            const dist = getDistanceFromLatLonInKm(
              lastLocationRef.current.lat,
              lastLocationRef.current.lon,
              latitude,
              longitude
            );

            // Plausibilitätscheck gegen GPS Noise
            if (dist > 0.002 && dist < 0.5) {
              totalDistanceRef.current += dist;
            }
          }

          lastLocationRef.current = { lat: latitude, lon: longitude };

          setGpsData({
            speed: speed && speed > 0 ? speed * 3.6 : 0, // km/h
            distance: totalDistanceRef.current, // km
            accuracy: accuracy || 0,
          });
        }
      );

      gpsSubscriptionRef.current = sub;
    } catch {
      Alert.alert("GPS", "GPS konnte nicht gestartet werden.");
      setIsTracking(false);
      setGpsData(null);
    }
  }, [gpsEnabled, isTracking, showToast]);

  /**
   * GPS Tracking stoppen
   */
  const stopGpsTracking = useCallback(() => {
    if (gpsSubscriptionRef.current) {
      gpsSubscriptionRef.current.remove();
      gpsSubscriptionRef.current = null;
    }
    setIsTracking(false);
    setGpsData(null);
    lastLocationRef.current = null;
    totalDistanceRef.current = 0;
  }, []);

  /**
   * Netzwerkstatus beobachten
   */
  useEffect(() => {
    let alive = true;

    NetInfo.fetch()
      .then((state) => {
        if (!alive) return;
        setIsOnline((state.isInternetReachable ?? state.isConnected ?? true) === true);
      })
      .catch(() => {});

    const unsub = NetInfo.addEventListener((state) => {
      if (!alive) return;
      setIsOnline((state.isInternetReachable ?? state.isConnected ?? true) === true);
    });

    return () => {
      alive = false;
      unsub();
    };
  }, []);

  /**
   * Goal laden (cached -> online)
   */
  const loadGoal = useCallback(
    async (): Promise<number> => {
      const uid = auth.currentUser?.uid;

      if (!uid) {
        goalReadyRef.current = false;
        goalRef.current = 10000;
        setGoal(10000);
        return 10000;
      }

      // zuerst lokal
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
      } catch {}

      // offline: cached reicht
      if (!isOnline) {
        goalReadyRef.current = true;
        return goalRef.current;
      }

      // online: aus Firestore
      try {
        const gRaw = await getDailyGoal(uid);
        const g = clamp(Math.round(gRaw), 100, 50000);
        goalRef.current = g;
        setGoal(g);
        goalReadyRef.current = true;
        AsyncStorage.setItem(STORAGE_GOAL_KEY, String(g)).catch(() => {});
        return g;
      } catch {
        goalReadyRef.current = true;
        return goalRef.current;
      }
    },
    [isOnline]
  );

  const loadStreak = useCallback(async () => {
    const uid = auth.currentUser?.uid;
    if (!uid || !isOnline) return;
    try {
      const s = await getCurrentStreak(uid);
      setStreakDays(s);
    } catch {}
  }, [isOnline]);

  const loadWeeklyData = useCallback(
    async (goalForCalc = goalRef.current) => {
      const uid = auth.currentUser?.uid;
      if (!uid || !isOnline) return;
      try {
        const data = await getWeeklySteps(uid);
        setWeeklySteps(data);

        const mappedHeights = data.map((s: number) => {
          const p = (s / Math.max(1, goalForCalc)) * 100;
          return p > 100 ? 100 : p;
        });

        setWeeklyHeights(mappedHeights);
        setWeekLabels(getLast7DaysLabels());
      } catch {}
    },
    [isOnline]
  );

  /**
   * Backend Sync (best effort)
   */
  const syncBackendIfNeeded = useCallback(
    async (currentSteps: number, force = false) => {
      const uid = auth.currentUser?.uid;
      if (!uid) return;

      if (!isOnline) {
        maybeShowOfflineToast("Deine Schritte werden lokal gespeichert.");
        return;
      }

      const nowMs = Date.now();
      const msSinceLast = nowMs - lastSyncAtMsRef.current;
      const stepDelta = currentSteps - lastSyncedStepsRef.current;

      const shouldSync = force || msSinceLast >= SYNC_INTERVAL_MS || stepDelta >= SYNC_MIN_STEP_DELTA;
      if (!shouldSync) return;

      try {
        if (goalReadyRef.current) {
          const res = await upsertDailyStepsAndDetectGoal(uid, currentSteps, goalRef.current);
          if (res.goalJustReached) {
            await playDailyGoalReachedFeedback();
            await AsyncStorage.setItem("stepquest.buddy_reward_pending", "true");
            showToast({
              type: "success",
              title: "Tagesziel erreicht",
              message: `Du hast ${goalRef.current} Schritte geschafft.`,
            });
          }
        }

        await updateHighscoreIfBetter(uid, currentSteps);

        const ach = await unlockAchievementsIfNeeded(uid, currentSteps);
        if (ach.unlocked.length > 0) {
          const names =
            (ach as any).unlockedTitles && Array.isArray((ach as any).unlockedTitles)
              ? (ach as any).unlockedTitles
              : ach.unlocked;
          showToast({ type: "success", title: "Erfolg freigeschaltet", message: names.join(" · ") });
        }

        lastSyncAtMsRef.current = nowMs;
        lastSyncedStepsRef.current = currentSteps;

        loadWeeklyData(goalRef.current).catch(() => {});
        loadStreak().catch(() => {});
      } catch {
        // best effort
      }
    },
    [isOnline, loadStreak, loadWeeklyData, maybeShowOfflineToast, showToast]
  );

  /**
   * Steps setzen + lokal speichern + ggf. syncen
   */
  const setStepsAndPersist = useCallback(
    (nextSteps: number, opts?: { forceSync?: boolean }) => {
      const prev = stepsRef.current;
      const g = goalRef.current;

      setSteps(nextSteps);
      stepsRef.current = nextSteps;

      Promise.all([
        AsyncStorage.setItem(STORAGE_DAY_KEY, dayKeyRef.current),
        AsyncStorage.setItem(STORAGE_STEPS_KEY, String(nextSteps)),
      ]).catch(() => {});

      const uid = auth.currentUser?.uid;
      const goalCrossed = Boolean(uid && goalReadyRef.current && prev < g && nextSteps >= g);
      const force = Boolean(opts?.forceSync || goalCrossed);

      syncBackendIfNeeded(nextSteps, force).catch(() => {});
    },
    [syncBackendIfNeeded]
  );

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

    setSteps(0);
    stepsRef.current = 0;

    await Promise.all([
      AsyncStorage.setItem(STORAGE_DAY_KEY, todayKey),
      AsyncStorage.setItem(STORAGE_STEPS_KEY, "0"),
    ]);
  }, []);

  const checkMidnightResetIfNeeded = useCallback(async () => {
    const nowKey = getDayKey(new Date());
    if (nowKey === dayKeyRef.current) return;

    dayKeyRef.current = nowKey;
    startOfDayRef.current = getStartOfDay(new Date());
    lastSensorStepsRef.current = null;
    lastSystemStepsRef.current = null;
    lastSystemChangedMsRef.current = 0;

    setStepsAndPersist(0, { forceSync: true });

    const g = await loadGoal();
    loadWeeklyData(g).catch(() => {});
    loadStreak().catch(() => {});
  }, [loadGoal, loadStreak, loadWeeklyData, setStepsAndPersist]);

  /**
   * Pedometer: Subscriptions stoppen
   */
  const stopSensors = useCallback(() => {
    pedometerSubRef.current?.remove();
    pedometerSubRef.current = null;

    if (pollingTimerRef.current) {
      clearInterval(pollingTimerRef.current);
      pollingTimerRef.current = null;
    }
  }, []);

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

      // Noise / Sprünge abfangen
      if (delta <= 0 || delta > 5000) return;

      const next = stepsRef.current + delta;
      setStepsAndPersist(next);
    });
  }, [setStepsAndPersist]);

  const ensurePedometerPermission = useCallback(async () => {
    const available = await Pedometer.isAvailableAsync();
    if (!available) {
      showToast({
        type: "info",
        title: "Schrittzähler nicht verfügbar",
        message: "Dein Gerät unterstützt keinen Pedometer.",
      });
      return false;
    }

    const perm = await Pedometer.requestPermissionsAsync();
    if (!perm.granted) {
      showToast({
        type: "info",
        title: "Berechtigung fehlt",
        message: "Erlaube den Zugriff auf den Schrittzähler in den Systemeinstellungen.",
      });
      return false;
    }

    return true;
  }, [showToast]);

  /**
   * Pedometer starten (nur wenn im Profil erlaubt)
   */
  const start = useCallback(async () => {
    if (!pedometerEnabled) {
      // Kein Toast-Spam: nur einmal beim Start
      showToast({
        type: "info",
        title: "Schrittzähler deaktiviert",
        message: "Aktiviere den Schrittzähler im Profil, um Schritte automatisch zu erfassen.",
      });
      stopSensors();
      return;
    }

    const ok = await ensurePedometerPermission();
    if (!ok) return;

    await startWatchStepCount();

    if (pollingTimerRef.current) clearInterval(pollingTimerRef.current);
    pollingTimerRef.current = setInterval(() => {
      checkMidnightResetIfNeeded().catch(() => {});
    }, POLL_INTERVAL_MS);
  }, [checkMidnightResetIfNeeded, ensurePedometerPermission, pedometerEnabled, showToast, startWatchStepCount, stopSensors]);

  /**
   * Pull-to-refresh
   */
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (!isOnline) {
        maybeShowOfflineToast("Aktualisieren ist offline nicht möglich.");
        return;
      }
      const g = await loadGoal();
      await Promise.all([loadWeeklyData(g), loadStreak(), loadLocalSettings()]);
    } finally {
      setRefreshing(false);
    }
  }, [isOnline, loadGoal, loadLocalSettings, loadStreak, loadWeeklyData, maybeShowOfflineToast]);

  /**
   * Fokus-Refresh:
   * - Settings reloaden (falls Profil-Switches geändert wurden)
   * - Online: Daten refreshen
   */
  useFocusEffect(
    useCallback(() => {
      (async () => {
        await loadLocalSettings();

        if (!isOnline) return;

        const g = await loadGoal();
        await Promise.all([loadWeeklyData(g), loadStreak()]);
      })().catch(() => {});
    }, [isOnline, loadGoal, loadLocalSettings, loadWeeklyData, loadStreak])
  );

  /**
   * Initialer Load:
   * - Schritte aus Storage
   * - Goal laden
   * - Weekly/Streak laden
   * - Settings laden
   * - Pedometer starten (wenn enabled)
   */
  useEffect(() => {
    (async () => {
      await loadLocalSettings();
      await loadTodayFromStorage();

      const g = await loadGoal();
      await Promise.all([loadWeeklyData(g), loadStreak()]);

      await start();
    })().catch(() => {});

    return () => {
      stopSensors();
      stopGpsTracking();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Wenn Profil-Schalter Pedometer im laufenden Screen umlegt (Fokuswechsel),
   * starten/stoppen wir sauber:
   */
  useEffect(() => {
    // Wenn deaktiviert: Sensoren stoppen
    if (!pedometerEnabled) {
      stopSensors();
      return;
    }

    // Wenn aktiviert: versuchen zu starten (best effort)
    start().catch(() => {});
  }, [pedometerEnabled, start, stopSensors]);

  /**
   * UI
   */
  return (
    <ScrollView
      style={styles.container}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      <View style={styles.headerSpacer} />
      <Text style={styles.appTitle}>StepQuest</Text>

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
            Hintergrundzähler läuft. Starte das Training unten für präzises GPS-Tracking.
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
                      { height: `${heightVal}%`, backgroundColor: barColor, opacity: isSelected ? 1 : 0.85 },
                    ]}
                  />
                </View>

                <Text style={[styles.dayLabel, isSelected && styles.dayLabelSelected]}>{day}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <View style={styles.weeklyFooter}>
          <Ionicons name="navigate-circle-outline" size={20} color="#64748b" />
          <Text style={styles.weeklyFooterText}>
            Gesamtstrecke (Woche): <Text style={styles.weeklyFooterValue}>{totalWeeklyKm} km</Text>
          </Text>
        </View>
      </View>

      {/* ✅ GPS Training Button jetzt ganz unten (halb sichtbar) */}
      <TouchableOpacity
        style={[styles.startTrainingButton, styles.peekButton]}
        onPress={() => {
          if (isTracking) stopGpsTracking();
          else startGpsTracking().catch(() => {});
        }}
        activeOpacity={0.9}
      >
        <LinearGradient
          colors={isTracking ? ["#ef4444", "#dc2626"] : ["#10b981", "#059669"]}
          style={styles.trainingGradient}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
        >
          <Ionicons name={isTracking ? "stop-circle" : "play-circle"} size={24} color="white" />
          <Text style={styles.trainingButtonText}>
            {isTracking ? "GPS Training beenden" : gpsEnabled ? "GPS Training starten" : "GPS im Profil aktivieren"}
          </Text>
        </LinearGradient>
      </TouchableOpacity>

      {/* etwas Platz, damit der halb sichtbare Button nicht komplett abgeschnitten ist */}
      <View style={{ height: 60 }} />

      {/* Live Dashboard Modal */}
      <Modal visible={isTracking} animationType="slide" presentationStyle="pageSheet">
        <View style={styles.modalContainer}>
          <Text style={styles.modalTitle}>Aktives Training</Text>
          <Text style={styles.modalSubtitle}>GPS Tracking läuft…</Text>

          <View style={styles.sensorDisplay}>
            {gpsData ? (
              <>
                <View style={styles.sensorRow}>
                  <Text style={styles.sensorLabel}>Geschwindigkeit:</Text>
                  <Text style={styles.sensorValue}>{gpsData.speed.toFixed(1)} km/h</Text>
                </View>

                <View style={styles.sensorRow}>
                  <Text style={styles.sensorLabel}>Distanz (GPS):</Text>
                  <Text style={styles.sensorValue}>{gpsData.distance.toFixed(2)} km</Text>
                </View>

                <View style={styles.sensorRow}>
                  <Text style={styles.sensorLabel}>Schritte:</Text>
                  <Text style={[styles.sensorValue, { color: "#5b72ff" }]}>{steps}</Text>
                </View>

                <View style={styles.sensorRow}>
                  <Text style={styles.sensorLabel}>Genauigkeit:</Text>
                  <Text style={styles.sensorValue}>+/- {gpsData.accuracy.toFixed(1)} m</Text>
                </View>
              </>
            ) : (
              <View style={styles.loadingContainer}>
                <ActivityIndicator size="large" color="#5b72ff" />
                <Text style={{ marginTop: 10, color: "#666" }}>Suche GPS Signal…</Text>
              </View>
            )}
          </View>

          <TouchableOpacity style={styles.stopButton} onPress={stopGpsTracking}>
            <Text style={styles.stopButtonText}>Training beenden</Text>
          </TouchableOpacity>
        </View>
      </Modal>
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
  progressBarBg: {
    flex: 1,
    height: 8,
    backgroundColor: "rgba(255,255,255,0.2)",
    borderRadius: 4,
    marginRight: 10,
  },
  progressBarFill: { height: 8, backgroundColor: "white", borderRadius: 4 },
  progressPercent: { color: "white", fontWeight: "700", fontSize: 12 },

  startTrainingButton: {
    marginHorizontal: 20,
    marginBottom: 20,
    shadowColor: "#10b981",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 5,
  },

  // ✅ NEU: macht den unteren Button “halb sichtbar”
  peekButton: {
    marginBottom: -28,
  },

  trainingGradient: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 16,
    borderRadius: 20,
    gap: 10,
  },
  trainingButtonText: { color: "white", fontWeight: "800", fontSize: 16 },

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
  miniIconBg: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
  },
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
  gridLineMiddle: { position: "absolute", top: 105, left: 20, right: 20, height: 1, backgroundColor: "#f1f5f9" },
  gridLineBottom: { position: "absolute", bottom: 40, left: 20, right: 20, height: 1, backgroundColor: "#e2e8f0" },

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

  weeklyFooter: {
    marginTop: 20,
    borderTopWidth: 1,
    borderTopColor: "#f1f5f9",
    paddingTop: 15,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  weeklyFooterText: { color: "#64748b", fontSize: 13, fontWeight: "500" },
  weeklyFooterValue: { color: "#1e293b", fontWeight: "800", fontSize: 14 },

  // Modal
  modalContainer: { flex: 1, paddingTop: 60, paddingHorizontal: 30, backgroundColor: "#f8fafc" },
  modalTitle: { fontSize: 24, fontWeight: "900", color: "#1e293b", textAlign: "center", marginBottom: 10 },
  modalSubtitle: { fontSize: 16, color: "#64748b", textAlign: "center", marginBottom: 40 },

  sensorDisplay: {
    backgroundColor: "white",
    padding: 30,
    borderRadius: 24,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 10,
    elevation: 2,
    marginBottom: 40,
  },
  sensorRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 15,
    borderBottomWidth: 1,
    borderBottomColor: "#f1f5f9",
    paddingBottom: 10,
  },
  sensorLabel: { fontSize: 16, color: "#64748b", fontWeight: "500" },
  sensorValue: { fontSize: 18, color: "#1e293b", fontWeight: "800" },

  loadingContainer: { alignItems: "center", padding: 20 },

  stopButton: {
    backgroundColor: "#ef4444",
    paddingVertical: 18,
    borderRadius: 20,
    alignItems: "center",
    shadowColor: "#ef4444",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 5,
  },
  stopButtonText: { color: "white", fontWeight: "800", fontSize: 16 },
});
