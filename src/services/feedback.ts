import { AppState } from "react-native";
import * as Haptics from "expo-haptics";
import { createAudioPlayer, setAudioModeAsync } from "expo-audio";

const AUDIO_SOURCE = require("../../assets/sounds/achievement.mp3");

/**
 * Wir halten genau einen Audio-Player für kurze UI-Sounds.
 * Vorteil: Kein wiederholtes Erstellen (spart Zeit und Ressourcen). (Singleton)
 */
let player: ReturnType<typeof createAudioPlayer> | null = null;

/**
 * Erstellt den Player nur einmal und gibt ihn danach immer wieder zurück.
 * Das verhindert, dass bei jedem Sound ein neues Objekt gebaut wird. (wiederverwenden / reuse)
 */
function getOrCreatePlayer() {
  if (!player) {
    player = createAudioPlayer(AUDIO_SOURCE);
  }
  return player;
}

/**
 * Setzt den Audio-Modus einmalig.
 *
 * iOS Besonderheit:
 * - Wir erlauben Sound auch dann, wenn das iPhone auf "Lautlos" steht.
 *   (Stummmodus / silent mode)
 *
 * Tipp:
 * - Diese Funktion am besten beim App-Start aufrufen (z. B. RootLayout).
 */
export async function initAudioModeOnce() {
  await setAudioModeAsync({
    playsInSilentMode: true,
  });
}

/**
 * Spielt ein kurzes Erfolgs-Feedback:
 * - Vibration / Haptik (haptics)
 * - Sound
 *
 * Wichtig:
 * - Wenn die App im Hintergrund ist, spielen wir bewusst nichts ab,
 *   damit keine "Geister-Sounds" entstehen. (Background / Hintergrund)
 */
async function playSuccessFeedback() {
  // Nur Feedback, wenn die App wirklich sichtbar und aktiv ist. (AppState)
  if (AppState.currentState !== "active") return;

  /**
   * Vibration mit typischem "Erfolg"-Pattern.
   * Das ist eine kurze, definierte Rückmeldung über den Vibrationsmotor. (Haptik / haptics)
   */
  try {
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  } catch {
    // Wenn Haptik auf dem Gerät nicht verfügbar ist, ist das kein Fehler für die App.
  }

  /**
   * Sound abspielen:
   * - expo-audio springt nach play() nicht automatisch zum Anfang zurück.
   * - Deshalb setzen wir den Abspielkopf vorher auf 0. (zurückspulen / seek)
   */
  try {
    const p = getOrCreatePlayer();
    p.seekTo(0);
    p.play();
  } catch (e) {
    // Logging nur zur Diagnose; die App soll auch ohne Sound stabil laufen.
    console.log("[feedback] sound failed:", e);
  }
}

/**
 * Feedback, wenn ein Erfolg freigeschaltet wurde.
 * Wir nutzen dieselbe zentrale Funktion, damit Verhalten konsistent bleibt. (Wiederverwendung / reuse)
 */
export async function playAchievementUnlockedFeedback() {
  await playSuccessFeedback();
}

/**
 * Feedback, wenn das Tagesziel erreicht wurde.
 * Gleiche Logik wie bei Achievements, damit Sound/Haptik identisch wirken. (konsistent)
 */
export async function playDailyGoalReachedFeedback() {
  await playSuccessFeedback();
}

/**
 * Gibt die Audio-Ressource frei.
 *
 * Sinnvoll z. B.:
 * - beim Logout
 * - wenn man Speicher/Ressourcen bewusst abbauen will (unload / freigeben)
 */
export function releaseFeedbackAudio() {
  try {
    player?.release();
  } catch {
    // release kann je nach Zustand fehlschlagen; wir behandeln das als "best effort".
  }
  player = null;
}
