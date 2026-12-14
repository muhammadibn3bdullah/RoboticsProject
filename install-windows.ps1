[CmdletBinding()]
param(
    [ValidateSet('path', 'full-iot')]
    [string]$Mode,
    [string]$Destination = (Join-Path $HOME 'Pathfinder-RoboRoute'),
    [switch]$Force,
    [switch]$SkipTests,
    [switch]$NoOpen
)

$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
$Repo = 'muhammadibn3bdullah/RoboticsProject'
$Branch = 'main'

function Select-Mode {
    Write-Host ''
    Write-Host 'Choose what to install:'
    Write-Host '  1) Pathfinder only - browser planner, 3D scene, local simulation'
    Write-Host '  2) Complete project + IoT - ESP32 MicroPython/Wokwi sources and integration adapters'
    $answer = Read-Host 'Enter 1 or 2 [1]'
    if ([string]::IsNullOrWhiteSpace($answer) -or $answer -eq '1') { return 'path' }
    if ($answer -eq '2') { return 'full-iot' }
    throw 'Invalid selection. Enter 1 or 2.'
}

function Find-Python {
    $candidates = @()
    if (Get-Command py -ErrorAction SilentlyContinue) { $candidates += @{ Command = 'py'; Prefix = @('-3') } }
    if (Get-Command python -ErrorAction SilentlyContinue) { $candidates += @{ Command = 'python'; Prefix = @() } }
    foreach ($candidate in $candidates) {
        try {
            $probeArgs = @($candidate.Prefix) + @('-c', 'import sys; print("%d.%d" % sys.version_info[:2])')
            $versionText = & $candidate.Command @probeArgs 2>$null
            if ($LASTEXITCODE -eq 0) {
                $parts = $versionText.Trim().Split('.')
                if ([int]$parts[0] -gt 3 -or ([int]$parts[0] -eq 3 -and [int]$parts[1] -ge 10)) { return $candidate }
            }
        } catch { }
    }
    return $null
}

if (-not $Mode) { $Mode = Select-Mode }
$Python = Find-Python
if (-not $Python) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        throw 'Python 3.10+ is required. Install it from https://www.python.org/downloads/windows/ and rerun this installer.'
    }
    Write-Host 'Installing Python 3.13 for the local web server...'
    winget install --id Python.Python.3.13 --exact --scope user --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -ne 0) { throw 'winget could not install Python. Install Python 3.10+ manually and rerun.' }
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    $Python = Find-Python
}
if (-not $Python) {
    throw 'Python installation completed but Python 3.10+ is not visible in this PowerShell session. Close and reopen PowerShell, then rerun install-windows.ps1.'
}

