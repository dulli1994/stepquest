import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Animated, StyleSheet, Text, View } from "react-native";

type ToastType = "success" | "info" | "error";
type ToastPosition = "top" | "bottom";

export type ToastPayload = {
  title?: string;
  message: string;
  type?: ToastType;
  durationMs?: number;
  position?: ToastPosition;
};

type ToastContextValue = {
  showToast: (t: ToastPayload) => void;
};

const ToastContext = createContext<ToastContextValue | null>(null);

/**
 * ============================================================================
 * Toasts: kurze Hinweise als Overlay
 * ============================================================================
 * Ein Toast ist eine kleine Meldung, die kurz eingeblendet wird.
 * Diese Datei liefert:
 * - <ToastProvider>: rendert den Toast und steuert die Animation.
 * - useToast(): Hook für React-Komponenten.
 * - showToast(): Funktion für Code außerhalb von React-Komponenten.
 */

/**
 * Globaler Zugriff auf showToast:
 * Damit können auch Dateien ohne direkten React-Context Toasts auslösen,
 * z. B. Services oder zentrale Error-Handler. (globaler Zugriff / global callback)
 *
 * Wenn der Provider noch nicht gerendert ist, passiert einfach nichts. (No-Op)
 */
let globalShowToast: ((t: ToastPayload) => void) | null = null;

export function showToast(payload: ToastPayload) {
  // Wenn globalShowToast noch null ist, ist das ein bewusstes "nichts tun". (No-Op)
  globalShowToast?.(payload);
}

