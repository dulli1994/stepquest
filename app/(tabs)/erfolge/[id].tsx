import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { Ionicons } from "@expo/vector-icons";
import NetInfo from "@react-native-community/netinfo";
import { LinearGradient } from "expo-linear-gradient";
import { router, useLocalSearchParams } from "expo-router";
import { doc, getDoc } from "firebase/firestore";

import { useToast } from "../../../src/components/ToastProvider";
import { getMyBest, getUser } from "../../../src/services/db";
import { auth, db } from "../../../src/services/firebase";

/**
 * ============================================================================
 * Detail-Ansicht (Detail View) für einen Erfolg
 * ============================================================================
 * Diese Datei ist die "Detail View": sie zeigt die Details zu genau einem Erfolg.
 *
 * Wichtig für euer Master-Detail-Pattern (Master-Detail):
 * - Die Liste (Master) übergibt ein Datenpaket im Router-Param "data".
 * - Die Detailseite nutzt dieses Paket sofort für die Anzeige und lädt danach
 *   im Hintergrund die "echten" Firestore-Daten nach, wenn Internet da ist.
 *
 * Vorteil:
 * - Der Screen ist schnell sichtbar und wirkt "snappy" (reaktiv), auch wenn das Netz langsam ist.
 * - Offline kann die Detailseite trotzdem sinnvolle Infos zeigen. (Offline-Fallback)
 */

/**
 * Belohnungen pro Teilstring der Achievement-ID (gleiche Map wie in index.tsx).
 * Dient nur für UI-Texte und ist nicht sicherheitskritisch. (UI-Zuordnung)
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

/**
 * Das Datenpaket, das von der Master-Liste (index.tsx) an diese Detailseite übergeben wird.
 * Alles ist optional, weil der Param fehlen oder beschädigt sein kann.
 */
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

/**
 * Begrenzung auf 0..1 für Fortschrittsbalken.
 */
