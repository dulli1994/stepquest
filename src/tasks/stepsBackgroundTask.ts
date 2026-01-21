import * as TaskManager from "expo-task-manager";
import * as BackgroundTask from "expo-background-task";
import { Pedometer } from "expo-sensors";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

import { auth } from "../services/firebase";
import { getDayKey, updateHighscoreIfBetter, upsertDailyStepsAndDetectGoal } from "../services/db";
import { unlockAchievementsIfNeeded } from "../services/achievements";
import { readTodayStepsFromHealthConnect } from "../services/healthConnect";

/**
 * Eindeutiger Task-Name.
 * Dieser Name muss stabil bleiben, da er für Registrierung und Ausführung verwendet wird.
 */
const TASK_NAME = "stepquest-background-steps-sync";

/**
 * Storage-Keys müssen zu Home.tsx passen.
 * Diese Werte bilden den lokalen "Heute-Stand" ab.
 */
const STORAGE_DAY_KEY = "stepquest.today.dayKey";
const STORAGE_STEPS_KEY = "stepquest.today.steps";

/**
 * Optionaler Cache für das Daily Goal (aus Home.tsx).
 * Damit kann der Background Task dailySteps sinnvoll schreiben, ohne jedes Mal Firestore zu lesen.
 */
const STORAGE_GOAL_KEY = "stepquest.today.cachedGoal";

/**
 * Drosselungs-Keys für den Background-Sync.
 * Damit reduzieren wir Firestore Writes im Hintergrund.
 */
const STORAGE_BG_LAST_SYNC_AT = "stepquest.bg.lastSyncAtMs";
const STORAGE_BG_LAST_SYNC_STEPS = "stepquest.bg.lastSyncSteps";
const STORAGE_BG_LAST_SYNC_DAY_KEY = "stepquest.bg.lastSyncDayKey";

/**
 * Drosselung:
 * - mindestens alle X ms oder
 * - bei X Steps Differenz oder
 * - bei Tageswechsel (immer mindestens einmal pro Tag)
 *
 * Hintergrund-Tasks sind "best effort". Daher konservativ und write-sparend.
 */
const BG_SYNC_INTERVAL_MS = 60 * 60 * 1000; // 60 Minuten
const BG_SYNC_MIN_STEP_DELTA = 250;

/**
 * Grenzen für das Daily Goal (sollten mit UI/Backend konsistent sein).
 */
const MIN_GOAL = 100;
const MAX_GOAL = 50000;

/**
 * Clamped eine Zahl in einen Wertebereich.
 */
function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

/**
 * Liefert den Start des Tages (00:00:00.000) als Date.
 * Wird für iOS Step History genutzt.
 */
function getStartOfDay(d: Date) {
  const start = new Date(d);
  start.setHours(0, 0, 0, 0);
  return start;
}

/**
 * Liest das zuletzt bekannte Daily Goal aus dem lokalen Cache.
 * Falls kein Cache existiert oder der Wert ungültig ist, wird ein Default verwendet.
 *
 * Hintergrund-Tasks sollen möglichst ohne zusätzliche Reads funktionieren, um Akku/Netzwerk zu sparen.
 */
async function getCachedGoal(): Promise<number> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_GOAL_KEY);
    const n = raw ? Number(raw) : NaN;
    if (Number.isFinite(n)) return clamp(Math.round(n), MIN_GOAL, MAX_GOAL);
  } catch {
    // Ignorieren: Background muss stabil bleiben.
  }
  return 10000;
}

/**
 * Lädt Steps aus AsyncStorage für den heutigen Tag und initialisiert bei Bedarf einen Reset.
 * Wenn der gespeicherte Tag nicht dem heutigen entspricht, werden die Werte zurückgesetzt.
 */
async function getStepsFromStorageForToday(): Promise<number> {
  const todayKey = getDayKey(new Date());

  const [storedDayKey, storedSteps] = await Promise.all([
    AsyncStorage.getItem(STORAGE_DAY_KEY),
    AsyncStorage.getItem(STORAGE_STEPS_KEY),
  ]);

  if (storedDayKey === todayKey && storedSteps) {
    const parsed = Number(storedSteps);
    if (Number.isFinite(parsed)) return parsed;
  }

  // Neuer Tag oder ungültige Daten: Reset im Storage.
  await Promise.all([
    AsyncStorage.setItem(STORAGE_DAY_KEY, todayKey),
    AsyncStorage.setItem(STORAGE_STEPS_KEY, "0"),
  ]);

  return 0;
}

/**
 * Bestimmt den besten "Heute"-Schrittwert:
 * - Android: Health Connect als bevorzugte Quelle (falls verfügbar), sonst AsyncStorage
 * - iOS: getStepCountAsync (History), sonst AsyncStorage
 *
 * Wir korrigieren nur nach oben, damit lokale Werte nicht kleiner werden.
 */
async function getBestTodaySteps(): Promise<number> {
  const stepsFromStorage = await getStepsFromStorageForToday();

  if (Platform.OS === "android") {
    try {
      const hcSteps = await readTodayStepsFromHealthConnect();
      if (typeof hcSteps === "number" && hcSteps > stepsFromStorage) {
        await AsyncStorage.setItem(STORAGE_STEPS_KEY, String(hcSteps));
        return hcSteps;
      }
    } catch {
      // Ignorieren: Health Connect kann fehlen oder fehlschlagen.
    }
    return stepsFromStorage;
  }

  // iOS: Systemwert versuchen.
  try {
    const start = getStartOfDay(new Date());
    const res = await Pedometer.getStepCountAsync(start, new Date());
    if (typeof res?.steps === "number" && res.steps > stepsFromStorage) {
      await AsyncStorage.setItem(STORAGE_STEPS_KEY, String(res.steps));
      return res.steps;
    }
  } catch {
    // Ignorieren: Pedometer History kann fehlschlagen.
  }

  return stepsFromStorage;
}