if (Test-Path $Destination) {
    if ($Force) { Remove-Item -LiteralPath $Destination -Recurse -Force }
    else { throw "Destination already exists: $Destination. Choose another -Destination or pass -Force to replace it." }
}
$Parent = Split-Path -Parent $Destination
New-Item -ItemType Directory -Force -Path $Parent | Out-Null
$Temp = Join-Path ([System.IO.Path]::GetTempPath()) ('pathfinder-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Temp | Out-Null
try {
    $Archive = Join-Path $Temp 'source.zip'
    $Extract = Join-Path $Temp 'extract'
    $Url = "https://codeload.github.com/$Repo/zip/refs/heads/$Branch"
    Write-Host 'Downloading Pathfinder from GitHub...'
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Archive
    Expand-Archive -LiteralPath $Archive -DestinationPath $Extract -Force
    $Source = Get-ChildItem -LiteralPath $Extract -Directory | Select-Object -First 1
    if (-not $Source -or -not (Test-Path (Join-Path $Source.FullName 'index.html'))) {
        throw 'The GitHub archive does not contain the expected application files.'
    }
    New-Item -ItemType Directory -Force -Path $Destination | Out-Null
    Copy-Item -Path (Join-Path $Source.FullName '*') -Destination $Destination -Recurse -Force

    if ($Mode -eq 'path') {
        Remove-Item -LiteralPath (Join-Path $Destination 'integrations') -Recurse -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath (Join-Path $Destination 'WOKWI_LINKS_TO_FILL.txt') -Force -ErrorAction SilentlyContinue
        @(
            'WOKWI_DEMO_RUNBOOK_AR.md',
            'ROBOROUTE_SENTINEL_BRIEF.md',
            'RoboRoute_Sentinel_Custom_IoT_Proposal_AR.pdf',
            'RoboRoute_Sentinel_Custom_IoT_Proposal_AR.docx'
        ) | ForEach-Object {
            Remove-Item -LiteralPath (Join-Path $Destination "docs/$_") -Force -ErrorAction SilentlyContinue
        }
        $PathReadme = Join-Path $Destination 'docs/PATHFINDER_ONLY_README.md'
        if (Test-Path $PathReadme) { Copy-Item $PathReadme (Join-Path $Destination 'README.md') -Force }
        else { Write-Warning 'docs/PATHFINDER_ONLY_README.md is missing; README.md still describes the IoT edition.' }
        $PackagePath = Join-Path $Destination 'package.json'
        $Package = Get-Content -LiteralPath $PackagePath -Raw | ConvertFrom-Json
        $Package.name = 'pathfinder-browser-only'
        $Package.scripts = [ordered]@{ start = 'python -m http.server 4173'; test = 'node --test' }
        $PackageJson = $Package | ConvertTo-Json -Depth 10
        [System.IO.File]::WriteAllText($PackagePath, $PackageJson, (New-Object System.Text.UTF8Encoding($false)))
        $Edition = 'path'
    } else { $Edition = 'full-iot' }

    Set-Content -LiteralPath (Join-Path $Destination '.pathfinder-edition') -Value $Mode -Encoding ascii

    if (-not $SkipTests -and (Get-Command node -ErrorAction SilentlyContinue) -and (Get-Command npm -ErrorAction SilentlyContinue)) {
        $NodeMajor = [int]((node -p 'Number(process.versions.node.split(".")[0])').Trim())
        if ($NodeMajor -ge 20) {
            Push-Location $Destination
            try {
                if ($Mode -eq 'path') { npm test } else { npm run test:all }
                if ($LASTEXITCODE -ne 0) { Write-Warning 'Some local tests failed. The browser application can still be launched for inspection.' }
            } finally { Pop-Location }
        } else {
            Write-Host 'Tests skipped: the installed Node.js is older than 20. The browser app does not need it.'
            Write-Host '  To run the tests later: winget install --id OpenJS.NodeJS.LTS, then: npm run test:all'
        }
    } else {
        Write-Host 'Tests skipped: Node.js 20+ and npm are needed for the test suite. The browser app does not need them.'
        Write-Host '  To run the tests later: winget install --id OpenJS.NodeJS.LTS  (or https://nodejs.org/en/download), then: npm run test:all'
    }

    $Port = 4173
    while ($Port -le 4193) {
        $Listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
        try { $Listener.Start(); $Listener.Stop(); break }
        catch { $Listener.Stop(); $Port++ }
    }
    if ($Port -gt 4193) { throw 'No free port between 4173 and 4193.' }
    $Url = "http://127.0.0.1:$Port/?edition=$Edition"
    Write-Host ''
    Write-Host "Installed edition: $Mode"
    Write-Host "Project directory: $Destination"
    Write-Host "Opening: $Url"
    if ($Mode -eq 'full-iot') {
        Write-Host 'IoT note: Wokwi firmware sources are included. Create the three cloud projects in your Wokwi account; this installer cannot create or publish them.'
        Write-Host "Wokwi guide: $(Join-Path $Destination 'docs/WOKWI_DEMO_RUNBOOK_AR.md')"
    }
    Write-Host 'Press Ctrl+C in this PowerShell window to stop the local server.'
    if (-not $NoOpen) { Start-Process $Url }
    Push-Location $Destination
    try {
        $serverArgs = @($Python.Prefix) + @('-m', 'http.server', [string]$Port, '--bind', '127.0.0.1')
        & $Python.Command @serverArgs
    }
    finally { Pop-Location }
} finally {
    Remove-Item -LiteralPath $Temp -Recurse -Force -ErrorAction SilentlyContinue
}
