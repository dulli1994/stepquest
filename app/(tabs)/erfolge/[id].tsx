import { Ionicons } from "@expo/vector-icons";
import NetInfo from "@react-native-community/netinfo";
import { LinearGradient } from "expo-linear-gradient";
import { router, useLocalSearchParams } from "expo-router";
import { doc, getDoc } from "firebase/firestore";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { useToast } from "../../../src/components/ToastProvider";
import { getMyBest, getUser } from "../../../src/services/db";
import { auth, db } from "../../../src/services/firebase";

/**
 * Konfiguration: Belohnungen (lesbare Namen) pro Achievement-Teilstring.
 * (Gleich wie in Erfolge.tsx)
 */
const UNLOCK_REWARDS: Record<string, string> = {
  spaziergang: "Kopfbedeckung: Blaue Cap",
  enthusiast: "Outfit: Blaues Shirt & Streifen",
  unaufhaltsam: "Outfit: Schwarzer Tracksuit",
  sohlenzerstoerer: "Effekt: Brennende Sohlen",
  meister: "Accessoire: Goldkette (SQ)",
};

type Achievement = {
  id: string;
  title: string;
  stepsRequired: number;
  unlockItemIds: string[];
  order?: number;
};

type Payload = {
  id: string;
  title?: string;
  stepsRequired?: number;
  unlockItemIds?: string[];
  isUnlocked?: boolean;
  pct?: number;
  remaining?: number;
  myBest?: number;
  rewardName?: string | null;
};

function clamp01(n: number) {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}
function formatInt(n: number) {
  return Math.max(0, Math.floor(Number.isFinite(n) ? n : 0)).toLocaleString("de-DE");
}
function getIconNameForAchievement(id: string): keyof typeof Ionicons.glyphMap {
  const key = (id || "").toLowerCase();
  if (key.includes("erste") || key.includes("first")) return "walk-outline";
  if (key.includes("meister") || key.includes("10k")) return "trophy-outline";
  if (key.includes("woche") || key.includes("streak")) return "calendar-outline";
  if (key.includes("blitz") || key.includes("speed")) return "flash-outline";
  if (key.includes("stern") || key.includes("rank")) return "star-outline";
  return "medal-outline";
}
function getRewardName(id: string): string | null {
  const lowerId = (id || "").toLowerCase();
  const foundKey = Object.keys(UNLOCK_REWARDS).find((k) => lowerId.includes(k));
  return foundKey ? UNLOCK_REWARDS[foundKey] : null;
}

