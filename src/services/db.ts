import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where,
} from "firebase/firestore";
import { db } from "./firebase";

/**
 * ============================================================================
 * DB Service (Firestore)
 * ============================================================================
 * Diese Datei ist die zentrale Stelle für alle Firestore-Zugriffe:
 * - User-Profil und Einstellungen (dailyGoal, username, avatar)
 * - Tageswerte (dailySteps/{YYYY-MM-DD})
 * - Highscore / Rangliste (scores/{uid})
 *
 * Wichtiges Ziel:
 * - Die App soll auch bei schlechten Netzbedingungen stabil bleiben.
 *   Viele Reads geben im Fehlerfall Default-Werte zurück statt zu crashen. (fehlertolerant)
 */

/**
 * User-Dokument (users/{uid}) in Firestore.
 *
 * Felder sind so gestaltet, dass ältere Nutzer (z. B. ohne username) weiter funktionieren.
 * (rückwärts-kompatibel / backward compatible)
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
 * Default-Schrittziel, wenn im User-Dokument nichts gespeichert ist.
 */
export const DEFAULT_DAILY_GOAL = 8000;

/**
 * Baut einen Datums-Key als "YYYY-MM-DD".
 *
 * Wir nutzen bewusst lokale Zeit (nicht UTC):
 * - Der Tageswechsel soll sich nach der Uhr des Geräts richten. (lokale Zeit)
 * - Sonst würden Nutzer z. B. nachts "falsche" Tage sehen. (UTC-Versatz)
 */
export function getDayKey(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Macht aus technischen Firestore-Fehlern verständliche Meldungen.
 *
 * Idee:
 * - UI soll keine internen Codes oder Detail-Infos sehen.
 * - UI bekommt immer { title, message }. (einheitliches Fehlerformat)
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

  // Häufig: Offline / Netzwerk (Firestore kann dann "unavailable" liefern).
  if (code === "unavailable" || code === "deadline-exceeded" || msg.toLowerCase().includes("network")) {
    return {
      title: "Keine Internetverbindung",
      message: "Bitte verbinde dich mit dem Internet und versuche es erneut.",
    };
  }

  // Firestore Rules verhindern Zugriff. (Zugriffsregeln / permission denied)
  if (code === "permission-denied") {
    return {
      title: "Keine Berechtigung",
      message: "Du hast dafür aktuell keine Berechtigung. Bitte melde dich erneut an.",
    };
  }

  return fallback;
}

/**
 * Stellt sicher, dass users/{uid} existiert.
 *
 * Wichtig:
 * - Wir erstellen nur, wenn das Dokument fehlt.
 * - Bestehende Daten werden nicht überschrieben. (nur anlegen / create-only)
 *
 * Umsetzung:
 * - Eine Transaktion sorgt dafür, dass zwei Geräte nicht gleichzeitig doppelt anlegen.
 *   (sicherer Gleichzeitigkeitsschutz / transaction)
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
 * Stellt sicher, dass scores/{uid} existiert (Highscore-Dokument).
 *
 * Auch hier:
 * - Nur erstellen, wenn fehlend. (create-only)
 * - Transaktion schützt vor Doppel-Anlage bei gleichzeitigen Aufrufen. (transaction)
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
 *
 * Parallel heißt:
 * - beide laufen gleichzeitig, das spart Zeit. (parallel)
 */
export async function ensureUserAndScore(uid: string) {
  try {
    await Promise.all([ensureUserDoc(uid), ensureScoreDoc(uid)]);
  } catch (e) {
    throw mapDbErrorToMessage(e);
  }
}

/**
 * Username "sauber machen":
 * - display: so soll der Name in der UI aussehen (trim)
 * - lower: gleiche Zeichen, nur kleingeschrieben für eindeutige Suche/Index. (normalisieren / normalize)
 */
function normalizeUsername(raw: string) {
  const display = raw.trim();
  const lower = display.toLowerCase();
  return { display, lower };
}

