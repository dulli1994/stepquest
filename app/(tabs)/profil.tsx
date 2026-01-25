import { Ionicons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { LinearGradient } from "expo-linear-gradient";
import * as Location from "expo-location";
import { router } from "expo-router";
import { Pedometer } from "expo-sensors";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Keyboard,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";

import { showToast } from "../../src/components/ToastProvider";
import { logout } from "../../src/services/auth";
import { getCurrentStreak, getDailyGoal, getUser, setDailyGoal } from "../../src/services/db";
import { auth } from "../../src/services/firebase";
import {
  cancelDailyReminder,
  REMINDER_HOUR,
  REMINDER_MINUTE,
  scheduleDailyReminder,
} from "../../src/services/notifications";

/**
 * Diese Keys müssen mit deiner Home-Seite übereinstimmen.
 * Home kann diese lokalen Settings auslesen, um GPS/Schrittzählung wirklich zu deaktivieren.
 */
const STORAGE_SETTINGS = {
  notificationsEnabled: "stepquest.settings.notificationsEnabled",
  gpsEnabled: "stepquest.settings.gpsEnabled",
  pedometerEnabled: "stepquest.settings.pedometerEnabled",
} as const;

/**
 * Begrenzt eine Zahl auf einen Wertebereich.
 */
function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

export default function Profil() {
  const uid = auth.currentUser?.uid ?? null;
  const userEmail = auth.currentUser?.email ?? "User";

  const MIN_GOAL = 100;
  const MAX_GOAL = 50000;

  // UI
  const [loading, setLoading] = useState(true);
  const [savingGoal, setSavingGoal] = useState(false);

  // Profil-Daten (Firestore)
  const [username, setUsername] = useState<string>("User");
  const [streak, setStreak] = useState(0);

  // Goal edit
  const [goal, setGoal] = useState<number>(10000);
  const [goalInput, setGoalInput] = useState<string>("10000");
  const [isEditingGoal, setIsEditingGoal] = useState(false);

  // Impressum
  const [showImpressum, setShowImpressum] = useState(false);

  // Lokale Switches (offline-friendly)
  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean>(true);
  const [gpsEnabled, setGpsEnabled] = useState<boolean>(true);
  const [pedometerEnabled, setPedometerEnabled] = useState<boolean>(true);

  // Busy flags (Double-Toggle vermeiden)
  const [savingNotifications, setSavingNotifications] = useState(false);
  const [savingGps, setSavingGps] = useState(false);
  const [savingPedometer, setSavingPedometer] = useState(false);

  // Online: nur relevant für Firestore Reads/Writes (Goal/Streak/Username)
  const [isOnline, setIsOnline] = useState(true);

  // Guards
  const isMountedRef = useRef(true);
  const loadSeqRef = useRef(0);

  const goalPretty = useMemo(() => goal.toLocaleString("de-DE"), [goal]);
  const goalDisplayText = savingGoal ? "..." : goalPretty;

  /**
   * Netzwerkstatus beobachten (best effort).
   */
  useEffect(() => {
    isMountedRef.current = true;

    NetInfo.fetch()
      .then((state) => {
        const online = (state.isInternetReachable ?? state.isConnected ?? true) === true;
        if (isMountedRef.current) setIsOnline(online);
      })
      .catch(() => {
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
   * Lokale Switch-Settings beim Start laden (offline-friendly).
   */
  useEffect(() => {
    (async () => {
      try {
        const [nRaw, gRaw, pRaw] = await Promise.all([
          AsyncStorage.getItem(STORAGE_SETTINGS.notificationsEnabled),
          AsyncStorage.getItem(STORAGE_SETTINGS.gpsEnabled),
          AsyncStorage.getItem(STORAGE_SETTINGS.pedometerEnabled),
        ]);

        if (!isMountedRef.current) return;

        // Defaults: true (wenn Key nicht existiert)
        if (nRaw !== null) setNotificationsEnabled(nRaw === "true");
        if (gRaw !== null) setGpsEnabled(gRaw === "true");
        if (pRaw !== null) setPedometerEnabled(pRaw === "true");
      } catch {
        // Best effort: defaults bleiben true
      }
    })().catch(() => {});
  }, []);

  /**
   * Hilfsfunktion: System Settings öffnen (best effort).
   */
  const openSystemSettings = useCallback(async () => {
    try {
      await Linking.openSettings();
    } catch {
      // no-op
    }
  }, []);

  /**
   * GPS Permission (Foreground reicht für euer Training-Tracking).
   */
  const ensureGpsPermission = useCallback(async () => {
    const current = await Location.getForegroundPermissionsAsync();
    if (current.granted) return { ok: true as const };

    const req = await Location.requestForegroundPermissionsAsync();
    return { ok: req.granted === true };
  }, []);

  /**
   * Pedometer Permission (Motion/Fitness).
   */
  const ensurePedometerPermission = useCallback(async () => {
    const available = await Pedometer.isAvailableAsync();
    if (!available) {
      showToast({
        type: "info",
        title: "Schrittzähler nicht verfügbar",
        message: "Dein Gerät unterstützt keinen Pedometer.",
      });
      return { ok: false as const };
    }

    try {
      const perm = await Pedometer.requestPermissionsAsync();
      return { ok: perm.granted === true };
    } catch {
      // Best effort: manche Geräte/Configs brauchen keine explizite Permission
      return { ok: true as const };
    }
  }, []);

  /**
   * Profil-Daten laden (Firestore):
   * - Goal + Streak + Username
   * - Offline: kein Read, Screen bleibt stabil.
   */
  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;

    if (!uid) {
      if (isMountedRef.current && loadSeqRef.current === seq) setLoading(false);
      return;
    }

    if (!isOnline) {
      if (!isMountedRef.current || loadSeqRef.current !== seq) return;
      setLoading(false);
      showToast({
        type: "info",
        title: "Keine Internetverbindung",
        message: "Profil-Daten können ohne Internet nicht aktualisiert werden.",
      });
      return;
    }

    try {
      if (isMountedRef.current && loadSeqRef.current === seq) setLoading(true);

      const [g, s, u] = await Promise.all([getDailyGoal(uid), getCurrentStreak(uid), getUser(uid)]);

      if (!isMountedRef.current || loadSeqRef.current !== seq) return;

      const clamped = clamp(Math.round(g), MIN_GOAL, MAX_GOAL);
      setGoal(clamped);
      setGoalInput(String(clamped));
      setStreak(s);

      const uname = (u as any)?.username;
      setUsername(typeof uname === "string" && uname.trim().length > 0 ? uname.trim() : "User");
    } catch {
      if (!isMountedRef.current || loadSeqRef.current !== seq) return;
      showToast({
        type: "error",
        title: "Laden fehlgeschlagen",
        message: "Profil-Daten konnten nicht geladen werden. Bitte versuche es später erneut.",
      });
    } finally {
      if (isMountedRef.current && loadSeqRef.current === seq) setLoading(false);
    }
  }, [uid, isOnline]);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  /**
   * Daily Goal speichern (Firestore).
   */
  const onSaveGoal = useCallback(async () => {
    if (!uid) return;

    if (!isOnline) {
      showToast({
        type: "info",
        title: "Keine Internetverbindung",
        message: "Das Ziel kann ohne Internet nicht gespeichert werden.",
      });
      setGoalInput(String(goal));
      setIsEditingGoal(false);
      Keyboard.dismiss();
      return;
    }

    const n = Number(goalInput);
    if (!Number.isFinite(n) || n < MIN_GOAL || n > MAX_GOAL) {
      showToast({
        type: "info",
        title: "Ungültiges Ziel",
        message: `Bitte gib ein Ziel zwischen ${MIN_GOAL} und ${MAX_GOAL} ein.`,
      });
      setGoalInput(String(goal));
      setIsEditingGoal(false);
      Keyboard.dismiss();
      return;
    }

    try {
      setSavingGoal(true);
      await setDailyGoal(uid, n);

      if (!isMountedRef.current) return;

      setGoal(n);
      setIsEditingGoal(false);
      Keyboard.dismiss();

      showToast({
        type: "success",
        title: "Gespeichert",
        message: "Dein tägliches Schrittziel wurde aktualisiert.",
      });
    } catch {
      showToast({
        type: "error",
        title: "Speichern fehlgeschlagen",
        message: "Dein Ziel konnte nicht gespeichert werden. Bitte versuche es später erneut.",
      });
    } finally {
      if (isMountedRef.current) setSavingGoal(false);
    }
  }, [uid, isOnline, goalInput, goal]);

  /**
   * Notifications Toggle:
   * - Speichert Switch-Status lokal (damit Home ihn lesen kann)
   * - Schedult/cancelt Reminder über src/services/notifications.ts
   */
  const onToggleNotifications = useCallback(
    async (next: boolean) => {
      if (savingNotifications) return;

      try {
        setSavingNotifications(true);

        // Optimistic UI + lokal speichern
        setNotificationsEnabled(next);
        await AsyncStorage.setItem(STORAGE_SETTINGS.notificationsEnabled, String(next));

        if (next) {
          const res = await scheduleDailyReminder(AsyncStorage.getItem, AsyncStorage.setItem);
          if (!res.ok) {
            // Revert
            setNotificationsEnabled(false);
            await AsyncStorage.setItem(STORAGE_SETTINGS.notificationsEnabled, "false");

            showToast({
              type: "info",
              title: "Benachrichtigungen deaktiviert",
              message: "Bitte erlaube Benachrichtigungen in den Systemeinstellungen.",
            });
            await openSystemSettings();
            return;
          }

          showToast({
            type: "success",
            title: "Aktiviert",
            message: `Tägliche Erinnerung um ${String(REMINDER_HOUR).padStart(2, "0")}:${String(REMINDER_MINUTE).padStart(
              2,
              "0"
            )} Uhr.`,
          });
        } else {
          await cancelDailyReminder(AsyncStorage.getItem, AsyncStorage.removeItem);
          showToast({
            type: "info",
            title: "Deaktiviert",
            message: "Du bekommst keine täglichen Erinnerungen mehr.",
          });
        }
      } catch {
        showToast({
          type: "error",
          title: "Änderung fehlgeschlagen",
          message: "Bitte versuche es erneut.",
        });
      } finally {
        if (isMountedRef.current) setSavingNotifications(false);
      }
    },
    [savingNotifications, openSystemSettings]
  );

  /**
   * GPS Toggle (lokal + permission request bei ON).
   */
  const onToggleGps = useCallback(
    async (next: boolean) => {
      if (savingGps) return;

      try {
        setSavingGps(true);

        if (next) {
          const perm = await ensureGpsPermission();
          if (!perm.ok) {
            showToast({
              type: "info",
              title: "GPS nicht erlaubt",
              message: "Bitte erlaube Standortzugriff in den Systemeinstellungen.",
            });
            await openSystemSettings();

            // Revert
            setGpsEnabled(false);
            await AsyncStorage.setItem(STORAGE_SETTINGS.gpsEnabled, "false");
            return;
          }
        }

        setGpsEnabled(next);
        await AsyncStorage.setItem(STORAGE_SETTINGS.gpsEnabled, String(next));

        showToast({
          type: next ? "success" : "info",
          title: next ? "GPS aktiviert" : "GPS deaktiviert",
          message: next ? "Strecken-Tracking ist erlaubt." : "Strecken-Tracking wird nicht mehr genutzt.",
        });
      } catch {
        showToast({
          type: "error",
          title: "Änderung fehlgeschlagen",
          message: "Bitte versuche es erneut.",
        });
      } finally {
        if (isMountedRef.current) setSavingGps(false);
      }
    },
    [savingGps, ensureGpsPermission, openSystemSettings]
  );

  /**
   * Pedometer Toggle (lokal + permission request bei ON).
   */
  const onTogglePedometer = useCallback(
    async (next: boolean) => {
      if (savingPedometer) return;

      try {
        setSavingPedometer(true);

        if (next) {
          const perm = await ensurePedometerPermission();
          if (!perm.ok) {
            // Revert
            setPedometerEnabled(false);
            await AsyncStorage.setItem(STORAGE_SETTINGS.pedometerEnabled, "false");
            return;
          }
        }

        setPedometerEnabled(next);
        await AsyncStorage.setItem(STORAGE_SETTINGS.pedometerEnabled, String(next));

        showToast({
          type: next ? "success" : "info",
          title: next ? "Schritt-Tracking aktiviert" : "Schritt-Tracking deaktiviert",
          message: next ? "Schritte werden wieder erfasst." : "Schritte werden nicht mehr erfasst.",
        });
      } catch {
        showToast({
          type: "error",
          title: "Änderung fehlgeschlagen",
          message: "Bitte versuche es erneut.",
        });
      } finally {
        if (isMountedRef.current) setSavingPedometer(false);
      }
    },
    [savingPedometer, ensurePedometerPermission]
  );

  /**
   * Logout
   */
  const onLogout = useCallback(() => {
    Alert.alert("Abmelden", "Möchtest du dich wirklich abmelden?", [
      { text: "Abbrechen", style: "cancel" },
      {
        text: "Logout",
        style: "destructive",
        onPress: async () => {
          try {
            await logout();
            router.replace("/(auth)/login");
          } catch {
            showToast({
              type: "error",
              title: "Abmelden fehlgeschlagen",
              message: "Bitte versuche es später erneut.",
            });
          }
        },
      },
    ]);
  }, []);

  /**
   * Helper für Impressum Links
   */
  const openLink = useCallback((url: string) => {
    Linking.openURL(url).catch(() => {});
  }, []);

  return (
    <ScrollView style={styles.container} showsVerticalScrollIndicator={false}>
      <View style={styles.headerSpacer} />

      {/* --- NEUER HEADER MIT LOGO --- */}
      <View style={styles.headerRow}>
        <LinearGradient
          colors={["#5b72ff", "#8b5cf6"]}
          style={styles.logoContainer}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
        >
          <Ionicons name="footsteps" size={18} color="white" style={{ transform: [{ rotate: "-15deg" }] }} />
        </LinearGradient>
        <Text style={styles.appTitle}>StepQuest</Text>
      </View>
      {/* --------------------------- */}

      {/* Profil Header Card */}
      <LinearGradient colors={["#5b72ff", "#8b5cf6"]} style={styles.heroCard}>
        <View style={styles.profileInfo}>
          <View style={styles.avatarCircle}>
            <Ionicons name="person" size={40} color="white" />
          </View>
          <View>
            <Text style={styles.userName}>{loading ? "..." : username}</Text>
            <Text style={styles.userEmail}>{userEmail}</Text>
          </View>
        </View>

        <View style={styles.statsRow}>
          <View style={styles.statItem}>
            <Text style={styles.statValue}>156</Text>
            <Text style={styles.statLabel}>Level</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statItem}>
            <Text style={styles.statValue}>12</Text>
            <Text style={styles.statLabel}>Erfolge</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statItem}>
            <Text style={styles.statValue}>{loading ? "..." : streak}</Text>
            <Text style={styles.statLabel}>Serie</Text>
          </View>
        </View>
      </LinearGradient>

      {/* Profileinstellungen (alles in einer Gruppe) */}
      <Text style={styles.sectionTitle}>Profileinstellungen</Text>
      <View style={styles.settingsGroup}>
        <Pressable style={styles.settingItem} onPress={() => router.push("/buddy" as any)}>
          <View style={styles.settingIconText}>
            <Ionicons name="person-circle-outline" size={22} color="#475569" />
            <Text style={styles.settingLabel}>Avatar anpassen</Text>
          </View>
          <Ionicons name="chevron-forward" size={20} color="#cbd5e1" />
        </Pressable>

        {/* Pedometer Toggle */}
        <View style={styles.settingItem}>
          <View style={styles.settingIconText}>
            <Ionicons name="footsteps-outline" size={22} color="#475569" />
            <Text style={styles.settingLabel}>Schritt-Tracking</Text>
          </View>

          <Switch
            value={pedometerEnabled}
            onValueChange={(v) => onTogglePedometer(v).catch(() => {})}
            disabled={savingPedometer}
            trackColor={{ false: "#cbd5e1", true: "#5b72ff" }}
          />
        </View>

        {/* GPS Toggle */}
        <View style={styles.settingItem}>
          <View style={styles.settingIconText}>
            <Ionicons name="navigate-outline" size={22} color="#475569" />
            <Text style={styles.settingLabel}>Strecken-Tracking (GPS)</Text>
          </View>

          <Switch
            value={gpsEnabled}
            onValueChange={(v) => onToggleGps(v).catch(() => {})}
            disabled={savingGps}
            trackColor={{ false: "#cbd5e1", true: "#5b72ff" }}
          />
        </View>

        {/* Daily Goal */}
        <View style={styles.settingItem}>
          <View style={styles.settingIconText}>
            <Ionicons name="locate-outline" size={22} color="#475569" />
            <Text style={styles.settingLabel}>Tägliches Schrittziel</Text>
          </View>

          {isEditingGoal ? (
            <View style={styles.inputRow}>
              <TextInput
                style={styles.inlineInput}
                value={goalInput}
                onChangeText={setGoalInput}
                keyboardType="number-pad"
                autoFocus
                maxLength={5}
                editable={!savingGoal}
                onBlur={() => onSaveGoal().catch(() => {})}
                onSubmitEditing={() => onSaveGoal().catch(() => {})}
                accessibilityLabel="Tägliches Schrittziel Eingabefeld"
              />
            </View>
          ) : (
            <Pressable onPress={() => setIsEditingGoal(true)} disabled={savingGoal}>
              <Text style={styles.goalText}>{goalDisplayText}</Text>
            </Pressable>
          )}
        </View>

        {/* Notifications Toggle */}
        <View style={styles.settingItem}>
          <View style={styles.settingIconText}>
            <Ionicons name="notifications-outline" size={22} color="#475569" />
            <Text style={styles.settingLabel}>Benachrichtigungen</Text>
          </View>

          <Switch
            value={notificationsEnabled}
            onValueChange={(v) => onToggleNotifications(v).catch(() => {})}
            disabled={savingNotifications}
            trackColor={{ false: "#cbd5e1", true: "#5b72ff" }}
          />
        </View>

        {/* Impressum & Rechtliches (jetzt in derselben Gruppe) */}
        <Pressable style={[styles.settingItem, styles.noBorder]} onPress={() => setShowImpressum(true)}>
          <View style={styles.settingIconText}>
            <Ionicons name="information-circle-outline" size={22} color="#475569" />
            <Text style={styles.settingLabel}>Impressum & Rechtliches</Text>
          </View>
          <Ionicons name="chevron-forward" size={20} color="#cbd5e1" />
        </Pressable>
      </View>

      <Pressable style={styles.logoutButton} onPress={onLogout}>
        <Text style={styles.logoutButtonText}>Abmelden</Text>
      </Pressable>

      <View style={{ height: 40 }} />

      {/* Impressum Modal */}
      <Modal
        visible={showImpressum}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setShowImpressum(false)}
      >
        <View style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Impressum</Text>
            <TouchableOpacity onPress={() => setShowImpressum(false)} style={styles.closeButton}>
              <Ionicons name="close" size={24} color="#334155" />
            </TouchableOpacity>
          </View>

          <ScrollView contentContainerStyle={styles.modalContent} showsVerticalScrollIndicator={false}>
            <View style={styles.impSection}>
              <Text style={styles.impTitle}>Angaben gemäß § 5 DDG</Text>
              <Text style={styles.impText}>
                StepQuest ist ein nicht-kommerzielles, studentisches Projekt im Rahmen des Studiums an der Hochschule Ruhr
                West.
              </Text>

              <Text style={[styles.impSubTitle, { marginTop: 12 }]}>Anschrift des Projekts:</Text>
              <Text style={styles.impText}>
                Hochschule Ruhr West{"\n"}
                z. H. Projektgruppe StepQuest{"\n"}
                Duisburger Straße 100{"\n"}
                45479 Mülheim an der Ruhr
              </Text>

              <Text style={[styles.impSubTitle, { marginTop: 12 }]}>Vertreten durch:</Text>
              <Text style={styles.impText}>Jonas Wilksch{"\n"}Paul Dinkheller</Text>
            </View>

            <View style={styles.impSection}>
              <Text style={styles.impTitle}>Kontakt</Text>

              <View style={styles.contactBox}>
                <Text style={styles.contactLabel}>Jonas Wilksch:</Text>
                <TouchableOpacity onPress={() => openLink("mailto:jonas.wilksch@stud.hs-ruhrwest.de")}>
                  <Text style={styles.linkText}>jonas.wilksch@stud.hs-ruhrwest.de</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => openLink("tel:+4915225293135")}>
                  <Text style={styles.linkText}>+49 152 2529 3135</Text>
                </TouchableOpacity>
              </View>

              <View style={[styles.contactBox, { marginTop: 10 }]}>
                <Text style={styles.contactLabel}>Paul Dinkheller:</Text>
                <TouchableOpacity onPress={() => openLink("mailto:paul.dinkheller@stud.hs-ruhrwest.de")}>
                  <Text style={styles.linkText}>paul.dinkheller@stud.hs-ruhrwest.de</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => openLink("tel:+4915757311150")}>
                  <Text style={styles.linkText}>+49 157 5731 1150</Text>
                </TouchableOpacity>
              </View>
            </View>

            <View style={styles.impSection}>
              <Text style={styles.impTitle}>Haftung & Gesundheit</Text>

              <Text style={styles.impSubTitle}>Haftungsausschluss</Text>
              <Text style={styles.impText}>
                Die Inhalte dieser App wurden mit größter Sorgfalt erstellt. Für die Richtigkeit, Vollständigkeit und
                Aktualität können wir keine Gewähr übernehmen. Dies ist ein reines Lernprojekt.
              </Text>

              <Text style={[styles.impSubTitle, { marginTop: 12 }]}>Wichtiger Gesundheitshinweis</Text>
              <Text style={styles.impText}>
                Die Nutzung erfolgt auf eigene Gefahr. Bitte achten Sie bei der Nutzung (insbesondere beim Blick auf das
                Display) stets auf den Straßenverkehr. Konsultieren Sie bei gesundheitlichen Bedenken einen Arzt.
              </Text>
            </View>

            <View style={styles.impSection}>
              <Text style={styles.impTitle}>Datenschutz (Kurzfassung)</Text>
              <Text style={styles.impText}>
                • <Text style={{ fontWeight: "700" }}>Login:</Text> Wir nutzen Firebase Auth (E-Mail/User-ID).{"\n"}•{" "}
                <Text style={{ fontWeight: "700" }}>Schritte:</Text> Werden zur Spielberechnung gespeichert (Firestore).
                {"\n"}• <Text style={{ fontWeight: "700" }}>Standort (GPS):</Text> Wird NUR während eines aktiv gestarteten
                Trainings genutzt, um die Distanz zu messen. Es werden keine dauerhaften Bewegungsprofile erstellt.
              </Text>
            </View>

            <View style={{ alignItems: "center", marginTop: 20, marginBottom: 40 }}>
              <Text style={{ color: "#94a3b8", fontSize: 12 }}>© 2024–2026 StepQuest Team</Text>
              <Text style={{ color: "#94a3b8", fontSize: 12 }}>Hochschule Ruhr West</Text>
            </View>
          </ScrollView>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#fcfcfc" },
  
  headerSpacer: { height: 60 },
  
  // --- HEADER STYLES ---
  headerRow: { 
    flexDirection: 'row', 
    alignItems: 'center', 
    marginLeft: 22, 
    marginBottom: 20 
  },
  logoContainer: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
    shadowColor: "#5b72ff",
    shadowOpacity: 0.3,
    shadowRadius: 5,
    elevation: 4
  },
  appTitle: { 
    fontSize: 28, 
    fontWeight: "900", 
    color: "#1e293b" 
  },
  // ---------------------

  heroCard: {
    marginHorizontal: 20,
    borderRadius: 24,
    padding: 24,
    marginBottom: 30,
    elevation: 8,
    shadowColor: "#5b72ff",
    shadowOpacity: 0.3,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
  profileInfo: { flexDirection: "row", alignItems: "center", gap: 16, marginBottom: 24 },
  avatarCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "rgba(255,255,255,0.2)",
    alignItems: "center",
    justifyContent: "center",
  },
  userName: { fontSize: 22, fontWeight: "900", color: "white" },
  userEmail: { fontSize: 14, color: "rgba(255,255,255,0.8)" },

  statsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.1)",
  },
  statItem: { alignItems: "center", flex: 1 },
  statValue: { fontSize: 20, fontWeight: "900", color: "white" },
  statLabel: { fontSize: 12, color: "rgba(255,255,255,0.7)", marginTop: 2 },
  statDivider: { width: 1, height: 24, backgroundColor: "rgba(255,255,255,0.2)" },

  sectionTitle: {
    fontSize: 13,
    fontWeight: "800",
    color: "#64748b",
    marginLeft: 24,
    marginBottom: 12,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  settingsGroup: {
    backgroundColor: "white",
    marginHorizontal: 20,
    borderRadius: 20,
    paddingHorizontal: 16,
    marginBottom: 24,
    borderWidth: 1,
    borderColor: "#f1f5f9",
    elevation: 2,
    shadowColor: "#000",
    shadowOpacity: 0.05,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
  },
  settingItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 18,
    borderBottomWidth: 1,
    borderBottomColor: "#f1f5f9",
  },
  noBorder: { borderBottomWidth: 0 },
  settingIconText: { flexDirection: "row", alignItems: "center", gap: 12 },
  settingLabel: { fontSize: 15, fontWeight: "600", color: "#1e293b" },

  goalText: { fontSize: 15, fontWeight: "800", color: "#5b72ff" },
  inlineInput: {
    fontSize: 15,
    fontWeight: "800",
    color: "#5b72ff",
    borderBottomWidth: 2,
    borderBottomColor: "#5b72ff",
    minWidth: 60,
    textAlign: "right",
    padding: 0,
  },
  inputRow: { flexDirection: "row", alignItems: "center" },

  logoutButton: {
    marginHorizontal: 20,
    marginTop: 10,
    paddingVertical: 16,
    borderRadius: 20,
    backgroundColor: "#fee2e2",
    alignItems: "center",
  },
  logoutButtonText: { color: "#ef4444", fontWeight: "800", fontSize: 15 },

  // Modal
  modalContainer: { flex: 1, backgroundColor: "#fcfcfc" },
  modalHeader: {
    padding: 20,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    borderBottomWidth: 1,
    borderBottomColor: "#f1f5f9",
    backgroundColor: "white",
  },
  modalTitle: { fontSize: 20, fontWeight: "800", color: "#1e293b" },
  closeButton: { padding: 4 },
  modalContent: { padding: 20 },

  impSection: { marginBottom: 30 },
  impTitle: {
    fontSize: 16,
    fontWeight: "800",
    color: "#1e293b",
    marginBottom: 10,
    textTransform: "uppercase",
  },
  impSubTitle: { fontSize: 14, fontWeight: "700", color: "#334155", marginBottom: 4 },
  impText: { fontSize: 14, color: "#64748b", lineHeight: 22 },

  contactBox: {
    backgroundColor: "#f8fafc",
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  contactLabel: { fontSize: 14, fontWeight: "700", color: "#0f172a", marginBottom: 2 },
  linkText: { fontSize: 14, color: "#3b82f6", lineHeight: 22, fontWeight: "600" },
});
