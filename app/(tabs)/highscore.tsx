import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import NetInfo from "@react-native-community/netinfo";
import { useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { collection, doc, getCountFromServer, getDoc } from "firebase/firestore";

import { showToast } from "../../src/components/ToastProvider";
import { getLeaderboard } from "../../src/services/db";
import { auth, db } from "../../src/services/firebase";

/**
 * ============================================================================
 * Types
 * ============================================================================
 * Eine Ranglisten-Zeile besteht aus:
 * - uid: eindeutige User-ID (Primärschlüssel)
 * - bestDailySteps: Bestwert (optional, falls noch kein Score existiert)
 * - username: Anzeigename (optional, wird nachgeladen)
 */
type Row = {
  uid: string;
  bestDailySteps?: number;
  username?: string;
};

/**
 * ============================================================================
 * Constants
 * ============================================================================
 */
const OFFLINE_TOAST_COOLDOWN_MS = 10_000;
const TOP_LIMIT = 50;

/**
 * ============================================================================
 * Highscore Screen
 * ============================================================================
 * Aufgaben dieses Screens:
 * - Online Status beobachten (NetInfo)
 * - Top 50 Scores laden (getLeaderboard)
 * - Usernames zu den Scores anreichern (users/{uid})
 * - Gesamtanzahl Nutzer/Einträge ermitteln (count scores)
 * - Eigene Position bestimmen (falls nicht in Top 50, eigenes Doc separat laden)
 *
 * Wichtige Design-Entscheidungen:
 * - Offline: Kein Load, stattdessen klare Fehlermeldung
 * - Race-Condition Schutz: loadSeqRef + isMountedRef
 */
export default function Highscore() {
  /**
   * ==========================================================================
   * State
   * ==========================================================================
   */
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorText, setErrorText] = useState<string | null>(null);

  const [totalUsers, setTotalUsers] = useState(0);
  const [myRank, setMyRank] = useState<number | null>(null);
  const [myData, setMyData] = useState<Row | null>(null);

  const [isOnline, setIsOnline] = useState(true);

  /**
   * ==========================================================================
   * Refs (Guards / Throttling)
   * ==========================================================================
   */
  const isMountedRef = useRef(true);

  /**
   * Jede neue Load-Operation erhöht die Sequenz.
   * Nur die letzte Sequenz darf State setzen, um "alte" Antworten zu ignorieren.
   */
  const loadSeqRef = useRef(0);

  /**
   * Offline-Toast wird gedrosselt, um UI-Spam zu vermeiden.
   */
  const lastOfflineToastAtRef = useRef(0);

  /**
   * ==========================================================================
   * Auth (aktueller User)
   * ==========================================================================
   */
  const myUid = auth.currentUser?.uid ?? null;

  /**
   * ==========================================================================
   * Online Status (NetInfo)
   * ==========================================================================
   * Best effort:
   * - isInternetReachable kann undefined sein, daher Fallback auf isConnected.
   */
  useEffect(() => {
    isMountedRef.current = true;

    NetInfo.fetch()
      .then((state) => {
        const online = (state.isInternetReachable ?? state.isConnected ?? true) === true;
        if (isMountedRef.current) setIsOnline(online);
      })
      .catch(() => {
        // Fallback: lieber "online" annehmen als Screen zu blockieren.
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
   * ==========================================================================
   * Helper: Username Lookup
   * ==========================================================================
   * Wir laden usernames separat aus "users/{uid}", weil die Rangliste typischerweise
   * nur Scores enthält.
   */
  const enrichWithUsernames = useCallback(async (baseRows: Row[]): Promise<Row[]> => {
    const uids = Array.from(new Set(baseRows.map((r) => r.uid)));
    if (uids.length === 0) return baseRows;

    const pairs = await Promise.all(
      uids.map(async (uid) => {
        try {
          const uref = doc(db, "users", uid);
          const usnap = await getDoc(uref);
          const username = (usnap.data() as any)?.username;
          return [uid, typeof username === "string" ? username : null] as const;
        } catch {
          return [uid, null] as const;
        }
      })
    );

    const byUid: Record<string, string | null> = {};
    for (const [uid, username] of pairs) byUid[uid] = username;

    return baseRows.map((r) => ({ ...r, username: byUid[r.uid] ?? undefined }));
  }, []);

  /**
   * ==========================================================================
   * Helper: Name & Initials
   * ==========================================================================
   */
  const formatName = useCallback(
    (row: Row, isMe: boolean) => {
      if (isMe) return "Du";
      if (row.username && row.username.trim()) return row.username.trim();
      return `User ${row.uid.substring(0, 4)}`;
    },
    []
  );

  const getInitials = useCallback((row: Row) => {
    const source = row.username && row.username.trim() ? row.username.trim() : row.uid;
    const cleaned = source.replace(/\s+/g, " ").trim();
    const parts = cleaned.split(" ");

    if (parts.length >= 2) {
      const a = parts[0]?.[0] ?? "";
      const b = parts[1]?.[0] ?? "";
      return (a + b).toUpperCase();
    }
    return cleaned.substring(0, 2).toUpperCase();
  }, []);

  /**
   * ==========================================================================
   * Load Logic
   * ==========================================================================
   * Ablauf:
   * 1) Offline -> Fehlerstate setzen, Toast drosseln
   * 2) Top 50 laden
   * 3) Usernames anreichern
   * 4) Total Count aus scores zählen
   * 5) Eigene Position bestimmen:
   *    - falls in Top 50: myRank sofort
   *    - sonst: eigenes scores/{uid} laden (für Sticky Footer)
   */
  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;

    const safeSetState = (fn: () => void) => {
      if (!isMountedRef.current) return;
      if (loadSeqRef.current !== seq) return;
      fn();
    };

    // Offline: keine Firestore Calls, stattdessen stabile Fehleranzeige.
    if (!isOnline) {
      safeSetState(() => {
        setLoading(false);
        setRows([]);
        setTotalUsers(0);
        setMyRank(null);
        setMyData(null);
        setErrorText("Keine Internetverbindung. Bitte verbinde dich mit dem Internet und versuche es erneut.");
      });

      const now = Date.now();
      if (now - lastOfflineToastAtRef.current >= OFFLINE_TOAST_COOLDOWN_MS) {
        lastOfflineToastAtRef.current = now;
        showToast({
          type: "info",
          title: "Keine Internetverbindung",
          message: "Die Rangliste kann aktuell nicht geladen werden. Bitte versuche es später erneut.",
        });
      }
      return;
    }

    safeSetState(() => {
      setLoading(true);
      setErrorText(null);
    });

    try {
      const myUidNow = auth.currentUser?.uid ?? null;

      // 1) Top 50 Scores laden (Backend-Service kapselt Query-Details).
      const topDataRaw = await getLeaderboard(TOP_LIMIT);

      // 2) Namen nachladen (Firestore users/{uid}).
      const topData = await enrichWithUsernames(topDataRaw);

      safeSetState(() => setRows(topData));

      // 3) Gesamtanzahl "scores" ermitteln (Server-side Count).
      try {
        const coll = collection(db, "scores");
        const snapshot = await getCountFromServer(coll);
        safeSetState(() => setTotalUsers(snapshot.data().count));
      } catch {
        // Count ist nice-to-have, deshalb fallback ohne Fehler.
        safeSetState(() => setTotalUsers(0));
      }

      // 4) Eigene Position in Top 50 prüfen.
      const myIndex = topData.findIndex((r) => r.uid === myUidNow);
      if (myIndex !== -1) {
        safeSetState(() => {
          setMyRank(myIndex + 1);
          setMyData(topData[myIndex]);
        });
        return;
      }

      // 5) Nicht in Top 50: Rank unbekannt, aber wir zeigen optional eigenen Score.
      safeSetState(() => setMyRank(null));

      if (!myUidNow) {
        safeSetState(() => setMyData(null));
        return;
      }

      // 6) Eigenes Score-Doc laden (für Sticky Footer).
      try {
        const myDocRef = doc(db, "scores", myUidNow);
        const mySnap = await getDoc(myDocRef);

        if (!mySnap.exists()) {
          safeSetState(() => setMyData(null));
          return;
        }

        const baseMy: Row = { uid: myUidNow, ...(mySnap.data() as any) };

        // Optional: Username des aktuellen Users nachladen, damit Footer sauber aussieht.
        try {
          const uref = doc(db, "users", myUidNow);
          const usnap = await getDoc(uref);
          const uname = (usnap.data() as any)?.username;

          safeSetState(() => {
            setMyData({ ...baseMy, username: typeof uname === "string" ? uname : undefined });
          });
        } catch {
          safeSetState(() => setMyData(baseMy));
        }
      } catch {
        safeSetState(() => setMyData(null));
      }
    } catch {
      safeSetState(() => {
        setRows([]);
        setTotalUsers(0);
        setMyRank(null);
        setMyData(null);
        setErrorText("Die Rangliste konnte gerade nicht geladen werden. Bitte versuche es später erneut.");
      });

      showToast({
        type: "error",
        title: "Laden fehlgeschlagen",
        message: "Die Rangliste konnte nicht geladen werden. Bitte versuche es später erneut.",
      });
    } finally {
      safeSetState(() => setLoading(false));
    }
  }, [enrichWithUsernames, isOnline]);

  /**
   * Bei Tab-Fokus neu laden, damit die Rangliste aktuell bleibt.
   */
  useFocusEffect(
    useCallback(() => {
      load().catch(() => {});
    }, [load])
  );

  /**
   * ==========================================================================
   * UI: Loading / Error
   * ==========================================================================
   */
  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color="#4F8EF7" />
        <Text style={styles.loadingText}>Lade Rangliste...</Text>
      </View>
    );
  }

  if (errorText) {
    return (
      <View style={styles.center}>
        <Text style={styles.errorTitle}>Rangliste nicht verfügbar</Text>
        <Text style={styles.errorText}>{errorText}</Text>
        <Pressable
          style={[styles.retryButton, (!isOnline || loading) && styles.retryButtonDisabled]}
          onPress={() => load().catch(() => {})}
          disabled={!isOnline || loading}
        >
          <Text style={styles.retryButtonText}>{isOnline ? "Erneut versuchen" : "Offline"}</Text>
        </Pressable>
      </View>
    );
  }

  /**
   * ==========================================================================
   * Podium Daten
   * ==========================================================================
   */
  const first = rows[0] || null;
  const second = rows[1] || null;
  const third = rows[2] || null;

  // Die Liste zeigt nur Plätze ab Rang 4, da 1-3 im Podium sind.
  const listData = rows.slice(3);

  /**
   * PodiumItem ist eine reine UI-Komponente.
   * - item kann null sein (wenn weniger als 3 Einträge vorhanden sind).
   */
  const PodiumItem = ({
    item,
    rank,
    color,
    height,
  }: {
    item: Row | null;
    rank: number;
    color: string;
    height: number;
  }) => {
    if (!item) return <View style={{ width: 90 }} />;

    const isMe = Boolean(myUid && item.uid === myUid);

    return (
      <View style={styles.podiumColumn}>
        <View style={[styles.avatarBox, { backgroundColor: color }]}>
          <Text style={styles.avatarText}>{getInitials(item)}</Text>
        </View>

        <Text style={styles.podiumName} numberOfLines={1}>
          {formatName(item, isMe)}
        </Text>

        <Text style={styles.podiumSteps}>{item.bestDailySteps ?? 0}</Text>

        <View style={[styles.podiumBar, { backgroundColor: color, height }]}>
          <Text style={styles.podiumRank}>#{rank}</Text>
        </View>
      </View>
    );
  };

  /**
   * ==========================================================================
   * UI: Main
   * ==========================================================================
   */
  return (
    <View style={styles.container}>
      <FlatList
        data={listData}
        keyExtractor={(item) => item.uid}
        contentContainerStyle={{ paddingBottom: 100 }}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={() => (
          <View>
            {/* Header (wie Home/Profile) */}
            <View style={styles.headerSpacer} />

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

            <View style={styles.subHeader}>
              <Text style={styles.subHeaderTitle}>Rangliste</Text>
              <Text style={styles.subHeaderSubtitle}>Diese Woche</Text>
            </View>

            {/* Podium */}
            <View style={styles.podiumContainer}>
              <PodiumItem item={second} rank={2} color="#A0A0A0" height={100} />
              <PodiumItem item={first} rank={1} color="#FFD700" height={130} />
              <PodiumItem item={third} rank={3} color="#CD7F32" height={80} />
            </View>

            {/* List Header */}
            <View style={styles.listHeaderRow}>
              <Text style={styles.listTitle}>Top {TOP_LIMIT}</Text>
              <View style={styles.myRankContainer}>
                <Text style={styles.myRankText}>
                  (Du: {myRank ? `#${myRank}` : "-"} / {totalUsers})
                </Text>
              </View>
            </View>
          </View>
        )}
        renderItem={({ item, index }) => {
          // +4, weil index 0 Rang 4 entspricht (Podium 1-3 ist ausgelagert).
          const realRank = index + 4;
          const isMe = Boolean(myUid && item.uid === myUid);

          return (
            <View style={[styles.cardItem, isMe && styles.cardItemMe]}>
              <View style={styles.rankCircle}>
                <Text style={styles.rankText}>{realRank}</Text>
              </View>

              <View style={styles.avatarSmall}>
                <Text style={styles.avatarSmallText}>{getInitials(item)}</Text>
              </View>

              <View style={styles.infoCol}>
                <Text style={styles.nameText}>{formatName(item, isMe)}</Text>
                <Text style={styles.stepsLabel}>Schritte</Text>
              </View>

              <View style={{ alignItems: "flex-end" }}>
                <Text style={styles.scoreText}>{item.bestDailySteps ?? 0}</Text>
              </View>
            </View>
          );
        }}
      />

      {/* Sticky Footer zeigt den eigenen Stand, auch wenn nicht in Top 50 */}
      {myData && (
        <View style={styles.stickyFooter}>
          <View style={styles.footerContent}>
            <View style={styles.rankCircleFooter}>
              <Text style={styles.rankTextFooter}>{myRank ? `#${myRank}` : "-"}</Text>
            </View>

            <View style={styles.footerInfo}>
              <Text style={styles.footerLabel}>Dein aktueller Stand</Text>
              <Text style={styles.footerName}>
                Du (Platz {myRank ? myRank : "?"} von {totalUsers})
              </Text>
            </View>

            <Text style={styles.footerScore}>{myData.bestDailySteps ?? 0}</Text>
          </View>
        </View>
      )}
    </View>
  );
}

