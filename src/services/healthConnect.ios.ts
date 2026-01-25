/**
 * ============================================================================
 * Modul: Health Connect (Android) – Fallback / Platzhalter
 * ============================================================================
 * Aufgaben:
 * - Diese Datei ist ein bewusstes "Dummy"-Modul, damit Imports überall funktionieren,
 *   auch wenn Health Connect auf diesem Build/Device nicht unterstützt wird.
 * - Jede Funktion gibt einen sicheren Standardwert zurück, damit die App nicht crasht.
 *
 * Wann wird so etwas genutzt?
 * - Wenn du eine Plattform-Variante hast (z. B. iOS vs. Android) und auf einer
 *   Plattform die echten APIs nicht verfügbar sind.
 * - Wenn du Builds ohne Health Connect Support erstellen möchtest.
 *
 * Wichtig:
 * - Die Rückgabewerte bedeuten nicht "Fehler", sondern "Feature ist hier deaktiviert".
 * - Der Aufrufer (z. B. Home-Screen) muss damit rechnen und entsprechend reagieren
 *   (z. B. Health Connect Schritte ignorieren und stattdessen Pedometer nutzen).
 */

/**
 * Prüft, ob Health Connect verfügbar ist.
 * Hier immer "false", weil dieses Modul Health Connect absichtlich nicht anbietet. (Fallback)
 */
export async function isHealthConnectAvailable(): Promise<boolean> {
  return false;
}

/**
 * Initialisiert Health Connect.
 * Hier immer "false", weil es nichts zu initialisieren gibt. (Fallback)
 */
export async function initHealthConnect(): Promise<boolean> {
  return false;
}

/**
 * Fragt Berechtigungen für Schritt-Daten an.
 * Hier immer "false", weil es keine Permission-Abfrage in diesem Dummy gibt. (Fallback)
 */
export async function requestHealthConnectStepsPermissions(): Promise<boolean> {
  return false;
}

/**
 * Einmalige Permission-Anfrage beim Start.
 * Hier ein No-Op (macht nichts), damit Aufrufer die Funktion trotzdem aufrufen können. (No-Op)
 */
export async function ensureHealthConnectStepsPermissionOnce(): Promise<void> {
  return;
}

/**
 * Liest heutige Schritte aus Health Connect.
 * Hier "null", um klar zu signalisieren:
 * - Es gibt keine Health-Connect-Daten in diesem Modul. (Fallback)
 * - Aufrufer sollen dann auf eine andere Quelle wechseln (z. B. Pedometer).
 */
export async function readTodayStepsFromHealthConnect(): Promise<number | null> {
  return null;
}

/**
 * Debug-Funktion: zeigt Datenquellen (Origins) für heutige Schritte.
 * Hier immer ein leeres Objekt, weil es keine Quellen gibt. (Fallback)
 */
export async function getTodayStepsOriginsDebug(): Promise<Record<string, number>> {
  return {};
}
