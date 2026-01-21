import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  User,
} from "firebase/auth";
import { auth } from "./firebase";

/**
 * Abonniert den Firebase Auth State.
 * Wird typischerweise im RootLayout genutzt, um Login/Logout zu erkennen.
 */
export function subscribeToAuth(cb: (user: User | null) => void) {
  return onAuthStateChanged(auth, cb);
}

/**
 * Wandelt technische Firebase/Auth-Fehler in benutzerfreundliche Meldungen um.
 * Ziel: Keine technischen Codes oder Stacktraces in der UI anzeigen.
 */
function mapAuthErrorToMessage(err: unknown): { title: string; message: string } {
  const fallback = {
    title: "Aktion fehlgeschlagen",
    message: "Bitte versuche es später erneut.",
  };

  if (!err || typeof err !== "object") return fallback;

  const anyErr = err as any;
  const code = typeof anyErr.code === "string" ? anyErr.code : "";
  const message = typeof anyErr.message === "string" ? anyErr.message : "";

  // Häufigster Offline-/Netzwerk-Fall (Auth, Firestore, generell fetch): network-request-failed
  if (code === "auth/network-request-failed" || message.toLowerCase().includes("network")) {
    return {
      title: "Keine Internetverbindung",
      message: "Bitte verbinde dich mit dem Internet und versuche es erneut.",
    };
  }

  // Login / Passwort
  if (code === "auth/invalid-email") {
    return { title: "Ungültige E-Mail", message: "Bitte prüfe die E-Mail-Adresse." };
  }
  if (code === "auth/user-not-found" || code === "auth/wrong-password" || code === "auth/invalid-credential") {
    return { title: "Login fehlgeschlagen", message: "E-Mail oder Passwort ist falsch." };
  }
  if (code === "auth/too-many-requests") {
    return {
      title: "Zu viele Versuche",
      message: "Bitte warte kurz und versuche es später erneut.",
    };
  }

  // Registrierung
  if (code === "auth/email-already-in-use") {
    return { title: "E-Mail bereits verwendet", message: "Bitte nutze eine andere E-Mail oder logge dich ein." };
  }
  if (code === "auth/weak-password") {
    return { title: "Passwort zu schwach", message: "Bitte wähle ein stärkeres Passwort (mindestens 6 Zeichen)." };
  }

  // Sonst: generischer Fehler, ohne technische Details.
  return fallback;
}

/**
 * Registrierung eines Users per E-Mail/Passwort.
 * Wir werfen bewusst eine benutzerfreundliche Error-Struktur, damit UI keinen technischen Text anzeigen muss.
 */
export async function register(email: string, password: string) {
  try {
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    return cred.user;
  } catch (e) {
    const mapped = mapAuthErrorToMessage(e);
    // Einheitliches Error-Objekt für UI: { title, message }
    throw mapped;
  }
}

/**
 * Login per E-Mail/Passwort.
 * Wir werfen bewusst eine benutzerfreundliche Error-Struktur, damit UI keinen technischen Text anzeigen muss.
 */
export async function login(email: string, password: string) {
  try {
    const cred = await signInWithEmailAndPassword(auth, email, password);
    return cred.user;
  } catch (e) {
    const mapped = mapAuthErrorToMessage(e);
    throw mapped;
  }
}

/**
 * Logout.
 * Auch hier wird ein benutzerfreundlicher Fehler geworfen, falls signOut fehlschlägt.
 */
export async function logout() {
  try {
    await signOut(auth);
  } catch (e) {
    const mapped = mapAuthErrorToMessage(e);
    throw mapped;
  }
}
