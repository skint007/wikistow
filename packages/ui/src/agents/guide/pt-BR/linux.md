## 1. Instale a CLI do WikiStow

Abra um terminal e execute:

```sh
curl -fsSL https://github.com/skint007/wikistow/releases/latest/download/install.sh | sh
```

Ele baixa o arquivo certo para este computador, confere e coloca o comando `wikistow` no seu PATH. Não há mais nada para instalar. Se ele pedir para abrir um terminal novo, faça isso. A CLI se atualiza sozinha mais ou menos uma vez por dia; para atualizar na hora, execute `wikistow update`.

No Arch Linux, você pode instalar `wikistow-cli-bin` pelo AUR. A CLI precisa de Linux 64 bits com glibc. Em outros sistemas, como o Alpine, execute `node wikistow.mjs` a partir do `wikistow-cli-<version>.tar.gz` da versão, com Node.js 26 ou mais recente.

Confira se funciona: `wikistow --version`

## 2. Registre a CLI

Execute isto no terminal:

```sh
wikistow agent enroll --server {{server}} --secret-store
```

`--secret-store` guarda o desbloqueio no chaveiro da sua área de trabalho, para que seu agente nunca precise pedir uma frase secreta. Ele precisa de `secret-tool`: no Debian e no Ubuntu, instale `libsecret-tools` antes. Não use essa opção em um computador em que ninguém faz login. Para ativar depois, execute `wikistow agent secret-store enable`.

1. Escolha uma frase secreta de pelo menos 12 caracteres e digite de novo. Ela protege a chave do agente neste computador.
2. A CLI mostra um código de busca como `K7QM-4TXR`. Aqui no WikiStow, clique em **Adicionar um agente** na página Agentes e digite o código.
3. As duas telas agora mostram uma impressão digital. Digite `yes` no terminal só se elas coincidirem. O WikiStow também pede que você digite um grupo dela como o terminal mostra.
4. Dê um nome ao agente, escolha as pastas dele e clique em **As impressões digitais coincidem, aprovar**.

## 3. Entregue a CLI ao seu agente

Confira: `wikistow whoami` mostra o nome do agente e uma linha para cada pasta que você escolheu.

Ensine sua ferramenta de IA a usar a CLI. Para o Claude Code:

```sh
mkdir -p ~/.claude/skills/wikistow
wikistow skill > ~/.claude/skills/wikistow/SKILL.md
```

Outras ferramentas: salve a saída de `wikistow skill` onde elas leem skills. Execute de novo depois de atualizar a CLI.

Se sua ferramenta de IA fala MCP, você pode adicionar a CLI como servidor MCP e pular a skill. Para o Claude Code:

```sh
claude mcp add --scope user wikistow -- wikistow mcp
```

Outras ferramentas: adicione um servidor MCP stdio que execute `wikistow mcp`, como mostra `wikistow mcp --help`. Ele desbloqueia com o armazenamento de segredos do passo 2, então ative-o antes. Ele continua rodando a versão com que começou: reiniciar sua ferramenta de IA pega as atualizações da CLI.

Pronto. Seu agente deixa as mudanças como rascunhos, e você as publica quando achar que estão prontas.
