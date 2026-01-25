import { Stack } from "expo-router";

/**
 * ============================================================================
 * Layout: Auth (Login & Registrierung)
 * ============================================================================
 * Aufgabe:
 * - Definiert die Navigation (Stack) nur für den Auth-Bereich.
 * - Legt fest, welche Screens es in /(auth) gibt: login und register.
 * - Setzt die Titel im Header für diese Screens.
 *
 * Warum Stack?
 * - Login -> Register ist eine typische "Vor/Zurück"-Navigation.
 *   Ein Stack merkt sich die Reihenfolge der Screens und zeigt automatisch
 *   einen Zurück-Button, wenn du von login zu register navigierst. (Stack)
 * ============================================================================
 */
export default function AuthLayout() {
  return (
    <Stack>
      {/* Login Screen: zeigt Header-Titel "Login" */}
      <Stack.Screen name="login" options={{ title: "Login" }} />

      {/* Register Screen: zeigt Header-Titel "Registrieren" */}
      <Stack.Screen name="register" options={{ title: "Registrieren" }} />
    </Stack>
  );
}
