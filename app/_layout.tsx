import NetInfo from "@react-native-community/netinfo";
import { Stack, router, useSegments } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import "react-native-reanimated";

/**
 * Statischer Import:
 * Dadurch wird TaskManager.defineTask(...) bereits beim Bundle-Load ausgeführt.
 * Das ist für Expo Background Tasks erforderlich, damit die Task-Definition registriert ist,
 * bevor registerTaskAsync(...) aufgerufen wird.
 */
import "../src/tasks/stepsBackgroundTask";

import { ToastProvider, showToast } from "../src/components/ToastProvider";
import { subscribeToAuth } from "../src/services/auth";
import { ensureUserAndScore } from "../src/services/db";
import { initAudioModeOnce } from "../src/services/feedback";
import { initNotifications } from "../src/services/notifications";
import { registerStepsBackgroundTask } from "../src/tasks/stepsBackgroundTask";

/**
 * Expo Router Einstellung:
 * Der "(auth)" Bereich wird als Anchor genutzt, um das Routing sauber zu steuern.
 */
export const unstable_settings = {
  anchor: "(auth)",
};

export default function RootLayout() {
  /**
   * Segmente des aktuellen Routes (z. B. "(auth)" oder "(tabs)").
   * Wird genutzt, um nach dem Auth-Check in die richtige Gruppe zu navigieren.
   */
  const segments = useSegments();

  /**
   * authReady:
   * Wird auf true gesetzt, sobald wir einmal den Auth-State erhalten haben.
   * Vorher rendern wir nichts, um Flackern und Fehl-Routing zu vermeiden.
   */
  const [authReady, setAuthReady] = useState(false);

  /**
   * isSignedIn:
   * True, wenn ein User eingeloggt ist (oder wir ihn als eingeloggt behandeln).
   * False, wenn kein User vorhanden ist.
   */
  const [isSignedIn, setIsSignedIn] = useState(false);

  /**
   * isOnline:
   * Best effort Netzwerkstatus, genutzt für UX (Banner/Toasts) und um unnötige Backend-Aktionen zu vermeiden.
   */
  const [isOnline, setIsOnline] = useState(true);

  /**
   * Refs:
   * - prevOnlineRef: merkt sich den letzten Online-Status, damit wir Toasts nur bei Statuswechsel zeigen
   * - isOnlineRef: liefert den aktuellen Online-Status in Callbacks, ohne dass Effects neu registriert werden müssen
   */
  const prevOnlineRef = useRef<boolean | null>(null);
  const isOnlineRef = useRef<boolean>(true);

  /**
   * Guard-Refs, um wiederholte Toasts zu vermeiden.
   * - didOfflineEnsureToastRef: verhindert, dass bei wiederholten Auth-Callbacks offline ständig der gleiche Toast kommt
   */
  const didOfflineEnsureToastRef = useRef(false);

  /**
   * Setzt den Audio-Mode einmal beim App-Start.
   * Fehler werden bewusst geschluckt, weil Audio-Init für die App nicht kritisch ist.
   */
  useEffect(() => {
    initAudioModeOnce().catch(() => {});
  }, []);

  /**
   * Registriert den Background Task einmal beim App-Start.
   * Fehler werden bewusst geschluckt, da Background Tasks "best effort" sind.
   */
  useEffect(() => {
    registerStepsBackgroundTask().catch(() => {});
  }, []);

  /**
   * ✅ Notifications global initialisieren:
   * - Notification Handler (Foreground Anzeige)
   * - Android Channel (falls du es darin machst)
   *
   * Läuft nur einmal beim App-Start.
   */
  useEffect(() => {
    initNotifications().catch(() => {});
  }, []);

  /**
   * Beobachtet den Netzwerkstatus.
   * - Aktualisiert isOnline
   * - Zeigt benutzerfreundliche Toasts bei Wechsel auf Offline/Online
   */
  useEffect(() => {
    /**
     * Initialen Status laden, damit wir nicht auf das erste Listener-Event warten müssen.
     */
    NetInfo.fetch()
      .then((state) => {
        const online = (state.isInternetReachable ?? state.isConnected ?? true) === true;

        setIsOnline(online);
        isOnlineRef.current = online;

        prevOnlineRef.current = online;
      })
      .catch(() => {
        setIsOnline(true);
        isOnlineRef.current = true;
        prevOnlineRef.current = true;
      });

    /**
     * Live-Updates abonnieren.
     */
    const unsubscribe = NetInfo.addEventListener((state) => {
      const online = (state.isInternetReachable ?? state.isConnected ?? true) === true;

      setIsOnline(online);
      isOnlineRef.current = online;

      const prev = prevOnlineRef.current;
      if (prev === null) {
        prevOnlineRef.current = online;
        return;
      }

      /**
       * Toasts nur bei Statuswechsel anzeigen, um Spam zu vermeiden.
       */
      if (prev !== online) {
        prevOnlineRef.current = online;

        if (!online) {
          showToast({
            type: "info",
            title: "Keine Internetverbindung",
            message: "Einige Funktionen sind aktuell nicht verfügbar. Bitte verbinde dich mit dem Internet.",
          });
        } else {
          /**
           * Wenn wir wieder online sind, dürfen wir den Offline-Ensure-Toast beim nächsten Auth-Callback wieder zeigen,
           * falls es erneut zu einer Offline-Situation kommt.
           */
          didOfflineEnsureToastRef.current = false;

          showToast({
            type: "success",
            title: "Wieder online",
            message: "Du bist wieder verbunden. Inhalte können jetzt aktualisiert werden.",
          });
        }
      }
    });

    return unsubscribe;
  }, []);

  /**
   * Auth Listener:
   * - Reagiert auf Login/Logout
   * - Legt bei Login die Basis-Dokumente an (ensureUserAndScore), aber nur wenn online
   * - Stellt sicher, dass authReady am Ende immer true ist
   *
   * Offline-Anforderung:
   * - Bei fehlender Verbindung darf die App nicht abstürzen.
   * - Wir blockieren nicht hart, sondern erlauben Navigation, zeigen aber eine freundliche Meldung.
   */
  useEffect(() => {
    const unsub = subscribeToAuth(async (user) => {
      try {
        if (!user) {
          setIsSignedIn(false);
          return;
        }

        /**
         * Wenn offline, überspringen wir ensureUserAndScore.
         * Dadurch vermeiden wir unnötige Errors und erfüllen die Anforderung,
         * dass die App nicht abstürzt und freundlich kommuniziert.
         */
        if (!isOnlineRef.current) {
          setIsSignedIn(true);

          if (!didOfflineEnsureToastRef.current) {
            didOfflineEnsureToastRef.current = true;
            showToast({
              type: "info",
              title: "Offline-Modus",
              message: "Du bist eingeloggt, aber Daten können ohne Internet nicht aktualisiert werden.",
            });
          }

          return;
        }

        /**
         * Online: Basis-Dokumente sicherstellen.
         * Fehler werden nach außen abgefangen, damit der App-Start robust bleibt.
         */
        await ensureUserAndScore(user.uid);
        setIsSignedIn(true);
      } catch {
        /**
         * Wenn ensureUserAndScore fehlschlägt (z. B. Netzwerkfehler),
         * lassen wir den Nutzer trotzdem im eingeloggten Zustand, damit die App nicht blockiert.
         */
        setIsSignedIn(!!user);

        if (!isOnlineRef.current) {
          if (!didOfflineEnsureToastRef.current) {
            didOfflineEnsureToastRef.current = true;
            showToast({
              type: "info",
              title: "Offline-Modus",
              message: "Du bist eingeloggt, aber Daten können ohne Internet nicht aktualisiert werden.",
            });
          }
        } else {
          showToast({
            type: "error",
            title: "Verbindung zum Server fehlgeschlagen",
            message: "Bitte versuche es später erneut.",
          });
        }
      } finally {
        setAuthReady(true);
      }
    });

    return unsub;

    /**
     * isOnline wird bewusst nicht als Dependency aufgenommen, damit sich der Auth-Listener
     * nicht bei jeder Statusänderung neu registriert.
     */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Router-Gate:
   * Sobald der Auth-Status bekannt ist, navigieren wir in die passende Gruppe.
   *
   * - Nicht eingeloggt: immer in die Auth-Gruppe
   * - Eingeloggt: immer in die Tabs-Gruppe
   */
  useEffect(() => {
    if (!authReady) return;

    const inAuthGroup = segments[0] === "(auth)";

    if (!isSignedIn && !inAuthGroup) {
      router.replace("/(auth)/login");
      return;
    }

    if (isSignedIn && inAuthGroup) {
      router.replace("/(tabs)/home");
    }
  }, [authReady, isSignedIn, segments]);

  /**
   * Während der Auth-Status unbekannt ist, rendern wir nichts.
   * Das verhindert, dass kurz falsche Screens erscheinen.
   */
  if (!authReady) return null;

  return (
    <ToastProvider>
      <View style={{ flex: 1 }}>
        {/* Offline-Banner: dauerhaft sichtbar, solange keine Verbindung besteht. */}
        {!isOnline && (
          <View
            style={{
              paddingVertical: 10,
              paddingHorizontal: 12,
              borderBottomWidth: 1,
              borderBottomColor: "rgba(0,0,0,0.1)",
              backgroundColor: "white",
            }}
          >
            <Text style={{ fontSize: 13 }}>
              Keine Internetverbindung. Einige Funktionen sind nicht verfügbar.
            </Text>
          </View>
        )}

        {/* App-Navigation */}
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen name="(auth)" />
          <Stack.Screen name="(tabs)" />
        </Stack>

        <StatusBar style="auto" />
      </View>
    </ToastProvider>
  );
}
