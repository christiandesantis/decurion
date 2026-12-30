# Install the agents command from a release on GitHub, with npm, for Windows. Run it again to update.
#   AGENTS_VERSION  the version, such as 0.3.0 (default: the latest release)
#   AGENTS_FROM     where decurion.tgz and decurion.tgz.sha256 lie, for a copy of a release elsewhere
& {
    $ErrorActionPreference = 'Stop'
    $releases = 'https://github.com/christiandesantis/decurion/releases'
    $from = if ($env:AGENTS_FROM) { $env:AGENTS_FROM }
    elseif ($env:AGENTS_VERSION) { "$releases/download/v$($env:AGENTS_VERSION -replace '^v')" }
    else { "$releases/latest/download" }

    # throw, not exit: this runs inside the caller's own shell.
    foreach ($name in 'node', 'npm') {
        if (-not (Get-Command $name -ErrorAction SilentlyContinue)) { throw "decurion: $name is needed, version 22 of Node or later: https://nodejs.org" }
    }
    $version = node --version
    if ([int]($version -replace '^v(\d+).*', '$1') -lt 22) { throw "decurion: Node 22 or later is needed, this is $version" }

    # All of it is here and whole before anything that is installed changes.
    $download = Join-Path ([IO.Path]::GetTempPath()) "decurion-$([guid]::NewGuid())"
    New-Item -ItemType Directory $download | Out-Null
    try {
        $package = Join-Path $download 'decurion.tgz'
        $progress, $ProgressPreference = $ProgressPreference, 'SilentlyContinue' # its bar makes Windows PowerShell slow
        try {
            foreach ($file in 'decurion.tgz', 'decurion.tgz.sha256') {
                Invoke-WebRequest -UseBasicParsing -Uri "$from/$file" -OutFile (Join-Path $download $file)
            }
        } catch { throw "decurion: could not download $from/$file ($($_.Exception.Message))" }
        finally { $ProgressPreference = $progress }
        $expected = ((Get-Content -Raw "$package.sha256") -split ' ')[0]
        if ((Get-FileHash -Algorithm SHA256 $package).Hash -ne $expected) { throw 'decurion: the download is damaged: it does not have the checksum of the release' }

        # Up to 0.2.0 the package was called session-herd, and npm gives a command to one package only.
        if (Test-Path "$(npm.cmd root --global)\session-herd") { npm.cmd uninstall --global session-herd }

        # npm.cmd, because npm.ps1 needs an execution policy that allows scripts.
        npm.cmd install --global $package
        if ($LASTEXITCODE -ne 0) { throw 'decurion: npm could not install it' }
    } finally { Remove-Item -Recurse $download }

    $prefix = npm.cmd prefix --global
    Write-Host "installed $(& "$prefix\agents.cmd" version) as $prefix\agents.cmd"
    if (($env:Path -split ';').TrimEnd('\') -notcontains $prefix.TrimEnd('\')) { Write-Host "add $prefix to your PATH to run it as agents" }
    if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { Write-Host 'Claude Code is not on your PATH yet: https://code.claude.com/docs/en/setup' }
}
