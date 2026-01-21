import { Link, router } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import NetInfo from "@react-native-community/netinfo";

import { register } from "../../src/services/auth";
import { setUsername } from "../../src/services/db";
import { showToast } from "../../src/components/ToastProvider";

/**
 * Normalisiert einen Benutzernamen:
 * - display: getrimmt, so wie der Nutzer ihn sehen soll
 * - lower: lowercase, für Case-insensitive Vergleiche / Registry
 */
function normalizeUsername(raw: string) {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  return { display: trimmed, lower };
}

/**
 * Register Screen
 *
 * Anforderungen zur Offline-Fähigkeit:
 * - Bei fehlender Internetverbindung darf die App nicht abstürzen.
 * - Es soll eine benutzerfreundliche Meldung erscheinen (keine technischen Details).
 * - Die App muss offline nicht funktionsfähig sein, aber robuste Fehlerbehandlung haben.
 *
 * Zusätzlich wichtig beim Registrieren:
 * - Es gibt zwei Schritte (Auth anlegen, danach Username in Firestore reservieren).
 * - Wenn Schritt 1 erfolgreich ist, Schritt 2 aber scheitert (z. B. offline),
 *   muss die App das verständlich kommunizieren, damit der Nutzer weiß, was zu tun ist.
 */
export default function RegisterScreen() {
  /**
   * Form-State
   */
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [username, setUsernameInput] = useState("");

  /**
   * UI-State: verhindert Doppelklicks und zeigt einen "busy" Zustand.
   */
  const [busy, setBusy] = useState(false);

  /**
   * Online-State:
   * Registrieren benötigt Netzwerk (Auth + Firestore).
   * Wir verhindern Versuche ohne Internet und geben eine freundliche Meldung aus.
   */
  const [isOnline, setIsOnline] = useState(true);

  /**
   * Mounted-Guard:
   * Verhindert setState nach Unmount (z. B. bei schneller Navigation).
   */
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;

    // Initialen Netzwerkstatus abfragen.
    NetInfo.fetch()
      .then((state) => {
        const online = (state.isInternetReachable ?? state.isConnected ?? true) === true;
        if (isMountedRef.current) setIsOnline(online);
      })
      .catch(() => {
        // Falls NetInfo fehlschlägt, bleiben wir konservativ bei "online".
        if (isMountedRef.current) setIsOnline(true);
      });

    // Laufend auf Änderungen reagieren.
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
   * Übersetzt typische Auth/Firestore/Netzwerkfehler in benutzerfreundliche Texte.
   * Wichtig: Keine technischen Fehlermeldungen (z. B. Firebase-Details) anzeigen.
   */
  const mapRegisterErrorToToast = useCallback(
    (err: unknown, phase: "auth" | "username" | "unknown") => {
      const e = err as { code?: string; message?: string };
      const code = (e?.code ?? "").toLowerCase();

      // Netzwerk/Offline/Timeout typische Codes.
      if (
        code.includes("network") ||
        code.includes("unavailable") ||
        code.includes("timeout") ||
        code.includes("deadline")
      ) {
        return {
          type: "info" as const,
          title: "Keine Internetverbindung",
          message: "Bitte prüfe deine Verbindung und versuche es erneut.",
        };
      }

      // Auth: E-Mail bereits verwendet.
      if (code.includes("auth/email-already-in-use")) {
        return {
          type: "error" as const,
          title: "Registrierung nicht möglich",
          message: "Zu dieser E-Mail-Adresse existiert bereits ein Konto.",
        };
      }

      // Auth: ungültige E-Mail.
      if (code.includes("auth/invalid-email")) {
        return {
          type: "error" as const,
          title: "Ungültige E-Mail",
          message: "Bitte überprüfe die E-Mail-Adresse.",
        };
      }

      // Auth: zu schwaches Passwort.
      if (code.includes("auth/weak-password")) {
        return {
          type: "error" as const,
          title: "Passwort zu schwach",
          message: "Bitte wähle ein stärkeres Passwort (mindestens 6 Zeichen).",
        };
      }

      // Username-Reservation / Firestore: Name belegt.
      // Je nach Implementierung kann hier "already-exists", "failed-precondition" oder ein eigener Code kommen.
      if (phase === "username" && (code.includes("already-exists") || code.includes("failed-precondition"))) {
        return {
          type: "error" as const,
          title: "Benutzername belegt",
          message: "Bitte wähle einen anderen Benutzernamen.",
        };
      }

      // Berechtigungen (Rules).
      if (code.includes("permission-denied")) {
        return {
          type: "error" as const,
          title: "Aktion nicht möglich",
          message: "Das ist aktuell nicht erlaubt. Bitte versuche es später erneut.",
        };
      }

      // Fallback: je nach Phase leicht unterschiedliche, aber verständliche Texte.
      if (phase === "username") {
        return {
          type: "error" as const,
          title: "Benutzername konnte nicht gespeichert werden",
          message: "Bitte versuche es erneut, sobald du eine stabile Internetverbindung hast.",
        };
      }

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
   * Validiert Benutzernamen und gibt bei Fehlern einen Toast aus.
   * Returns: true, wenn ok; sonst false.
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

    // Erlaubt: Buchstaben/Zahlen . _ -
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
   * Validiert E-Mail/Passwort und gibt bei Fehlern einen Toast aus.
   * Returns: true, wenn ok; sonst false.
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
   * 1) Firebase Auth User erstellen
   * 2) Username in Firestore reservieren + im users/{uid} speichern
   *
   * Fehlerfälle:
   * - Offline: direkt abbrechen mit Toast
   * - Auth OK, Username fail: Toast mit konkretem Hinweis, dass der Nutzer erneut versuchen soll
   */
  const onRegister = useCallback(async () => {
    if (busy) return;

    // Offline-Check: Registrierung benötigt Netzwerk.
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

      // Schritt 1: Auth User erstellen.
      let user: { uid: string };
      try {
        user = await register(credRes.email, credRes.password);
      } catch (err) {
        showToast(mapRegisterErrorToToast(err, "auth"));
        return;
      }

      // Schritt 2: Username reservieren und im user-Dokument speichern.
      try {
        await setUsername(user.uid, usernameRes.display);
      } catch (err) {
        // Wichtig: Der Account existiert bereits, aber der Username ist nicht gesetzt.
        // Wir kommunizieren das klar, damit der Nutzer weiß, dass er es später erneut versuchen soll.
        showToast(mapRegisterErrorToToast(err, "username"));
        return;
      }

      // Navigation: RootLayout übernimmt das Auth-Gating,
      // aber wir navigieren zusätzlich direkt für eine schnellere UX.
      router.replace("/(tabs)/home");
    } finally {
      if (isMountedRef.current) setBusy(false);
    }
  }, [busy, isOnline, username, email, password, validateUsername, validateCredentials, mapRegisterErrorToToast]);

  /**
   * UI:
   * - Button wird deaktiviert, wenn busy oder offline
   * - Button-Label passt sich an (busy/offline)
   */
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
