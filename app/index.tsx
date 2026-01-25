import { Redirect } from "expo-router";

/**
 * Root-Route der App (Startpunkt "/").
 *
 * - Wenn die App auf "/" startet (z. B. nach dem Öffnen), wird direkt auf "/login" navigiert. (Redirect)
 *
 * Zweck:
 * - Zentrale "Weiche" für den Einstieg: hier kann man später entscheiden,
 *   ob ein Nutzer eingeloggt ist und entsprechend zu Tabs oder Login weiterleiten. (Routing)
 */
export default function Index() {
  // Sofortige Weiterleitung ohne sichtbaren Screen. (Redirect)
  return <Redirect href="/login" />;
}
