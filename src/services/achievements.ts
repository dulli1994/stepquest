import {
  arrayUnion,
  collection,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  updateDoc,
  where,
} from "firebase/firestore";
import { db } from "./firebase";

/**
 * ============================================================================
 * Achievements Service
 * ============================================================================
 * Diese Datei kümmert sich um:
 * - Welche Erfolge ein Nutzer bei einer bestimmten Schrittzahl erreichen kann
 * - Welche Erfolge neu freigeschaltet werden müssen
 * - Das sichere Eintragen der neuen IDs in das User-Dokument
 */

type AchievementDef = {
  title: string;
  stepsRequired: number;
  unlockItemIds: string[];
  order?: number;
};

/**
 * Lädt alle Erfolge, deren benötigte Schritte kleiner/gleich dem aktuellen Stand sind.
 *
 * Vorgehen:
 * - Wir fragen Firestore nach: stepsRequired <= steps
 * - Ergebnis wird nach stepsRequired sortiert (klein nach groß)
 * - Optional sortieren wir zusätzlich nach "order", falls ihr dieses Feld nutzt.
 *
 * Hinweis: Diese Funktion liefert nur "mögliche Kandidaten".
 * Ob ein Erfolg schon freigeschaltet ist, wird später geprüft. (Dedup / doppelte vermeiden)
 */
export async function getEligibleAchievements(steps: number) {
  const q = query(
    collection(db, "achievements"),
    where("stepsRequired", "<=", steps),
    orderBy("stepsRequired", "asc")
  );

  const snap = await getDocs(q);

  const list = snap.docs.map((d) => ({
    id: d.id,
    ...(d.data() as AchievementDef),
  }));

  /**
   * Zusatz-Sortierung:
   * Falls ihr ein "order"-Feld pflegt, wird damit priorisiert.
   * Wenn order fehlt, schieben wir diesen Eintrag ans Ende. (Fallback)
   */
  list.sort((a, b) => {
    const ao = typeof a.order === "number" ? a.order : Number.MAX_SAFE_INTEGER;
    const bo = typeof b.order === "number" ? b.order : Number.MAX_SAFE_INTEGER;

    if (ao !== bo) return ao - bo;
    return (a.stepsRequired ?? 0) - (b.stepsRequired ?? 0);
  });

  return list;
}

/**
 * Prüft, ob neue Erfolge freigeschaltet werden müssen, und schreibt sie in Firestore.
 *
 * Ablauf:
 * 1) User-Dokument laden (damit wir sehen, was bereits freigeschaltet ist)
 * 2) Alle "eligible" Achievements laden (<= steps)
 * 3) Nur die Achievements filtern, die noch nicht im User stehen (neu)
 * 4) Neu gefundene IDs in Firestore eintragen
 *
 * Wichtig: Wir fügen IDs an Arrays an, ohne vorhandene Werte zu löschen. (Anhängen / arrayUnion)
 * Dadurch werden bestehende Freischaltungen nicht überschrieben. (keine Daten verlieren)
 */
export async function unlockAchievementsIfNeeded(uid: string, steps: number) {
  const userRef = doc(db, "users", uid);
  const userSnap = await getDoc(userRef);

  // Wenn das User-Dokument nicht existiert, können wir nichts freischalten.
  if (!userSnap.exists()) {
    return { unlocked: [] as string[], unlockedItems: [] as string[] };
  }

  const user = userSnap.data() as {
    unlockedAchievementIds?: string[];
    unlockedItemIds?: string[];
  };

  /**
   * Wir packen die bereits freigeschalteten IDs in ein Set.
   * Vorteil: "ist schon drin?" ist sehr schnell. (Schnell-Nachschlagen / Set)
   */
  const already = new Set(user.unlockedAchievementIds ?? []);

  // Kandidaten, die bei dieser Schrittzahl grundsätzlich möglich wären.
  const eligible = await getEligibleAchievements(steps);

  /**
   * Nur neue Achievements:
   * Wir nehmen alles, was "eligible" ist, aber noch nicht im Set steht.
   * Dadurch verhindern wir doppelte Einträge. (Duplikate vermeiden / Dedup)
   */
  const newly = eligible.filter((a) => !already.has(a.id));
  if (newly.length === 0) {
    return { unlocked: [], unlockedItems: [] };
  }

  // IDs und Item-IDs für den Rückgabewert und zum Speichern vorbereiten.
  const unlockedAchievementIds = newly.map((a) => a.id);
  const unlockedItemIds = newly.flatMap((a) => a.unlockItemIds ?? []);

  /**
   * Update in Firestore:
   * Wir hängen neue Werte an Arrays an, statt sie komplett zu ersetzen. (Anhängen / arrayUnion)
   *
   * Vorteil:
   * - Wenn parallel etwas anderes das User-Dokument updatet, verlieren wir keine alten Werte. (robuster)
   * - Wenn ein Wert schon existiert, wird er nicht doppelt eingetragen. (Duplikate vermeiden)
   */
  await updateDoc(userRef, {
    unlockedAchievementIds: arrayUnion(...unlockedAchievementIds),
    unlockedItemIds: arrayUnion(...unlockedItemIds),
  });

  return { unlocked: unlockedAchievementIds, unlockedItems: unlockedItemIds };
}
