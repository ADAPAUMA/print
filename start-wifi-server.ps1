$ErrorActionPreference = 'Stop'

$Port = 8080
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Jobs = New-Object System.Collections.ArrayList

$LocalIp = (Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.InterfaceAlias -notmatch 'Loopback|vEthernet|WSL|Docker' -and $_.IPAddress -notlike '169.254.*' } |
  Select-Object -First 1 -ExpandProperty IPAddress)
if (-not $LocalIp) { $LocalIp = '127.0.0.1' }

$Listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Any, $Port)
$Listener.Start()

$ShopUrl = "http://${LocalIp}:${Port}/index.html"
Write-Host ""
Write-Host "==============================================" -ForegroundColor Cyan
Write-Host " Xerox Instant Print - Local Wi-Fi Server" -ForegroundColor Green
Write-Host " Shop Screen : $ShopUrl" -ForegroundColor Yellow
Write-Host " Keep this window open while scanning from phone."
Write-Host " Press Ctrl+C to stop."
Write-Host "==============================================" -ForegroundColor Cyan
Write-Host ""

Start-Process $ShopUrl

function Send-Response($Stream, $StatusCode, $StatusText, $ContentType, [byte[]]$BodyBytes) {
  $Header = "HTTP/1.1 $StatusCode $StatusText`r`n" +
            "Content-Type: $ContentType`r`n" +
            "Content-Length: $($BodyBytes.Length)`r`n" +
            "Cache-Control: no-store`r`n" +
            "Connection: close`r`n`r`n"
  $HeaderBytes = [System.Text.Encoding]::ASCII.GetBytes($Header)
  $Stream.Write($HeaderBytes, 0, $HeaderBytes.Length)
  if ($BodyBytes.Length -gt 0) {
    $Stream.Write($BodyBytes, 0, $BodyBytes.Length)
  }
  $Stream.Flush()
}

try {
  while ($true) {
    $Client = $Listener.AcceptTcpClient()
    try {
      $Stream = $Client.GetStream()
      $Stream.ReadTimeout = 15000

      $Mem = New-Object System.IO.MemoryStream
      $Buf = New-Object byte[] 8192
      $HeaderEndIdx = -1

      while ($HeaderEndIdx -lt 0) {
        $Read = $Stream.Read($Buf, 0, $Buf.Length)
        if ($Read -le 0) { break }
        $Mem.Write($Buf, 0, $Read)
        $AllBytes = $Mem.ToArray()
        $TextSoFar = [System.Text.Encoding]::ASCII.GetString($AllBytes)
        $HeaderEndIdx = $TextSoFar.IndexOf("`r`n`r`n")
        if ($Mem.Length -gt 65536 -and $HeaderEndIdx -lt 0) { break }
      }

      if ($HeaderEndIdx -lt 0) { continue }

      $AllBytes = $Mem.ToArray()
      $HeaderText = [System.Text.Encoding]::ASCII.GetString($AllBytes, 0, $HeaderEndIdx)
      $Lines = $HeaderText -split "`r`n"
      $ReqParts = $Lines[0] -split ' '
      if ($ReqParts.Length -lt 2) { continue }

      $Method = $ReqParts[0].ToUpper()
      $RawPath = ($ReqParts[1] -split '\?')[0]

      $ContentLength = 0
      foreach ($Line in $Lines[1..($Lines.Length - 1)]) {
        if ($Line -match '^Content-Length:\s*(\d+)') {
          $ContentLength = [int]$Matches[1]
        }
      }

      $BodyOffset = $HeaderEndIdx + 4
      $BodyBuffer = New-Object System.IO.MemoryStream
      $InitialBodyLen = $AllBytes.Length - $BodyOffset
      if ($InitialBodyLen -gt 0) {
        $BodyBuffer.Write($AllBytes, $BodyOffset, $InitialBodyLen)
      }

      while ($BodyBuffer.Length -lt $ContentLength) {
        $Remaining = $ContentLength - [int]$BodyBuffer.Length
        $ToRead = [Math]::Min($Buf.Length, $Remaining)
        $Read = $Stream.Read($Buf, 0, $ToRead)
        if ($Read -le 0) { break }
        $BodyBuffer.Write($Buf, 0, $Read)
      }

      if ($Method -eq 'GET' -and $RawPath -eq '/api/jobs') {
        $Json = if ($Jobs.Count -eq 0) { '[]' } else {
          $j = ConvertTo-Json -InputObject @($Jobs) -Compress -Depth 4
          if ($j.StartsWith('[')) { $j } else { "[$j]" }
        }
        $Bytes = [System.Text.Encoding]::UTF8.GetBytes($Json)
        Send-Response $Stream 200 'OK' 'application/json; charset=utf-8' $Bytes
        continue
      }

      if ($Method -eq 'POST' -and $RawPath -eq '/api/upload') {
        $BodyStr = [System.Text.Encoding]::UTF8.GetString($BodyBuffer.ToArray())
        $JobObj = ConvertFrom-Json $BodyStr
        $null = $Jobs.Insert(0, $JobObj)
        while ($Jobs.Count -gt 15) { $Jobs.RemoveAt($Jobs.Count - 1) }
        $OkBytes = [System.Text.Encoding]::UTF8.GetBytes('{"ok":true}')
        Send-Response $Stream 200 'OK' 'application/json' $OkBytes
        Write-Host "[$(Get-Date -Format 'HH:mm:ss')] Received file: $($JobObj.name)" -ForegroundColor Green
        continue
      }

      if ($RawPath -eq '/') { $RawPath = '/index.html' }
      $SafeRel = $RawPath.TrimStart('/').Replace('/', '\')
      $RootFull = [System.IO.Path]::GetFullPath($Root)
      $FilePath = [System.IO.Path]::GetFullPath((Join-Path $RootFull $SafeRel))

      if ($FilePath.StartsWith($RootFull) -and (Test-Path $FilePath -PathType Leaf)) {
        $Ext = [System.IO.Path]::GetExtension($FilePath).ToLower()
        $Mime = switch ($Ext) {
          '.html' { 'text/html; charset=utf-8' }
          '.css'  { 'text/css; charset=utf-8' }
          '.js'   { 'application/javascript; charset=utf-8' }
          default { 'application/octet-stream' }
        }
        $FileBytes = [System.IO.File]::ReadAllBytes($FilePath)
        Send-Response $Stream 200 'OK' $Mime $FileBytes
      } else {
        $NotFound = [System.Text.Encoding]::UTF8.GetBytes('Not Found')
        Send-Response $Stream 404 'Not Found' 'text/plain' $NotFound
      }
    } catch {
      # Keep server alive on single bad request
    } finally {
      $Client.Close()
    }
  }
} finally {
  $Listener.Stop()
}