/**
 * Provider-Komponente:
 * - hält den aktuellen Toast im State
 * - animiert Ein- und Ausblenden
 * - stellt showToast über Context bereit
 */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  /**
   * Wir speichern den Toast im State.
   * Die id hilft, Toasts eindeutig zu unterscheiden. (eindeutige Kennung / id)
   */
  const [toast, setToast] = useState<(ToastPayload & { id: number }) | null>(null);

  /**
   * Animationswerte:
   * - opacity: Transparenz (0 = unsichtbar, 1 = sichtbar)
   * - translateY: vertikales "Reinschieben" von oben/unten
   */
  const opacity = useRef(new Animated.Value(0)).current;

  /**
   * translateY hängt von der Position ab:
   * - top: startet leicht über dem Screen (-30)
   * - bottom: startet leicht unter dem Screen (+30)
   */
  const translateY = useRef(new Animated.Value(-30)).current;

  /**
   * Wir merken uns die letzte Position in einer Ref:
   * So kann hide() die richtige Richtung kennen, ohne auf toast im Callback angewiesen zu sein.
   * (Ref = stabiler Speicher ohne Re-Render)
   */
  const lastPositionRef = useRef<ToastPosition>("top");

  /**
   * Timer-Ref:
   * Wir halten das Timeout-Handle fest, um es bei neuen Toasts sauber abzubrechen.
   * (Timer-Verwaltung / Timeout-Handle)
   */
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * Toast ausblenden:
   * - stoppt ggf. einen alten Timer
   * - animiert opacity auf 0 und schiebt den Toast aus dem Bild
   * - räumt danach den State auf (toast = null)
   */
  const hide = useCallback(() => {
    // Alte Auto-Hide-Logik stoppen, damit nicht mehrere Timer gleichzeitig feuern. (Timer-Cleanup)
    if (hideTimer.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }

    // Je nach Position schieben wir nach oben oder unten aus dem Bild. (Offscreen-Position)
    const offscreen = lastPositionRef.current === "bottom" ? 30 : -30;

    // Zwei Animationen parallel: ausfaden + raus-sliden. (parallel)
    Animated.parallel([
      Animated.timing(opacity, { toValue: 0, duration: 180, useNativeDriver: true }),
      Animated.timing(translateY, { toValue: offscreen, duration: 180, useNativeDriver: true }),
    ]).start(() => {
      // Nach der Animation Toast-State löschen, damit nichts mehr gerendert wird. (State-Cleanup)
      setToast(null);
    });
  }, [opacity, translateY]);

  /**
   * Toast anzeigen:
   * - setzt State (damit UI den Toast rendert)
   * - setzt Startwerte (opacity/translateY)
   * - animiert rein
   * - plant automatisches Ausblenden
   *
   * Wichtig: Wir zeigen den Toast sofort in der UI und speichern nur den State im Provider.
   * Der Auto-Hide ist nur "Zeitsteuerung", nicht kritisch für die App-Funktion. (Best effort)
   */
  const showToastCb = useCallback(
    ({ title, message, type = "info", durationMs = 5000, position = "top" }: ToastPayload) => {
      const id = Date.now();

      // Position merken, damit hide() später weiß, in welche Richtung rausgeschoben wird. (Ref)
      lastPositionRef.current = position;

      // UI sofort setzen: dadurch erscheint der Toast ohne Verzögerung. (sofortige UI-Aktualisierung)
      setToast({ id, title, message, type, durationMs, position });

      // Startposition außerhalb des Sichtbereichs. (Offscreen)
      const offscreen = position === "bottom" ? 30 : -30;

      // Animation initialisieren: unsichtbar + außerhalb. (Startwerte)
      opacity.setValue(0);
      translateY.setValue(offscreen);

      // Rein-Animation: einblenden + in Position sliden. (Fade/Slide In)
      Animated.parallel([
        Animated.timing(opacity, { toValue: 1, duration: 200, useNativeDriver: true }),
        Animated.timing(translateY, { toValue: 0, duration: 200, useNativeDriver: true }),
      ]).start();

      // Falls ein alter Toast noch einen Timer hatte, abbrechen. (Timer ersetzen)
      if (hideTimer.current) clearTimeout(hideTimer.current);

      // Auto-Hide: nach durationMs wieder ausblenden. (Timeout)
      hideTimer.current = setTimeout(() => hide(), durationMs);
    },
    [hide, opacity, translateY]
  );

  /**
   * Context-Value:
   * useMemo verhindert, dass sich das Objekt bei jedem Render ändert,
   * solange showToastCb gleich bleibt. (Memoisierung / caching)
   */
  const value = useMemo(() => ({ showToast: showToastCb }), [showToastCb]);

  /**
   * Globale showToast()-Funktion "verdrahten":
   * - Beim Mount des Providers setzen wir globalShowToast auf unsere Callback-Funktion.
   * - Beim Unmount räumen wir das wieder auf, damit keine alten Referenzen bleiben.
   *   (Aufräumen / cleanup)
   */
  useEffect(() => {
    globalShowToast = showToastCb;
    return () => {
      // Nur löschen, wenn wir selbst noch der aktuelle Handler sind. (Sicherheitscheck)
      if (globalShowToast === showToastCb) globalShowToast = null;
    };
  }, [showToastCb]);

  // Farben je nach Toast-Typ.
  const bg =
    toast?.type === "success" ? "#16a34a" : toast?.type === "error" ? "#dc2626" : "#0f172a";

  // Wrapper abhängig von Position (oben/unten).
  const wrapStyle = toast?.position === "bottom" ? styles.toastWrapBottom : styles.toastWrapTop;

  return (
    <ToastContext.Provider value={value}>
      {children}

      {toast && (
        /**
         * pointerEvents="none":
         * Toast blockiert keine Klicks auf die UI darunter. (durchlässig / non-interactive overlay)
         */
        <Animated.View pointerEvents="none" style={[wrapStyle, { opacity, transform: [{ translateY }] }]}>
          <View style={[styles.toast, { backgroundColor: bg }]}>
            {!!toast.title && <Text style={styles.title}>{toast.title}</Text>}
            <Text style={styles.msg}>{toast.message}</Text>
          </View>
        </Animated.View>
      )}
    </ToastContext.Provider>
  );
}

/**
 * Hook für React-Komponenten:
 * Nutzung: const { showToast } = useToast();
 *
 * Wenn der Hook ohne Provider genutzt wird, werfen wir bewusst einen Fehler,
 * damit der Bug sofort auffällt. (Fail fast)
 */
export function useToast() {
  const ctx = useContext(ToastContext);

  if (!ctx) {
    throw new Error("useToast must be used inside <ToastProvider />");
  }

  return ctx;
}

const styles = StyleSheet.create({
  toastWrapTop: {
    position: "absolute",
    left: 16,
    right: 16,
    top: 56,
    alignItems: "center",
  },
  toastWrapBottom: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 28,
    alignItems: "center",
  },
  toast: {
    width: "100%",
    borderRadius: 18,
    paddingVertical: 14,
    paddingHorizontal: 16,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 10,
    elevation: 10,
  },
  title: { color: "white", fontWeight: "900", fontSize: 16, marginBottom: 3 },
  msg: { color: "white", fontWeight: "700", fontSize: 14, opacity: 0.95 },
});
