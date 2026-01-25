#!/usr/bin/env node

/**
 * ============================================================================
 * Script: Projekt auf "Blank" zurücksetzen (reset-project)
 * ============================================================================
 * Aufgabe:
 * - Fragt dich, ob bestehende Ordner (app/components/hooks/constants/scripts)
 *   gelöscht oder zur Seite gelegt werden sollen. (Sicherung)
 * - Verschiebt diese Ordner optional nach /app-example, damit nichts verloren geht. (Backup)
 * - Erstellt danach eine neue, frische /app-Struktur mit index.tsx und _layout.tsx,
 *   damit Expo Router wieder mit einer Minimal-App starten kann. (Bootstrap)
 *
 * Wann ist das nützlich?
 * - Wenn ein Projekt kaputt-konfiguriert ist oder du wirklich "neu anfangen" willst,
 *   ohne dir manuell alle Ordner zusammenzusuchen. (Reset)
 *
 * Wichtig:
 * - Dieses Script ist destruktiv, wenn du "n" wählst: dann werden Ordner gelöscht. (Destruktiv)
 * - Wenn du "y" wählst, wird nichts gelöscht, sondern nur verschoben. (Verschieben)
 * - Danach kann man dieses Script und den package.json-Eintrag wieder entfernen. (Aufräumen)
 * ============================================================================
 */

const fs = require("fs");
const path = require("path");
const readline = require("readline");

const root = process.cwd();

/**
 * Diese Ordner werden entweder verschoben oder gelöscht.
 * Sie entsprechen typischen Expo Router/React Native Projekt-Strukturen. (Projektstruktur)
 */
const oldDirs = ["app", "components", "hooks", "constants", "scripts"];

/**
 * Ziel-Ordner, wenn du "verschieben statt löschen" auswählst. (Backup)
 */
const exampleDir = "app-example";
const newAppDir = "app";
const exampleDirPath = path.join(root, exampleDir);

/**
 * Minimaler Startscreen für die neue App.
 * Dient nur als Platzhalter und Test, ob der Router/Build funktioniert. (Placeholder)
 */
const indexContent = `import { Text, View } from "react-native";

export default function Index() {
  return (
    <View
      style={{
        flex: 1,
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      <Text>Edit app/index.tsx to edit this screen.</Text>
    </View>
  );
}
`;

/**
 * Minimaler Root Layout für Expo Router.
 * <Stack /> bedeutet: Standard-Navigation (Stack-Navigation) ohne weitere Optionen. (Navigation)
 */
const layoutContent = `import { Stack } from "expo-router";

export default function RootLayout() {
  return <Stack />;
}
`;

/**
 * CLI-Eingabe (Terminal-Prompt), um "y" oder "n" abzufragen. (Interaktive Eingabe)
 */
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

/**
 * Führt den eigentlichen Reset aus.
 * userInput:
 * - "y" = verschieben nach /app-example (sicherer)
 * - "n" = löschen (endgültig)
 */
const moveDirectories = async (userInput) => {
  try {
    if (userInput === "y") {
      // Zielordner anlegen, falls nicht vorhanden. (Ordner anlegen)
      await fs.promises.mkdir(exampleDirPath, { recursive: true });
      console.log(`📁 /${exampleDir} directory created.`);
    }

    // Alte Ordner verschieben oder löschen. (Dateioperationen)
    for (const dir of oldDirs) {
      const oldDirPath = path.join(root, dir);

      if (fs.existsSync(oldDirPath)) {
        if (userInput === "y") {
          // rename = verschieben/umbenennen innerhalb desselben Laufwerks. (Move)
          const newDirPath = path.join(root, exampleDir, dir);
          await fs.promises.rename(oldDirPath, newDirPath);
          console.log(`➡️ /${dir} moved to /${exampleDir}/${dir}.`);
        } else {
          // rm mit recursive + force löscht ganze Ordnerbäume. (Rekursiv löschen)
          await fs.promises.rm(oldDirPath, { recursive: true, force: true });
          console.log(`❌ /${dir} deleted.`);
        }
      } else {
        // Wenn ein Ordner nicht existiert, ist das kein Fehler. (No-Op)
        console.log(`➡️ /${dir} does not exist, skipping.`);
      }
    }

    // Neue /app-Struktur anlegen. (Bootstrap)
    const newAppDirPath = path.join(root, newAppDir);
    await fs.promises.mkdir(newAppDirPath, { recursive: true });
    console.log("\n📁 New /app directory created.");

    // Neue index.tsx schreiben. (Datei schreiben)
    const indexPath = path.join(newAppDirPath, "index.tsx");
    await fs.promises.writeFile(indexPath, indexContent);
    console.log("📄 app/index.tsx created.");

    // Neues _layout.tsx schreiben. (Datei schreiben)
    const layoutPath = path.join(newAppDirPath, "_layout.tsx");
    await fs.promises.writeFile(layoutPath, layoutContent);
    console.log("📄 app/_layout.tsx created.");

    console.log("\n✅ Project reset complete. Next steps:");
    console.log(
      `1. Run \`npx expo start\` to start a development server.\n2. Edit app/index.tsx to edit the main screen.${
        userInput === "y"
          ? `\n3. Delete the /${exampleDir} directory when you're done referencing it.`
          : ""
      }`
    );
  } catch (error) {
    // Hier catchen wir, damit das Script nicht "hart crasht" ohne Meldung. (Fehlerbehandlung)
    console.error(`❌ Error during script execution: ${error.message}`);
  }
};

/**
 * Frage an den Nutzer:
 * - Standard ist "y" (Enter drücken = sicherer Weg: verschieben statt löschen). (Default)
 */
rl.question(
  "Do you want to move existing files to /app-example instead of deleting them? (Y/n): ",
  (answer) => {
    const userInput = answer.trim().toLowerCase() || "y";

    // Nur "y" oder "n" akzeptieren, sonst abbrechen. (Validierung)
    if (userInput === "y" || userInput === "n") {
      moveDirectories(userInput).finally(() => rl.close());
    } else {
      console.log("❌ Invalid input. Please enter 'Y' or 'N'.");
      rl.close();
    }
  }
);
