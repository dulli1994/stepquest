import NetInfo from "@react-native-community/netinfo";
import { Link, router } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { showToast } from "../../src/components/ToastProvider";
import { login } from "../../src/services/auth";

/**
 * Login Screen
 *
 * Offline-Anforderung (Aufgabenstellung):
 * - Bei fehlender Internetverbindung darf die App nicht abstürzen.
 * - Es soll eine benutzerfreundliche Fehlermeldung erscheinen (keine technischen Details).
 * - Die App muss offline nicht funktionsfähig sein, aber robust reagieren.
 *
 * Wichtiger Hinweis zur Error-Strategie:
 * - login(...) aus src/services/auth wirft bereits benutzerfreundliche Fehlerobjekte:
 *   { title: string; message: string }
 * - Deshalb wird hier bewusst keine technische Firebase-Fehleranalyse mehr gemacht.
 */
export default function LoginScreen() {
  /**
   * Form-State
   */
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  /**
   * UI-State: verhindert Doppelklicks und zeigt "busy" an.
   */
  const [busy, setBusy] = useState(false);

  /**
   * Online-State:
   * Wird über NetInfo "best effort" ermittelt, um Login ohne Internet abzufangen.
   */
  const [isOnline, setIsOnline] = useState(true);

  /**
   * Mounted-Guard:
   * Verhindert setState nach Unmount (z. B. bei schneller Navigation).
   */
  const isMountedRef = useRef(true);

  /**
   * Netzwerkstatus beobachten:
   * - initialer Fetch (damit isOnline sofort korrekt ist)
   * - Listener für Änderungen
   *
   * Hinweis:
   * Der RootLayout zeigt zusätzlich ein globales Offline-Banner.
   * Diese Screen-Logik ist trotzdem sinnvoll, um Login-Requests offline zu verhindern.
   */
  useEffect(() => {
    isMountedRef.current = true;

    NetInfo.fetch()
      .then((state) => {
        const online = (state.isInternetReachable ?? state.isConnected ?? true) === true;
        if (isMountedRef.current) setIsOnline(online);
      })
      .catch(() => {
        // Falls NetInfo fehlschlägt, bleiben wir konservativ bei "online".
        if (isMountedRef.current) setIsOnline(true);
      });

    const unsubscribe = NetInfo.addEventListener((state) => {
      const online = (state.isInternetReachable ?? state.isConnected ?? true) === true;
      if (isMountedRef.current) setIsOnline(online);
    });

    return () => {
      isMountedRef.current = false;
      unsubscribe();
    };
  }, []);

  /**
   * Login-Handler:
   * - Validiert Eingaben
   * - Verhindert Login ohne Internet (freundliche Meldung)
   * - Fängt Fehler ab und zeigt Toast statt technischer Meldungen
   */
  const onLogin = useCallback(async () => {
    if (busy) return;

    const trimmedEmail = email.trim();

    // Einfache Client-Validierung, um unnötige Requests zu vermeiden.
    if (!trimmedEmail) {
      showToast({
        type: "info",
        title: "E-Mail fehlt",
        message: "Bitte gib deine E-Mail-Adresse ein.",
      });
      return;
    }

    if (!password) {
      showToast({
        type: "info",
        title: "Passwort fehlt",
        message: "Bitte gib dein Passwort ein.",
      });
      return;
    }

    // Offline-Check: App muss offline nicht funktionieren, aber soll sauber reagieren.
    if (!isOnline) {
      showToast({
        type: "info",
        title: "Keine Internetverbindung",
        message: "Bitte verbinde dich mit dem Internet und versuche es erneut.",
      });
      return;
    }

    try {
      setBusy(true);

      // Auth-Request (Netzwerk erforderlich).
      // login(...) wirft bei Fehlern ein benutzerfreundliches Objekt { title, message }.
      await login(trimmedEmail, password);

      // Navigation:
      // RootLayout übernimmt das Auth-Gating, aber die direkte Navigation verbessert die UX.
      router.replace("/(tabs)/home");
    } catch (err: any) {
      // Erwartet: { title, message } aus services/auth
      showToast({
        type: "error",
        title: err?.title ?? "Login nicht möglich",
        message: err?.message ?? "Bitte versuche es später erneut.",
      });
    } finally {
      if (isMountedRef.current) setBusy(false);
    }
  }, [busy, email, password, isOnline]);

  /**
   * UI:
   * - Button wird deaktiviert, wenn busy oder offline
   * - Button-Label passt sich an (busy/offline)
   */
  const buttonDisabled = busy || !isOnline;
  const buttonLabel = busy ? "Bitte warten..." : !isOnline ? "Offline" : "Login";

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Stepquest Login</Text>

      <TextInput
        placeholderTextColor="#777"
        style={styles.input}
        placeholder="E-Mail"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        value={email}
        onChangeText={setEmail}
        editable={!busy}
        returnKeyType="next"
        accessibilityLabel="E-Mail Eingabefeld"
      />

      <TextInput
        placeholderTextColor="#777"
        style={styles.input}
        placeholder="Passwort"
        secureTextEntry
        value={password}
        onChangeText={setPassword}
        editable={!busy}
        returnKeyType="done"
        onSubmitEditing={onLogin}
        accessibilityLabel="Passwort Eingabefeld"
      />

      <Pressable
        style={[styles.button, buttonDisabled && styles.buttonDisabled]}
        onPress={onLogin}
        disabled={buttonDisabled}
        accessibilityRole="button"
        accessibilityLabel="Login"
      >
        <Text style={styles.buttonText}>{buttonLabel}</Text>
      </Pressable>

      <Link href="/(auth)/register" style={styles.link}>
        Noch kein Account? Registrieren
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
