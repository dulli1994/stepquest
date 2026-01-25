/**
 * ============================================================================
 * Types: Firebase React Native Persistence (TypeScript-Erweiterung)
 * ============================================================================
 * Aufgabe:
 * - TypeScript beibringen, dass es in "firebase/auth" zusätzlich
 *   die Funktion getReactNativePersistence(...) gibt.
 *
 * Warum das nötig ist:
 * - In React Native verwenden wir AsyncStorage, damit Login-Sessions
 *   nach einem App-Neustart erhalten bleiben (Login bleibt gespeichert). (Persistenz)
 * - Manche Firebase/TS-Setups kennen diesen Export in den Typen noch nicht,
 *   obwohl er zur Laufzeit vorhanden ist → TypeScript würde sonst meckern. (Typ-Erweiterung)
 *
 * Ergebnis:
 * - Keine Laufzeit-Änderung, nur bessere TypeScript-Typen beim Kompilieren. (Declaration Merging)
 * ============================================================================
 */

import "firebase/auth";

/**
 * Wir erweitern das bestehende Modul "firebase/auth" um eine fehlende Funktion.
 * Das ist eine reine TypeScript-Sache: der Code zur Laufzeit bleibt unverändert. (Typ-Erweiterung)
 */
declare module "firebase/auth" {
  /**
   * Liefert ein "Persistence"-Objekt für React Native, das z.B. AsyncStorage nutzt,
   * damit Firebase Auth den Login-Zustand dauerhaft speichern kann. (Persistenz)
   */
  export function getReactNativePersistence(storage: any): any;
}

// Leeres Export, damit TypeScript diese Datei als Modul behandelt.
export {};
