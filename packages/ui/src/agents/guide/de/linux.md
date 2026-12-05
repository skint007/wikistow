## 1. Die WikiStow-CLI installieren

Öffne ein Terminal und führe aus:

```sh
curl -fsSL https://github.com/skint007/wikistow/releases/latest/download/install.sh | sh
```

Es lädt die passende Datei für diesen Computer herunter, prüft sie und legt den Befehl `wikistow` in deinen PATH. Sonst ist nichts zu installieren. Wenn es dich bittet, ein neues Terminal zu öffnen, tu das. Die CLI aktualisiert sich etwa einmal am Tag selbst; um sie sofort zu aktualisieren, führe `wikistow update` aus.

Unter Arch Linux kannst du stattdessen `wikistow-cli-bin` aus dem AUR installieren. Die CLI braucht 64-Bit-Linux mit glibc. Anderswo, etwa unter Alpine, führe `node wikistow.mjs` aus dem `wikistow-cli-<version>.tar.gz` des Release mit Node.js 26 oder neuer aus.

Prüfe, ob sie läuft: `wikistow --version`

## 2. Registrieren

Führe das im Terminal aus:

```sh
wikistow agent enroll --server {{server}} --secret-store
```

`--secret-store` bewahrt die Entsperrung im Schlüsselbund deines Desktops auf, sodass dein Agent nie nach einer Passphrase fragen muss. Es braucht `secret-tool`: Unter Debian und Ubuntu installiere zuerst `libsecret-tools`. Lass die Option weg auf einem Computer, an dem sich niemand anmeldet. Um es später einzuschalten, führe `wikistow agent secret-store enable` aus.

1. Wähle eine Passphrase mit mindestens 12 Zeichen und gib sie noch einmal ein. Sie schützt den Schlüssel des Agenten auf diesem Computer.
2. Die CLI zeigt einen Suchcode wie `K7QM-4TXR`. Klicke hier in WikiStow auf der Seite Agenten auf **Agenten hinzufügen** und gib ihn ein.
3. Beide Bildschirme zeigen jetzt einen Fingerabdruck. Gib `yes` im Terminal nur ein, wenn sie übereinstimmen. WikiStow bittet dich außerdem, eine Gruppe davon so einzugeben, wie das Terminal sie zeigt.
4. Gib dem Agenten einen Namen, wähle seine Ordner und klicke auf **Fingerabdrücke stimmen überein, bestätigen**.

## 3. Deinem Agenten übergeben

Prüfe es: `wikistow whoami` zeigt den Namen des Agenten und eine Zeile für jeden gewählten Ordner.

Bring deinem KI-Werkzeug bei, sie zu nutzen. Für Claude Code:

```sh
mkdir -p ~/.claude/skills/wikistow
wikistow skill > ~/.claude/skills/wikistow/SKILL.md
```

Andere Werkzeuge: Speichere die Ausgabe von `wikistow skill` dort, wo sie Skills lesen. Führe es nach jedem Update der CLI erneut aus.

Wenn dein KI-Werkzeug MCP spricht, kannst du die CLI stattdessen als MCP-Server hinzufügen und den Skill weglassen. Für Claude Code:

```sh
claude mcp add --scope user wikistow -- wikistow mcp
```

Andere Werkzeuge: Füge einen stdio-MCP-Server hinzu, der `wikistow mcp` ausführt, wie `wikistow mcp --help` zeigt. Er entsperrt sich mit dem Secret Store aus Schritt 2, also schalte den zuerst ein. Er läuft mit der Version weiter, mit der er gestartet ist: Ein Neustart deines KI-Werkzeugs übernimmt die Updates der CLI.

Das war’s. Dein Agent hinterlässt seine Änderungen als Entwürfe, und du veröffentlichst sie, wenn du zufrieden bist.
