import React from "react";
import { Tabs } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

/**
 * TabLayout definiert die Bottom-Tab-Navigation der App.
 *
 * Wichtig:
 * - Jede <Tabs.Screen name="..."> muss zu einem Ordner / einer Datei unter app/(tabs)/ passen.
 * - Beispiel: name="home" -> app/(tabs)/home (z. B. index.tsx in diesem Ordner).
 *
 * Warum headerShown: false?
 * - Wir blenden den Standard-Header von Expo Router aus, weil ihr in den Screens
 *   euren eigenen Header baut (Logo + Titel), damit alle Pages gleich aussehen.
 */
export default function TabLayout() {
  return (
    <Tabs
      screenOptions={{
        // Standard-Header aus, weil jeder Screen seinen eigenen Header im Content rendert.
        headerShown: false,

        // Farbe für das aktive Tab-Icon und den aktiven Tab-Text.
        tabBarActiveTintColor: "#111",
      }}
    >
      {/* Home Tab: Einstieg / Übersicht */}
      <Tabs.Screen
        name="home"
        options={{
          title: "HOME",

          // tabBarIcon ist eine Funktion, weil Expo Router hier Farbe/Größe dynamisch setzt.
          tabBarIcon: ({ color, size }) => <Ionicons name="home-outline" size={size} color={color} />,
        }}
      />

      {/* Buddy Tab: Avatar anpassen */}
      <Tabs.Screen
        name="buddy"
        options={{
          title: "BUDDY",
          tabBarIcon: ({ color, size }) => <Ionicons name="accessibility-outline" size={size} color={color} />,
        }}
      />

      {/* Highscore Tab: Rangliste */}
      <Tabs.Screen
        name="highscore"
        options={{
          title: "RANGLISTE",
          tabBarIcon: ({ color, size }) => <Ionicons name="trophy-outline" size={size} color={color} />,
        }}
      />

      {/*
        Erfolge Tab:
        - Der Ordner app/(tabs)/erfolge/ wird automatisch als Tab angezeigt
        - index.tsx ist die Hauptseite des Tabs
        (Master-Ansicht)
      */}
      <Tabs.Screen
        name="erfolge"
        options={{
          title: "ERFOLGE",
          tabBarIcon: ({ color, size }) => <Ionicons name="ribbon-outline" size={size} color={color} />,
        }}
      />

      {/* Profil Tab: Einstellungen (z. B. GPS/Schrittzähler aktivieren/deaktivieren) */}
      <Tabs.Screen
        name="profil"
        options={{
          title: "PROFIL",
          tabBarIcon: ({ color, size }) => <Ionicons name="person-outline" size={size} color={color} />,
        }}
      />
    </Tabs>
  );
}