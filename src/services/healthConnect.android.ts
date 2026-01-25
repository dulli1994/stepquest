import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  getSdkStatus,
  initialize,
  openHealthConnectSettings,
  readRecords,
  requestPermission,
  SdkAvailabilityStatus,
} from "react-native-health-connect";

/**
 * ============================================================================
 * Modul: Health Connect (Android) – Schritte auslesen
 * ============================================================================
 * Aufgaben:
 * - Prüfen, ob Health Connect auf dem Gerät verfügbar ist (SDK Status).
 * - Health Connect initialisieren (muss vor Reads/Permissions passieren).
 * - Leserechte für Schritt-Daten anfragen (Steps) – optional inkl. Background Reads.
 * - Heutige Schritte aus Health Connect lesen und Double-Counting vermeiden.
 *
 * Wichtige Besonderheit:
 * - Health Connect bündelt Daten aus mehreren Apps (z. B. Samsung Health + Google Fit).
 * - Wenn man einfach alles addiert, zählt man schnell doppelt (Daten-Duplikate).
 * - Lösung hier: pro Datenquelle summieren und dann den größten Wert nehmen. (De-Duplizierung)
 */

/**
 * Lokaler Marker, damit wir den Permission-Dialog nicht bei jedem App-Start öffnen.
 * Das verhindert nervige Wiederholungen für den Nutzer. (Persistenz)
 */
const HC_ASKED_KEY = "stepquest.hc.permissionsAsked";

/**
 * Erzeugt einen Tages-Schlüssel im Format YYYY-MM-DD.
 * Hinweis: Die Funktion ist hier aktuell nicht genutzt, kann aber für Caching helfen.
 */
