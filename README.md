# StepQuest - Schrittzähler-App mit Gamification

**Android** 

 1. Voraussetzungen

Um das Projekt zu bauen und auszuführen, müssen folgende Tools installiert sein:

Node.js: LTS Version empfohlen (z.B. v18.x oder v20.x).

npm: Wird automatisch mit Node.js installiert.

Git: Zur Versionsverwaltung.

EAS CLI: Für den Cloud-Build Prozess (`npm install -g eas-cli`).

Expo Account: Ein Account auf [expo.dev](https://expo.dev), der mit dem Projekt verknüpft ist.



 2. Installation der Abhängigkeiten

Befolge diese Schritte genau, um Konflikte mit Peer-Dependencies (insb. `expo-audio` und `expo-asset`) zu vermeiden.

1.  **Repository klonen:**
    ```bash
    git clone <DEINE-REPO-URL>
    cd stepquest
    ```

2.  **Abhängigkeiten installieren:**
    Führe im Hauptverzeichnis folgenden Befehl aus:
    ```bash
    npm install
    ```

3.  **Wichtige Peer-Dependencies prüfen:**
    Das Projekt nutzt native Module, die zwingend `expo-asset` benötigen. Stelle sicher, dass dieses korrekt installiert ist:
    ```bash
    npx expo install expo-asset
    ```

---

3. App erstellen und starten (Android Build)

Da die App native Funktionen (Health Connect, Audio) nutzt, kann sie **nicht** über die Standard Expo Go App gestartet werden. Es muss ein Android-Build erzeugt werden.

### Option A: Cloud Build (Empfohlen)
Wir verwenden EAS Build, um eine installierbare APK (Preview) zu erzeugen.

1.  **Login bei Expo:**
    ```bash
    eas login
    ```

2.  **Build starten:**
    Führe folgenden Befehl aus, um den Build in der Cloud zu starten:
    ```bash
    eas build --profile preview --platform android
    ```
    *(Falls es Cache-Probleme gibt, hänge `--clear-cache` an)*

3.  **Installation:**
    Nach Abschluss des Builds (ca. 10-20 Min) erhältst du einen QR-Code im Terminal. Scanne diesen, um die App auf deinem Android-Gerät herunterzuladen und zu installieren.

### Option B: Lokaler Start (Nur mit Android Studio)
Falls Android Studio und das Android SDK lokal eingerichtet sind, kann ein lokaler Development-Build erzeugt werden:

```bash
npx expo run:android
