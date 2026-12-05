## 1. Installer WikiStow-CLI-en

Åpne en terminal og kjør:

```sh
curl -fsSL https://github.com/skint007/wikistow/releases/latest/download/install.sh | sh
```

Den laster ned riktig fil for denne datamaskinen, sjekker den og legger kommandoen `wikistow` i PATH. Ingenting annet å installere. Hvis den ber deg åpne en ny terminal, gjør det. Den oppdaterer seg selv omtrent én gang om dagen; for å oppdatere med en gang, kjør `wikistow update`.

På Arch Linux kan du i stedet installere `wikistow-cli-bin` fra AUR. CLI-en trenger 64-biters Linux med glibc. Andre steder, som Alpine, kjør `node wikistow.mjs` fra utgivelsens `wikistow-cli-<version>.tar.gz` med Node.js 26 eller nyere.

Sjekk at den virker: `wikistow --version`

## 2. Registrer den

Kjør dette i terminalen:

```sh
wikistow agent enroll --server {{server}} --secret-store
```

`--secret-store` lagrer opplåsingen i skrivebordets nøkkelring, så agenten din aldri trenger å spørre om en passordfrase. Den trenger `secret-tool`: på Debian og Ubuntu installerer du `libsecret-tools` først. Ikke bruk dette valget på en datamaskin ingen logger på. For å slå den på senere, kjør `wikistow agent secret-store enable`.

1. Velg en passordfrase på minst 12 tegn, og skriv den inn igjen. Den beskytter agentens nøkkel på denne datamaskinen.
2. CLI-en viser en oppslagskode som `K7QM-4TXR`. Her i WikiStow klikker du **Legg til en agent** på Agenter-siden og skriver den inn.
3. Begge skjermene viser nå et fingeravtrykk. Skriv `yes` i terminalen bare hvis de stemmer. WikiStow ber deg også skrive inn én gruppe av det slik terminalen viser den.
4. Gi agenten et navn, velg mappene og klikk **Fingeravtrykkene stemmer, godkjenn**.

## 3. Gi den til agenten din

Sjekk det: `wikistow whoami` viser agentens navn og en linje for hver mappe du valgte.

Lær KI-verktøyet ditt å bruke den. For Claude Code:

```sh
mkdir -p ~/.claude/skills/wikistow
wikistow skill > ~/.claude/skills/wikistow/SKILL.md
```

Andre verktøy: lagre utdataene fra `wikistow skill` der de leser skills. Kjør den igjen etter at du har oppdatert CLI-en.

Hvis KI-verktøyet ditt snakker MCP, kan du i stedet legge til CLI-en som en MCP-server og hoppe over skillen. For Claude Code:

```sh
claude mcp add --scope user wikistow -- wikistow mcp
```

Andre verktøy: legg til en stdio-MCP-server som kjører `wikistow mcp`, slik `wikistow mcp --help` viser. Den låser opp med hemmelighetslageret fra trinn 2, så slå det på først. Den fortsetter å kjøre versjonen den startet med: når du starter KI-verktøyet på nytt, tar det i bruk CLI-ens oppdateringer.

Det var det. Agenten legger igjen endringene sine som utkast, og du publiserer dem når du er fornøyd.
