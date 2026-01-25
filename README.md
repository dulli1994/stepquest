# StepQuest – Schrittzähler-App mit Gamification (Expo / React Native)

StepQuest ist eine Android-App, die Schritte erfasst und daraus Gamification-Elemente ableitet (Tagesziel, Streak, Achievements, Highscore). Die App ist offline-fähig und synchronisiert Daten bei verfügbarer Verbindung mit Firebase (Auth + Firestore).

> **Hinweis:** Dieses Projekt ist **nur für Studienzwecke**.

---

## Kernfunktionalitäten

- **Schritt-Tracking**
  - Schritt-Erfassung und tägliche Auswertung
  - Hintergrund-Sync (Background Task) zur Aktualisierung im Backend
- **GPS-Tracking (optional)**
  - Distanz/Bewegung via Standort-Updates (nur wenn im Profil aktiviert)
  - Start/Stop und Berechtigungs-Handling (Foreground Location Permission)
- **Sensoren & Aktoren**
  - **Sensoren:** Pedometer (Schritte) und GPS/Standort (Distanz/Bewegung – optional, per Setting aktivierbar)
  - **Aktoren:** Vibration/Haptics und Sound als Feedback beim **Erreichen des Tagesziels**

- **Gamification**
  - Tagesziel & Streak
  - Achievements/Erfolge mit Master–Detail-Ansicht
  - Highscore / Leaderboard
- **Offline Support**
  - Offline-Banner & Toasts bei Verbindungswechsel
  - Zwischenspeichern (Caching) und Sync sobald wieder online
- **Benachrichtigungen**
  - täglicher Reminder (planen/abbrechen)
- **Profil & Settings**
  - Switches: Notifications, GPS, Pedometer (persistiert in AsyncStorage)
  - Home reagiert auf die Settings und aktiviert/deaktiviert Sensoren/Tracking entsprechend

---

## Architektur-Überblick

### Routing (expo-router)

- `app/(auth)/...` – Login / Register
- `app/(tabs)/...` – Tabs: `home`, `buddy`, `highscore`, `erfolge`, `profil`
- Erfolge als Master–Detail innerhalb eines Stacks:
  - `app/(tabs)/erfolge/index.tsx` (Master-Liste)
  - `app/(tabs)/erfolge/[id].tsx` (Detail)
  - `app/(tabs)/erfolge/_layout.tsx` (Stack-Layout)

### App-Bootstrap / Root

- `app/_layout.tsx`
  - Initialisierung (z.B. Audio-/Notification-Setup)
  - Registrierung der Background Task (statischer Import + Register beim Start)
  - Globales Offline-Handling (NetInfo) inkl. Offline-Banner + Toasts
  - Auth-Gating (Weiterleitung Auth ↔ Tabs)

### Services / Domain-Logik

- `src/services/firebase.ts` – Firebase Init (App/Auth/Firestore)
- `src/services/auth.ts` – Login/Register/Logout + Auth-Subscription
- `src/services/db.ts` – Firestore-Operationen (User/Score/Stats/Leaderboard)
- `src/services/achievements.ts` – Achievement-Logik/Unlocking
- `src/services/notifications.ts` – Notifications (Permission + Schedule/Cancel Daily Reminder)
- `src/services/feedback.ts` – Feedback (Haptics/Vibration + Audio/Sound beim Erreichen des Tagesziels)

### Background Tasks

- `src/tasks/stepsBackgroundTask.ts`
  - Definiert/registriert eine Task via Expo Task APIs
  - Aktualisiert Schritte im Backend (z.B. für Tageswerte/Highscore)

### Persistenz (AsyncStorage)

Settings Keys (Profil schreibt, Home/Task lesen):

- `stepquest.settings.notificationsEnabled`
- `stepquest.settings.gpsEnabled`
- `stepquest.settings.pedometerEnabled`

---

## Technologie-Stack (Auszug)

**Core**
- React Native + Expo
- TypeScript
- expo-router (Navigation)
- expo-dev-client (Development Builds)

