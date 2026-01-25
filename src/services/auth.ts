import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  User,
} from "firebase/auth";
import { auth } from "./firebase";

/**
 * ============================================================================
 * Auth Service (Firebase)
 * ============================================================================
 * Diese Datei kapselt (versteckt) alle Login/Logout/Register-Aufrufe von Firebase,
 * damit die UI nur mit einfachen Funktionen arbeitet und keine Firebase-Details kennt.
 * (Abstraktion)
 */

/**
 * Abonniert Änderungen am Login-Status.
 *
 * Was passiert hier?
 * - Firebase ruft den Callback immer dann auf, wenn sich der eingeloggte Nutzer ändert,
 *   z. B. nach Login, Logout oder beim App-Start. (Auth-State / Login-Status)
 *
 * Rückgabewert:
 * - Eine Funktion zum Beenden des Abos, damit keine Listener "liegen bleiben". (unsubscribe)
 */
export function subscribeToAuth(cb: (user: User | null) => void) {
  return onAuthStateChanged(auth, cb);
}

/**
 * Macht aus technischen Firebase-Fehlercodes verständliche UI-Meldungen.
 *
 * Warum?
 * - Firebase liefert Fehler wie "auth/invalid-email".
 * - Die App soll stattdessen kurze, klare Hinweise anzeigen. (benutzerfreundlich)
 *
 * Rückgabe:
 * - Einheitliches Objekt { title, message }, damit alle Screens gleich damit umgehen können. (Standardformat)
 */
function mapAuthErrorToMessage(err: unknown): { title: string; message: string } {
  const fallback = {
    title: "Aktion fehlgeschlagen",
    message: "Bitte versuche es später erneut.",
  };

  // Wenn wir keinen brauchbaren Fehler bekommen, zeigen wir den generischen Hinweis. (Fallback)
  if (!err || typeof err !== "object") return fallback;

  const anyErr = err as any;
  const code = typeof anyErr.code === "string" ? anyErr.code : "";
  const message = typeof anyErr.message === "string" ? anyErr.message : "";

  /**
   * Häufigster Fehler im Alltag:
   * - Gerät ist offline oder Netzwerk blockiert.
   * - Firebase meldet dann oft network-request-failed oder enthält "network" im Text. (Netzwerkfehler)
   */
  if (code === "auth/network-request-failed" || message.toLowerCase().includes("network")) {
    return {
      title: "Keine Internetverbindung",
      message: "Bitte verbinde dich mit dem Internet und versuche es erneut.",
    };
  }

  /**
   * Login / Passwort-Fehler:
   * Hier gruppieren wir mehrere Codes, die für Nutzer am Ende dasselbe bedeuten:
   * "E-Mail oder Passwort stimmt nicht". (Zusammenfassen)
   */
  if (code === "auth/invalid-email") {
    return { title: "Ungültige E-Mail", message: "Bitte prüfe die E-Mail-Adresse." };
  }

  if (
    code === "auth/user-not-found" ||
    code === "auth/wrong-password" ||
    code === "auth/invalid-credential"
  ) {
    return { title: "Login fehlgeschlagen", message: "E-Mail oder Passwort ist falsch." };
  }

  if (code === "auth/too-many-requests") {
    return {
      title: "Zu viele Versuche",
      message: "Bitte warte kurz und versuche es später erneut.",
    };
  }

  /**
   * Registrierung:
   * Typische Fälle:
   * - E-Mail existiert schon
   * - Passwort ist zu kurz/schwach
   */
  if (code === "auth/email-already-in-use") {
    return {
      title: "E-Mail bereits verwendet",
      message: "Bitte nutze eine andere E-Mail oder logge dich ein.",
    };
  }

  if (code === "auth/weak-password") {
    return {
      title: "Passwort zu schwach",
      message: "Bitte wähle ein stärkeres Passwort (mindestens 6 Zeichen).",
    };
  }

  // Alles andere: keine technischen Details zeigen, nur generisch. (Fehler verbergen)
  return fallback;
}

/**
 * Registriert einen Nutzer mit E-Mail + Passwort.
 *
 * Wichtig für die UI:
 * - Wir werfen keinen Firebase-Fehler weiter,
 *   sondern immer { title, message } als verständliches Fehlerobjekt. (Standardformat)
 */
export async function register(email: string, password: string) {
  try {
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    return cred.user;
  } catch (e) {
    // UI bekommt nur verständlichen Text. (Mapping)
    throw mapAuthErrorToMessage(e);
  }
}

/**
 * Loggt einen Nutzer mit E-Mail + Passwort ein.
 *
 * Gleiches Muster wie bei register():
 * - Erfolg: gibt den User zurück
 * - Fehler: wirft { title, message } statt Firebase-Fehlercode. (Standardformat)
 */
export async function login(email: string, password: string) {
  try {
    const cred = await signInWithEmailAndPassword(auth, email, password);
    return cred.user;
  } catch (e) {
    throw mapAuthErrorToMessage(e);
  }
}

/**
 * Loggt den Nutzer aus.
 *
 * Auch hier:
 * - Fehler werden in ein verständliches Objekt umgewandelt,
 *   damit die UI keine technischen Codes anzeigen muss. (Mapping)
 */
export async function logout() {
  try {
    await signOut(auth);
  } catch (e) {
    throw mapAuthErrorToMessage(e);
  }
}
