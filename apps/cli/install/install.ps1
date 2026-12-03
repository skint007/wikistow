# Install or update the WikiStow CLI, `wikistow`, on Windows, in PowerShell:
#
#   irm https://github.com/skint007/wikistow/releases/latest/download/install.ps1 | iex
#
# It downloads the Windows binary from the latest release, checks it against
# the release's SHA256SUMS, and puts it in %LOCALAPPDATA%\Programs\wikistow,
# adding that to the user's PATH if it's missing. It leaves .wikistow-updates
# beside it, so it updates itself about once a day (`wikistow update --help`);
# with $env:WIKISTOW_NO_AUTO_UPDATE set, it updates only when `wikistow update`
# is run. Run it again
# to update at once. To install another release, set $env:WIKISTOW_RELEASE_URL
# to its downloads, such as
# https://github.com/skint007/wikistow/releases/download/v0.13.0.
#
# It runs in the caller's session through iex, so it throws rather than exits.

& {
  $ErrorActionPreference = 'Stop'
  # Windows PowerShell's progress bar slows a large download many times over.
  $ProgressPreference = 'SilentlyContinue'
  # Windows PowerShell 5.1 may not offer TLS 1.2, which GitHub requires.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $release = if ($env:WIKISTOW_RELEASE_URL) { $env:WIKISTOW_RELEASE_URL } else { 'https://github.com/skint007/wikistow/releases/latest/download' }
  $dir = Join-Path $env:LOCALAPPDATA 'Programs\wikistow'
  $name = 'wikistow-windows-x64.exe'
  # Windows on Arm runs the x64 binary too.
  if (-not [Environment]::Is64BitOperatingSystem) { throw 'wikistow install: the CLI needs 64-bit Windows.' }

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('wikistow-' + [Guid]::NewGuid())
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    Write-Host "Downloading $name from $release"
    Invoke-WebRequest -UseBasicParsing -Uri "$release/SHA256SUMS" -OutFile "$tmp\SHA256SUMS"
    Invoke-WebRequest -UseBasicParsing -Uri "$release/$name" -OutFile "$tmp\$name"
    $want = Get-Content -LiteralPath "$tmp\SHA256SUMS" | ForEach-Object {
      $hash, $file = -split $_
      if ($file -eq $name) { $hash }
    }
    if (-not $want) { throw "wikistow install: SHA256SUMS has no line for $name." }
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath "$tmp\$name").Hash -ne $want) {
      throw "wikistow install: $name doesn't match its checksum in SHA256SUMS."
    }

    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    # Into the install folder first, which may be on another drive than
    # %TEMP%, so putting it in place below is only renames.
    $id = [Guid]::NewGuid().ToString('N').Substring(0, 16)
    $staged = "$dir\.wikistow-$id.new.exe"
    Move-Item -LiteralPath "$tmp\$name" $staged
    # Windows won't replace a program while it runs, such as an MCP server,
    # but lets it be renamed: the old copy moves aside, and goes at once, or
    # once it has stopped, here or at the CLI's next update (update.ts).
    Get-ChildItem -Force -LiteralPath $dir -Filter '.wikistow-*.old.exe' |
      Where-Object { $_.Name -match '^\.wikistow-[0-9a-f]{16}\.old\.exe$' } |
      Remove-Item -Force -ErrorAction SilentlyContinue
    try {
      # Never Move-Item -Force over it: that deletes it first, and a move
      # that then fails would leave none.
      # -LiteralPath throughout: a folder such as "Scott [Work]" isn't a wildcard.
      if (Test-Path -LiteralPath "$dir\wikistow.exe") {
        $aside = ".wikistow-$id.old.exe"
        Rename-Item -LiteralPath "$dir\wikistow.exe" $aside
        try {
          Move-Item -LiteralPath $staged "$dir\wikistow.exe"
        } catch {
          Rename-Item -LiteralPath "$dir\$aside" 'wikistow.exe'
          throw
        }
        Remove-Item -Force -LiteralPath "$dir\$aside" -ErrorAction SilentlyContinue
      } else {
        Move-Item -LiteralPath $staged "$dir\wikistow.exe"
      }
    } finally {
      Remove-Item -Force -LiteralPath $staged -ErrorAction SilentlyContinue
    }
  } finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  }
  $version = & "$dir\wikistow.exe" --version
  if ($LASTEXITCODE -ne 0) { throw "wikistow install: $dir\wikistow.exe didn't run." }
  Write-Host "Installed $version in $dir"
  # Beside the binary, it turns on the CLI's own updates (apps/cli/src/update.ts).
  $marker = Join-Path $dir '.wikistow-updates'
  # A `manual` already there stays: emptying the file is how to undo it.
  $kept = if (Test-Path -LiteralPath $marker) { "$(Get-Content -LiteralPath $marker -Raw)".Trim() } else { '' }
  if ($null -ne $env:WIKISTOW_NO_AUTO_UPDATE -or $kept -eq 'manual') {
    Set-Content -LiteralPath $marker -Value 'manual' -Encoding ascii
    Write-Host 'It updates only when you run wikistow update, or this again.'
  } else {
    Set-Content -LiteralPath $marker -Value $null -Encoding ascii
    Write-Host 'It updates itself about once a day. To stop that, see wikistow update --help.'
  }

  # The user's PATH as stored, so entries such as %USERPROFILE%\... stay as
  # they are. .NET's SetEnvironmentVariable would save them expanded.
  $userPath = (Get-Item 'HKCU:\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')
  $entries = @("$userPath" -split ';' | Where-Object { $_ })
  if ($entries -notcontains $dir) {
    Set-ItemProperty 'HKCU:\Environment' Path (($entries + $dir) -join ';') -Type ExpandString
    # Any change through .NET tells Explorer to reread the environment, so
    # programs it starts from now on see the new PATH. This clears a variable
    # nobody sets.
    [Environment]::SetEnvironmentVariable('WIKISTOW_INSTALL', $null, 'User')
    Write-Host "Added $dir to your PATH. Open a new terminal to use wikistow."
  }
  # This session too.
  if (($env:Path -split ';') -notcontains $dir) { $env:Path += ";$dir" }
}
