import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  runTransaction,
} from "firebase/firestore";
import { db } from "./firebase";

/**
 * User-Dokument (users/{uid}) in Firestore.
 * Felder sind so gestaltet, dass ältere User (ohne username) weiterhin kompatibel bleiben.
 */
export type UserDoc = {
  dailyGoal: number;
  createdAt: any;
  unlockedAchievementIds: string[];
  unlockedItemIds: string[];
  avatar: {
    skinTone: string;
    equippedItemIds: string[];
  };

  username?: string;
  usernameLower?: string;
  updatedAt?: any;
};

/**
 * Score-Dokument (scores/{uid}) in Firestore.
 */
export type ScoreDoc = {
  bestDailySteps: number;
  updatedAt: any;
  createdAt?: any;
};

/**
 * Default-Wert, falls im UserDoc nichts steht.
 */
export const DEFAULT_DAILY_GOAL = 8000;

/**
 * Hilfsfunktion für den Datums-Key (YYYY-MM-DD).
 * Bewusst lokale Zeit (nicht UTC), damit Tageswechsel mit dem Gerät übereinstimmt.
 */
export function getDayKey(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Wandelt technische Firestore-Fehler in benutzerfreundliche Meldungen um.
 * Ziel: Keine internen Codes/Details in der UI anzeigen.
 */
function mapDbErrorToMessage(err: unknown): { title: string; message: string } {
  const fallback = {
    title: "Aktion fehlgeschlagen",
    message: "Bitte versuche es später erneut.",
  };

  if (!err || typeof err !== "object") return fallback;

  const anyErr = err as any;
  const code = typeof anyErr.code === "string" ? anyErr.code : "";
  const msg = typeof anyErr.message === "string" ? anyErr.message : "";

  // Häufig: Offline / Netzwerk
  if (code === "unavailable" || code === "deadline-exceeded" || msg.toLowerCase().includes("network")) {
    return {
      title: "Keine Internetverbindung",
      message: "Bitte verbinde dich mit dem Internet und versuche es erneut.",
    };
  }

  // Berechtigungen / Rules
  if (code === "permission-denied") {
    return {
      title: "Keine Berechtigung",
      message: "Du hast dafür aktuell keine Berechtigung. Bitte melde dich erneut an.",
    };
  }

  // Sonst: generisch
  return fallback;
}

/**
 * Sicherstellt, dass users/{uid} existiert.
 * Wichtig: create-only, damit bestehende Felder nicht überschrieben werden.
 */
export async function ensureUserDoc(uid: string) {
  const ref = doc(db, "users", uid);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists()) return;

      tx.set(ref, {
        dailyGoal: DEFAULT_DAILY_GOAL,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        unlockedAchievementIds: [],
        unlockedItemIds: [],
        avatar: { skinTone: "default", equippedItemIds: [] },
      });
    });
  } catch (e) {
    throw mapDbErrorToMessage(e);
  }
}

/**
 * Sicherstellt, dass scores/{uid} existiert.
 * Wichtig: create-only, damit bestehende Felder nicht überschrieben werden.
 */
export async function ensureScoreDoc(uid: string) {
  const ref = doc(db, "scores", uid);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists()) return;

      tx.set(ref, {
        bestDailySteps: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });
  } catch (e) {
    throw mapDbErrorToMessage(e);
  }
}

/**
 * Stellt User- und Score-Dokument parallel sicher.
 */
export async function ensureUserAndScore(uid: string) {
  try {
    await Promise.all([ensureUserDoc(uid), ensureScoreDoc(uid)]);
  } catch (e) {
    throw mapDbErrorToMessage(e);
  }
}

/**
 * Username normalisieren:
 * - display: sichtbare Form
 * - lower: eindeutiger Key für usernames/{usernameLower}
 */
function normalizeUsername(raw: string) {
  const display = raw.trim();
  const lower = display.toLowerCase();
  return { display, lower };
}

/**
 * Reserviert einen Username eindeutig in usernames/{usernameLower}
 * und schreibt ihn zusätzlich nach users/{uid}.
 *
 * Die Transaktion verhindert Race Conditions bei gleichzeitigen Registrierungen.
 */