**Geräte-/OS-Features**
- expo-sensors (Pedometer)
- expo-health-connect + react-native-health-connect (Health Connect Integration)
- expo-location (GPS, optional)
- expo-notifications (Reminder)
- @react-native-community/netinfo (Offline Handling)
- @react-native-async-storage/async-storage (Persistenz)

**Backend**
- Firebase (Auth + Firestore)

**Build & Tooling**
- EAS Build (Cloud Builds)
- ESLint

---

## Voraussetzungen (Android)

- Node.js (LTS empfohlen, z.B. v18 oder v20)
- npm (kommt mit Node)
- Git
- EAS CLI (global installieren):

```bash
npm install -g eas-cli
```

- Expo Account (für Cloud Builds auf expo.dev)
- Optional für lokale Builds: Android Studio + Android SDK

---

## Installation (lokal)

1) Repository klonen:

```bash
git clone https://github.com/dulli1994/stepquest.git
cd stepquest
```

2) Dependencies installieren:

```bash
npm install
```

3) Wichtige Peer-Dependency sicherstellen (native Module benötigen `expo-asset`):

```bash
npx expo install expo-asset
```

---

## App ausführen / Build erstellen (mit Expo)

Die App nutzt native Module (z.B. Health Connect, Audio). **Expo Go reicht daher nicht aus.**  
Du brauchst entweder einen **Development Build (Dev Client)** oder eine **Preview APK**.

### Option A: Development Build (empfohlen fürs Entwickeln)

1) Login:

```bash
eas login
npm install -g eas-cli
```

2) Development-Build erstellen (APK, internal distribution):

```bash
eas build --profile development --platform android
```

3) APK installieren (über den Link/QR-Code aus dem Build-Output)

4) Metro starten (für Dev Client):

```bash
npx expo start --dev-client
```

### Option B: Preview APK (empfohlen für Abgabe/Test ohne Dev-Workflow)

```bash
eas build --profile preview --platform android
```

Falls Cache-Probleme auftreten:

```bash
eas build --profile preview --platform android --clear-cache
```

### Option C: Lokal per Android Studio (nur wenn SDK eingerichtet ist)

```bash
npx expo run:android
```

---

## Backend / API (Firebase)

StepQuest nutzt Firebase als Backend:

- **Firebase Auth** für Login/Register
- **Firestore** für User-Daten, Tageswerte, Highscore/Leaderboard und Achievement-Status

### Firebase Konfiguration

Die Firebase-Konfig ist im Projekt direkt hinterlegt:

- `src/services/firebase.ts`

Wenn du ein eigenes Firebase-Projekt verwenden möchtest, ersetze dort die `firebaseConfig`-Werte durch die Daten aus deiner Firebase Console (Projekt-Einstellungen → Web-App).

### Firestore Datenmodell (High-Level)

- `users/{uid}`  
  z.B. `dailyGoal`, `unlockedAchievementIds`, `unlockedItemIds`, `avatar`, `username`
- `usernames/{usernameLower}`  
  Reservierung/Mapping zur Vermeidung von Duplicate-Usernames
- `scores/{uid}`  
  Highscore-Daten (z.B. `bestDailySteps`)
- `users/{uid}/dailySteps/{YYYY-MM-DD}`  
  Tageswerte (Schritte pro Tag)

Die konkrete Implementierung (Fields/Updates/Transaktionen) liegt in `src/services/db.ts` und `src/services/achievements.ts`.

---

## Nützliche Scripts

- Start (Metro):

```bash
npm start
```

- Android (lokal build/run):

```bash
npm run android
```

- Lint:

```bash
npm run lint
```

---

## Troubleshooting

- **Expo Go funktioniert nicht:** Dev Client oder APK Build verwenden.
- **Build hängt / seltsame Abhängigkeiten:** `npm install` erneut, ggf. `--clear-cache` bei EAS nutzen.
- **Permissions:** Notifications/GPS/Pedometer müssen auf dem Gerät erlaubt sein (Android Einstellungen).
- **Health Connect:** Verfügbarkeit hängt vom Gerät/OS ab; ggf. Health Connect installieren/aktivieren.

---

## Lizenz / Nutzung

Nur für Studienzwecke.
