## 1. Die WikiStow-CLI installieren

Öffne PowerShell (nicht als Administrator) und führe aus:

```powershell
irm https://github.com/skint007/wikistow/releases/latest/download/install.ps1 | iex
```

Es lädt die CLI herunter, prüft sie und fügt den Befehl `wikistow` zu deinem PATH hinzu. Sonst ist nichts zu installieren. Öffne danach ein neues PowerShell-Fenster. Die CLI aktualisiert sich etwa einmal am Tag selbst; um sie sofort zu aktualisieren, führe `wikistow update` aus.

Prüfe, ob sie läuft: `wikistow --version`

## 2. Registrieren

Führe das in PowerShell aus:

```powershell
wikistow agent enroll --server {{server}} --secret-store
```

`--secret-store` bewahrt die Entsperrung in der Anmeldeinformationsverwaltung unter Webanmeldeinformationen auf, sodass dein Agent nie nach einer Passphrase fragen muss. Lass die Option weg auf einem Computer, an dem sich niemand anmeldet. Um es später einzuschalten, führe `wikistow agent secret-store enable` aus.

1. Wähle eine Passphrase mit mindestens 12 Zeichen und gib sie noch einmal ein. Sie schützt den Schlüssel des Agenten auf diesem Computer.
2. Die CLI zeigt einen Suchcode wie `K7QM-4TXR`. Klicke hier in WikiStow auf der Seite Agenten auf **Agenten hinzufügen** und gib ihn ein.
3. Beide Bildschirme zeigen jetzt einen Fingerabdruck. Gib `yes` in PowerShell nur ein, wenn sie übereinstimmen. WikiStow bittet dich außerdem, eine Gruppe davon so einzugeben, wie PowerShell sie zeigt.
4. Gib dem Agenten einen Namen, wähle seine Ordner und klicke auf **Fingerabdrücke stimmen überein, bestätigen**.

## 3. Deinem Agenten übergeben

Prüfe es: `wikistow whoami` zeigt den Namen des Agenten und eine Zeile für jeden gewählten Ordner.

Bring deinem KI-Werkzeug bei, sie zu nutzen. Für Claude Code:

```powershell
mkdir -Force $HOME\.claude\skills\wikistow
wikistow skill | Out-File -Encoding ascii $HOME\.claude\skills\wikistow\SKILL.md
```

Andere Werkzeuge: Speichere die Ausgabe von `wikistow skill` dort, wo sie Skills lesen. Führe es nach jedem Update der CLI erneut aus.

Wenn dein KI-Werkzeug MCP spricht, kannst du die CLI stattdessen als MCP-Server hinzufügen und den Skill weglassen. Für Claude Code:

```powershell
claude mcp add --scope user wikistow -- wikistow mcp
```

Andere Werkzeuge: Füge einen stdio-MCP-Server hinzu, der `wikistow mcp` ausführt, wie `wikistow mcp --help` zeigt. Er entsperrt sich mit dem Secret Store aus Schritt 2, also schalte den zuerst ein. Er läuft mit der Version weiter, mit der er gestartet ist: Ein Neustart deines KI-Werkzeugs übernimmt die Updates der CLI.

Das war’s. Dein Agent hinterlässt seine Änderungen als Entwürfe, und du veröffentlichst sie, wenn du zufrieden bist.