function getDayKey(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Liefert den Start des heutigen Tages als ISO-String.
 * ISO-String = standardisiertes Datumsformat für APIs. (ISO 8601)
 */
function startOfDayISO(now: Date) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

/**
 * Prüft, ob Health Connect auf dem Gerät verfügbar ist.
 *
 * Technischer Hintergrund:
 * - Android 14+: Health Connect ist meist im System integriert.
 * - Android 13 und älter: Health Connect App muss vorhanden und aktuell sein.
 */
export async function isHealthConnectAvailable(): Promise<boolean> {
  const status = await getSdkStatus();
  return status === SdkAvailabilityStatus.SDK_AVAILABLE;
}

/**
 * Initialisiert Health Connect.
 *
 * Warum nötig?
 * - Viele Health-Connect Funktionen funktionieren erst nach initialize().
 * - Wir rufen das vor jedem Read/Permission-Flow auf, damit es robust bleibt.
 */
export async function initHealthConnect(): Promise<boolean> {
  const status = await getSdkStatus();

  if (status === SdkAvailabilityStatus.SDK_AVAILABLE) {
    return initialize();
  }

  /**
   * Falls Health Connect nicht verfügbar/aktuell ist:
   * - Wir versuchen, den Nutzer in die passenden Einstellungen zu führen.
   * - Danach geben wir "false" zurück, damit die App sauber abbricht,
   *   statt später beim Lesen zu crashen. (Fail-Fast = früh abbrechen)
   */
  try {
    await openHealthConnectSettings();
  } catch {
    // Best effort: wenn das Öffnen nicht klappt, ignorieren wir es.
  }

  return false;
}

/**
 * Fragt Berechtigungen (Zugriffsrechte) an, um Schritt-Daten lesen zu dürfen. (Permissions)
 *
 * includeBackground:
 * - true: erlaubt Schritt-Lesen auch ohne aktiven Screen (Hintergrundzugriff).
 * - false: nur Lesen, wenn die App aktiv ist.
 */
export async function requestHealthConnectStepsPermissions(opts?: {
  includeBackground?: boolean;
}): Promise<boolean> {
  const ok = await initHealthConnect();
  if (!ok) return false;

  const includeBackground = opts?.includeBackground ?? true;

  /**
   * Permission-Liste:
   * - Steps: Leserechte für Schritt-Datensätze.
   * - BackgroundAccessPermission: Sonderrecht, um auch im Hintergrund lesen zu dürfen.
   *
   * Hinweis:
   * - BackgroundAccessPermission ist in Health Connect eine extra "Sonderfreigabe"
   *   (nicht einfach nur ein normaler Steps-Read). (Special Permission)
   */
  const permissions = [
    ...(includeBackground
      ? [
          {
            accessType: "read" as const,
            recordType: "BackgroundAccessPermission" as const,
          },
        ]
      : []),
    {
      accessType: "read" as const,
      recordType: "Steps" as const,
    },
  ];

  /**
   * requestPermission öffnet die System-UI und gibt zurück,
   * welche Rechte am Ende wirklich gewährt wurden.
   */
  const granted = await requestPermission(permissions);

  /**
   * Wir prüfen gezielt, ob "Steps lesen" dabei ist.
   * Hintergrundzugriff ist optional – Steps-Read ist das Minimum.
   */
  const hasStepsRead = granted.some(
    (p) => p.recordType === "Steps" && p.accessType === "read"
  );

  return hasStepsRead;
}

/**
 * Führt die Permission-Anfrage nur einmal aus.
 *
 * Ziel:
 * - Nutzer nicht bei jedem App-Start nerven.
 * - Trotzdem beim ersten Start sinnvoll nach Rechten fragen.
 *
 * Wichtig:
 * - Wir merken uns lokal, dass wir schon gefragt haben. (Persistenz)
 * - Das bedeutet nicht, dass Permission wirklich erteilt wurde – nur, dass wir gefragt haben.
 */
export async function ensureHealthConnectStepsPermissionOnce(): Promise<void> {
  const available = await isHealthConnectAvailable();
  if (!available) return;

  const asked = await AsyncStorage.getItem(HC_ASKED_KEY);
  if (asked === "1") return;

  /**
   * Wir speichern zuerst den Marker, damit wir bei App-Abbruch während des Dialogs
   * nicht sofort wieder beim nächsten Start erneut fragen. (Persistenz)
   */
  await AsyncStorage.setItem(HC_ASKED_KEY, "1");

  /**
   * Öffnet nur dann wirklich den Permission-Dialog,
   * wenn die Rechte noch nicht vorhanden sind.
   */
  await requestHealthConnectStepsPermissions({ includeBackground: true });
}

/**
 * Liest "heute" die Schritte über Health Connect.
 *
 * Wichtiger Stolperstein:
 * - Health Connect kann mehrere Datenquellen liefern (z. B. Samsung Health und Google Fit).
 * - Wenn man alle Datensätze einfach addiert, zählt man teils doppelt.
 *
 * Unsere Strategie:
 * - Wir addieren pro Datenquelle separat.
 * - Dann nehmen wir den größten Gesamtwert als "besten Kandidaten".
 *   Das reduziert Doppelzählungen meist deutlich. (De-Duplizierung)
 */
export async function readTodayStepsFromHealthConnect(): Promise<number | null> {
  const ok = await initHealthConnect();
  if (!ok) return null;

  const now = new Date();
  const startTime = startOfDayISO(now);
  const endTime = now.toISOString();

  /**
   * readRecords("Steps") liefert eine Liste von Step-Records
   * in einem Zeitfenster (heute von 00:00 bis jetzt).
   */
  const res = await readRecords("Steps", {
    timeRangeFilter: {
      operator: "between",
      startTime,
      endTime,
    },
  });

  const records = res?.records ?? [];
  if (records.length === 0) return 0;

  /**
   * Wir sammeln Summen pro Datenquelle.
   * Datenquelle = welche App/Quelle den Datensatz geliefert hat. (Data Origin)
   */
  const totalsByOrigin = new Map<string, number>();

  for (const r of records as any[]) {
    const origin: string | undefined = r?.metadata?.dataOrigin;
    const count: number | undefined = r?.count;

    if (!origin || typeof count !== "number") continue;

    /**
     * Manche Geräte liefern technische/unklare Origins wie "__platform".
     * Diese können unzuverlässig sein, darum filtern wir sie optional aus.
     */
    if (origin.includes("__platform")) continue;

    totalsByOrigin.set(origin, (totalsByOrigin.get(origin) ?? 0) + count);
  }

  if (totalsByOrigin.size === 0) return 0;

  /**
   * Wir wählen den höchsten Summenwert als Ergebnis.
   * Begründung:
   * - Wenn zwei Apps denselben Schrittzähler spiegeln, hat oft eine Quelle "das Ganze"
   *   und die andere Quelle ist nur ein Duplikat.
   */
  let best = 0;
  for (const v of totalsByOrigin.values()) best = Math.max(best, v);

  return best;
}

/**
 * Debug-Helfer: zeigt, welche Datenquellen heute Schritte liefern.
 *
 * Zweck:
 * - Wenn Zahlen "komisch" sind, kannst du prüfen, ob mehrere Quellen aktiv sind.
 * - Du kannst damit auch sehen, ob "__platform" oder "unknown" auftaucht.
 */
export async function getTodayStepsOriginsDebug(): Promise<Record<string, number>> {
  const ok = await initHealthConnect();
  if (!ok) return {};

  const now = new Date();
  const res = await readRecords("Steps", {
    timeRangeFilter: {
      operator: "between",
      startTime: startOfDayISO(now),
      endTime: now.toISOString(),
    },
  });

  const out: Record<string, number> = {};
  for (const r of (res?.records ?? []) as any[]) {
    const origin: string | undefined = r?.metadata?.dataOrigin;
    const count: number | undefined = r?.count;
    if (!origin || typeof count !== "number") continue;
    out[origin] = (out[origin] ?? 0) + count;
  }

  return out;
}
