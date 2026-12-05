## 1. Installer la CLI WikiStow

Ouvrez un terminal et exécutez :

```sh
curl -fsSL https://github.com/skint007/wikistow/releases/latest/download/install.sh | sh
```

Elle télécharge le bon fichier pour cet ordinateur, le vérifie et place la commande `wikistow` dans votre PATH. Rien d’autre à installer. Si elle vous dit d’ouvrir un nouveau terminal, faites-le. Elle se met à jour toute seule environ une fois par jour ; pour la mettre à jour tout de suite, exécutez `wikistow update`.

Sur Arch Linux, vous pouvez plutôt installer `wikistow-cli-bin` depuis l’AUR. La CLI demande un Linux 64 bits avec glibc. Ailleurs, comme sur Alpine, exécutez `node wikistow.mjs` depuis le `wikistow-cli-<version>.tar.gz` de la version, avec Node.js 26 ou plus récent.

Vérifiez qu’elle fonctionne : `wikistow --version`

## 2. L’inscrire

Exécutez ceci dans le terminal :

```sh
wikistow agent enroll --server {{server}} --secret-store
```

`--secret-store` garde le déverrouillage dans le trousseau de votre bureau, pour que votre agent n’ait jamais à demander de phrase secrète. Il faut `secret-tool` : sur Debian et Ubuntu, installez d’abord `libsecret-tools`. N’utilisez pas cette option sur un ordinateur où personne n’ouvre de session. Pour l’activer plus tard, exécutez `wikistow agent secret-store enable`.

1. Choisissez une phrase secrète d’au moins 12 caractères, et tapez-la une seconde fois. Elle protège la clé de l’agent sur cet ordinateur.
2. La CLI affiche un code de recherche comme `K7QM-4TXR`. Ici, dans WikiStow, cliquez sur **Ajouter un agent** dans la page Agents et saisissez-le.
3. Les deux écrans affichent maintenant une empreinte. Tapez `yes` dans le terminal seulement si elles correspondent. WikiStow vous demande aussi de taper un de ses groupes tel que le terminal l’affiche.
4. Donnez un nom à l’agent, choisissez ses dossiers et cliquez sur **Les empreintes correspondent, approuver**.

## 3. La confier à votre agent

Vérifiez : `wikistow whoami` affiche le nom de l’agent et une ligne pour chaque dossier choisi.

Apprenez à votre outil d’IA à s’en servir. Pour Claude Code :

```sh
mkdir -p ~/.claude/skills/wikistow
wikistow skill > ~/.claude/skills/wikistow/SKILL.md
```

Autres outils : enregistrez la sortie de `wikistow skill` là où ils lisent leurs skills. Recommencez après chaque mise à jour de la CLI.

Si votre outil d’IA parle MCP, vous pouvez plutôt ajouter la CLI comme serveur MCP, sans la skill. Pour Claude Code :

```sh
claude mcp add --scope user wikistow -- wikistow mcp
```

Autres outils : ajoutez un serveur MCP stdio qui exécute `wikistow mcp`, comme l’indique `wikistow mcp --help`. Il se déverrouille avec le stockage des secrets de l’étape 2 : activez-le d’abord. Il garde la version avec laquelle il a démarré : redémarrer votre outil d’IA prend en compte les mises à jour de la CLI.

C’est tout. Votre agent laisse ses changements en brouillons, et vous les publiez quand ils vous conviennent.
