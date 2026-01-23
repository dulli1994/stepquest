// src/services/notifications.ts
import { Platform } from "react-native";
import * as Notifications from "expo-notifications";

/**
 * StepQuest – Notifications Service (Expo SDK 54)
 *
 * Ziele:
 * - Globaler Notification Handler (Foreground: Banner/Alert anzeigen)
 * - Android Channel (best practice)
 * - Tägliche lokale Erinnerung um 11:00 (Gerätezeit)
 * - Duplikate vermeiden (wir speichern die scheduledNotificationId)
 *
 * Install (falls nicht vorhanden):
 *   npx expo install expo-notifications
 */

const STORAGE_KEYS = {
  scheduledDailyReminderId: "stepquest.notifications.dailyReminderId",
} as const;

// Reminder Zeit (lokale Zeit)
export const REMINDER_HOUR = 15;
export const REMINDER_MINUTE = 7;

// Android Channel
export const ANDROID_CHANNEL_ID = "daily-reminder";

/**
 * Muss 1x beim App-Start aufgerufen werden (z.B. in app/_layout.tsx).
 * Setzt Handler + Android Channel.
 */
export async function initNotifications(): Promise<void> {
  // Foreground-Verhalten (SDK 54 erwartet Banner/List Flags)
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,   // iOS legacy / kompatibel
      shouldShowBanner: true,  // iOS (neu)
      shouldShowList: true,    // iOS (Notification Center)
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });

  // Android: Channel anlegen (Sound/Importance etc.)
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL_ID, {
      name: "Daily Reminder",
      importance: Notifications.AndroidImportance.DEFAULT,
      sound: "default",
      vibrationPattern: [0, 250, 250, 250],
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    });
  }
}

/**
 * Permissions prüfen/anfordern.
 * Gibt true zurück wenn granted.
 */
export async function ensureNotificationPermission(): Promise<boolean> {
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;

  const req = await Notifications.requestPermissionsAsync();
  return req.granted === true;
}

/**
 * Plant eine tägliche lokale Notification um 11:00.
 * Speichert die ID intern, damit wir später gezielt canceln können.
 *
 * @param getItem AsyncStorage.getItem
 * @param setItem AsyncStorage.setItem
 */
export async function scheduleDailyReminder(
  getItem: (key: string) => Promise<string | null>,
  setItem: (key: string, value: string) => Promise<void>
): Promise<{ ok: true; id: string } | { ok: false }> {
  const granted = await ensureNotificationPermission();
  if (!granted) return { ok: false };

  // Alte Reminder-ID entfernen (nur unsere)
  try {
    const prevId = await getItem(STORAGE_KEYS.scheduledDailyReminderId);
    if (prevId) {
      await Notifications.cancelScheduledNotificationAsync(prevId);
    }
  } catch {
    // best effort
  }

  // ✅ SDK 54: DailyTriggerInput mit enum (damit TS sicher ist)
  const trigger: Notifications.DailyTriggerInput = {
    type: Notifications.SchedulableTriggerInputTypes.DAILY,
    hour: REMINDER_HOUR,
    minute: REMINDER_MINUTE,
  };

  const id = await Notifications.scheduleNotificationAsync({
    content: {
      title: "StepQuest 🏃‍♂️",
      body: "Hey! Dein Buddy würde sich über ein paar Schritte freuen 🙂",
      sound: "default",
      // Android: Channel explizit setzen (robust)
      ...(Platform.OS === "android" ? { channelId: ANDROID_CHANNEL_ID } : {}),
    },
    trigger,
  });

  await setItem(STORAGE_KEYS.scheduledDailyReminderId, id);
  return { ok: true, id };
}

/**
 * Cancelt den täglichen Reminder (nur unsere gespeicherte ID).
 *
 * @param getItem AsyncStorage.getItem
 * @param removeItem AsyncStorage.removeItem
 */
export async function cancelDailyReminder(
  getItem: (key: string) => Promise<string | null>,
  removeItem: (key: string) => Promise<void>
): Promise<void> {
  try {
    const id = await getItem(STORAGE_KEYS.scheduledDailyReminderId);
    if (id) {
      await Notifications.cancelScheduledNotificationAsync(id);
    }
  } catch {
    // best effort
  }

  try {
    await removeItem(STORAGE_KEYS.scheduledDailyReminderId);
  } catch {
    // best effort
  }
}

/**
 * Optional: Debug Helper – zeigt alle geplanten Notifications.
 * (Kannst du später entfernen)
 */
export async function listScheduledNotifications(): Promise<Notifications.NotificationRequest[]> {
  try {
    return await Notifications.getAllScheduledNotificationsAsync();
  } catch {
    return [];
  }
}
