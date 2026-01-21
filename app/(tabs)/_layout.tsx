import { Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import React from "react";

export default function TabLayout() {
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: "#111",
      }}
    >
      <Tabs.Screen
        name="home"
        options={{
          title: "HOME",
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="home-outline" size={size} color={color} />
          ),
        }}
      />

      {/* NEU: Buddy Tab */}
      <Tabs.Screen
        name="buddy"
        options={{
          title: "BUDDY",
          tabBarIcon: ({ color, size }) => (
            // "accessibility-outline" passt optisch sehr gut zu einem Buddy/Charakter
            <Ionicons name="accessibility-outline" size={size} color={color} />
          ),
        }}
      />

      <Tabs.Screen
        name="highscore"
        options={{
          title: "RANGLISTE",
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="trophy-outline" size={size} color={color} />
          ),
        }}
      />

      <Tabs.Screen
        name="erfolge"
        options={{
          title: "ERFOLGE",
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="ribbon-outline" size={size} color={color} />
          ),
        }}
      />

      <Tabs.Screen
        name="profil"
        options={{
          title: "PROFIL",
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="person-outline" size={size} color={color} />
          ),
        }}
      />
    </Tabs>
  );
}