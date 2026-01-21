import NetInfo from "@react-native-community/netinfo";
import { useFocusEffect } from "expo-router";
import { collection, doc, getCountFromServer, getDoc } from "firebase/firestore";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import { showToast } from "../../src/components/ToastProvider";
import { getLeaderboard } from "../../src/services/db";
import { auth, db } from "../../src/services/firebase";

/**
 * Datentyp für eine Ranglisten-Zeile.
 * username ist optional, da es nachträglich aus users/{uid} nachgeladen wird.
 */
type Row = {
  uid: string;
  bestDailySteps?: number;
  username?: string;
};

/**
 * Highscore Screen
 *
 * Offline-Anforderung:
 * - Keine Abstürze bei fehlender Internetverbindung.
 * - Benutzerfreundliche Meldungen via Toast, keine technischen Details.
 * - Im Offline-Modus muss die Rangliste nicht funktionieren, soll aber einen sauberen Zustand anzeigen.
 */
export default function Highscore() {
  /**
   * Ranglisten-Daten (Top 50).
   */
  const [rows, setRows] = useState<Row[]>([]);

  /**
   * Loading-State für initiales/erneutes Laden.
   */
  const [loading, setLoading] = useState(true);

  /**
   * Fehlerzustand für benutzerfreundliche Anzeige im UI (zusätzlich zum Toast).
   */
  const [errorText, setErrorText] = useState<string | null>(null);

  /**
   * Statistik: Gesamtanzahl User (count auf scores collection).
   */
  const [totalUsers, setTotalUsers] = useState(0);

  /**
   * Mein Rang (nur, wenn ich in den geladenen Top-Daten enthalten bin).
   * Hinweis: Für eine exakte Rangberechnung außerhalb der Top 50 bräuchte man eine andere Backend-Strategie.
   */
  const [myRank, setMyRank] = useState<number | null>(null);

  /**
   * Eigene Daten für die Sticky-Leiste unten.
   */
  const [myData, setMyData] = useState<Row | null>(null);

  /**
   * Online-State (best effort):
   * Dient dazu, Requests im Offline-Fall früh und sauber abzubrechen.
   */
  const [isOnline, setIsOnline] = useState(true);

  /**
   * Mounted-Guard:
   * Verhindert setState nach Unmount.
   */
  const isMountedRef = useRef(true);

  /**
   * Load-Token:
   * Verhindert Race Conditions, wenn mehrere Loads schnell hintereinander starten.
   * Beispiel: Tab-Fokuswechsel oder schnelle Navigation.
   */
  const loadSeqRef = useRef(0);

  /**
   * Toast-Drosselung für Offline-Meldungen:
   * Verhindert Toast-Spam beim wiederholten Betreten des Tabs im Offline-Fall.
   */
  const lastOfflineToastAtRef = useRef(0);
  const OFFLINE_TOAST_COOLDOWN_MS = 10_000;

  /**
   * Netzwerkstatus beobachten:
   * - initialer Fetch
   * - Listener für Statuswechsel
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
   * Hilfsfunktion: Erweitert Ranglisten-Entries um username aus users/{uid}.
   *
   * Performance-Hinweis:
   * Für kleine Apps ist ein getDoc pro User (Top 50) ok.
   * Bei größeren Apps wäre es besser, username im Score-Dokument zu denormalisieren
   * oder serverseitig (Cloud Function) aufzubereiten.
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

    return baseRows.map((r) => ({
      ...r,
      username: byUid[r.uid] ?? undefined,
    }));
  }, []);

  /**
   * Lädt die Highscore-Daten.
   *
   * Verhalten:
   * - Offline: Abbruch mit freundlichem Toast + UI-Fehlzustand
   * - Online: Topliste laden, optional Count und eigene Daten
   * - Fehler: kein Crash, Toast + errorText
   *
   * Wichtige Robustheits-Regel:
   * - Einzelne Teilfehler (z. B. count) sollen nicht die komplette Liste verhindern.
   *   Deshalb werden Count und "myData" separat abgesichert.
   */
  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;

    const safeSetState = (fn: () => void) => {
      if (!isMountedRef.current) return;
      if (loadSeqRef.current !== seq) return;
      fn();
    };

    // Im Offline-Fall früh abbrechen (keine Requests starten).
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

      /**
       * 1) Leaderboard laden (Top 50).
       * Wenn das fehlschlägt, ist der Screen nicht sinnvoll nutzbar -> Fehlerzustand.
       */
      const topDataRaw = await getLeaderboard(50);
      const topData = await enrichWithUsernames(topDataRaw);

      safeSetState(() => {
        setRows(topData);
      });

      /**
       * 2) Gesamtanzahl User zählen (optional).
       * Wenn das fehlschlägt, zeigen wir einfach 0 an und lassen die Liste stehen.
       */
      try {
        const coll = collection(db, "scores");
        const snapshot = await getCountFromServer(coll);
        safeSetState(() => {
          setTotalUsers(snapshot.data().count);
        });
      } catch {
        safeSetState(() => {
          setTotalUsers(0);
        });
      }

      /**
       * 3) Rang und "myData" bestimmen.
       * - Wenn ich in den Top 50 bin, nehmen wir die Daten aus der Liste.
       * - Wenn nicht, laden wir meinen Score separat (optional).
       */
      const myIndex = topData.findIndex((r) => r.uid === myUidNow);
      if (myIndex !== -1) {
        safeSetState(() => {
          setMyRank(myIndex + 1);
          setMyData(topData[myIndex]);
        });
        return;
      }

      safeSetState(() => {
        setMyRank(null);
      });

      if (!myUidNow) {
        safeSetState(() => {
          setMyData(null);
        });
        return;
      }

      /**
       * Eigene Score-Daten separat laden.
       * Wenn das fehlschlägt, lassen wir "myData" weg, die Liste bleibt aber sichtbar.
       */
      try {
        const myDocRef = doc(db, "scores", myUidNow);
        const mySnap = await getDoc(myDocRef);

        if (!mySnap.exists()) {
          safeSetState(() => {
            setMyData(null);
          });
          return;
        }

        const baseMy: Row = { uid: myUidNow, ...(mySnap.data() as any) };

        // Username separat holen (best effort).
        try {
          const uref = doc(db, "users", myUidNow);
          const usnap = await getDoc(uref);
          const uname = (usnap.data() as any)?.username;

          safeSetState(() => {
            setMyData({
              ...baseMy,
              username: typeof uname === "string" ? uname : undefined,
            });
          });
        } catch {
          safeSetState(() => {
            setMyData(baseMy);
          });
        }
      } catch {
        safeSetState(() => {
          setMyData(null);
        });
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
      safeSetState(() => {
        setLoading(false);
      });
    }
  }, [enrichWithUsernames, isOnline]);

  /**
   * Fokus-Refresh:
   * Lädt jedes Mal neu, wenn der Tab betreten wird.
   */
  useFocusEffect(
    useCallback(() => {
      load().catch(() => {});
    }, [load])
  );

  /**
   * UID des aktuellen Users (für Hervorhebung).
   */
  const myUid = auth.currentUser?.uid ?? null;

  /**
   * Formatierung des angezeigten Namens:
   * - Eigenes Profil: "Du"
   * - Username vorhanden: username
   * - Fallback: gekürzte UID
   */
  const formatName = (row: Row, isMe: boolean) => {
    if (isMe) return "Du";
    if (row.username && row.username.trim()) return row.username.trim();
    return "User " + row.uid.substring(0, 4);
  };

  /**
   * Initialen für Avatar:
   * - Bei Username: Initialen aus den ersten zwei Wörtern
   * - Sonst: erste zwei Zeichen der UID
   */
  const getInitials = (row: Row) => {
    const source = row.username && row.username.trim() ? row.username.trim() : row.uid;
    const cleaned = source.replace(/\s+/g, " ").trim();
    const parts = cleaned.split(" ");

    if (parts.length >= 2) {
      const a = parts[0]?.[0] ?? "";
      const b = parts[1]?.[0] ?? "";
      return (a + b).toUpperCase();
    }

    return cleaned.substring(0, 2).toUpperCase();
  };

  /**
   * Loading UI
   */
  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color="#4F8EF7" />
        <Text style={styles.loadingText}>Lade Rangliste...</Text>
      </View>
    );
  }

  /**
   * Fehler-/Offline-UI:
   * Einfache Anzeige mit Retry-Button.
   */
  if (errorText) {
    return (
      <View style={styles.center}>
        <Text style={styles.errorTitle}>Rangliste nicht verfügbar</Text>
        <Text style={styles.errorText}>{errorText}</Text>

        <Pressable
          style={[styles.retryButton, (!isOnline || loading) && styles.retryButtonDisabled]}
          onPress={() => load().catch(() => {})}
          disabled={!isOnline || loading}
          accessibilityRole="button"
          accessibilityLabel="Erneut versuchen"
        >
          <Text style={styles.retryButtonText}>{isOnline ? "Erneut versuchen" : "Offline"}</Text>
        </Pressable>
      </View>
    );
  }

  /**
   * Daten aufteilen:
   * - Podium: Plätze 1–3
   * - Liste: ab Platz 4
   */
  const first = rows[0] || null;
  const second = rows[1] || null;
  const third = rows[2] || null;
  const listData = rows.slice(3);

  /**
   * Podium Item:
   * Inline-Komponente zur Darstellung der Top 3.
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

    const isMe = myUid && item.uid === myUid;

    return (
      <View style={styles.podiumColumn}>
        <View style={[styles.avatarBox, { backgroundColor: color }]}>
          <Text style={styles.avatarText}>{getInitials(item)}</Text>
        </View>
        <Text style={styles.podiumName} numberOfLines={1}>
          {formatName(item, !!isMe)}
        </Text>
        <Text style={styles.podiumSteps}>{item.bestDailySteps ?? 0}</Text>
        <View style={[styles.podiumBar, { backgroundColor: color, height }]}>
          <Text style={styles.podiumRank}>#{rank}</Text>
        </View>
      </View>
    );
  };

  return (
    <View style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>StepQuest</Text>
      </View>

      {/* Liste */}
      <FlatList
        data={listData}
        keyExtractor={(item) => item.uid}
        contentContainerStyle={{ paddingBottom: 100 }}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={() => (
          <View>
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

            {/* Info Zeile */}
            <View style={styles.listHeaderRow}>
              <Text style={styles.listTitle}>Top 50</Text>
              <View style={styles.myRankContainer}>
                <Text style={styles.myRankText}>
                  (Du: {myRank ? `#${myRank}` : "-"} / {totalUsers})
                </Text>
              </View>
            </View>
          </View>
        )}
        renderItem={({ item, index }) => {
          const realRank = index + 4;
          const isMe = myUid && item.uid === myUid;

          return (
            <View style={[styles.cardItem, isMe && styles.cardItemMe]}>
              <View style={styles.rankCircle}>
                <Text style={styles.rankText}>{realRank}</Text>
              </View>

              <View style={styles.avatarSmall}>
                <Text style={styles.avatarSmallText}>{getInitials(item)}</Text>
              </View>

              <View style={styles.infoCol}>
                <Text style={styles.nameText}>{formatName(item, !!isMe)}</Text>
                <Text style={styles.stepsLabel}>Schritte</Text>
              </View>

              <View style={{ alignItems: "flex-end" }}>
                <Text style={styles.scoreText}>{item.bestDailySteps ?? 0}</Text>
              </View>
            </View>
          );
        }}
      />

      {/* Sticky Footer */}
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
 * Styles
 */
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#F9F9F9" },
  center: { flex: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 24 },
  loadingText: { marginTop: 10, color: "#666" },

  errorTitle: { fontSize: 18, fontWeight: "800", color: "#111", marginBottom: 8, textAlign: "center" },
  errorText: { fontSize: 14, color: "#444", textAlign: "center", marginBottom: 16 },

  retryButton: {
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    backgroundColor: "#111",
  },
  retryButtonDisabled: { opacity: 0.6 },
  retryButtonText: { color: "#fff", fontSize: 14, fontWeight: "700" },

  header: {
    height: 90,
    backgroundColor: "#4F8EF7",
    justifyContent: "flex-end",
    alignItems: "center",
    paddingBottom: 15,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
    shadowColor: "#000",
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 5,
    zIndex: 10,
  },
  headerTitle: { color: "#fff", fontSize: 24, fontWeight: "900", letterSpacing: 1 },

  subHeader: { alignItems: "center", marginTop: 20, marginBottom: 10 },
  subHeaderTitle: { fontSize: 20, fontWeight: "700", color: "#333" },
  subHeaderSubtitle: { fontSize: 14, color: "#888" },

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
  podiumName: { fontSize: 13, fontWeight: "bold", color: "#555", marginBottom: 2 },
  podiumSteps: { fontSize: 12, color: "#888", marginBottom: 6 },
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

  listHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    paddingHorizontal: 24,
    marginBottom: 10,
  },
  listTitle: { fontSize: 18, fontWeight: "700", color: "#333" },
  myRankContainer: {
    backgroundColor: "#E0E0E0",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  myRankText: { fontSize: 12, fontWeight: "600", color: "#555" },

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
  rankText: { fontSize: 16, fontWeight: "bold", color: "#888" },
  avatarSmall: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: "#F2F4F8",
    justifyContent: "center",
    alignItems: "center",
    marginRight: 14,
  },
  avatarSmallText: { fontWeight: "bold", color: "#666", fontSize: 14 },
  infoCol: { flex: 1 },
  nameText: { fontSize: 15, fontWeight: "700", color: "#333" },
  stepsLabel: { fontSize: 12, color: "#999" },
  scoreText: { fontSize: 18, fontWeight: "900", color: "#333" },

  stickyFooter: {
    position: "absolute",
    bottom: 20,
    left: 20,
    right: 20,
    backgroundColor: "#222",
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
    backgroundColor: "#444",
    justifyContent: "center",
    alignItems: "center",
    marginRight: 12,
  },
  rankTextFooter: { color: "#fff", fontWeight: "bold", fontSize: 14 },
  footerInfo: { flex: 1 },
  footerLabel: { color: "#aaa", fontSize: 11, fontWeight: "600", textTransform: "uppercase" },
  footerName: { color: "#fff", fontSize: 15, fontWeight: "bold" },
  footerScore: { color: "#4F8EF7", fontSize: 22, fontWeight: "900" },
});
