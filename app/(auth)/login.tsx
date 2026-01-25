import NetInfo from "@react-native-community/netinfo";
import { Link, router } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { showToast } from "../../src/components/ToastProvider";
import { login } from "../../src/services/auth";

/**
 * ============================================================================
 * Screen: Login
 * ============================================================================
 * Aufgaben:
 * - Login per E-Mail/Passwort ausführen (Firebase Auth über services/auth)
 * - Vor dem Login prüfen, ob Internet da ist (NetInfo), damit wir offline sauber abbrechen
 * - Fehler immer als Toast zeigen – ohne technische Firebase-Codes
 *
 * Wichtige Idee:
 * - Der Auth-Service wirft schon "fertige" Fehlermeldungen für Nutzer:innen
 *   (benutzerfreundlicher Fehlertext) (Error-Mapping)
 * - Dieser Screen zeigt diese Meldungen nur noch an, statt selbst Firebase zu interpretieren
 * ============================================================================
 */
export default function LoginScreen() {
  // --------------------------------------------------------------------------
  // Form-State: Was der/die Nutzer:in gerade tippt
  // --------------------------------------------------------------------------
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  // --------------------------------------------------------------------------
  // UI-State: verhindert Mehrfachklicks und zeigt "busy" (gerade am Arbeiten) (Busy-State)
  // --------------------------------------------------------------------------
  const [busy, setBusy] = useState(false);

  // --------------------------------------------------------------------------
  // Online-State: "best effort" Internet-Erkennung, damit wir Login offline blocken können
  // (NetInfo = Netzwerk-Info / Verbindungsstatus) (NetInfo)
  // --------------------------------------------------------------------------
  const [isOnline, setIsOnline] = useState(true);

  // --------------------------------------------------------------------------
  // Mounted-Guard: verhindert, dass wir nach einem schnellen Screen-Wechsel
  // noch setState aufrufen (State-Update nach Unmount) (Mounted-Guard)
  // --------------------------------------------------------------------------
  const isMountedRef = useRef(true);

  /**
   * Netzwerkstatus beobachten:
   * - Erst einmal abfragen (damit isOnline sofort stimmt)
   * - Dann Listener aktiv halten, um Wechsel mitzubekommen (Event-Listener)
   */
  useEffect(() => {
    isMountedRef.current = true;

    NetInfo.fetch()
      .then((state) => {
        // "best effort": je nach Plattform/OS-Version sind manche Felder zuverlässiger als andere
        // Wir nehmen das beste Signal, das wir kriegen (Fallback-Logik) (Fallback)
        const online = (state.isInternetReachable ?? state.isConnected ?? true) === true;
        if (isMountedRef.current) setIsOnline(online);
      })
      .catch(() => {
        // Wenn NetInfo selbst scheitert: lieber nicht hart "offline" annehmen,
        // sonst blocken wir Login fälschlicherweise (konservatives Verhalten) (Conservative Default)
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
   * - Validierung (nur das Nötigste, um unnötige Requests zu vermeiden)
   * - Offline sofort freundlich abbrechen
   * - Bei Fehlern: Toast mit Text aus dem Auth-Service
   */
  const onLogin = useCallback(async () => {
    if (busy) return;

    const trimmedEmail = email.trim();

    // Kleine Vorprüfung, damit wir nicht mit leeren Feldern ans Backend gehen (Client-Validierung) (Validation)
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

    // Offline-Check:
    // Ohne Internet würde der Login sowieso scheitern – wir sparen uns den Request
    // und geben direkt eine klare Meldung (früher Abbruch) (Early Return)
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

      // Login-Request:
      // Der Auth-Service wandelt technische Fehler bereits in Nutzertexte um
      // (Fehlerübersetzung: aus Code -> verständlicher Text) (Error-Mapping)
      await login(trimmedEmail, password);

      // Navigation:
      // Nach erfolgreichem Login direkt in die App (Tab-Home) (Redirect)
      router.replace("/(tabs)/home");
    } catch (err: any) {
      // Erwartet ist ein "freundliches" Fehlerobjekt:
      // { title: string; message: string } (Fehlerformat) (Error-Shape)
      showToast({
        type: "error",
        title: err?.title ?? "Login nicht möglich",
        message: err?.message ?? "Bitte versuche es später erneut.",
      });
    } finally {
      // Wichtig: nur setState, wenn der Screen noch existiert
      // (verhindert Warnungen/Crashes bei schnellem Navigieren) (Mounted-Guard)
      if (isMountedRef.current) setBusy(false);
    }
  }, [busy, email, password, isOnline]);

  /**
   * Button-UI:
   * - Deaktiviert, wenn gerade ein Login läuft oder wenn offline
   * - Label passt sich an, damit man direkt versteht, warum es nicht geht (UI-Feedback)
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