export async function setUsername(uid: string, username: string) {
  try {
    const { display, lower } = normalizeUsername(username);

    if (!display) throw new Error("Benutzername darf nicht leer sein.");
    if (lower.length > 20) throw new Error("Benutzername darf maximal 20 Zeichen haben.");

    const userRef = doc(db, "users", uid);
    const nameRef = doc(db, "usernames", lower);

    await runTransaction(db, async (tx) => {
      const [nameSnap, userSnap] = await Promise.all([tx.get(nameRef), tx.get(userRef)]);

      // UserDoc sicherstellen, falls direkt nach register() noch nicht angelegt.
      if (!userSnap.exists()) {
        tx.set(
          userRef,
          {
            dailyGoal: DEFAULT_DAILY_GOAL,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            unlockedAchievementIds: [],
            unlockedItemIds: [],
            avatar: { skinTone: "default", equippedItemIds: [] },
          },
          { merge: true }
        );
      }

      // Name schon vergeben?
      if (nameSnap.exists()) {
        const existing = nameSnap.data() as any;
        if (existing?.uid && existing.uid !== uid) {
          throw new Error("Benutzername ist leider schon vergeben.");
        }
      }

      // Registry setzen/halten
      tx.set(
        nameRef,
        {
          uid,
          username: display,
          usernameLower: lower,
          updatedAt: serverTimestamp(),
          createdAt: nameSnap.exists()
            ? (nameSnap.data() as any)?.createdAt ?? serverTimestamp()
            : serverTimestamp(),
        },
        { merge: true }
      );

      // Im User-Dokument speichern
      tx.set(
        userRef,
        {
          username: display,
          usernameLower: lower,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    });
  } catch (e) {
    // Eigene Validierungsfehler (Error) sollen als "Fehlt/ungültig" lesbar bleiben.
    if (e instanceof Error) {
      throw { title: "Ungültige Eingabe", message: e.message };
    }
    throw mapDbErrorToMessage(e);
  }
}

/**
 * Daily Goal lesen.
 * Bei Offline/Fehlern: Default zurückgeben (App soll nicht abstürzen).
 */
export async function getDailyGoal(uid: string): Promise<number> {
  try {
    const ref = doc(db, "users", uid);
    const snap = await getDoc(ref);
    const v = (snap.data() as any)?.dailyGoal;
    return typeof v === "number" ? v : DEFAULT_DAILY_GOAL;
  } catch {
    return DEFAULT_DAILY_GOAL;
  }
}

/**
 * Hilfsfunktion:
 * Aktualisiert today's dailySteps.goal + goalReached anhand gespeicherter steps.
 * Wird genutzt, wenn das Goal geändert wird.
 *
 * Hinweis: Dieser Call darf offline fehlschlagen, ohne die App zu crashen.
 */
async function syncTodayGoalFromStoredSteps(uid: string, goal: number) {
  const dayKey = getDayKey(new Date());
  const ref = doc(db, "users", uid, "dailySteps", dayKey);
  const snap = await getDoc(ref);

  if (!snap.exists()) return;

  const data = snap.data() as any;
  const steps = typeof data?.steps === "number" ? data.steps : 0;

  await setDoc(
    ref,
    {
      goal,
      goalReached: steps >= goal,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

/**
 * Daily Goal setzen (users/{uid}.dailyGoal) + heute sofort "goalReached" neu berechnen.
 */
export async function setDailyGoal(uid: string, goal: number) {
  try {
    await ensureUserDoc(uid);

    const ref = doc(db, "users", uid);
    await setDoc(ref, { dailyGoal: goal, updatedAt: serverTimestamp() }, { merge: true });

    await syncTodayGoalFromStoredSteps(uid, goal);
  } catch (e) {
    throw mapDbErrorToMessage(e);
  }
}

/**
 * Upsert: Tageswert in Unter-Collection speichern.
 * Bestehender Export bleibt für Backwards-Compatibility.
 */
export async function upsertDailySteps(uid: string, steps: number, goal: number) {
  try {
    const dayKey = getDayKey(new Date());
    const ref = doc(db, "users", uid, "dailySteps", dayKey);

    await setDoc(
      ref,
      {
        steps,
        date: dayKey,
        goal,
        goalReached: steps >= goal,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch (e) {
    throw mapDbErrorToMessage(e);
  }
}

/**
 * Upsert + erkennt "goalJustReached" atomar (Race-Condition-safe).
 *
 * Rückgabe:
 * - goalReached: aktueller Zustand
 * - goalJustReached: true nur beim Wechsel von false -> true
 */
export async function upsertDailyStepsAndDetectGoal(uid: string, steps: number, goal: number) {
  try {
    const dayKey = getDayKey(new Date());
    const ref = doc(db, "users", uid, "dailySteps", dayKey);

    return await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);

      const prevReached = snap.exists() ? !!(snap.data() as any)?.goalReached : false;
      const nextReached = steps >= goal;

      tx.set(
        ref,
        {
          steps,
          date: dayKey,
          goal,
          goalReached: nextReached,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      return {
        goalReached: nextReached,
        goalJustReached: !prevReached && nextReached,
      };
    });
  } catch (e) {
    throw mapDbErrorToMessage(e);
  }
}

/**
 * Highscore atomar updaten (Race-Condition-safe).
 * Nutzt eine Transaction und schreibt nur, wenn steps > best.
 */
export async function updateHighscoreIfBetter(uid: string, steps: number) {
  const ref = doc(db, "scores", uid);

  try {
    return await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const best = snap.exists() ? ((snap.data() as any)?.bestDailySteps ?? 0) : 0;

      if (steps <= best) {
        return { updated: false, bestDailySteps: best };
      }

      if (!snap.exists()) {
        tx.set(ref, {
          bestDailySteps: steps,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.update(ref, {
          bestDailySteps: steps,
          updatedAt: serverTimestamp(),
        });
      }

      return { updated: true, bestDailySteps: steps };
    });
  } catch (e) {
    throw mapDbErrorToMessage(e);
  }
}

/**
 * Holt die Schritte der letzten 7 Tage für die Wochenübersicht.
 * Rückgabe: Array mit 7 Werten, ältester -> neuester (heute ganz rechts).
 *
 * Offline-Anforderung:
 * - Fehler werden abgefangen und führen zu 0-Werten statt Crash.
 */
export async function getWeeklySteps(uid: string): Promise<number[]> {
  try {
    const dailyRef = collection(db, "users", uid, "dailySteps");
    const q = query(dailyRef, orderBy("date", "desc"), limit(7));
    const snap = await getDocs(q);

    const results: Record<string, number> = {};
    snap.docs.forEach((d) => {
      const data = d.data() as any;
      if (typeof data?.date === "string") {
        results[data.date] = typeof data?.steps === "number" ? data.steps : 0;
      }
    });

    const chartData: number[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = getDayKey(d);
      chartData.push(results[key] || 0);
    }

    return chartData;
  } catch {
    return [0, 0, 0, 0, 0, 0, 0];
  }
}

/**
 * Streak: zählt rückwärts ab heute, wie viele Tage in Folge goalReached=true sind.
 * Offline-Anforderung: Fehler -> 0 statt Crash.
 */
export async function getCurrentStreak(uid: string, _unusedGoal?: number): Promise<number> {
  try {
    const dailyRef = collection(db, "users", uid, "dailySteps");
    const q = query(dailyRef, orderBy("date", "desc"), limit(60));
    const snap = await getDocs(q);

    const byDate: Record<string, { goalReached: boolean }> = {};
    snap.docs.forEach((d) => {
      const data = d.data() as any;
      if (typeof data?.date === "string") {
        byDate[data.date] = { goalReached: !!data.goalReached };
      }
    });

    let streak = 0;
    for (let i = 0; i < 60; i++) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = getDayKey(d);

      const entry = byDate[key];
      if (entry?.goalReached) streak += 1;
      else break;
    }

    return streak;
  } catch {
    return 0;
  }
}

/**
 * Bestwert des Users aus scores/{uid} lesen.
 * Offline-Anforderung: Fehler -> 0 statt Crash.
 */
export async function getMyBest(uid: string) {
  try {
    const ref = doc(db, "scores", uid);
    const snap = await getDoc(ref);
    return (snap.data() as { bestDailySteps?: number })?.bestDailySteps ?? 0;
  } catch {
    return 0;
  }
}

/**
 * User-Dokument aus users/{uid} lesen.
 * Offline-Anforderung: Fehler -> null statt Crash.
 */
export async function getUser(uid: string) {
  try {
    const ref = doc(db, "users", uid);
    const snap = await getDoc(ref);
    return snap.exists() ? snap.data() : null;
  } catch {
    return null;
  }
}

/**
 * Leaderboard laden (scores).
 * Offline-Anforderung: Fehler -> leere Liste statt Crash.
 */
export async function getLeaderboard(topN = 20) {
  try {
    const q = query(collection(db, "scores"), orderBy("bestDailySteps", "desc"), limit(topN));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      uid: d.id,
      ...(d.data() as { bestDailySteps?: number }),
    }));
  } catch {
    return [];
  }
}
