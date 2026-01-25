/**
 * ============================================================================
 * Background Step Sync (Schritte im Hintergrund aktualisieren)
 * ============================================================================
 * Aufgaben:
 * - Schritte auch dann aktualisieren, wenn die App nicht offen ist (Background Task)
 * - Tageswerte in Firestore schreiben (dailySteps) und dabei "Ziel erreicht" berechnen
 * - Highscore aktualisieren und neue Erfolge freischalten
 * - Firestore-Schreibvorgänge bewusst reduzieren (Drosselung), um Akku/Netzwerk zu sparen
 *
 * Wichtige Idee:
 * - Im Hintergrund gibt es keine UI → keine Toasts/Sounds/Haptik
 * - Wir schreiben nur den Zustand (Daten), damit die UI beim nächsten Öffnen stimmt
 * ============================================================================
 */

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
 * Muss stabil bleiben, weil das System diesen Namen nutzt, um den Task wiederzufinden. (Identifier)
 */
const TASK_NAME = "stepquest-background-steps-sync";

/**
 * Storage-Keys müssen zu Home.tsx passen.
 * Hier speichern wir lokal den "Heute-Stand", damit wir auch ohne Internet etwas haben. (lokaler Speicher / Cache)
 */
const STORAGE_DAY_KEY = "stepquest.today.dayKey";
const STORAGE_STEPS_KEY = "stepquest.today.steps";

/**
 * Optional: Daily-Goal im lokalen Speicher merken.
 * So muss der Background-Task nicht jedes Mal im Backend nachfragen (das spart Akku/Netzwerk). (Cache)
 */
const STORAGE_GOAL_KEY = "stepquest.today.cachedGoal";

/**
 * Keys, um Background-Sync zu bremsen:
 * Wir merken uns, wann wir zuletzt geschrieben haben und bei wie vielen Schritten. (Drosselung)
 */
const STORAGE_BG_LAST_SYNC_AT = "stepquest.bg.lastSyncAtMs";
const STORAGE_BG_LAST_SYNC_STEPS = "stepquest.bg.lastSyncSteps";
const STORAGE_BG_LAST_SYNC_DAY_KEY = "stepquest.bg.lastSyncDayKey";

/**
 * Regeln für die Drosselung:
 * - spätestens alle X Minuten einmal schreiben
 * - oder wenn sich die Schritte deutlich geändert haben
 * - oder bei Tageswechsel (dann immer mindestens einmal)
 *
 * Hinweis: Background-Tasks laufen nicht garantiert, sondern "best effort"
 * (also: das System entscheidet, wann es wirklich ausführt). (best effort)
 */
const BG_SYNC_INTERVAL_MS = 60 * 60 * 1000; // 60 Minuten
const BG_SYNC_MIN_STEP_DELTA = 250;

/**
 * Grenzen für das Daily Goal (sollten mit UI/Backend konsistent bleiben).
 */
const MIN_GOAL = 100;
const MAX_GOAL = 50000;

/**
 * Begrenzt eine Zahl auf einen Wertebereich.
 */
function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

/**
 * Start des Tages (00:00:00.000).
 * iOS braucht das, um "heute" aus der Schritt-Historie zu lesen. (Historie)
 */
function getStartOfDay(d: Date) {
  const start = new Date(d);
  start.setHours(0, 0, 0, 0);
  return start;
}

/**
 * Liest das zuletzt bekannte Daily Goal aus dem lokalen Speicher.
 * Falls nichts da ist: Default.
 *
 * Ziel: Im Hintergrund möglichst unabhängig vom Backend bleiben
 * (weniger Netzwerk → weniger Akkuverbrauch). (Cache)
 */
async function getCachedGoal(): Promise<number> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_GOAL_KEY);
    const n = raw ? Number(raw) : NaN;
    if (Number.isFinite(n)) return clamp(Math.round(n), MIN_GOAL, MAX_GOAL);
  } catch {
    // Background muss stabil bleiben: Fehler hier ignorieren. (fehlertolerant)
  }
  return 10000;
}

/**
 * Holt Schritte aus dem lokalen Speicher für "heute".
 * Wenn ein neuer Tag begonnen hat, setzen wir den lokalen Zähler zurück.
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

  // Neuer Tag oder kaputte Daten → lokalen Stand auf 0 setzen.
  await Promise.all([
    AsyncStorage.setItem(STORAGE_DAY_KEY, todayKey),
    AsyncStorage.setItem(STORAGE_STEPS_KEY, "0"),
  ]);

  return 0;
}

/**
 * Bestimmt den besten "Heute"-Schrittwert:
 * - Android: Health Connect bevorzugen (falls verfügbar), sonst lokaler Speicher
 * - iOS: Pedometer-Historie (Systemwert) versuchen, sonst lokaler Speicher
 *
 * Wichtig:
 * Wir übernehmen Werte nur, wenn sie höher sind als der lokale Stand,
 * damit wir uns nicht "zurücksetzen", falls eine Quelle gerade weniger liefert. (nur nach oben korrigieren)
 */
