## 1. WikiStow CLI をインストールする

ターミナルを開いて、次を実行します。

```sh
curl -fsSL https://github.com/skint007/wikistow/releases/latest/download/install.sh | sh
```

このコンピューターに合ったファイルをダウンロードして確認し、`wikistow` コマンドを PATH に追加します。ほかにインストールするものはありません。新しいターミナルを開くよう表示されたら、そうしてください。1 日に 1 回ほど自動で更新されます。すぐに更新するには `wikistow update` を実行します。

Arch Linux では、代わりに AUR から `wikistow-cli-bin` をインストールできます。CLI には glibc を備えた 64 ビットの Linux が必要です。Alpine などそれ以外の環境では、リリースの `wikistow-cli-<version>.tar.gz` に入っている `node wikistow.mjs` を Node.js 26 以降で実行します。

動作を確認します: `wikistow --version`

## 2. 登録する

ターミナルで次を実行します。

```sh
wikistow agent enroll --server {{server}} --secret-store
```

`--secret-store` を付けると、ロック解除の情報がデスクトップのキーリングに保存され、エージェントがパスフレーズを尋ねる必要がなくなります。`secret-tool` が必要です。Debian と Ubuntu では先に `libsecret-tools` をインストールしてください。誰もログインしないコンピューターでは付けないでください。あとで有効にするには `wikistow agent secret-store enable` を実行します。

1. 12 文字以上のパスフレーズを決めて、もう一度入力します。このコンピューター上のエージェントの鍵を守ります。
2. `K7QM-4TXR` のような照会コードが表示されます。ここ WikiStow のエージェントページで **エージェントを追加** をクリックし、そのコードを入力します。
3. 両方の画面にフィンガープリントが表示されます。一致する場合にだけ、ターミナルで `yes` と入力します。WikiStow でも、ターミナルに表示されたフィンガープリントの 1 グループを入力するよう求められます。
4. エージェントに名前を付け、フォルダを選んで、**一致したので承認** をクリックします。

## 3. エージェントに渡す

確認します: `wikistow whoami` を実行すると、エージェントの名前と、選んだフォルダごとに 1 行ずつ表示されます。

AI ツールに使い方を教えます。Claude Code の場合:

```sh
mkdir -p ~/.claude/skills/wikistow
wikistow skill > ~/.claude/skills/wikistow/SKILL.md
```

ほかのツールの場合は、`wikistow skill` の出力を、そのツールがスキルを読み込む場所に保存します。CLI を更新したら、もう一度実行してください。

AI ツールが MCP に対応していれば、代わりに CLI を MCP サーバーとして追加し、スキルを省けます。Claude Code の場合:

```sh
claude mcp add --scope user wikistow -- wikistow mcp
```

ほかのツールの場合は、`wikistow mcp --help` のとおり、`wikistow mcp` を実行する stdio MCP サーバーを追加します。手順 2 のシークレットストアでロックを解除するので、先にそれを有効にしてください。起動したときのバージョンで動き続けるため、AI ツールを再起動すると CLI の更新が反映されます。

これで完了です。エージェントは変更を下書きとして残すので、納得したら公開してください。
