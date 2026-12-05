## 1. Instala la CLI de WikiStow

Abre una terminal y ejecuta:

```sh
curl -fsSL https://github.com/skint007/wikistow/releases/latest/download/install.sh | sh
```

Descarga el archivo adecuado para este ordenador, lo comprueba y pone el comando `wikistow` en tu PATH. No hay que instalar nada más. Si te dice que abras una terminal nueva, hazlo. Se actualiza sola más o menos una vez al día; para actualizarla en el momento, ejecuta `wikistow update`.

En Arch Linux puedes instalar `wikistow-cli-bin` desde el AUR. La CLI necesita Linux de 64 bits con glibc. En otros sistemas, como Alpine, ejecuta `node wikistow.mjs` desde el `wikistow-cli-<version>.tar.gz` de la versión, con Node.js 26 o posterior.

Comprueba que funciona: `wikistow --version`

## 2. Regístrala

Ejecuta esto en la terminal:

```sh
wikistow agent enroll --server {{server}} --secret-store
```

`--secret-store` guarda el desbloqueo en el llavero de tu escritorio, así tu agente nunca tiene que pedir una frase de contraseña. Necesita `secret-tool`: en Debian y Ubuntu, instala antes `libsecret-tools`. No uses esta opción en un ordenador en el que nadie inicia sesión. Para activarlo más tarde, ejecuta `wikistow agent secret-store enable`.

1. Elige una frase de contraseña de al menos 12 caracteres y escríbela otra vez. Protege la clave del agente en este ordenador.
2. La CLI muestra un código de búsqueda como `K7QM-4TXR`. Aquí, en WikiStow, haz clic en **Añadir un agente** en la página Agentes e introdúcelo.
3. Ahora las dos pantallas muestran una huella. Escribe `yes` en la terminal solo si coinciden. WikiStow también te pide que escribas un grupo de ella tal como lo muestra la terminal.
4. Dale un nombre al agente, elige sus carpetas y haz clic en **Las huellas coinciden, aprobar**.

## 3. Pásasela a tu agente

Compruébalo: `wikistow whoami` muestra el nombre del agente y una línea por cada carpeta que elegiste.

Enseña a tu herramienta de IA a usarla. Para Claude Code:

```sh
mkdir -p ~/.claude/skills/wikistow
wikistow skill > ~/.claude/skills/wikistow/SKILL.md
```

Otras herramientas: guarda la salida de `wikistow skill` donde lean sus skills. Vuelve a ejecutarlo después de actualizar la CLI.

Si tu herramienta de IA habla MCP, puedes añadir la CLI como servidor MCP y saltarte la skill. Para Claude Code:

```sh
claude mcp add --scope user wikistow -- wikistow mcp
```

Otras herramientas: añade un servidor MCP stdio que ejecute `wikistow mcp`, como indica `wikistow mcp --help`. Se desbloquea con el almacén de secretos del paso 2, así que actívalo antes. Sigue ejecutando la versión con la que arrancó: al reiniciar tu herramienta de IA, toma las actualizaciones de la CLI.

Eso es todo. Tu agente deja sus cambios como borradores, y tú los publicas cuando te parezca bien.