/**
 * Reserviert einen Username eindeutig in usernames/{usernameLower}
 * und speichert ihn auch im User-Dokument users/{uid}.
 *
 * Warum zwei Stellen?
 * - users/{uid}: schnell für Profil anzeigen
 * - usernames/{lower}: verhindert doppelte Namen, weil "lower" eindeutig ist (Registry)
 *
 * Transaktion:
 * - Alles wird in einem sicheren Block gemacht, damit zwei Nutzer nicht gleichzeitig
 *   denselben Namen bekommen. (gleichzeitige Zugriffe absichern / transaction)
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

      // UserDoc anlegen, falls er nach register() noch nicht existiert. (absichern / ensure)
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

      // Prüfen, ob der Name schon von jemand anderem belegt ist. (Verfügbarkeit prüfen)
      if (nameSnap.exists()) {
        const existing = nameSnap.data() as any;
        if (existing?.uid && existing.uid !== uid) {
          throw new Error("Benutzername ist leider schon vergeben.");
        }
      }

      /**
       * Registry-Doc setzen:
       * - merge: true heißt: wir ergänzen/aktualisieren Felder, ohne alles zu überschreiben. (zusammenführen / merge)
       * - createdAt bleibt erhalten, wenn das Doc schon existiert.
       */
      tx.set(
        nameRef,
        {
          uid,
          username: display,
          usernameLower: lower,
          updatedAt: serverTimestamp(),
          createdAt: nameSnap.exists() ? (nameSnap.data() as any)?.createdAt ?? serverTimestamp() : serverTimestamp(),
        },
        { merge: true }
      );

      // Username im User-Dokument speichern, ebenfalls ohne andere Felder zu löschen. (merge)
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
    // Eigene Validierungsfehler sollen als verständliche UI-Fehler erscheinen. (Validierung / validation)
    if (e instanceof Error) {
      throw { title: "Ungültige Eingabe", message: e.message };
    }
    throw mapDbErrorToMessage(e);
  }
}

/**
 * Daily Goal lesen.
 *
 * Fehlerverhalten:
 * - Wenn offline oder Firestore nicht erreichbar ist, geben wir einen Default zurück.
 * - Dadurch bleibt die UI nutzbar, nur die Daten sind ggf. nicht aktuell. (fehlertolerant)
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
 * Wenn das Ziel geändert wird, prüfen wir sofort den heutigen Eintrag in dailySteps
 * und setzen goalReached neu.
 *
 * Hinweis:
 * - Wenn dieses Update offline fehlschlägt, ist das nicht kritisch:
 *   Der korrekte Zustand wird beim nächsten Sync wieder hergestellt. (Best effort)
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
 * Daily Goal setzen:
 * - users/{uid}.dailyGoal speichern
 * - heutiges dailySteps-Dokument neu bewerten (goalReached) (Neuberechnung)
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
 * Tageswerte speichern (dailySteps/{YYYY-MM-DD}):
 * - Wenn Dokument noch nicht existiert, wird es angelegt.
 * - Wenn es existiert, werden Felder ergänzt/aktualisiert.
 *
 * Das nennt man "anlegen oder aktualisieren". (upsert)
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
 * Tageswerte speichern + erkennen, ob das Tagesziel gerade erst erreicht wurde.
 *
 * Warum Transaktion?
 * - Wir wollen sicher lesen, ob goalReached vorher false war,
 *   und danach in einem Schritt schreiben. (atomar / atomic)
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
 * Highscore nur dann erhöhen, wenn der neue Wert besser ist.
 *
 * Wir nutzen eine Transaktion:
 * - Erst den aktuellen Bestwert lesen
 * - Nur updaten, wenn steps > best
 * - Das passiert als ein sicherer, zusammenhängender Vorgang (atomar)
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
        // Hinweis: tx.update geht nur, wenn das Doc existiert.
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
 *
 * Rückgabe:
 * - Array mit 7 Werten, ältester -> neuester (heute ganz rechts)
 *
 * Fehlerverhalten:
 * - Bei Offline/Fehler gibt es ein Array aus Nullen, damit die UI nicht abstürzt. (Fallback)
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

    // Wir bauen die letzten 7 Tage in richtiger Reihenfolge (alt -> neu).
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
 * Streak (Serie):
 * Zählt ab heute rückwärts, wie viele Tage hintereinander goalReached=true waren.
 *
 * Fehlerverhalten:
 * - Bei Problemen geben wir 0 zurück, damit die UI stabil bleibt. (Fallback)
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

    // Tag für Tag zurückgehen und abbrechen, sobald goalReached nicht mehr true ist. (abbrechen / break)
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
 *
 * Fehlerverhalten:
 * - Bei Offline/Fehler -> 0. (Fallback)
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
 *
 * Fehlerverhalten:
 * - Bei Offline/Fehler -> null. (Fallback)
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
 * Leaderboard laden (scores Collection).
 *
 * Fehlerverhalten:
 * - Bei Offline/Fehler -> leere Liste. (Fallback)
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
