import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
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
 * Globaler Zugriff auf showToast, damit man auch außerhalb von React-Komponenten toasten kann.
 * Beispiel: RootLayout, Auth-/DB-Services, zentrale Error-Handler.
 *
 * Hinweis: Wenn der Provider noch nicht gemountet ist, ist das ein No-Op.
 */
let globalShowToast: ((t: ToastPayload) => void) | null = null;

export function showToast(payload: ToastPayload) {
  globalShowToast?.(payload);
}

/**
 * Provider-Komponente:
 * - hält den aktuellen Toast-State
 * - animiert Ein-/Ausblenden
 * - stellt showToast über Context bereit
 */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<(ToastPayload & { id: number }) | null>(null);

  const opacity = useRef(new Animated.Value(0)).current;

  /**
   * translateY wird abhängig von der Position gesetzt.
   * Für "top" sliden wir von -30 nach 0.
   * Für "bottom" sliden wir von +30 nach 0.
   */
  const translateY = useRef(new Animated.Value(-30)).current;

  /**
   * Position als Ref, damit hide() den richtigen Offscreen-Wert kennt,
   * ohne toast als Dependency zu benötigen.
   */
  const lastPositionRef = useRef<ToastPosition>("top");

  /**
   * Timer-Ref, damit mehrere Toasts sauber nacheinander funktionieren.
   */
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * Animiert den Toast aus dem Bild und räumt den State auf.
   */
  const hide = useCallback(() => {
    if (hideTimer.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }

    const offscreen = lastPositionRef.current === "bottom" ? 30 : -30;

    Animated.parallel([
      Animated.timing(opacity, { toValue: 0, duration: 180, useNativeDriver: true }),
      Animated.timing(translateY, { toValue: offscreen, duration: 180, useNativeDriver: true }),
    ]).start(() => setToast(null));
  }, [opacity, translateY]);

  /**
   * Zeigt einen Toast an.
   * - setzt Startwerte für Animation
   * - startet Fade/Slide In
   * - plant Auto-Hide
   */
  const showToastCb = useCallback(
    ({ title, message, type = "info", durationMs = 5000, position = "top" }: ToastPayload) => {
      const id = Date.now();

      lastPositionRef.current = position;
      setToast({ id, title, message, type, durationMs, position });

      const offscreen = position === "bottom" ? 30 : -30;

      opacity.setValue(0);
      translateY.setValue(offscreen);

      Animated.parallel([
        Animated.timing(opacity, { toValue: 1, duration: 200, useNativeDriver: true }),
        Animated.timing(translateY, { toValue: 0, duration: 200, useNativeDriver: true }),
      ]).start();

      if (hideTimer.current) clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => hide(), durationMs);
    },
    [hide, opacity, translateY]
  );

  /**
   * Context Value.
   */
  const value = useMemo(() => ({ showToast: showToastCb }), [showToastCb]);

  /**
   * Globalen Export mit der aktuellen showToast-Implementierung verbinden.
   */
  useEffect(() => {
    globalShowToast = showToastCb;
    return () => {
      if (globalShowToast === showToastCb) globalShowToast = null;
    };
  }, [showToastCb]);

  const bg = toast?.type === "success" ? "#16a34a" : toast?.type === "error" ? "#dc2626" : "#0f172a";
  const wrapStyle = toast?.position === "bottom" ? styles.toastWrapBottom : styles.toastWrapTop;

  return (
    <ToastContext.Provider value={value}>
      {children}

      {toast && (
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
 * Hook für Komponenten.
 * Nutzung: const { showToast } = useToast();
 */
export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider />");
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
