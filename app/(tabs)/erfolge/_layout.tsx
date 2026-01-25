import React from "react";
import { Stack } from "expo-router";

/**
 * Layout für den Erfolge-Tab:
 * Wir nutzen hier eine Stack-Navigation (Seiten-Stapel), damit wir von der Liste (index)
 * in eine Detailseite ([id]) navigieren können. (Stack)
 *
 * Warum Stack im Tab?
 * - Der Tab bleibt unten bestehen, aber innerhalb des Tabs können wir mehrere Screens
 *   "aufeinander" öffnen (Liste -> Detail). (Master-Detail)
 *
 */
export default function ErfolgeLayout() {
  return (
    <Stack
      screenOptions={{
        // Standard-Header aus, weil die Screens ihren eigenen Header selbst zeichnen.
        headerShown: false,
      }}
    >
      {/* Master-Ansicht: Liste aller Erfolge */}
      <Stack.Screen name="index" />

      {/* Detail-Ansicht: ein Erfolg nach ID (z. B. /erfolge/abc123) */}
      <Stack.Screen
        name="[id]"
        options={{
          // Auch hier kein Standard-Header, damit das Layout konsistent bleibt.
          headerShown: false,
        }}
      />
    </Stack>
  );
}