function clamp01(n: number) {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/**
 * Zahlen sauber für die UI formatieren.
 */
function formatInt(n: number) {
  return Math.max(0, Math.floor(Number.isFinite(n) ? n : 0)).toLocaleString("de-DE");
}

/**
 * Grobe Icon-Zuordnung anhand der ID (für die UI).
 * Wenn nichts passt, nehmen wir ein neutrales Icon. (Fallback)
 */
function getIconNameForAchievement(id: string): keyof typeof Ionicons.glyphMap {
  const key = (id || "").toLowerCase();

  if (key.includes("erste") || key.includes("first")) return "walk-outline";
  if (key.includes("meister") || key.includes("10k")) return "trophy-outline";
  if (key.includes("woche") || key.includes("streak")) return "calendar-outline";
  if (key.includes("blitz") || key.includes("speed")) return "flash-outline";
  if (key.includes("stern") || key.includes("rank")) return "star-outline";

  return "medal-outline";
}

/**
 * Reward-Text suchen, falls die ID einen bekannten Teilstring enthält.
 */
function getRewardName(id: string): string | null {
  const lowerId = (id || "").toLowerCase();
  const foundKey = Object.keys(UNLOCK_REWARDS).find((k) => lowerId.includes(k));
  return foundKey ? UNLOCK_REWARDS[foundKey] : null;
}

/**
 * ============================================================================
 * Screen: Erfolg Detail (Detail View)
 * ============================================================================
 */
export default function ErfolgDetail() {
  const { showToast } = useToast();

  /**
   * Router-Params:
   * - id: Pflicht, bestimmt welchen Erfolg wir anzeigen
   * - data: optionales JSON aus der Master-Ansicht (für sofortige Anzeige)
   */
  const params = useLocalSearchParams<{ id?: string; data?: string }>();
  const id = String(params.id ?? "");

  const [isOnline, setIsOnline] = useState(true);
  const [loading, setLoading] = useState(true);

  /**
   * Detaildaten:
   * - achievement: Definition des Erfolgs
   * - myBest: persönlicher Bestwert
   * - unlockedSet: Menge der freigeschalteten IDs
   */
  const [achievement, setAchievement] = useState<Achievement | null>(null);
  const [myBest, setMyBest] = useState<number>(0);
  const [unlockedSet, setUnlockedSet] = useState<Set<string>>(new Set());

  /**
   * Guards:
   * - isMountedRef verhindert setState nach Screen-Wechsel (Unmount Guard)
   * - loadSeqRef verhindert, dass alte Requests neuere Daten überschreiben (Race Condition)
   */
  const isMountedRef = useRef(true);
  const loadSeqRef = useRef(0);

  /**
   * Datenpaket aus der Master-Ansicht:
   * Wir holen "data" aus der URL, dekodieren es und parsen JSON.
   *
   * Dabei wandeln wir den Text wieder zurück in ein Objekt. (Deserialisierung)
   * Falls etwas kaputt ist, ist payload einfach null. (Fail-Safe)
   */
  const payload: Payload | null = useMemo(() => {
    try {
      if (!params.data) return null;

      // URL-encoding wird hier rückgängig gemacht. (Decoding)
      const decoded = decodeURIComponent(String(params.data));

      // JSON-Text wird wieder in ein Objekt umgewandelt. (Deserialisierung)
      const obj = JSON.parse(decoded);

      return obj && typeof obj === "object" ? (obj as Payload) : null;
    } catch {
      return null;
    }
  }, [params.data]);

  /**
   * Netzwerkstatus beobachten, damit wir offline korrekt reagieren können.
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
   * Detaildaten laden:
   *
   * Ablauf (Master-Detail):
   * 1) Sofort aus payload initial befüllen, damit UI direkt Inhalte zeigt. (Sofortanzeige)
   * 2) Wenn Internet vorhanden ist, Firestore-Docs nachladen und die Daten "final" setzen. (Nachladen)
   *
   * Wichtig:
   * - payload ist nur ein "Vorschlag" aus der Liste.
   * - Firestore ist die Quelle der Wahrheit und überschreibt das bei Erfolg. (Single Source of Truth)
   */
  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    const uid = auth.currentUser?.uid;

    const isStillValid = () => isMountedRef.current && loadSeqRef.current === seq;

    /**
     * 1) Sofortdaten setzen:
     * Wenn wir bereits Titel/Steps aus dem Master haben, zeigen wir die sofort an.
     * Das fühlt sich schneller an, weil kein Lade-Screen nötig ist. (Sofortanzeige)
     */
    if (payload?.title || payload?.stepsRequired) {
      setAchievement((prev) => {
        // Wenn schon echte Daten vorhanden sind, überschreiben wir nicht. (Nicht überschreiben)
        if (prev) return prev;

        return {
          id,
          title: payload.title ?? "Achievement",
          stepsRequired: Number(payload.stepsRequired ?? 0),
          unlockItemIds: Array.isArray(payload.unlockItemIds) ? payload.unlockItemIds : [],
        };
      });

      // Bestwert und Unlock-Status können wir ebenfalls vorab anzeigen.
      if (typeof payload.myBest === "number") setMyBest(payload.myBest);
      if (payload.isUnlocked === true) setUnlockedSet(new Set([id]));
    }

    /**
     * Offline-Fall:
     * Wenn wir kein Internet haben, bleiben wir bei payload / bisherigen Daten
     * und beenden das Laden hier. (Offline-Fallback)
     */
    if (!isOnline) {
      setLoading(false);
      return;
    }

    /**
     * Ohne Login können wir Userdaten nicht laden.
     * Die Achievement-Definition könnte man theoretisch noch laden, aber euer Flow
     * scheint Login vorauszusetzen, darum abbrechen und Info zeigen.
     */
    if (!uid) {
      setLoading(false);
      showToast({ type: "info", title: "Nicht eingeloggt", message: "Bitte logge dich ein." });
      return;
    }

    try {
      setLoading(true);

      /**
       * 2) Achievement-Definition aus Firestore laden:
       * Wir lesen genau das Dokument, dessen ID im Router steht.
       * Das ist die "Quelle der Wahrheit" für Titel, stepsRequired, unlockItemIds. (Single Source of Truth)
       */
      const snap = await getDoc(doc(db, "achievements", id));
      if (!isStillValid()) return;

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

      /**
       * Userdaten laden:
       * - unlockedAchievementIds -> Set bauen, damit unlockedSet.has(...) schnell ist. (Set Lookup)
       * - myBest -> Fortschritt berechnen
       */
      const user = await getUser(uid);
      if (!isStillValid()) return;

      const unlockedIds = Array.isArray((user as any)?.unlockedAchievementIds)
        ? ((user as any).unlockedAchievementIds as string[])
        : [];
      setUnlockedSet(new Set<string>(unlockedIds));

      const best = await getMyBest(uid);
      if (!isStillValid()) return;
      setMyBest(best);
    } catch {
      if (!isStillValid()) return;

      showToast({
        type: "error",
        title: "Laden fehlgeschlagen",
        message: "Detaildaten konnten nicht geladen werden.",
      });
    } finally {
      if (isStillValid()) setLoading(false);
    }
  }, [id, isOnline, payload, showToast]);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  /**
   * Abgeleitete Werte für die UI:
   * Wir rechnen alles einmal zentral aus, statt im JSX überall Logik zu haben. (View Model)
   */
  const computed = useMemo(() => {
    const a = achievement;
    if (!a) return null;

    const needed = Math.max(1, Number(a.stepsRequired) || 0);
    const isUnlocked = unlockedSet.has(a.id) || myBest >= needed;

    const pct = isUnlocked ? 1 : clamp01(myBest / needed);
    const remaining = Math.max(0, needed - myBest);

    const rewardName = getRewardName(a.id);
    const iconName = getIconNameForAchievement(a.id);

    // IDs säubern und für die Anzeige begrenzen, damit die UI nicht zu lang wird. (Sanitizing)
    const ids = (a.unlockItemIds ?? []).filter((x) => typeof x === "string" && x.trim().length > 0);
    const shown = ids.slice(0, 6);

    return { needed, isUnlocked, pct, remaining, rewardName, iconName, ids, shown };
  }, [achievement, unlockedSet, myBest]);

  /**
   * Solange noch kein Achievement vorhanden ist und wir wirklich am Laden sind,
   * zeigen wir einen Loader.
   */
  if (!achievement && loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator />
        <Text style={styles.loadingText}>Lade Details…</Text>
      </View>
    );
  }

  /**
   * Falls wir auch nach dem Laden keine Daten haben, zeigen wir eine stabile Fehler-UI.
   */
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
    <ScrollView
      style={styles.screen}
      contentContainerStyle={{ paddingBottom: 30 }}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.headerSpacer} />

      <Pressable onPress={() => router.back()} style={styles.backRow}>
        <Ionicons name="chevron-back" size={22} color="#0f172a" />
        <Text style={styles.backText}>Zurück</Text>
      </Pressable>

      <LinearGradient
        colors={["#FDC700", "#FF6900"]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.hero}
      >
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
            {isUnlocked ? "Freigeschaltet" : `Noch ${formatInt(remaining)} Schritte`}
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
            Offline: Es werden eventuell nur die Daten angezeigt, die aus der Liste mitgegeben wurden.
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
