import ReactNativeAsyncStorage from "@react-native-async-storage/async-storage";
import { getApp, getApps, initializeApp } from "firebase/app";
import {
  getAuth,
  getReactNativePersistence,
  initializeAuth,
  setPersistence,
  type Auth,
} from "firebase/auth";
import { getFirestore } from "firebase/firestore";

/**
 * ============================================================================
 * Modul: Firebase Setup (Auth + Firestore)
 * ============================================================================
 * Aufgaben:
 * - Firebase App nur einmal initialisieren (keine Doppel-Initialisierung). (Singleton)
 * - Firebase Auth so konfigurieren, dass der Login lokal gespeichert bleibt. (Persistenz)
 * - Firestore Instanz bereitstellen (Datenbank-Zugriff). (Firestore)
 *
 * Warum ist das wichtig?
 * - Ohne lokale Speicherung müsste man sich nach jedem App-Neustart neu einloggen.
 * - React Native kann Dateien bei Reloads mehrfach ausführen, daher braucht es Schutzlogik.
 */

/**
 * Firebase-Konfiguration für dieses Projekt.
 * Diese Werte verbinden die App eindeutig mit eurem Firebase Backend.
 */
const firebaseConfig = {
  apiKey: "AIzaSyD-vIdKjBRo4H1lTmDhbPFrK3rBOIY3nGA",
  authDomain: "stepquest-827d2.firebaseapp.com",
  projectId: "stepquest-827d2",
  storageBucket: "stepquest-827d2.firebasestorage.app",
  messagingSenderId: "502727854868",
  appId: "1:502727854868:web:24f2a35ffa771016035001",
};

/**
 * Firebase App nur einmal erstellen.
 *
 * React Native kann diese Datei z. B. durch Fast Refresh erneut laden.
 * Firebase erlaubt aber nicht, dieselbe App mehrfach zu initialisieren. (Singleton)
 */
const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

/**
 * Ziel:
 * - Login-Zustand nach App-Neustart wiederherstellen.
 * - Dafür wird der Zustand im lokalen Speicher abgelegt. (Persistenz)
 *
 * AsyncStorage ist ein lokaler Schlüssel-Wert-Speicher auf dem Gerät
 * (ähnlich wie "lokaler Speicher" im Browser). (Persistenz)
 */
let authInstance: Auth;

try {
  /**
   * Wir verbinden Firebase Auth mit AsyncStorage.
   * Dadurch bleibt der Nutzer eingeloggt, bis er sich ausloggt
   * oder der lokale Speicher gelöscht wird. (Persistenz)
   */
  const persistence = getReactNativePersistence(ReactNativeAsyncStorage as any);

  /**
   * initializeAuth darf pro Firebase App nur einmal laufen.
   * Wenn das klappt, ist Auth sofort korrekt konfiguriert. (Persistenz)
   */
  authInstance = initializeAuth(app, { persistence });
  console.log("[firebase] initializeAuth OK (Login bleibt lokal gespeichert)");
} catch (e: any) {
  /**
   * Typischer Fall:
   * - Auth wurde schon initialisiert (z. B. durch Reload/Fast Refresh).
   *
   * Dann holen wir die bestehende Auth-Instanz
   * und versuchen, die lokale Speicherung nachträglich zu aktivieren. (Fallback)
   */
  console.log("[firebase] initializeAuth FAILED:", e?.message ?? e);

  /**
   * Bestehende Auth-Instanz verwenden, falls sie schon existiert.
   */
  authInstance = getAuth(app);

  try {
    /**
     * Erneut die AsyncStorage-Anbindung bauen. (Persistenz)
     */
    const persistence = getReactNativePersistence(ReactNativeAsyncStorage as any);

    /**
     * Lokale Speicherung nachträglich setzen.
     *
     * Wenn das scheitert, läuft die App weiter, aber:
     * - der Login-Zustand kann nach einem Neustart verloren gehen,
     *   weil er nicht lokal gespeichert werden konnte. (Persistenz)
     */
    setPersistence(authInstance, persistence).catch((err) => {
      console.log("[firebase] setPersistence FAILED:", err?.message ?? err);
    });

    console.log("[firebase] setPersistence gestartet (Fallback)");
  } catch (e2: any) {
    /**
     * Wenn AsyncStorage nicht verfügbar ist, ist dauerhafter Login nicht möglich.
     * Dann ist ein erneuter Login nach App-Neustart wahrscheinlich. (Persistenz)
     */
    console.log("[firebase] AsyncStorage nicht verfügbar:", e2?.message ?? e2);
  }
}

/**
 * Export der zentralen Instanzen:
 * - auth: Login/Logout und aktueller Nutzer
 * - db: Firestore Zugriff für App-Daten
 */
export const auth = authInstance;
export const db = getFirestore(app);
