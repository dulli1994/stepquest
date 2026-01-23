import { Ionicons } from "@expo/vector-icons";
import NetInfo from "@react-native-community/netinfo";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Keyboard, // NEU
  Linking,
  Modal, // NEU für E-Mail/Tel Links
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity, // NEU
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
  const uid = auth.currentUser?.uid ?? null;
  const userEmail = auth.currentUser?.email ?? "User";

  const MIN_GOAL = 100;
  const MAX_GOAL = 50000;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [username, setUsername] = useState<string>("User");
  const [streak, setStreak] = useState(0);
  const [goal, setGoal] = useState<number>(10000);
  const [goalInput, setGoalInput] = useState<string>("10000");
  const [isEditingGoal, setIsEditingGoal] = useState(false);
  
  // NEU: State für das Impressum Modal
  const [showImpressum, setShowImpressum] = useState(false);

  const [isOnline, setIsOnline] = useState(true);
  const isMountedRef = useRef(true);
  const loadSeqRef = useRef(0);

  const goalPretty = useMemo(() => goal.toLocaleString("de-DE"), [goal]);

  useEffect(() => {
    isMountedRef.current = true;
    NetInfo.fetch().then((state) => {
        const online = (state.isInternetReachable ?? state.isConnected ?? true) === true;
        if (isMountedRef.current) setIsOnline(online);
      }).catch(() => { if (isMountedRef.current) setIsOnline(true); });
    const unsub = NetInfo.addEventListener((state) => {
      const online = (state.isInternetReachable ?? state.isConnected ?? true) === true;
      if (isMountedRef.current) setIsOnline(online);
    });
    return () => { isMountedRef.current = false; unsub(); };
  }, []);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    if (!uid) {
      if (isMountedRef.current && loadSeqRef.current === seq) setLoading(false);
      return;
    }
    if (!isOnline) {
      if (!isMountedRef.current || loadSeqRef.current !== seq) return;
      setLoading(false);
      showToast({ type: "info", title: "Keine Internetverbindung", message: "Profil-Daten können ohne Internet nicht aktualisiert werden." });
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
      showToast({ type: "error", title: "Laden fehlgeschlagen", message: "Profil-Daten konnten nicht geladen werden." });
    } finally {
      if (isMountedRef.current && loadSeqRef.current === seq) setLoading(false);
    }
  }, [uid, isOnline, MIN_GOAL, MAX_GOAL]);

  const onSave = useCallback(async () => {
    if (!uid) return;
    if (!isOnline) {
      showToast({ type: "info", title: "Keine Internetverbindung", message: "Das Ziel kann ohne Internet nicht gespeichert werden." });
      setGoalInput(String(goal));
      setIsEditingGoal(false);
      Keyboard.dismiss();
      return;
    }
    const n = Number(goalInput);
    if (!Number.isFinite(n) || n < MIN_GOAL || n > MAX_GOAL) {
      showToast({ type: "info", title: "Ungültiges Ziel", message: `Bitte gib ein Ziel zwischen ${MIN_GOAL} und ${MAX_GOAL} ein.` });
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
      showToast({ type: "success", title: "Gespeichert", message: "Dein tägliches Schrittziel wurde aktualisiert." });
    } catch {
      showToast({ type: "error", title: "Speichern fehlgeschlagen", message: "Dein Ziel konnte nicht gespeichert werden." });
    } finally {
      if (isMountedRef.current) setSaving(false);
    }
  }, [uid, isOnline, goalInput, goal, MIN_GOAL, MAX_GOAL]);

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
            showToast({ type: "error", title: "Abmelden fehlgeschlagen", message: "Bitte versuche es später erneut." });
          }
        },
      },
    ]);
  }, []);

  useEffect(() => { load().catch(() => {}); }, [load]);

  // NEU: Helper für Impressum Links
  const openLink = (url: string) => {
    Linking.openURL(url).catch((err) => console.error("Error opening link", err));
  };

  const goalDisplayText = saving ? "..." : goalPretty;

  return (
    <ScrollView style={styles.container} showsVerticalScrollIndicator={false}>
      <View style={styles.headerSpacer} />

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

      <Text style={styles.sectionTitle}>App-Einstellungen</Text>
      <View style={styles.settingsGroup}>
        <View style={styles.settingItem}>
          <View style={styles.settingIconText}>
            <Ionicons name="shield-checkmark-outline" size={22} color="#475569" />
            <Text style={styles.settingLabel}>Datenschutz</Text>
          </View>
          <Switch value={true} trackColor={{ false: "#cbd5e1", true: "#5b72ff" }} />
        </View>

        {/* --- GEÄNDERT: Öffnet jetzt das Modal --- */}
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

      {/* --- NEU: IMPRESSUM MODAL --- */}
      <Modal visible={showImpressum} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setShowImpressum(false)}>
        <View style={styles.modalContainer}>
          <View style={styles.modalHeader}>
             <Text style={styles.modalTitle}>Impressum</Text>
             <TouchableOpacity onPress={() => setShowImpressum(false)} style={styles.closeButton}>
                <Ionicons name="close" size={24} color="#334155" />
             </TouchableOpacity>
          </View>
          
          <ScrollView contentContainerStyle={styles.modalContent} showsVerticalScrollIndicator={false}>
             
             {/* 1. ANGABEN */}
             <View style={styles.impSection}>
               <Text style={styles.impTitle}>Angaben gemäß § 5 DDG</Text>
               <Text style={styles.impText}>
                 StepQuest ist ein nicht-kommerzielles, studentisches Projekt im Rahmen des Studiums an der Hochschule Ruhr West.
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

             {/* 2. KONTAKT */}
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

             {/* 3. HAFTUNG & GESUNDHEIT */}
             <View style={styles.impSection}>
               <Text style={styles.impTitle}>Haftung & Gesundheit</Text>
               <Text style={styles.impSubTitle}>Haftungsausschluss</Text>
               <Text style={styles.impText}>
                 Die Inhalte dieser App wurden mit größter Sorgfalt erstellt. Für die Richtigkeit, Vollständigkeit und Aktualität können wir keine Gewähr übernehmen. Dies ist ein reines Lernprojekt.
               </Text>
               <Text style={[styles.impSubTitle, { marginTop: 12 }]}>Wichtiger Gesundheitshinweis</Text>
               <Text style={styles.impText}>
                 Die Nutzung erfolgt auf eigene Gefahr. Bitte achten Sie bei der Nutzung (insbesondere beim Blick auf das Display) stets auf den Straßenverkehr. Konsultieren Sie bei gesundheitlichen Bedenken einen Arzt.
               </Text>
             </View>

             {/* 4. DATENSCHUTZ */}
             <View style={styles.impSection}>
               <Text style={styles.impTitle}>Datenschutz (Kurzfassung)</Text>
               <Text style={styles.impText}>
                 • <Text style={{fontWeight:'700'}}>Login:</Text> Wir nutzen Firebase Auth (E-Mail/User-ID).{"\n"}
                 • <Text style={{fontWeight:'700'}}>Schritte:</Text> Werden zur Spielberechnung gespeichert (Firestore).{"\n"}
                 • <Text style={{fontWeight:'700'}}>Standort (GPS):</Text> Wird NUR während eines aktiv gestarteten Trainings genutzt, um die Distanz zu messen. Es werden keine dauerhaften Bewegungsprofile erstellt.
               </Text>
             </View>

             <View style={{alignItems: 'center', marginTop: 20, marginBottom: 40}}>
                <Text style={{color: '#94a3b8', fontSize: 12}}>© 2024-2026 StepQuest Team</Text>
                <Text style={{color: '#94a3b8', fontSize: 12}}>Hochschule Ruhr West</Text>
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

  // --- STYLES FÜR MODAL ---
  modalContainer: { flex: 1, backgroundColor: '#fcfcfc' },
  modalHeader: { padding: 20, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: '#f1f5f9', backgroundColor: 'white' },
  modalTitle: { fontSize: 20, fontWeight: '800', color: '#1e293b' },
  closeButton: { padding: 4 },
  modalContent: { padding: 20 },
  impSection: { marginBottom: 30 },
  impTitle: { fontSize: 16, fontWeight: '800', color: '#1e293b', marginBottom: 10, textTransform: 'uppercase' },
  impSubTitle: { fontSize: 14, fontWeight: '700', color: '#334155', marginBottom: 4 },
  impText: { fontSize: 14, color: '#64748b', lineHeight: 22 },
  contactBox: { backgroundColor: '#f8fafc', padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#e2e8f0' },
  contactLabel: { fontSize: 14, fontWeight: '700', color: '#0f172a', marginBottom: 2 },
  linkText: { fontSize: 14, color: '#3b82f6', lineHeight: 22, fontWeight: '600' },
});