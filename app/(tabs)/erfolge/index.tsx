import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  RefreshControl,
  SectionList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import { Ionicons } from "@expo/vector-icons";
import NetInfo from "@react-native-community/netinfo";
import { LinearGradient } from "expo-linear-gradient";
import { router, useFocusEffect } from "expo-router";
import { collection, getDocs, orderBy, query } from "firebase/firestore";

import { useToast } from "../../../src/components/ToastProvider";
import { getMyBest, getUser } from "../../../src/services/db";
import { auth, db } from "../../../src/services/firebase";

/**
 * ============================================================================
 * Master-Ansicht (Liste) für Erfolge
 * ============================================================================
 * Diese Datei ist die "Master View": sie zeigt eine übersichtliche Liste aller Erfolge.
 * Beim Tap auf einen Eintrag navigieren wir zur Detailansicht ([id]) und geben die Daten
 * direkt mit, damit die Detailseite sofort etwas anzeigen kann. (Master-Detail)
 *
 * Vorteil:
 * - Detailseite muss nicht zwingend erneut laden und kann auch offline sofort rendern,
 *   weil sie die wichtigsten Infos bereits bekommt. (Vorab-Daten / Prefill)
 */

/**
 * Konfiguration: Belohnungen pro Achievement-Teilstring.
 * Das ist nur für die Anzeige gedacht und hat keine sicherheitskritische Funktion,
 * weil das Backend weiterhin entscheidet, was wirklich freigeschaltet ist. (UI-Heuristik)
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
 * Erweiterte Zeile für die UI:
 * - isUnlocked: ob der Erfolg schon erreicht wurde
 * - pct: Fortschritt 0..1
 * - remaining: noch fehlende Schritte
 */
type AchievementRow = Achievement & {
  isUnlocked: boolean;
  pct: number; // 0..1
  remaining: number;
};

/**
 * Begrenzt eine Zahl auf den Bereich [0, 1], damit Progress-Bars nie "überlaufen".
 */