async function getBestTodaySteps(): Promise<number> {
  const stepsFromStorage = await getStepsFromStorageForToday();

  if (Platform.OS === "android") {
    try {
      const hcSteps = await readTodayStepsFromHealthConnect();
      if (typeof hcSteps === "number" && hcSteps > stepsFromStorage) {
        // Systemwert ist besser → lokal aktualisieren.
        await AsyncStorage.setItem(STORAGE_STEPS_KEY, String(hcSteps));
        return hcSteps;
      }
    } catch {
      // Health Connect kann fehlen oder Fehler werfen → dann einfach lokalen Stand nutzen. (fallback)
    }
    return stepsFromStorage;
  }

  // iOS: Schritt-Historie vom System lesen.
  try {
    const start = getStartOfDay(new Date());
    const res = await Pedometer.getStepCountAsync(start, new Date());
    if (typeof res?.steps === "number" && res.steps > stepsFromStorage) {
      await AsyncStorage.setItem(STORAGE_STEPS_KEY, String(res.steps));
      return res.steps;
    }
  } catch {
    // Pedometer-Historie kann fehlschlagen → lokalen Stand nutzen. (fallback)
  }

  return stepsFromStorage;
}

/**
 * Entscheidet, ob wir jetzt wirklich ins Backend schreiben sollen.
 *
 * Regeln:
 * - Tageswechsel: immer (damit der neue Tag im Backend sicher angelegt ist)
 * - sonst: nur wenn genug Zeit vergangen ist ODER genug neue Schritte da sind (Drosselung)
 */
async function shouldRunBackgroundSync(currentSteps: number): Promise<boolean> {
  const nowMs = Date.now();
  const todayKey = getDayKey(new Date());

  const [lastAtRaw, lastStepsRaw, lastDayKeyRaw] = await Promise.all([
    AsyncStorage.getItem(STORAGE_BG_LAST_SYNC_AT),
    AsyncStorage.getItem(STORAGE_BG_LAST_SYNC_STEPS),
    AsyncStorage.getItem(STORAGE_BG_LAST_SYNC_DAY_KEY),
  ]);

  // Neuer Tag → unabhängig von Zeit/Schritten einmal syncen.
  if (lastDayKeyRaw !== todayKey) return true;

  const lastAtMs = lastAtRaw ? Number(lastAtRaw) : 0;
  const lastSteps = lastStepsRaw ? Number(lastStepsRaw) : 0;

  const timeOk = !Number.isFinite(lastAtMs) || nowMs - lastAtMs >= BG_SYNC_INTERVAL_MS;

  // Step-Differenz prüfen: nur schreiben, wenn sich genug verändert hat.
  const deltaOk = !Number.isFinite(lastSteps) || currentSteps - lastSteps >= BG_SYNC_MIN_STEP_DELTA;

  return timeOk || deltaOk;
}

/**
 * Markiert: "Wir haben erfolgreich synchronisiert".
 *
 * Wichtig:
 * Nur nach erfolgreichem Backend-Schreiben speichern.
 * Sonst würden wir später fälschlich denken "alles aktuell" und nicht mehr schreiben. (Drosselungs-Marker)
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
 * Task-Definition (wird vom System im Hintergrund aufgerufen):
 * 1) Wenn kein User → nichts zu tun
 * 2) Beste Schritte ermitteln
 * 3) Drosselung prüfen
 * 4) dailySteps schreiben (inkl. "Ziel erreicht" berechnen)
 * 5) Highscore aktualisieren
 * 6) Achievements freischalten
 *
 * Hinweis:
 * upsertDailyStepsAndDetectGoal arbeitet "in einem sicheren Schritt"
 * (also ohne Konflikte, wenn mehrere Schreibvorgänge gleichzeitig passieren). (atomar)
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

    // Goal aus lokalem Speicher holen (wenn keins da: Default). (Cache)
    const goal = await getCachedGoal();

    // 1) Tageswert speichern und feststellen, ob Ziel erreicht wurde.
    await upsertDailyStepsAndDetectGoal(user.uid, stepsToday, goal);

    // 2) Highscore updaten, aber nur wenn besser als vorher. (transaktionssicher)
    await updateHighscoreIfBetter(user.uid, stepsToday);

    // 3) Erfolge prüfen und neu freischalten, falls nötig.
    await unlockAchievementsIfNeeded(user.uid, stepsToday);

    // Nur nach Erfolg: Drosselung aktualisieren.
    await markBackgroundSyncDone(stepsToday);

    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (e) {
    console.log("Background task failed:", e);
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/**
 * Registriert den Background Task.
 *
 * Wichtiger Punkt:
 * "Restricted" heißt nicht "verfügbar".
 * Wir registrieren nur, wenn das System Background Tasks wirklich erlaubt. (Available)
 */
export async function registerStepsBackgroundTask() {
  try {
    const status = await BackgroundTask.getStatusAsync();

    const available = status === BackgroundTask.BackgroundTaskStatus.Available;
    if (!available) return;

    const isRegistered = await TaskManager.isTaskRegisteredAsync(TASK_NAME);
    if (isRegistered) return;

    await BackgroundTask.registerTaskAsync(TASK_NAME, {
      // Das System entscheidet am Ende, wann es wirklich läuft. (best effort)
      minimumInterval: 15 * 60, // 15 Minuten
    });
  } catch (e) {
    // Darf nie den App-Start crashen. (fehlertolerant)
    console.log("registerStepsBackgroundTask failed:", e);
  }
}

/**
 * Entfernt die Registrierung des Background Tasks.
 * (z. B. wenn User Tracking deaktiviert oder beim Logout.)
 */
export async function unregisterStepsBackgroundTask() {
  try {
    const isRegistered = await TaskManager.isTaskRegisteredAsync(TASK_NAME);
    if (!isRegistered) return;

    await BackgroundTask.unregisterTaskAsync(TASK_NAME);
  } catch (e) {
    // Ebenfalls nur "best effort". (fehlertolerant)
    console.log("unregisterStepsBackgroundTask failed:", e);
  }
}
