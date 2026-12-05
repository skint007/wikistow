## 1. WikiStow CLI 설치

PowerShell을 (관리자 권한 없이) 열고 다음을 실행합니다.

```powershell
irm https://github.com/skint007/wikistow/releases/latest/download/install.ps1 | iex
```

CLI를 내려받아 확인한 뒤 `wikistow` 명령을 PATH에 추가합니다. 따로 설치할 것은 없습니다. 그다음 새 PowerShell 창을 여세요. 하루에 한 번쯤 스스로 업데이트되며, 바로 업데이트하려면 `wikistow update`를 실행합니다.

작동하는지 확인합니다: `wikistow --version`

## 2. 등록

PowerShell에서 다음을 실행합니다.

```powershell
wikistow agent enroll --server {{server}} --secret-store
```

`--secret-store`를 붙이면 잠금 해제 정보가 자격 증명 관리자의 웹 자격 증명에 보관되므로, 에이전트가 암호 문구를 물을 필요가 없습니다. 아무도 로그인하지 않는 컴퓨터에서는 붙이지 마세요. 나중에 켜려면 `wikistow agent secret-store enable`을 실행합니다.

1. 12자 이상의 암호 문구를 정하고 한 번 더 입력합니다. 이 컴퓨터에 있는 에이전트의 키를 보호합니다.
2. `K7QM-4TXR` 같은 조회 코드가 표시됩니다. 여기 WikiStow의 에이전트 페이지에서 **에이전트 추가**를 클릭하고 그 코드를 입력합니다.
3. 이제 두 화면에 지문이 표시됩니다. 둘이 일치할 때만 PowerShell에 `yes`를 입력합니다. WikiStow에서도 PowerShell에 표시된 지문의 한 그룹을 입력하라고 합니다.
4. 에이전트 이름을 정하고 폴더를 고른 뒤 **지문 일치, 승인**을 클릭합니다.

## 3. 에이전트에게 넘기기

확인: `wikistow whoami`를 실행하면 에이전트 이름과, 고른 폴더마다 한 줄씩 표시됩니다.

AI 도구에 사용법을 알려 줍니다. Claude Code의 경우:

```powershell
mkdir -Force $HOME\.claude\skills\wikistow
wikistow skill | Out-File -Encoding ascii $HOME\.claude\skills\wikistow\SKILL.md
```

다른 도구: `wikistow skill`의 출력을 그 도구가 스킬을 읽는 곳에 저장합니다. CLI를 업데이트한 뒤에는 다시 실행하세요.

AI 도구가 MCP를 지원하면, 대신 CLI를 MCP 서버로 추가하고 스킬은 건너뛸 수 있습니다. Claude Code의 경우:

```powershell
claude mcp add --scope user wikistow -- wikistow mcp
```

다른 도구: `wikistow mcp --help`에 나온 대로 `wikistow mcp`를 실행하는 stdio MCP 서버를 추가합니다. 2단계의 비밀 저장소로 잠금을 해제하므로 그것을 먼저 켜세요. 시작할 때의 버전으로 계속 실행되므로, AI 도구를 다시 시작하면 CLI 업데이트가 반영됩니다.

이제 끝입니다. 에이전트는 변경 사항을 초안으로 남기고, 마음에 들 때 게시하면 됩니다.
