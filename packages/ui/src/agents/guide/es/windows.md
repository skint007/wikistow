## 1. Instala la CLI de WikiStow

Abre PowerShell (no como administrador) y ejecuta:

```powershell
irm https://github.com/skint007/wikistow/releases/latest/download/install.ps1 | iex
```

Descarga la CLI, la comprueba y añade el comando `wikistow` a tu PATH. No hay que instalar nada más. Después, abre una ventana nueva de PowerShell. Se actualiza sola más o menos una vez al día; para actualizarla en el momento, ejecuta `wikistow update`.

Comprueba que funciona: `wikistow --version`

## 2. Regístrala

Ejecuta esto en PowerShell:

```powershell
wikistow agent enroll --server {{server}} --secret-store
```

`--secret-store` guarda el desbloqueo en el Administrador de credenciales, en Credenciales web, así tu agente nunca tiene que pedir una frase de contraseña. No uses esta opción en un ordenador en el que nadie inicia sesión. Para activarlo más tarde, ejecuta `wikistow agent secret-store enable`.

1. Elige una frase de contraseña de al menos 12 caracteres y escríbela otra vez. Protege la clave del agente en este ordenador.
2. La CLI muestra un código de búsqueda como `K7QM-4TXR`. Aquí, en WikiStow, haz clic en **Añadir un agente** en la página Agentes e introdúcelo.
3. Ahora las dos pantallas muestran una huella. Escribe `yes` en PowerShell solo si coinciden. WikiStow también te pide que escribas un grupo de ella tal como lo muestra PowerShell.
4. Dale un nombre al agente, elige sus carpetas y haz clic en **Las huellas coinciden, aprobar**.

## 3. Pásasela a tu agente

Compruébalo: `wikistow whoami` muestra el nombre del agente y una línea por cada carpeta que elegiste.

Enseña a tu herramienta de IA a usarla. Para Claude Code:

```powershell
mkdir -Force $HOME\.claude\skills\wikistow
wikistow skill | Out-File -Encoding ascii $HOME\.claude\skills\wikistow\SKILL.md
```

Otras herramientas: guarda la salida de `wikistow skill` donde lean sus skills. Vuelve a ejecutarlo después de actualizar la CLI.

Si tu herramienta de IA habla MCP, puedes añadir la CLI como servidor MCP y saltarte la skill. Para Claude Code:

```powershell
claude mcp add --scope user wikistow -- wikistow mcp
```

Otras herramientas: añade un servidor MCP stdio que ejecute `wikistow mcp`, como indica `wikistow mcp --help`. Se desbloquea con el almacén de secretos del paso 2, así que actívalo antes. Sigue ejecutando la versión con la que arrancó: al reiniciar tu herramienta de IA, toma las actualizaciones de la CLI.

Eso es todo. Tu agente deja sus cambios como borradores, y tú los publicas cuando te parezca bien.
