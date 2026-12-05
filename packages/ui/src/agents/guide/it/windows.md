## 1. Installa la CLI di WikiStow

Apri PowerShell (non come amministratore) ed esegui:

```powershell
irm https://github.com/skint007/wikistow/releases/latest/download/install.ps1 | iex
```

Scarica la CLI, la controlla e aggiunge il comando `wikistow` al tuo PATH. Non c’è altro da installare. Dopo, apri una nuova finestra di PowerShell. Si aggiorna da sola circa una volta al giorno; per aggiornarla subito, esegui `wikistow update`.

Controlla che funzioni: `wikistow --version`

## 2. Registrala

Esegui questo in PowerShell:

```powershell
wikistow agent enroll --server {{server}} --secret-store
```

`--secret-store` tiene lo sblocco in Gestione credenziali, sotto Credenziali Web, così il tuo agente non deve mai chiedere una passphrase. Non usare questa opzione su un computer a cui nessuno accede. Per attivarlo più tardi, esegui `wikistow agent secret-store enable`.

1. Scegli una passphrase di almeno 12 caratteri e digitala di nuovo. Protegge la chiave dell’agente su questo computer.
2. La CLI mostra un codice di ricerca come `K7QM-4TXR`. Qui in WikiStow, fai clic su **Aggiungi un agente** nella pagina Agenti e inseriscilo.
3. Ora entrambe le schermate mostrano un’impronta. Digita `yes` in PowerShell solo se coincidono. WikiStow ti chiede anche di digitarne un gruppo come lo mostra PowerShell.
4. Dai un nome all’agente, scegli le sue cartelle e fai clic su **Le impronte coincidono, approva**.

## 3. Affidala al tuo agente

Controlla: `wikistow whoami` mostra il nome dell’agente e una riga per ogni cartella che hai scelto.

Insegna al tuo strumento di IA a usarla. Per Claude Code:

```powershell
mkdir -Force $HOME\.claude\skills\wikistow
wikistow skill | Out-File -Encoding ascii $HOME\.claude\skills\wikistow\SKILL.md
```

Altri strumenti: salva l’output di `wikistow skill` dove leggono le skill. Eseguilo di nuovo dopo aver aggiornato la CLI.

Se il tuo strumento di IA parla MCP, puoi aggiungere invece la CLI come server MCP e saltare la skill. Per Claude Code:

```powershell
claude mcp add --scope user wikistow -- wikistow mcp
```

Altri strumenti: aggiungi un server MCP stdio che esegua `wikistow mcp`, come mostra `wikistow mcp --help`. Si sblocca con l’archivio dei segreti del passaggio 2, quindi attivalo prima. Continua a eseguire la versione con cui è partito: riavviare il tuo strumento di IA prende gli aggiornamenti della CLI.

Fatto. Il tuo agente lascia le sue modifiche come bozze, e tu le pubblichi quando ti convincono.
