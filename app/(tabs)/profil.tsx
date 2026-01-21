import { Ionicons } from "@expo/vector-icons";
import NetInfo from "@react-native-community/netinfo";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";

import { showToast } from "../../src/components/ToastProvider";
import { logout } from "../../src/services/auth";
import { getCurrentStreak, getDailyGoal, getUser, setDailyGoal } from "../../src/services/db";
import { auth } from "../../src/services/firebase";

/**
 * Begrenzt eine Zahl auf einen Wertebereich.
 */
function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

export default function Profil() {
  /**
   * Aktueller User (Auth).
   */
  const uid = auth.currentUser?.uid ?? null;
  const userEmail = auth.currentUser?.email ?? "User";

  /**
   * Limits für das tägliche Schrittziel.
   */
  const MIN_GOAL = 100;
  const MAX_GOAL = 50000;

  /**
   * UI-States.
   */
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  /**
   * Username aus Firestore (users/{uid}.username).
   * Fallback: "User"
   */
  const [username, setUsername] = useState<string>("User");

  /**
   * Streak aus Firestore (nur Anzeige).
   */
  const [streak, setStreak] = useState(0);

  /**
   * Ziel-Wert (zuständig für Anzeige) + Textinput-Value (für Editierung).
   */
  const [goal, setGoal] = useState<number>(10000);
  const [goalInput, setGoalInput] = useState<string>("10000");
  const [isEditingGoal, setIsEditingGoal] = useState(false);

  /**
   * Online-State:
   * Best effort Netzwerkerkennung, um Firestore-Zugriffe bei Offline zu vermeiden.
   */
  const [isOnline, setIsOnline] = useState(true);

  /**
   * Mounted-Guard:
   * Verhindert setState nach Unmount.
   */
  const isMountedRef = useRef(true);

  /**
   * Sequenznummer für load(), um Race Conditions bei schnellen Renders/Navigation zu vermeiden.
   */
  const loadSeqRef = useRef(0);

  /**
   * Formatierte Anzeige des Ziels.
   */
  const goalPretty = useMemo(() => goal.toLocaleString("de-DE"), [goal]);

  /**
   * Netzwerkstatus initialisieren und abonnieren.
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
   * Lädt Profil-Daten (Username + Daily Goal + Streak) aus Firestore.
   * Bei Offline wird kein Firestore-Zugriff ausgeführt und es wird nur informiert.
   */
  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;

    if (!uid) {
      if (isMountedRef.current && loadSeqRef.current === seq) setLoading(false);
      return;
    }

    // Offline: nicht crashen, nicht laden, freundlich informieren.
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
  }, [uid, isOnline, MIN_GOAL, MAX_GOAL]);

  /**
   * Speichert das tägliche Ziel in Firestore.
   * Bei Offline wird der Save blockiert und eine freundliche Meldung angezeigt.
   */
  const onSave = useCallback(async () => {
    if (!uid) return;

    // Offline: Speichern verhindern (kein Crash, freundlicher Toast).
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

    // Eingabe validieren, ohne technische Meldungen.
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
      setSaving(true);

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
      if (isMountedRef.current) setSaving(false);
    }
  }, [uid, isOnline, goalInput, goal, MIN_GOAL, MAX_GOAL]);

  /**
   * Logout:
   * - Zeigt eine Bestätigung (UI-Dialog).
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
   * Initialer Load (und bei UID-Wechsel).
   */
  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  const goalDisplayText = saving ? "..." : goalPretty;

  return (
    <ScrollView style={styles.container} showsVerticalScrollIndicator={false}>
      <View style={styles.headerSpacer} />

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

      {/* Persönliche Einstellungen */}
      <Text style={styles.sectionTitle}>Persönliche Einstellungen</Text>
      <View style={styles.settingsGroup}>
        <Pressable style={styles.settingItem} onPress={() => router.push("/buddy" as any)}>
          <View style={styles.settingIconText}>
            <Ionicons name="person-circle-outline" size={22} color="#475569" />
            <Text style={styles.settingLabel}>Avatar anpassen</Text>
          </View>
          <Ionicons name="chevron-forward" size={20} color="#cbd5e1" />
        </Pressable>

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
                editable={!saving}
                onBlur={() => onSave().catch(() => {})}
                onSubmitEditing={() => onSave().catch(() => {})}
                accessibilityLabel="Tägliches Schrittziel Eingabefeld"
              />
            </View>
          ) : (
            <Pressable onPress={() => setIsEditingGoal(true)} disabled={saving}>
              <Text style={styles.goalText}>{goalDisplayText}</Text>
            </Pressable>
          )}
        </View>

        <View style={[styles.settingItem, styles.noBorder]}>
          <View style={styles.settingIconText}>
            <Ionicons name="notifications-outline" size={22} color="#475569" />
            <Text style={styles.settingLabel}>Benachrichtigungen</Text>
          </View>
          <Switch value={true} trackColor={{ false: "#cbd5e1", true: "#5b72ff" }} />
        </View>
      </View>

      {/* App Einstellungen */}
      <Text style={styles.sectionTitle}>App-Einstellungen</Text>
      <View style={styles.settingsGroup}>
        <View style={styles.settingItem}>
          <View style={styles.settingIconText}>
            <Ionicons name="shield-checkmark-outline" size={22} color="#475569" />
            <Text style={styles.settingLabel}>Datenschutz</Text>
          </View>
          <Switch value={true} trackColor={{ false: "#cbd5e1", true: "#5b72ff" }} />
        </View>

        <Pressable style={[styles.settingItem, styles.noBorder]} onPress={() => router.push("/impressum" as any)}>
          <View style={styles.settingIconText}>
            <Ionicons name="information-circle-outline" size={22} color="#475569" />
            <Text style={styles.settingLabel}>Impressum</Text>
          </View>
          <Ionicons name="chevron-forward" size={20} color="#cbd5e1" />
        </Pressable>
      </View>

      <Pressable style={styles.logoutButton} onPress={onLogout}>
        <Text style={styles.logoutButtonText}>Abmelden</Text>
      </Pressable>

      <View style={{ height: 40 }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#fcfcfc" },
  headerSpacer: { height: 60 },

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
});