function clamp01(n: number) {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/**
 * Formatiert eine Zahl für die Anzeige (immer >= 0, keine Nachkommastellen).
 */
function formatInt(n: number) {
  return Math.max(0, Math.floor(Number.isFinite(n) ? n : 0)).toLocaleString("de-DE");
}

/**
 * Icon-Auswahl anhand der ID.
 * Wir nutzen hier eine grobe Zuordnung, weil Achievements aus der DB kommen können
 * und nicht jedes Achievement einen fixen Icon-Key hat. (Heuristik)
 *
 * Falls kein Match passt, nehmen wir ein neutrales Standard-Icon. (Fallback)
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
 * Prüft, ob wir für eine Achievement-ID einen lesbaren Reward-Text anzeigen können.
 * Wir suchen nach Teilstrings, weil eure IDs offenbar Präfixe/Suffixe enthalten können.
 */
function getRewardName(id: string): string | null {
  const lowerId = (id || "").toLowerCase();
  const foundKey = Object.keys(UNLOCK_REWARDS).find((k) => lowerId.includes(k));
  return foundKey ? UNLOCK_REWARDS[foundKey] : null;
}

/**
 * ============================================================================
 * Screen: Erfolge (Master View)
 * ============================================================================
 */
export default function Erfolge() {
  const { showToast } = useToast();

  /**
   * Online-Status:
   * Firestore Reads brauchen Internet. Darum blocken wir Laden/Refresh offline
   * und zeigen eine klare Meldung. (Connectivity)
   */
  const [isOnline, setIsOnline] = useState(true);

  /**
   * Loading-Flags:
   * - loading: initialer Ladezustand (beim ersten Betreten)
   * - refreshing: Pull-to-refresh Zustand
   */
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  /**
   * Daten:
   * - myBest: persönlicher Bestwert (z. B. beste Tages-Schritte)
   * - unlocked: Set mit IDs der freigeschalteten Achievements
   * - achievements: Definitionen aus der DB
   */
  const [myBest, setMyBest] = useState(0);
  const [unlocked, setUnlocked] = useState<Set<string>>(new Set());
  const [achievements, setAchievements] = useState<Achievement[]>([]);

  /**
   * Fehlertext für den Screen (wird im UI angezeigt).
   */
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  /**
   * Guards:
   * - isMountedRef verhindert setState nach Unmount (z. B. wenn der User schnell wechselt). (Unmount Guard)
   * - loadSeqRef sorgt dafür, dass nur das letzte Laden-Ergebnis gewinnt. (Race Condition)
   */
  const isMountedRef = useRef(true);
  const loadSeqRef = useRef(0);

  /**
   * Netzwerkstatus beobachten.
   * isInternetReachable kann undefined sein, darum Fallback auf isConnected.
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
   * Einheitliche Fehlertoasts je nach Situation.
   */
  const showLoadErrorToast = useCallback(
    (kind: "offline" | "load" | "refresh") => {
      if (kind === "offline") {
        showToast({
          type: "info",
          title: "Keine Internetverbindung",
          message: "Erfolge können ohne Internet nicht aktualisiert werden.",
        });
        return;
      }

      if (kind === "refresh") {
        showToast({
          type: "error",
          title: "Aktualisieren fehlgeschlagen",
          message: "Erfolge konnten nicht aktualisiert werden. Bitte versuche es später erneut.",
        });
        return;
      }

      showToast({
        type: "error",
        title: "Laden fehlgeschlagen",
        message: "Erfolge konnten nicht geladen werden. Bitte versuche es später erneut.",
      });
    },
    [showToast]
  );

  /**
   * Lädt alle Daten, die wir für die Master-Liste brauchen:
   * 1) Achievement-Definitionen (achievements collection)
   * 2) User-Daten (welche Achievements sind freigeschaltet)
   * 3) Bestwert (myBest) für Fortschrittsanzeige
   *
   * Wichtiger Punkt für die Master-Detail-UI:
   * - Die Liste muss genug Informationen haben, um pro Eintrag Fortschritt, Reward und Status zu zeigen. (Master View)
   */
  const loadAll = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    const uid = auth.currentUser?.uid;

    const isStillValid = () => isMountedRef.current && loadSeqRef.current === seq;

    if (!uid) {
      if (!isStillValid()) return;
      setErrorMsg("Du bist nicht eingeloggt.");
      return;
    }

    if (!isOnline) {
      if (!isStillValid()) return;
      setErrorMsg("Keine Internetverbindung. Bitte verbinde dich mit dem Internet und versuche es erneut.");
      showLoadErrorToast("offline");
      return;
    }

    if (isStillValid()) setErrorMsg(null);

    /**
     * Achievement-Definitionen aus Firestore laden:
     * - Wir sortieren serverseitig nach stepsRequired, damit die Reihenfolge stabil ist. (Server-Sortierung)
     */
    const q = query(collection(db, "achievements"), orderBy("stepsRequired", "asc"));
    const snap = await getDocs(q);

    const defs: Achievement[] = snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as any),
    }));

    if (!isStillValid()) return;
    setAchievements(defs);

    /**
     * User-Daten laden:
     * unlockedAchievementIds ist die Liste der freigeschalteten IDs.
     * Wir speichern sie in einem Set für schnelle Abfragen. (Set Lookup)
     */
    const user = await getUser(uid);
    const unlockedIds = Array.isArray((user as any)?.unlockedAchievementIds)
      ? ((user as any).unlockedAchievementIds as string[])
      : [];

    if (!isStillValid()) return;
    setUnlocked(new Set<string>(unlockedIds));

    /**
     * Bestwert laden:
     * Dieser Wert wird genutzt, um Fortschritt bei noch nicht freigeschalteten Erfolgen zu berechnen.
     */
    const best = await getMyBest(uid);

    if (!isStillValid()) return;
    setMyBest(best);
  }, [isOnline, showLoadErrorToast]);

  /**
   * Initial Load:
   * loading = true, einmal loadAll aufrufen, danach loading wieder aus.
   */
  const initialLoad = useCallback(async () => {
    setLoading(true);
    try {
      await loadAll();
    } catch {
      if (!isMountedRef.current) return;
      setErrorMsg("Erfolge konnten nicht geladen werden. Bitte versuche es später erneut.");
      showLoadErrorToast("load");
    } finally {
      if (isMountedRef.current) setLoading(false);
    }
  }, [loadAll, showLoadErrorToast]);

  /**
   * Pull-to-refresh:
   * refreshing Flag setzen, Daten neu laden, dann refreshing wieder aus.
   */
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await loadAll();
    } catch {
      if (!isMountedRef.current) return;
      setErrorMsg("Erfolge konnten nicht aktualisiert werden. Bitte versuche es später erneut.");
      showLoadErrorToast("refresh");
    } finally {
      if (isMountedRef.current) setRefreshing(false);
    }
  }, [loadAll, showLoadErrorToast]);

  /**
   * useFocusEffect:
   * Wird jedes Mal ausgelöst, wenn der Screen in den Fokus kommt.
   * Das ist ideal für Tabs, weil Nutzer zwischen Tabs wechseln können und
   * die Liste dann beim Zurückkehren wieder aktuell sein soll. (Focus)
   */
  useFocusEffect(
    useCallback(() => {
      initialLoad().catch(() => {});
    }, [initialLoad])
  );

  /**
   * UI-Model bauen:
   * Wir mappen DB-Definitionen auf UI-Zeilen, die direkt renderbar sind.
   * Das macht das RenderItem schlank und gut lesbar. (View Model)
   */
  const rows: AchievementRow[] = useMemo(() => {
    const best = myBest;

    const mapped = achievements.map((a) => {
      const needed = Math.max(1, Number(a.stepsRequired) || 0);

      // isUnlocked: entweder steht es in der User-Liste, oder best >= needed (Fallback, falls IDs fehlen).
      const isUnlocked = unlocked.has(a.id) || best >= needed;

      // pct: Fortschritt 0..1 für Progressbar.
      const pct = isUnlocked ? 1 : clamp01(best / needed);

      // remaining: noch fehlende Schritte, nie negativ.
      const remaining = Math.max(0, needed - best);

      return { ...a, isUnlocked, pct, remaining };
    });

    /**
     * Sortierung:
     * - Freigeschaltete zuerst
     * - Dann bei offenen Erfolgen: der mit dem höchsten Fortschritt zuerst
     * - Danach nach stepsRequired
     *
     * Ergebnis: Nutzer sieht zuerst, was schon erreicht ist und was am nächsten dran ist. (Priorisierung)
     */
    mapped.sort((x, y) => {
      if (x.isUnlocked !== y.isUnlocked) return x.isUnlocked ? -1 : 1;
      if (!x.isUnlocked && !y.isUnlocked && y.pct !== x.pct) return y.pct - x.pct;
      return (x.stepsRequired ?? 0) - (y.stepsRequired ?? 0);
    });

    return mapped;
  }, [achievements, unlocked, myBest]);

  /**
   * Sections:
   * Wir nutzen SectionList, damit "Freigeschaltet" und "Nicht freigeschaltet" als Gruppen erscheinen.
   * Das ist die Master-Ansicht in zwei logisch getrennten Blöcken. (SectionList)
   */
  const unlockedRows = useMemo(() => rows.filter((r) => r.isUnlocked), [rows]);
  const lockedRows = useMemo(() => rows.filter((r) => !r.isUnlocked), [rows]);

  const sections = useMemo(
    () => [
      { title: `Freigeschaltet (${unlockedRows.length})`, data: unlockedRows },
      { title: `Nicht freigeschaltet (${lockedRows.length})`, data: lockedRows },
    ],
    [unlockedRows, lockedRows]
  );

  const unlockedCount = unlockedRows.length;
  const totalCount = rows.length;
  const unlockedRatio = totalCount > 0 ? unlockedCount / totalCount : 0;

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator />
        <Text style={styles.loadingText}>Lade Erfolge…</Text>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      {errorMsg ? <Text style={styles.errorText}>{errorMsg}</Text> : null}

      <SectionList
        sections={sections}
        keyExtractor={(item) => item.id}
        stickySectionHeadersEnabled={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => onRefresh().catch(() => {})} />}
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={
          <View>
            <View style={styles.headerSpacer} />

            {/* Header wie in Home/Profil */}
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

            {/* Hero Card: schnelle Übersicht über alle Erfolge */}
            <LinearGradient
              colors={["#FDC700", "#FF6900"]}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.heroCard}
            >
              <View style={styles.heroTopRow}>
                <Text style={styles.heroTitle}>Erfolge</Text>
                <Ionicons name="ribbon-outline" size={22} color="white" style={{ opacity: 0.95 }} />
              </View>

              <Text style={styles.heroCount}>
                {unlockedCount}/{Math.max(0, totalCount)}
              </Text>
              <Text style={styles.heroSub}>Freigeschaltet</Text>

              <View style={styles.heroProgressTrack}>
                <View style={[styles.heroProgressFill, { width: `${Math.round(unlockedRatio * 100)}%` }]} />
              </View>
            </LinearGradient>
          </View>
        }
        renderSectionHeader={({ section }) => <Text style={styles.sectionTitle}>{section.title}</Text>}
        renderItem={({ item }) => {
          const needed = Math.max(1, Number(item.stepsRequired) || 0);
          const iconName = getIconNameForAchievement(item.id);
          const rewardName = getRewardName(item.id);

          // Wir filtern unsaubere IDs weg, damit die Detailseite saubere Daten bekommt. (Sanitizing)
          const ids = (item.unlockItemIds ?? []).filter((x) => typeof x === "string" && x.trim().length > 0);

          /**
           * Master -> Detail Übergabe:
           * Wir bauen ein Datenpaket, das die Detailseite sofort verwenden kann.
           * Dadurch muss die Detailseite nicht warten, bis Firestore geladen hat. (Prefill)
           */
          const payload = {
            id: item.id,
            title: item.title,
            stepsRequired: needed,
            unlockItemIds: ids,
            isUnlocked: item.isUnlocked,
            pct: item.pct,
            remaining: item.remaining,
            myBest,
            rewardName,
          };

          return (
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={() => {
                /**
                 * Wir serialisieren (in Text umwandeln) das Objekt, weil Router-Params Strings sind. (Serialisierung)
                 * encodeURIComponent schützt Sonderzeichen, damit der Param sicher in einer URL stehen kann. (Encoding)
                 */
                const data = encodeURIComponent(JSON.stringify(payload));
                router.push({ pathname: "/(tabs)/erfolge/[id]", params: { id: item.id, data } });
              }}
            >
              <View style={styles.itemCard}>
                <View style={styles.iconBox}>
                  <Ionicons name={iconName} size={18} color="white" />
                </View>

                <View style={styles.itemTextCol}>
                  <View style={styles.titleRow}>
                    <Text style={styles.itemTitle} numberOfLines={1}>
                      {item.title}
                    </Text>

                    {rewardName && (
                      <View style={styles.rewardBadge}>
                        <Ionicons name="gift-outline" size={10} color="#3b82f6" style={{ marginRight: 4 }} />
                        <Text style={styles.rewardText} numberOfLines={1}>
                          {rewardName}
                        </Text>
                      </View>
                    )}
                  </View>

                  <Text style={styles.itemSub} numberOfLines={1}>
                    Erreiche {formatInt(needed)} Schritte an einem Tag
                  </Text>

                  {!item.isUnlocked ? (
                    <View style={styles.itemProgressRow}>
                      <View style={styles.itemProgressTrack}>
                        <View style={[styles.itemProgressFill, { width: `${Math.round(item.pct * 100)}%` }]} />
                      </View>
                      <Text style={styles.itemProgressText}>
                        {formatInt(myBest)}/{formatInt(needed)}
                      </Text>
                    </View>
                  ) : null}
                </View>

                <Ionicons name="chevron-forward" size={18} color="#94a3b8" />
              </View>
            </TouchableOpacity>
          );
        }}
        ItemSeparatorComponent={() => <View style={{ height: 10 }} />}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#fcfcfc" },

  center: { flex: 1, justifyContent: "center", alignItems: "center", gap: 8, backgroundColor: "#fcfcfc" },
  loadingText: { color: "#64748b" },

  errorText: {
    marginHorizontal: 16,
    marginTop: 12,
    marginBottom: 6,
    backgroundColor: "white",
    borderWidth: 1,
    borderColor: "#fecaca",
    color: "#b91c1c",
    padding: 10,
    borderRadius: 12,
  },

  listContent: {
    paddingBottom: 24,
    paddingHorizontal: 0,
    paddingTop: 0,
  },

  headerSpacer: { height: 60 },

  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    marginLeft: 22,
    marginBottom: 20,
  },
  logoContainer: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
    shadowColor: "#5b72ff",
    shadowOpacity: 0.3,
    shadowRadius: 5,
    elevation: 4,
  },
  appTitle: {
    fontSize: 28,
    fontWeight: "900",
    color: "#1e293b",
  },

  heroCard: {
    marginHorizontal: 20,
    borderRadius: 28,
    padding: 25,
    marginBottom: 16,
    elevation: 10,
    shadowColor: "#000",
    shadowOpacity: 0.12,
    shadowRadius: 15,
    shadowOffset: { width: 0, height: 10 },
  },

  heroTopRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  heroTitle: { color: "rgba(255,255,255,0.95)", fontSize: 16, fontWeight: "800" },
  heroCount: { marginTop: 10, color: "white", fontSize: 44, fontWeight: "900" },
  heroSub: { marginTop: 2, color: "rgba(255,255,255,0.9)", fontSize: 13, fontWeight: "800" },

  heroProgressTrack: {
    marginTop: 14,
    height: 10,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.35)",
    overflow: "hidden",
  },
  heroProgressFill: {
    height: "100%",
    borderRadius: 999,
    backgroundColor: "white",
  },

  sectionTitle: {
    fontSize: 12,
    fontWeight: "800",
    color: "#64748b",
    marginBottom: 10,
    marginLeft: 22,
    marginTop: 6,
  },

  itemCard: {
    marginHorizontal: 20,
    minHeight: 82,
    paddingVertical: 14,
    paddingHorizontal: 16,
    backgroundColor: "white",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#eef2f7",

    flexDirection: "row",
    alignItems: "center",
    gap: 12,

    shadowColor: "#000",
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 6 },
    elevation: 2,
  },

  iconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: "#FF6900",
    justifyContent: "center",
    alignItems: "center",
  },

  itemTextCol: { flex: 1, justifyContent: "center" },

  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    marginBottom: 2,
  },

  itemTitle: {
    fontSize: 14,
    fontWeight: "900",
    color: "#0f172a",
    marginRight: 8,
  },

  rewardBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#eff6ff",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "#dbeafe",
  },
  rewardText: {
    fontSize: 9,
    fontWeight: "700",
    color: "#3b82f6",
    maxWidth: 140,
  },

  itemSub: { fontSize: 12, color: "#64748b", fontWeight: "700" },

  itemProgressRow: { marginTop: 8, flexDirection: "row", alignItems: "center", gap: 10 },
  itemProgressTrack: {
    flex: 1,
    height: 6,
    borderRadius: 999,
    backgroundColor: "#e5e7eb",
    overflow: "hidden",
  },
  itemProgressFill: {
    height: "100%",
    borderRadius: 999,
    backgroundColor: "#3b82f6",
  },
  itemProgressText: { fontSize: 11, fontWeight: "800", color: "#94a3b8" },
});
