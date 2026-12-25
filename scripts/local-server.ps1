param(
  [int]$StartPort = 8080,
  [string]$DefaultPage = "tests.html",
  [switch]$NoOpen
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path $root)) { $root = (Get-Location).Path }

$mimes = @{
  ".html" = "text/html; charset=utf-8"
  ".js"   = "application/javascript; charset=utf-8"
  ".mjs"  = "application/javascript; charset=utf-8"
  ".css"  = "text/css; charset=utf-8"
  ".json" = "application/json; charset=utf-8"
  ".svg"  = "image/svg+xml"
  ".png"  = "image/png"
  ".jpg"  = "image/jpeg"
  ".jpeg" = "image/jpeg"
  ".webp" = "image/webp"
  ".gif"  = "image/gif"
  ".ico"  = "image/x-icon"
  ".sql"  = "text/plain; charset=utf-8"
  ".md"   = "text/plain; charset=utf-8"
}

$listener = $null
$port = $StartPort
for ($p = $StartPort; $p -le ($StartPort + 10); $p++) {
  try {
    $l = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $p)
    $l.Start()
    $listener = $l
    $port = $p
    break
  } catch {
    # try next port
  }
}

if (-not $listener) {
  Write-Host "ERROR: Could not bind any port between $StartPort and $($StartPort + 10)." -ForegroundColor Red
  exit 1
}

$url = "http://127.0.0.1:$port/$DefaultPage"
Write-Host "=====================================================" -ForegroundColor Cyan
Write-Host "  BederPOS 2027 Local Server is RUNNING!" -ForegroundColor Green
Write-Host "  Root: $root"
Write-Host "  URL : $url" -ForegroundColor Yellow
Write-Host "  Keep this window open while testing (Ctrl+C to stop)"
Write-Host "=====================================================" -ForegroundColor Cyan

if (-not $NoOpen) {
  Start-Process $url | Out-Null
}

function Read-HttpHeaderLine([System.IO.Stream]$s) {
  $ms = New-Object System.IO.MemoryStream
  while ($true) {
    $b = $s.ReadByte()
    if ($b -lt 0) { break }
    if ($b -eq 10) { break } # LF
    if ($b -ne 13) { $ms.WriteByte([byte]$b) } # skip CR
  }
  if ($ms.Length -eq 0 -and $b -lt 0) { return $null }
  return [System.Text.Encoding]::ASCII.GetString($ms.ToArray())
}

try {
  while ($true) {
    $client = $listener.AcceptTcpClient()
    try {
      $stream = $client.GetStream()
      $stream.ReadTimeout = 2500
      $reqLine = Read-HttpHeaderLine $stream
      if ([string]::IsNullOrWhiteSpace($reqLine)) { continue }

      # Drain remaining request headers & capture Content-Length
      $contentLength = 0
      while ($true) {
        $hdr = Read-HttpHeaderLine $stream
        if ([string]::IsNullOrEmpty($hdr)) { break }
        if ($hdr -match "^Content-Length:\s*(\d+)") {
          $contentLength = [int]$matches[1]
        }
      }

      $parts = $reqLine.Split(" ")
      $method = if ($parts.Length -ge 1) { $parts[0] } else { "GET" }
      $rawPath = if ($parts.Length -ge 2) { $parts[1] } else { "/" }
      $pathOnly = ($rawPath -split "\?")[0]
      $pathOnly = [System.Uri]::UnescapeDataString($pathOnly).TrimStart("/")
      if ([string]::IsNullOrWhiteSpace($pathOnly)) { $pathOnly = $DefaultPage }

      if ($method -eq "POST" -and $pathOnly -eq "__bederpos_log") {
        $cap = [Math]::Min([Math]::Max($contentLength, 0), 65536)
        $bodyBytes = New-Object byte[] $cap
        $readTotal = 0
        while ($readTotal -lt $cap) {
          $n = $stream.Read($bodyBytes, $readTotal, $cap - $readTotal)
          if ($n -le 0) { break }
          $readTotal += $n
        }
        $rawBody = if ($readTotal -gt 0) { [System.Text.Encoding]::UTF8.GetString($bodyBytes, 0, $readTotal) } else { "" }
        try {
          $logsDir = Join-Path $root "logs"
          if (-not (Test-Path $logsDir)) { New-Item -Path $logsDir -ItemType Directory | Out-Null }
          $logFile = Join-Path $logsDir "bederpos-errors.log"
          $entryObj = $null
          try { $entryObj = $rawBody | ConvertFrom-Json } catch { $entryObj = $null }
          if ($entryObj) {
            $block = "[{0}] [{1}] [{2}] {3} (HTTP {4})`r`n  Message : {5}`r`n  Cause   : {6}`r`n  Fix     : {7}`r`n----------------------------------------------------------------`r`n" -f $entryObj.ts, $entryObj.level, $entryObj.page, $entryObj.action, $entryObj.status, $entryObj.message, $entryObj.causeAr, $entryObj.solutionAr
          } else {
            $block = "[{0}] [raw] {1}`r`n----------------------------------------------------------------`r`n" -f (Get-Date -Format o), $rawBody
          }
          [System.IO.File]::AppendAllText($logFile, $block, [System.Text.Encoding]::UTF8)
        } catch {
          # never crash local server on log write errors
        }
        $okBytes = [System.Text.Encoding]::UTF8.GetBytes('{"ok":true}')
        $hdrBytes = [System.Text.Encoding]::ASCII.GetBytes("HTTP/1.1 200 OK`r`nContent-Type: application/json; charset=utf-8`r`nContent-Length: $($okBytes.Length)`r`nConnection: close`r`n`r`n")
        $stream.Write($hdrBytes, 0, $hdrBytes.Length)
        $stream.Write($okBytes, 0, $okBytes.Length)
        $stream.Flush()
        continue
      }

      $candidate = [System.IO.Path]::GetFullPath((Join-Path $root ($pathOnly -replace "/", "\")))
      $rootFull = [System.IO.Path]::GetFullPath($root)

      if ($candidate.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase) -and (Test-Path $candidate -PathType Leaf)) {
        $ext = [System.IO.Path]::GetExtension($candidate).ToLower()
        $ct = if ($mimes.ContainsKey($ext)) { $mimes[$ext] } else { "application/octet-stream" }
        $body = [System.IO.File]::ReadAllBytes($candidate)
        $headerStr = "HTTP/1.1 200 OK`r`nContent-Type: $ct`r`nContent-Length: $($body.Length)`r`nCache-Control: no-store, no-cache, must-revalidate`r`nConnection: close`r`n`r`n"
        $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($headerStr)
        $stream.Write($headerBytes, 0, $headerBytes.Length)
        if ($method -ne "HEAD" -and $body.Length -gt 0) {
          $stream.Write($body, 0, $body.Length)
        }
      } else {
        $msg = [System.Text.Encoding]::UTF8.GetBytes("404 Not Found: /$pathOnly")
        $headerStr = "HTTP/1.1 404 Not Found`r`nContent-Type: text/plain; charset=utf-8`r`nContent-Length: $($msg.Length)`r`nConnection: close`r`n`r`n"
        $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($headerStr)
        $stream.Write($headerBytes, 0, $headerBytes.Length)
        $stream.Write($msg, 0, $msg.Length)
      }
      $stream.Flush()
    } catch {
      # ignore aborted client sockets
    } finally {
      $client.Close()
    }
  }
} finally {
  $listener.Stop()
}
