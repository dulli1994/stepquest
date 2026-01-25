import NetInfo from "@react-native-community/netinfo";
import { Link, router } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { showToast } from "../../src/components/ToastProvider";
import { register } from "../../src/services/auth";
import { setUsername } from "../../src/services/db";

/**
 * ============================================================================
 * Screen: Register
 * ============================================================================
 * Aufgaben:
 * - Account erstellen (Firebase Auth)
 * - Direkt danach den Benutzernamen fest vergeben und speichern (Firestore)
 * - Ohne Internet nicht “crashen”, sondern sauber abbrechen und erklären (Offline-Handling)
 *
 * Wichtige Besonderheit:
 * - Registrierung hat 2 Schritte:
 *   1) Auth-Account anlegen
 *   2) Username in Firestore reservieren + im User-Dokument speichern
 * - Schritt 1 kann schon erfolgreich sein, auch wenn Schritt 2 danach scheitert.
 *   Dann existiert der Account, aber der Username ist noch nicht gesetzt → wir müssen das klar sagen.
 * ============================================================================
 */

/**
 * Normalisiert einen Benutzernamen:
 * - display: getrimmt, so wie der Nutzer ihn sehen soll
 * - lower: alles klein, um “Groß/Klein egal” vergleichen zu können (case-insensitive) (Case-Insensitive)
 */
function normalizeUsername(raw: string) {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  return { display: trimmed, lower };
}