export default function ErfolgDetail() {
  const { showToast } = useToast();
  const params = useLocalSearchParams<{ id?: string; data?: string }>();

  const id = String(params.id ?? "");

  const [isOnline, setIsOnline] = useState(true);
  const [loading, setLoading] = useState(true);

  const [achievement, setAchievement] = useState<Achievement | null>(null);
  const [myBest, setMyBest] = useState<number>(0);
  const [unlockedSet, setUnlockedSet] = useState<Set<string>>(new Set());

  const isMountedRef = useRef(true);
  const loadSeqRef = useRef(0);

  // payload aus Master (damit Detail auch offline sofort was zeigen kann)
  const payload: Payload | null = useMemo(() => {
    try {
      if (!params.data) return null;
      const decoded = decodeURIComponent(String(params.data));
      const obj = JSON.parse(decoded);
      return obj && typeof obj === "object" ? (obj as Payload) : null;
    } catch {
      return null;
    }
  }, [params.data]);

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

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    const uid = auth.currentUser?.uid;

    // Sofort UI füllen, falls payload da ist:
    if (payload?.title || payload?.stepsRequired) {
      setAchievement((prev) => {
        // Wenn schon echte Daten da sind, nicht überschreiben
        if (prev) return prev;
        return {
          id,
          title: payload.title ?? "Achievement",
          stepsRequired: Number(payload.stepsRequired ?? 0),
          unlockItemIds: Array.isArray(payload.unlockItemIds) ? payload.unlockItemIds : [],
        };
      });

      if (typeof payload.myBest === "number") setMyBest(payload.myBest);
      if (payload.isUnlocked === true) setUnlockedSet(new Set([id]));
    }

    // Wenn offline: nur payload anzeigen
    if (!isOnline) {
      setLoading(false);
      return;
    }

    if (!uid) {
      setLoading(false);
      showToast({ type: "info", title: "Nicht eingeloggt", message: "Bitte logge dich ein." });
      return;
    }

    try {
      setLoading(true);

      // Achievement doc
      const snap = await getDoc(doc(db, "achievements", id));
      if (!isMountedRef.current || loadSeqRef.current !== seq) return;

      if (snap.exists()) {
        const data = snap.data() as any;
        setAchievement({
          id: snap.id,
          title: String(data.title ?? "Achievement"),
          stepsRequired: Number(data.stepsRequired ?? 0),
          unlockItemIds: Array.isArray(data.unlockItemIds) ? data.unlockItemIds : [],
          order: typeof data.order === "number" ? data.order : undefined,
        });
      }

      // User unlocked + best
      const user = await getUser(uid);
      if (!isMountedRef.current || loadSeqRef.current !== seq) return;

      const unlockedIds = Array.isArray((user as any)?.unlockedAchievementIds)
        ? ((user as any).unlockedAchievementIds as string[])
        : [];
      setUnlockedSet(new Set<string>(unlockedIds));

      const best = await getMyBest(uid);
      if (!isMountedRef.current || loadSeqRef.current !== seq) return;
      setMyBest(best);
    } catch {
      if (!isMountedRef.current || loadSeqRef.current !== seq) return;
      showToast({
        type: "error",
        title: "Laden fehlgeschlagen",
        message: "Detaildaten konnten nicht geladen werden.",
      });
    } finally {
      if (isMountedRef.current && loadSeqRef.current === seq) setLoading(false);
    }
  }, [id, isOnline, payload, showToast]);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  const computed = useMemo(() => {
    const a = achievement;
    if (!a) return null;

    const needed = Math.max(1, Number(a.stepsRequired) || 0);
    const isUnlocked = unlockedSet.has(a.id) || myBest >= needed;
    const pct = isUnlocked ? 1 : clamp01(myBest / needed);
    const remaining = Math.max(0, needed - myBest);
    const rewardName = getRewardName(a.id);
    const iconName = getIconNameForAchievement(a.id);

    const ids = (a.unlockItemIds ?? []).filter((x) => typeof x === "string" && x.trim().length > 0);
    const shown = ids.slice(0, 6);

    return { needed, isUnlocked, pct, remaining, rewardName, iconName, ids, shown };
  }, [achievement, unlockedSet, myBest]);

  if (!achievement && loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator />
        <Text style={styles.loadingText}>Lade Details…</Text>
      </View>
    );
  }

  if (!achievement) {
    return (
      <View style={styles.screen}>
        <View style={styles.headerSpacer} />
        <Pressable onPress={() => router.back()} style={styles.backRow}>
          <Ionicons name="chevron-back" size={22} color="#0f172a" />
          <Text style={styles.backText}>Zurück</Text>
        </Pressable>

        <View style={styles.card}>
          <Text style={styles.title}>Erfolg nicht gefunden</Text>
          <Text style={styles.sub}>ID: {id}</Text>
        </View>
      </View>
    );
  }

  const needed = computed?.needed ?? 1;
  const isUnlocked = computed?.isUnlocked ?? false;
  const pct = computed?.pct ?? 0;
  const remaining = computed?.remaining ?? 0;
  const rewardName = computed?.rewardName ?? null;
  const iconName = computed?.iconName ?? "medal-outline";
  const ids = computed?.ids ?? [];
  const shown = computed?.shown ?? [];

  return (
    <ScrollView style={styles.screen} contentContainerStyle={{ paddingBottom: 30 }} showsVerticalScrollIndicator={false}>
      <View style={styles.headerSpacer} />

      <Pressable onPress={() => router.back()} style={styles.backRow}>
        <Ionicons name="chevron-back" size={22} color="#0f172a" />
        <Text style={styles.backText}>Zurück</Text>
      </Pressable>

      <LinearGradient colors={["#FDC700", "#FF6900"]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.hero}>
        <View style={styles.heroTop}>
          <View style={styles.heroIcon}>
            <Ionicons name={iconName as any} size={18} color="white" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.heroTitle} numberOfLines={2}>
              {achievement.title}
            </Text>

            {rewardName ? (
              <View style={styles.rewardBadge}>
                <Ionicons name="gift-outline" size={12} color="#3b82f6" style={{ marginRight: 6 }} />
                <Text style={styles.rewardText} numberOfLines={1}>
                  {rewardName}
                </Text>
              </View>
            ) : null}
          </View>
        </View>

        <View style={styles.heroStatusRow}>
          <Text style={styles.heroStatus}>
            {isUnlocked ? "Freigeschaltet ✅" : `Noch ${formatInt(remaining)} Schritte`}
          </Text>
          <Text style={styles.heroStatusSmall}>
            Best: {formatInt(myBest)} / Ziel: {formatInt(needed)}
          </Text>
        </View>

        {!isUnlocked ? (
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${Math.round(pct * 100)}%` }]} />
          </View>
        ) : null}
      </LinearGradient>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Voraussetzung</Text>
        <Text style={styles.text}>Erreiche {formatInt(needed)} Schritte an einem Tag.</Text>

        <View style={{ height: 14 }} />

        <Text style={styles.sectionTitle}>Belohnungen / Items</Text>
        {ids.length === 0 ? (
          <Text style={styles.textMuted}>Keine Items</Text>
        ) : (
          <View style={styles.chipsWrap}>
            {shown.map((x) => (
              <View key={x} style={styles.chip}>
                <Text style={styles.chipText} numberOfLines={1}>
                  {x}
                </Text>
              </View>
            ))}
            {ids.length > shown.length ? (
              <Text style={styles.textMuted}>+{ids.length - shown.length} weitere</Text>
            ) : null}
          </View>
        )}

        {!isOnline ? (
          <Text style={[styles.textMuted, { marginTop: 12 }]}>
            Offline: Detaildaten werden ggf. nur aus der Liste angezeigt.
          </Text>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#fcfcfc", paddingHorizontal: 20 },
  headerSpacer: { height: 60 },

  center: { flex: 1, justifyContent: "center", alignItems: "center", gap: 8, backgroundColor: "#fcfcfc" },
  loadingText: { color: "#64748b" },

  backRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 12 },
  backText: { fontSize: 14, fontWeight: "800", color: "#0f172a" },

  hero: {
    borderRadius: 24,
    padding: 18,
    marginBottom: 14,
    elevation: 6,
    shadowColor: "#000",
    shadowOpacity: 0.08,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 6 },
  },
  heroTop: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
  heroIcon: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.25)",
    justifyContent: "center",
    alignItems: "center",
  },
  heroTitle: { color: "white", fontSize: 18, fontWeight: "900" },

  rewardBadge: {
    marginTop: 8,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#eff6ff",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#dbeafe",
  },
  rewardText: { fontSize: 12, fontWeight: "800", color: "#3b82f6" },

  heroStatusRow: { marginTop: 12 },
  heroStatus: { color: "white", fontWeight: "900", fontSize: 14 },
  heroStatusSmall: { marginTop: 4, color: "rgba(255,255,255,0.9)", fontWeight: "800", fontSize: 12 },

  progressTrack: {
    marginTop: 12,
    height: 10,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.35)",
    overflow: "hidden",
  },
  progressFill: { height: "100%", backgroundColor: "white", borderRadius: 999 },

  card: {
    backgroundColor: "white",
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: "#eef2f7",
  },
  title: { fontSize: 18, fontWeight: "900", color: "#0f172a", marginBottom: 6 },
  sub: { fontSize: 13, fontWeight: "700", color: "#64748b" },

  sectionTitle: { fontSize: 12, fontWeight: "900", color: "#64748b", marginBottom: 6, textTransform: "uppercase" },
  text: { fontSize: 14, fontWeight: "700", color: "#0f172a" },
  textMuted: { fontSize: 13, fontWeight: "700", color: "#64748b" },

  chipsWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  chip: {
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
    maxWidth: "100%",
  },
  chipText: { fontSize: 12, fontWeight: "800", color: "#0f172a" },
});