/**
 * ============================================================================
 * Styles
 * ============================================================================
 */
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#fcfcfc" },

  center: { flex: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 24 },
  loadingText: { marginTop: 10, color: "#64748b" },

  errorTitle: { fontSize: 18, fontWeight: "800", color: "#111", marginBottom: 8, textAlign: "center" },
  errorText: { fontSize: 14, color: "#444", textAlign: "center", marginBottom: 16 },

  retryButton: { borderRadius: 12, paddingVertical: 10, paddingHorizontal: 14, backgroundColor: "#111" },
  retryButtonDisabled: { opacity: 0.6 },
  retryButtonText: { color: "#fff", fontSize: 14, fontWeight: "700" },

  /**
   * Header Styles (wie Home/Profile)
   */
  headerSpacer: { height: 60 },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    marginLeft: 22,
    marginBottom: 10,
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
  appTitle: { fontSize: 28, fontWeight: "900", color: "#1e293b" },

  subHeader: { alignItems: "center", marginBottom: 20 },
  subHeaderTitle: { fontSize: 20, fontWeight: "700", color: "#1e293b", marginBottom: 4 },
  subHeaderSubtitle: { fontSize: 13, color: "#64748b" },

  /**
   * Podium
   */
  podiumContainer: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "flex-end",
    height: 280,
    marginBottom: 20,
    gap: 10,
  },
  podiumColumn: { alignItems: "center", width: 90, justifyContent: "flex-end" },

  avatarBox: {
    width: 50,
    height: 50,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 8,
    shadowColor: "#000",
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  avatarText: { color: "#fff", fontWeight: "bold", fontSize: 16 },

  podiumName: { fontSize: 13, fontWeight: "bold", color: "#64748b", marginBottom: 2 },
  podiumSteps: { fontSize: 12, color: "#94a3b8", marginBottom: 6 },

  podiumBar: {
    width: "100%",
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
    justifyContent: "flex-start",
    alignItems: "center",
    paddingTop: 10,
    shadowColor: "#000",
    shadowOpacity: 0.15,
    shadowRadius: 3,
    elevation: 4,
  },
  podiumRank: { color: "#fff", fontWeight: "900", fontSize: 28, opacity: 0.9 },

  /**
   * List Header Row
   */
  listHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    paddingHorizontal: 24,
    marginBottom: 10,
  },
  listTitle: { fontSize: 18, fontWeight: "700", color: "#1e293b" },
  myRankContainer: {
    backgroundColor: "#e2e8f0",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  myRankText: { fontSize: 12, fontWeight: "600", color: "#64748b" },

  /**
   * List Items
   */
  cardItem: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fff",
    marginHorizontal: 20,
    marginBottom: 10,
    padding: 16,
    borderRadius: 16,
    shadowColor: "#000",
    shadowOpacity: 0.03,
    shadowRadius: 4,
    elevation: 2,
    borderWidth: 1,
    borderColor: "#f0f0f0",
  },
  cardItemMe: { borderColor: "#4F8EF7", borderWidth: 2, backgroundColor: "#F4F9FF" },

  rankCircle: { width: 30, marginRight: 8, alignItems: "center" },
  rankText: { fontSize: 16, fontWeight: "bold", color: "#94a3b8" },

  avatarSmall: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: "#F2F4F8",
    justifyContent: "center",
    alignItems: "center",
    marginRight: 14,
  },
  avatarSmallText: { fontWeight: "bold", color: "#64748b", fontSize: 14 },

  infoCol: { flex: 1 },
  nameText: { fontSize: 15, fontWeight: "700", color: "#1e293b" },
  stepsLabel: { fontSize: 12, color: "#94a3b8" },
  scoreText: { fontSize: 18, fontWeight: "900", color: "#1e293b" },

  /**
   * Sticky Footer
   */
  stickyFooter: {
    position: "absolute",
    bottom: 20,
    left: 20,
    right: 20,
    backgroundColor: "#1e293b",
    borderRadius: 20,
    padding: 16,
    shadowColor: "#000",
    shadowOpacity: 0.3,
    shadowRadius: 10,
    elevation: 10,
    shadowOffset: { width: 0, height: 5 },
  },
  footerContent: { flexDirection: "row", alignItems: "center" },

  rankCircleFooter: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#334155",
    justifyContent: "center",
    alignItems: "center",
    marginRight: 12,
  },
  rankTextFooter: { color: "#fff", fontWeight: "bold", fontSize: 14 },

  footerInfo: { flex: 1 },
  footerLabel: { color: "#94a3b8", fontSize: 11, fontWeight: "600", textTransform: "uppercase" },
  footerName: { color: "#fff", fontSize: 15, fontWeight: "bold" },

  footerScore: { color: "#4F8EF7", fontSize: 22, fontWeight: "900" },
});