/**
 * Entscheidet, ob ein Background-Sync ausgeführt werden soll.
 *
 * Regeln:
 * - neuer Tag: immer syncen (damit der neue Tag im Backend entsteht und Werte konsistent sind)
 * - ansonsten: Zeitintervall oder Step-Delta
 */
async function shouldRunBackgroundSync(currentSteps: number): Promise<boolean> {
  const nowMs = Date.now();
  const todayKey = getDayKey(new Date());

  const [lastAtRaw, lastStepsRaw, lastDayKeyRaw] = await Promise.all([
    AsyncStorage.getItem(STORAGE_BG_LAST_SYNC_AT),
    AsyncStorage.getItem(STORAGE_BG_LAST_SYNC_STEPS),
    AsyncStorage.getItem(STORAGE_BG_LAST_SYNC_DAY_KEY),
  ]);

  // Tageswechsel: unabhängig von Zeit/Delta einmal syncen.
  if (lastDayKeyRaw !== todayKey) return true;

  const lastAtMs = lastAtRaw ? Number(lastAtRaw) : 0;
  const lastSteps = lastStepsRaw ? Number(lastStepsRaw) : 0;

  const timeOk = !Number.isFinite(lastAtMs) || nowMs - lastAtMs >= BG_SYNC_INTERVAL_MS;

  // Bei Reset (neuer Tag) würden negative Deltas entstehen. Das fangen wir durch lastDayKeyRaw ab.
  const deltaOk = !Number.isFinite(lastSteps) || currentSteps - lastSteps >= BG_SYNC_MIN_STEP_DELTA;

  return timeOk || deltaOk;
}

/**
 * Markiert einen erfolgreichen Background-Sync.
 * Wichtig: Nur nach erfolgreichem Firestore-Write setzen, sonst blockieren wir spätere Syncs.
 */
async function markBackgroundSyncDone(currentSteps: number) {
  const nowMs = Date.now();
  const todayKey = getDayKey(new Date());

  await Promise.all([
    AsyncStorage.setItem(STORAGE_BG_LAST_SYNC_AT, String(nowMs)),
    AsyncStorage.setItem(STORAGE_BG_LAST_SYNC_STEPS, String(currentSteps)),
    AsyncStorage.setItem(STORAGE_BG_LAST_SYNC_DAY_KEY, todayKey),
  ]);
}

/**
 * Task-Definition:
 * - Wenn kein User: Success (nichts zu tun)
 * - Steps bestimmen
 * - Drosselung prüfen
 * - dailySteps wirklich upserten (inkl. goalReached Detection)
 * - Highscore/Achievements aktualisieren
 *
 * Hinweis:
 * upsertDailyStepsAndDetectGoal wird hier bewusst verwendet, damit dailySteps zuverlässig aktualisiert werden.
 * Im Background wird kein Sound/Haptik/Toast ausgelöst; wir schreiben nur den Zustand.
 */
TaskManager.defineTask(TASK_NAME, async () => {
  try {
    const user = auth.currentUser;
    if (!user) {
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    const stepsToday = await getBestTodaySteps();

    const shouldSync = await shouldRunBackgroundSync(stepsToday);
    if (!shouldSync) {
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    // Goal aus lokalem Cache holen (best effort).
    const goal = await getCachedGoal();

    // 1) dailySteps upserten.
    await upsertDailyStepsAndDetectGoal(user.uid, stepsToday, goal);

    // 2) Highscore aktualisieren (transaction-safe).
    await updateHighscoreIfBetter(user.uid, stepsToday);

    // 3) Achievements prüfen und ggf. unlocken.
    await unlockAchievementsIfNeeded(user.uid, stepsToday);

    // Nur nach Erfolg: Drosselungsmarker setzen.
    await markBackgroundSyncDone(stepsToday);

    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (e) {
    console.log("Background task failed:", e);
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/**
 * Registrierung des Background Tasks.
 *
 * Wichtiger Fix:
 * - Restricted ist nicht gleich "verfügbar".
 * - Wir registrieren nur, wenn der Status "Available" ist.
 * - Bei "Denied" oder "Restricted" wird nicht registriert.
 */
export async function registerStepsBackgroundTask() {
  try {
    const status = await BackgroundTask.getStatusAsync();

    const available = status === BackgroundTask.BackgroundTaskStatus.Available;
    if (!available) return;

    const isRegistered = await TaskManager.isTaskRegisteredAsync(TASK_NAME);
    if (isRegistered) return;

    await BackgroundTask.registerTaskAsync(TASK_NAME, {
      // Das System entscheidet final, wann tatsächlich ausgeführt wird.
      minimumInterval: 15 * 60, // 15 Minuten
    });
  } catch (e) {
    // Background-Registrierung darf nie den App-Start crashen.
    console.log("registerStepsBackgroundTask failed:", e);
  }
}

/**
 * Entfernt die Registrierung des Tasks.
 */
export async function unregisterStepsBackgroundTask() {
  try {
    const isRegistered = await TaskManager.isTaskRegisteredAsync(TASK_NAME);
    if (!isRegistered) return;

    await BackgroundTask.unregisterTaskAsync(TASK_NAME);
  } catch (e) {
    // Unregister ist ebenfalls best effort.
    console.log("unregisterStepsBackgroundTask failed:", e);
  }
}
