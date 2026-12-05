## 1. Installa la CLI di WikiStow

Apri un terminale ed esegui:

```sh
curl -fsSL https://github.com/skint007/wikistow/releases/latest/download/install.sh | sh
```

Scarica il file giusto per questo computer, lo controlla e mette il comando `wikistow` nel tuo PATH. Non c’è altro da installare. Se ti dice di aprire un nuovo terminale, fallo. Si aggiorna da sola circa una volta al giorno; per aggiornarla subito, esegui `wikistow update`.

Su Arch Linux puoi installare invece `wikistow-cli-bin` dall’AUR. La CLI richiede Linux a 64 bit con glibc. Altrove, per esempio su Alpine, esegui `node wikistow.mjs` dal `wikistow-cli-<version>.tar.gz` della release, con Node.js 26 o successivo.

Controlla che funzioni: `wikistow --version`

## 2. Registrala

Esegui questo nel terminale:

```sh
wikistow agent enroll --server {{server}} --secret-store
```

`--secret-store` tiene lo sblocco nel portachiavi del tuo desktop, così il tuo agente non deve mai chiedere una passphrase. Richiede `secret-tool`: su Debian e Ubuntu, installa prima `libsecret-tools`. Non usare questa opzione su un computer a cui nessuno accede. Per attivarlo più tardi, esegui `wikistow agent secret-store enable`.

1. Scegli una passphrase di almeno 12 caratteri e digitala di nuovo. Protegge la chiave dell’agente su questo computer.
2. La CLI mostra un codice di ricerca come `K7QM-4TXR`. Qui in WikiStow, fai clic su **Aggiungi un agente** nella pagina Agenti e inseriscilo.
3. Ora entrambe le schermate mostrano un’impronta. Digita `yes` nel terminale solo se coincidono. WikiStow ti chiede anche di digitarne un gruppo come lo mostra il terminale.
4. Dai un nome all’agente, scegli le sue cartelle e fai clic su **Le impronte coincidono, approva**.

## 3. Affidala al tuo agente

Controlla: `wikistow whoami` mostra il nome dell’agente e una riga per ogni cartella che hai scelto.

Insegna al tuo strumento di IA a usarla. Per Claude Code:

```sh
mkdir -p ~/.claude/skills/wikistow
wikistow skill > ~/.claude/skills/wikistow/SKILL.md
```

Altri strumenti: salva l’output di `wikistow skill` dove leggono le skill. Eseguilo di nuovo dopo aver aggiornato la CLI.

Se il tuo strumento di IA parla MCP, puoi aggiungere invece la CLI come server MCP e saltare la skill. Per Claude Code:

```sh
claude mcp add --scope user wikistow -- wikistow mcp
```

Altri strumenti: aggiungi un server MCP stdio che esegua `wikistow mcp`, come mostra `wikistow mcp --help`. Si sblocca con l’archivio dei segreti del passaggio 2, quindi attivalo prima. Continua a eseguire la versione con cui è partito: riavviare il tuo strumento di IA prende gli aggiornamenti della CLI.

Fatto. Il tuo agente lascia le sue modifiche come bozze, e tu le pubblichi quando ti convincono.
