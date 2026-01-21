import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { Alert, Keyboard, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";

import { logout } from "../../src/services/auth";
import { getCurrentStreak, getDailyGoal, setDailyGoal } from "../../src/services/db";
import { auth } from "../../src/services/firebase";

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

export default function Profil() {
  const uid = auth.currentUser?.uid ?? null;
  const userEmail = auth.currentUser?.email ?? "User";

  const MIN_GOAL = 100;
  const MAX_GOAL = 50000;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [streak, setStreak] = useState(0);

  const [goal, setGoal] = useState<number>(10000);
  const [goalInput, setGoalInput] = useState<string>("10000");
  const [isEditingGoal, setIsEditingGoal] = useState(false);

  const goalPretty = useMemo(() => goal.toLocaleString("de-DE"), [goal]);

  async function load() {
    if (!uid) {
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const [g, s] = await Promise.all([
        getDailyGoal(uid),
        getCurrentStreak(uid)
      ]);
      
      const clamped = clamp(Math.round(g), MIN_GOAL, MAX_GOAL);
      setGoal(clamped);
      setGoalInput(String(clamped));
      setStreak(s);
    } catch (e) {
      console.log("Load error:", e);
    } finally {
      setLoading(false);
    }
  }

  async function onSave() {
    if (!uid) return;
    const n = Number(goalInput);
    if (isNaN(n) || n < MIN_GOAL || n > MAX_GOAL) {
      Alert.alert("Ungültig", `Ziel muss zwischen ${MIN_GOAL} und ${MAX_GOAL} liegen.`);
      setGoalInput(String(goal));
      setIsEditingGoal(false);
      return;
    }

    try {
      setSaving(true);
      await setDailyGoal(uid, n);
      setGoal(n);
      setIsEditingGoal(false);
      Keyboard.dismiss();
    } catch (e) {
      Alert.alert("Fehler", "Speichern fehlgeschlagen.");
    } finally {
      setSaving(false);
    }
  }

  async function onLogout() {
    Alert.alert("Abmelden", "Möchtest du dich wirklich ausloggen?", [
      { text: "Abbrechen", style: "cancel" },
      { text: "Logout", style: "destructive", onPress: async () => {
          await logout();
          router.replace("/login");
      }}
    ]);
  }

  useEffect(() => {
    load().catch(() => {});
  }, [uid]);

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
            <Text style={styles.userName}>User</Text>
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
            <Text style={styles.statValue}>{streak}</Text>
            <Text style={styles.statLabel}>Serie</Text>
          </View>
        </View>
      </LinearGradient>

      {/* Persönliche Einstellungen */}
      <Text style={styles.sectionTitle}>Persönliche Einstellungen</Text>
      <View style={styles.settingsGroup}>
        {/* Fix: "as any" verhindert die rote Markierung */}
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
                onBlur={onSave}
                onSubmitEditing={onSave}
              />
            </View>
          ) : (
            <Pressable onPress={() => setIsEditingGoal(true)}>
              <Text style={styles.goalText}>{goalPretty}</Text>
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
  avatarCircle: { width: 64, height: 64, borderRadius: 32, backgroundColor: "rgba(255,255,255,0.2)", alignItems: "center", justifyContent: "center" },
  userName: { fontSize: 22, fontWeight: "900", color: "white" },
  userEmail: { fontSize: 14, color: "rgba(255,255,255,0.8)" },
  
  statsRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingTop: 16, borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.1)" },
  statItem: { alignItems: "center", flex: 1 },
  statValue: { fontSize: 20, fontWeight: "900", color: "white" },
  statLabel: { fontSize: 12, color: "rgba(255,255,255,0.7)", marginTop: 2 },
  statDivider: { width: 1, height: 24, backgroundColor: "rgba(255,255,255,0.2)" },

  sectionTitle: { fontSize: 13, fontWeight: "800", color: "#64748b", marginLeft: 24, marginBottom: 12, textTransform: "uppercase", letterSpacing: 0.5 },
  settingsGroup: { backgroundColor: "white", marginHorizontal: 20, borderRadius: 20, paddingHorizontal: 16, marginBottom: 24, borderWidth: 1, borderColor: "#f1f5f9", elevation: 2, shadowColor: "#000", shadowOpacity: 0.05, shadowRadius: 5, shadowOffset: { width: 0, height: 2 } },
  settingItem: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 18, borderBottomWidth: 1, borderBottomColor: "#f1f5f9" },
  noBorder: { borderBottomWidth: 0 },
  settingIconText: { flexDirection: "row", alignItems: "center", gap: 12 },
  settingLabel: { fontSize: 15, fontWeight: "600", color: "#1e293b" },
  
  goalText: { fontSize: 15, fontWeight: "800", color: "#5b72ff" },
  inlineInput: { fontSize: 15, fontWeight: "800", color: "#5b72ff", borderBottomWidth: 2, borderBottomColor: "#5b72ff", minWidth: 60, textAlign: "right", padding: 0 },
  inputRow: { flexDirection: "row", alignItems: "center" },

  logoutButton: { marginHorizontal: 20, marginTop: 10, paddingVertical: 16, borderRadius: 20, backgroundColor: "#fee2e2", alignItems: "center" },
  logoutButtonText: { color: "#ef4444", fontWeight: "800", fontSize: 15 },
});
