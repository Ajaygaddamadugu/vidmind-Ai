# Runs VidMind from this PC (home internet, so YouTube isn't blocked) and publishes it
# through a free Cloudflare quick tunnel. Safe to run again: it reuses what's already running.
#
#   powershell -ExecutionPolicy Bypass -File scripts\start-public.ps1
#
# The public link changes every time the tunnel restarts. It is printed at the end and
# saved to %LOCALAPPDATA%\VidMind\public-url.txt. Logs live in the same folder.
#
# Run it as often as you like (the startup task runs it every 5 minutes): if the server and
# tunnel are healthy it does nothing; if the tunnel died (e.g. after the PC slept) it starts a
# new one and updates the permanent link. Pass -Force to always start a fresh tunnel.

param([switch]$Force)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$port = 8080
$logDir = Join-Path $env:LOCALAPPDATA 'VidMind'
New-Item -ItemType Directory -Force $logDir | Out-Null

function Test-Health {
  try { (Invoke-WebRequest "http://localhost:$port/health" -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { $false }
}

# 1. App server (production build: API + website on one port)
if (-not (Test-Health)) {
  if (-not (Test-Path (Join-Path $root 'server\dist\app.js'))) {
    throw "No build found. Run 'npm run build' in $root first."
  }
  $env:NODE_ENV = 'production'
  $env:PORT = "$port"
  $env:TRUST_PROXY = 'true'   # requests arrive via the tunnel; keeps per-visitor rate limits working
  Start-Process -FilePath 'node' -ArgumentList 'dist/app.js' -WorkingDirectory (Join-Path $root 'server') `
    -WindowStyle Hidden -RedirectStandardOutput "$logDir\server.log" -RedirectStandardError "$logDir\server-error.log"
  for ($i = 0; $i -lt 30 -and -not (Test-Health); $i++) { Start-Sleep -Seconds 1 }
  if (-not (Test-Health)) { throw "Server did not start. See $logDir\server-error.log" }
}
Write-Host "Server running on http://localhost:$port"

# 2. Cloudflare quick tunnel. Keep the current one if it still answers; Cloudflare drops quick
#    tunnels after long sleeps or network loss, and cloudflared can't recover them on its own.
$urlFile = Join-Path $logDir 'public-url.txt'
if (-not $Force -and (Get-Process cloudflared -ErrorAction SilentlyContinue) -and (Test-Path $urlFile)) {
  $current = (Get-Content $urlFile -Raw).Trim()
  for ($i = 0; $i -lt 3; $i++) {   # a few tries, so a brief network blip doesn't change the link
    try {
      if ((Invoke-WebRequest "$current/health" -UseBasicParsing -TimeoutSec 15).StatusCode -eq 200) {
        Write-Host "Tunnel healthy, nothing to do: $current"
        exit 0
      }
    } catch { Start-Sleep -Seconds 5 }
  }
  Write-Host "Tunnel $current is not responding; starting a new one."
}

$cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $cloudflared) { $cloudflared = 'C:\Program Files (x86)\cloudflared\cloudflared.exe' }
$running = Get-Process cloudflared -ErrorAction SilentlyContinue
if ($running) {
  $running | Stop-Process -Force
  $running | Wait-Process -Timeout 15 -ErrorAction SilentlyContinue
}
# A fresh log per run, so we never read the previous tunnel's (dead) link.
Get-ChildItem $logDir -Filter 'tunnel*.log' -ErrorAction SilentlyContinue | Remove-Item -ErrorAction SilentlyContinue
$tunnelLog = Join-Path $logDir ("tunnel-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
Start-Process -FilePath $cloudflared -WindowStyle Hidden `
  -ArgumentList @('tunnel', '--no-autoupdate', '--url', "http://localhost:$port", '--logfile', "`"$tunnelLog`"")

$url = $null
for ($i = 0; $i -lt 60 -and -not $url; $i++) {
  Start-Sleep -Seconds 1
  if (Test-Path $tunnelLog) {
    $m = Select-String -Path $tunnelLog -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -First 1
    if ($m) { $url = $m.Matches[0].Value }
  }
}
if (-not $url) { throw "Tunnel did not start. See $tunnelLog" }

Set-Content -Path $urlFile -Value $url -Encoding utf8
Write-Host "PUBLIC LINK: $url"

# 3. Point the permanent link (https://vidmind-ai.github.io) at the new tunnel.
#    Uses a clone of the vidmind-ai/vidmind-ai.github.io repo in %LOCALAPPDATA%\VidMind\pages
#    (skipped if absent), so the project folder is never touched.
$pages = Join-Path $logDir 'pages'
if (Test-Path (Join-Path $pages '.git')) {
  try {
    # Sync first. This clone only ever holds url.json changes, so resetting to GitHub is safe.
    git -C $pages fetch --quiet origin
    git -C $pages reset --quiet --hard '@{u}'
    $json = @{ url = $url; updatedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText((Join-Path $pages 'url.json'), "$json`n")   # UTF-8 without BOM
    git -C $pages add url.json
    git -C $pages commit --quiet -m "Update public link"
    git -C $pages push --quiet
    if ($LASTEXITCODE -ne 0) { throw "git push failed (exit $LASTEXITCODE)" }
    Write-Host "PERMANENT LINK: https://vidmind-ai.github.io (updates within a minute)"
  } catch {
    Write-Warning "Could not update the GitHub Pages link: $_"
  }
}