export default function RegisterScreen() {
  // --------------------------------------------------------------------------
  // Form-State: Was der/die Nutzer:in eingibt
  // --------------------------------------------------------------------------
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [username, setUsernameInput] = useState("");

  // --------------------------------------------------------------------------
  // UI-State: verhindert Mehrfachklicks und zeigt “gerade beschäftigt” (busy) (Busy-State)
  // --------------------------------------------------------------------------
  const [busy, setBusy] = useState(false);

  // --------------------------------------------------------------------------
  // Online-State: Registrierung braucht Internet (Auth + Firestore), daher blocken wir offline früh
  // (NetInfo = Netzwerk-Info / Verbindungsstatus) (NetInfo)
  // --------------------------------------------------------------------------
  const [isOnline, setIsOnline] = useState(true);

  // --------------------------------------------------------------------------
  // Mounted-Guard: verhindert setState, wenn der Screen schon weg ist (nach Navigation) (Mounted-Guard)
  // --------------------------------------------------------------------------
  const isMountedRef = useRef(true);

  // Netzwerkstatus beobachten (einmal initial + dann per Listener) (Event-Listener)
  useEffect(() => {
    isMountedRef.current = true;

    NetInfo.fetch()
      .then((state) => {
        // Wir nehmen das beste verfügbare Signal: “internet reachable” ist oft genauer als “connected”
        // (Fallback-Regel: wenn etwas fehlt, nutzen wir das nächste) (Fallback)
        const online = (state.isInternetReachable ?? state.isConnected ?? true) === true;
        if (isMountedRef.current) setIsOnline(online);
      })
      .catch(() => {
        // Wenn NetInfo selbst scheitert: lieber nicht hart blocken (konservativ) (Conservative Default)
        if (isMountedRef.current) setIsOnline(true);
      });

    const unsub = NetInfo.addEventListener((state) => {
      const online = (state.isInternetReachable ?? state.isConnected ?? true) === true;
      if (isMountedRef.current) setIsOnline(online);
    });

    return () => {
      isMountedRef.current = false;
      unsub();
    };
  }, []);

  /**
   * Fehler-Mapping:
   * Wir machen aus “technischen” Fehlern verständliche Toast-Texte
   * (Fehlerübersetzung: Code -> Klartext) (Error-Mapping)
   */
  const mapRegisterErrorToToast = useCallback(
    (err: unknown, phase: "auth" | "username" | "unknown") => {
      const e = err as { code?: string; message?: string; title?: string };
      const code = String(e?.code ?? "").toLowerCase();
      const msg = String(e?.message ?? "").toLowerCase();

      // 1) Netzwerk/Offline/Timeout: egal ob Auth oder Firestore, der Tipp bleibt gleich
      // (typische Netzwerkfehler) (Network Errors)
      if (code.includes("network") || msg.includes("network") || code.includes("unavailable") || code.includes("deadline")) {
        return {
          type: "info" as const,
          title: "Keine Internetverbindung",
          message: "Bitte prüfe deine Verbindung und versuche es erneut.",
        };
      }

      // 2) Auth-spezifisch
      if (code.includes("auth/email-already-in-use")) {
        return {
          type: "error" as const,
          title: "Registrierung nicht möglich",
          message: "Zu dieser E-Mail-Adresse existiert bereits ein Konto.",
        };
      }
      if (code.includes("auth/invalid-email")) {
        return {
          type: "error" as const,
          title: "Ungültige E-Mail",
          message: "Bitte überprüfe die E-Mail-Adresse.",
        };
      }
      if (code.includes("auth/weak-password")) {
        return {
          type: "error" as const,
          title: "Passwort zu schwach",
          message: "Bitte wähle ein stärkeres Passwort (mindestens 6 Zeichen).",
        };
      }

      // 3) Username-Reservierung:
      // Je nach Implementierung kommt hier ein Firestore-Code oder ein “normaler” Error.
      // Wir behandeln beides verständlich (Name belegt / später erneut) (Reservation)
      if (phase === "username") {
        // Wenn setUsername(...) bei euch schon {title,message} wirft, nehmen wir das direkt
        if (typeof (e as any)?.title === "string" && typeof (e as any)?.message === "string") {
          return {
            type: "error" as const,
            title: (e as any).title,
            message: (e as any).message,
          };
        }

        if (code.includes("already-exists") || code.includes("failed-precondition")) {
          return {
            type: "error" as const,
            title: "Benutzername belegt",
            message: "Bitte wähle einen anderen Benutzernamen.",
          };
        }

        return {
          type: "error" as const,
          title: "Benutzername konnte nicht gespeichert werden",
          message:
            "Dein Account wurde erstellt, aber der Benutzername konnte gerade nicht gespeichert werden. Bitte versuche es erneut, sobald du stabiles Internet hast.",
        };
      }

      // 4) Berechtigungen
      if (code.includes("permission-denied")) {
        return {
          type: "error" as const,
          title: "Aktion nicht möglich",
          message: "Das ist aktuell nicht erlaubt. Bitte versuche es später erneut.",
        };
      }

      // 5) Fallback
      if (phase === "auth") {
        return {
          type: "error" as const,
          title: "Registrierung nicht möglich",
          message: "Bitte versuche es später erneut.",
        };
      }

      return {
        type: "error" as const,
        title: "Etwas ist schiefgelaufen",
        message: "Bitte versuche es später erneut.",
      };
    },
    []
  );

  /**
   * Username-Check:
   * Wir prüfen ein paar Regeln direkt im Screen, damit wir nicht mit ungültigen Daten ans Backend gehen
   * (Vorprüfung im Client) (Client Validation)
   */
  const validateUsername = useCallback((raw: string) => {
    const { display, lower } = normalizeUsername(raw);

    if (!display) {
      showToast({ type: "info", title: "Fehlt", message: "Bitte gib einen Benutzernamen ein." });
      return { ok: false as const };
    }

    if (display.length < 3) {
      showToast({ type: "info", title: "Zu kurz", message: "Benutzername muss mindestens 3 Zeichen haben." });
      return { ok: false as const };
    }

    if (lower.length > 20) {
      showToast({ type: "info", title: "Zu lang", message: "Benutzername darf maximal 20 Zeichen haben." });
      return { ok: false as const };
    }

    // Erlaubt: Buchstaben/Zahlen sowie . _ -
    // (Regex = Musterprüfung) (Regular Expression)
    if (!/^[a-z0-9._-]+$/i.test(display)) {
      showToast({
        type: "info",
        title: "Ungültig",
        message: "Bitte nur Buchstaben/Zahlen sowie . _ - verwenden (keine Leerzeichen).",
      });
      return { ok: false as const };
    }

    return { ok: true as const, display, lower };
  }, []);

  /**
   * E-Mail/Passwort-Check:
   * Minimale Regeln, um offensichtliche Fehler früh abzufangen (Vorprüfung) (Client Validation)
   */
  const validateCredentials = useCallback((rawEmail: string, rawPassword: string) => {
    const cleanEmail = rawEmail.trim();

    if (!cleanEmail) {
      showToast({ type: "info", title: "Fehlt", message: "Bitte gib eine E-Mail-Adresse ein." });
      return { ok: false as const };
    }

    if (!rawPassword || rawPassword.length < 6) {
      showToast({ type: "info", title: "Fehlt", message: "Passwort muss mindestens 6 Zeichen haben." });
      return { ok: false as const };
    }

    return { ok: true as const, email: cleanEmail, password: rawPassword };
  }, []);

  /**
   * Registrierung:
   * 1) Auth-Account erstellen
   * 2) Username eindeutig “fest vergeben” und beim User speichern (Reservation) (Reservation)
   *
   * Wichtig:
   * - Wenn Schritt 1 klappt und Schritt 2 scheitert, sagen wir klar:
   *   “Account existiert bereits – Username später nochmal setzen.”
   */
  const onRegister = useCallback(async () => {
    if (busy) return;

    // Offline-Check: Ohne Internet ist Registrierung sinnlos → freundlich abbrechen (Early Return)
    if (!isOnline) {
      showToast({
        type: "info",
        title: "Keine Internetverbindung",
        message: "Bitte verbinde dich mit dem Internet und versuche es erneut.",
      });
      return;
    }

    const usernameRes = validateUsername(username);
    if (!usernameRes.ok) return;

    const credRes = validateCredentials(email, password);
    if (!credRes.ok) return;

    try {
      setBusy(true);

      // Schritt 1: Auth erstellen
      let user: { uid: string };
      try {
        user = await register(credRes.email, credRes.password);
      } catch (err) {
        showToast(mapRegisterErrorToToast(err, "auth"));
        return;
      }

      // Schritt 2: Username reservieren
      try {
        await setUsername(user.uid, usernameRes.display);
      } catch (err) {
        // Hier ist der Account schon da, aber Username evtl. noch nicht gespeichert → klar kommunizieren
        showToast(mapRegisterErrorToToast(err, "username"));
        return;
      }

      // Erfolgreich → in die App
      router.replace("/(tabs)/home");
    } finally {
      if (isMountedRef.current) setBusy(false);
    }
  }, [busy, isOnline, username, email, password, validateUsername, validateCredentials, mapRegisterErrorToToast]);

  // Button-Status (deaktiviert bei busy/offline) (UI-Feedback)
  const buttonDisabled = busy || !isOnline;
  const buttonLabel = busy ? "Bitte warten..." : !isOnline ? "Offline" : "Registrieren";

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Account erstellen</Text>

      <TextInput
        placeholderTextColor="#777"
        style={styles.input}
        placeholder="Benutzername"
        autoCapitalize="none"
        autoCorrect={false}
        value={username}
        editable={!busy}
        // Wir entfernen Leerzeichen direkt, weil sie laut Regel nicht erlaubt sind (Sanitizing) (Sanitizing)
        onChangeText={(t) => setUsernameInput(t.replace(/\s+/g, ""))}
        returnKeyType="next"
        accessibilityLabel="Benutzername Eingabefeld"
      />

      <TextInput
        placeholderTextColor="#777"
        style={styles.input}
        placeholder="E-Mail"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        value={email}
        editable={!busy}
        onChangeText={setEmail}
        returnKeyType="next"
        accessibilityLabel="E-Mail Eingabefeld"
      />

      <TextInput
        placeholderTextColor="#777"
        style={styles.input}
        placeholder="Passwort (mind. 6 Zeichen)"
        secureTextEntry
        value={password}
        editable={!busy}
        onChangeText={setPassword}
        returnKeyType="done"
        onSubmitEditing={onRegister}
        accessibilityLabel="Passwort Eingabefeld"
      />

      <Pressable
        style={[styles.button, buttonDisabled && styles.buttonDisabled]}
        onPress={onRegister}
        disabled={buttonDisabled}
        accessibilityRole="button"
        accessibilityLabel="Registrieren"
      >
        <Text style={styles.buttonText}>{buttonLabel}</Text>
      </Pressable>

      <Link href="/(auth)/login" style={styles.link}>
        Schon einen Account? Zum Login
      </Link>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: 24,
    justifyContent: "center",
    gap: 12,
    backgroundColor: "#fff",
  },
  title: {
    fontSize: 24,
    fontWeight: "700",
    marginBottom: 12,
    textAlign: "center",
    color: "#111",
  },
  input: {
    borderWidth: 1,
    borderColor: "#ccc",
    borderRadius: 10,
    padding: 12,
    color: "#111",
    backgroundColor: "#fff",
  },
  button: {
    borderRadius: 10,
    padding: 12,
    alignItems: "center",
    backgroundColor: "#111",
  },
  buttonDisabled: { opacity: 0.6 },
  buttonText: { fontSize: 16, fontWeight: "600", color: "#fff" },
  link: { textAlign: "center", marginTop: 8, color: "#111" },
});
