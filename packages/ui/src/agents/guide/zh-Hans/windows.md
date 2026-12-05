## 1. 安装 WikiStow CLI

打开 PowerShell（不要以管理员身份），运行：

```powershell
irm https://github.com/skint007/wikistow/releases/latest/download/install.ps1 | iex
```

它会下载 CLI，校验后把 `wikistow` 命令添加到你的 PATH。不需要再安装别的。之后请打开一个新的 PowerShell 窗口。它大约每天自动更新一次；要立即更新，运行 `wikistow update`。

确认可以运行：`wikistow --version`

## 2. 注册

在 PowerShell 中运行：

```powershell
wikistow agent enroll --server {{server}} --secret-store
```

`--secret-store` 会把解锁信息保存在凭据管理器的“Web 凭据”下，这样你的智能体就不必询问密码短语。在没有人登录的电脑上不要使用这个选项。以后要开启，运行 `wikistow agent secret-store enable`。

1. 选择一个至少 12 个字符的密码短语，并再输入一次。它保护这台电脑上智能体的密钥。
2. CLI 会显示一个查找码，例如 `K7QM-4TXR`。在 WikiStow 的智能体页面点击 **添加智能体**，然后输入它。
3. 现在两个屏幕都会显示指纹。只有两者一致时，才在 PowerShell 中输入 `yes`。WikiStow 还会请你按 PowerShell 显示的内容输入其中一组。
4. 给智能体起个名字，选择它的文件夹，然后点击 **指纹一致，批准**。

## 3. 交给你的智能体

检查一下：`wikistow whoami` 会显示智能体的名字，以及你选的每个文件夹各一行。

教你的 AI 工具使用它。以 Claude Code 为例：

```powershell
mkdir -Force $HOME\.claude\skills\wikistow
wikistow skill | Out-File -Encoding ascii $HOME\.claude\skills\wikistow\SKILL.md
```

其他工具：把 `wikistow skill` 的输出保存到它们读取技能的位置。每次更新 CLI 后再运行一次。

如果你的 AI 工具支持 MCP，也可以把 CLI 添加为 MCP 服务器，跳过技能。以 Claude Code 为例：

```powershell
claude mcp add --scope user wikistow -- wikistow mcp
```

其他工具：添加一个运行 `wikistow mcp` 的 stdio MCP 服务器，具体见 `wikistow mcp --help`。它用第 2 步的密钥存储解锁，所以请先开启它。它会一直运行启动时的版本：重启你的 AI 工具即可用上 CLI 的更新。

完成了。你的智能体会把更改留作草稿，你满意后再发布。
