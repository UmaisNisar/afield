<#
.SYNOPSIS
  Portable local Postgres 18 + PostGIS 3.6 for Afield, for machines where Docker can't run
  (e.g. virtualization disabled). No admin rights, no Windows service, nothing installed
  system-wide.

.DESCRIPTION
  install  Download the official EDB Postgres binaries and the OSGeo PostGIS bundle (checksum
           verified) into $env:AFIELD_PG_HOME (default R:\tools\afield-pg), then initdb.
  start    Start the server on port 54320 and create database 'afield' if missing.
  stop     Stop the server.
  status   Show whether it's running.

  Matches docker-compose.yml: host port 54320, user 'afield', password from
  $env:AFIELD_DB_PASSWORD (local default 'afield_dev'), database 'afield'.
  Prod (Neon) runs PG18 + PostGIS 3.6.x, and this pins 3.6.2 to match.
#>
param(
  [Parameter(Position = 0)]
  [ValidateSet('install', 'start', 'stop', 'status')]
  [string]$Action = 'start'
)

$ErrorActionPreference = 'Stop'
$PgVersion = '18.7-2'
$PostgisVersion = '3.6.2'
$Port = if ($env:AFIELD_PG_PORT) { [int]$env:AFIELD_PG_PORT } else { 54320 }
$Root = if ($env:AFIELD_PG_HOME) { $env:AFIELD_PG_HOME } else { 'R:\tools\afield-pg' }
$Bin = Join-Path $Root 'pgsql\bin'
$Data = Join-Path $Root 'data'
$Log = Join-Path $Root 'postgres.log'
$Password = if ($env:AFIELD_DB_PASSWORD) { $env:AFIELD_DB_PASSWORD } else { 'afield_dev' }

function Invoke-Install {
  if (Test-Path $Data) { Write-Host "Already installed at $Root"; return }
  $downloads = Join-Path $Root 'downloads'
  New-Item -ItemType Directory -Force -Path $downloads | Out-Null

  # Each step is skipped if already done, so an interrupted install can be re-run.
  if (-not (Test-Path (Join-Path $Bin 'postgres.exe'))) {
    $pgZip = Join-Path $downloads "postgresql-$PgVersion-windows-x64-binaries.zip"
    if (-not (Test-Path $pgZip)) {
      Write-Host "Downloading PostgreSQL $PgVersion..."
      Invoke-WebRequest -Uri "https://get.enterprisedb.com/postgresql/postgresql-$PgVersion-windows-x64-binaries.zip" -OutFile $pgZip
    }
    tar -xf $pgZip -C $Root
    if (-not (Test-Path (Join-Path $Bin 'postgres.exe'))) { throw 'PostgreSQL archive did not contain pgsql\bin\postgres.exe' }
  }

  $postgisControl = Join-Path $Root 'pgsql\share\extension\postgis.control'
  if (-not (Test-Path $postgisControl)) {
    $gisName = "postgis-bundle-pg18-${PostgisVersion}x64"
    $gisZip = Join-Path $downloads "$gisName.zip"
    $gisBase = 'https://download.osgeo.org/postgis/windows/pg18/archive'
    if (-not (Test-Path $gisZip)) {
      Write-Host "Downloading PostGIS $PostgisVersion..."
      Invoke-WebRequest -Uri "$gisBase/$gisName.zip" -OutFile $gisZip
    }
    # The .md5 file may come back as bytes; decode before reading the hash.
    $md5Raw = (Invoke-WebRequest -Uri "$gisBase/$gisName.zip.md5").Content
    if ($md5Raw -is [byte[]]) { $md5Raw = [System.Text.Encoding]::ASCII.GetString($md5Raw) }
    $expected = ($md5Raw.Trim() -split '\s+')[0].ToLowerInvariant()
    $actual = (Get-FileHash -Algorithm MD5 $gisZip).Hash.ToLowerInvariant()
    if ($expected -ne $actual) { throw "PostGIS checksum mismatch: expected $expected, got $actual" }
    $gisDir = Join-Path $downloads 'postgis'
    New-Item -ItemType Directory -Force -Path $gisDir | Out-Null
    tar -xf $gisZip -C $gisDir
    $bundle = Get-ChildItem $gisDir -Directory | Select-Object -First 1
    # The bundle mirrors the Postgres layout (bin, lib, share): merge it into pgsql.
    Copy-Item -Path (Join-Path $bundle.FullName '*') -Destination (Join-Path $Root 'pgsql') -Recurse -Force
    if (-not (Test-Path $postgisControl)) { throw 'PostGIS bundle did not provide share\extension\postgis.control' }
  }

  # The OSGeo PostGIS 3.6.2 bundle's DLLs need the MinGW runtime libwinpthread-1.dll, which
  # neither zip ships. Without it, CREATE EXTENSION postgis fails. Take it from Git for Windows.
  $pthread = Join-Path $Bin 'libwinpthread-1.dll'
  if (-not (Test-Path $pthread)) {
    $gitDll = @(
      "$env:ProgramFiles\Git\mingw64\bin\libwinpthread-1.dll",
      "$env:LOCALAPPDATA\Programs\Git\mingw64\bin\libwinpthread-1.dll"
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $gitDll) { throw 'libwinpthread-1.dll not found. Install Git for Windows, or copy the DLL into pgsql\bin.' }
    Copy-Item $gitDll $pthread
  }

  $pwFile = New-TemporaryFile
  try {
    Set-Content -Path $pwFile -Value $Password -NoNewline
    & (Join-Path $Bin 'initdb.exe') -D $Data -U afield --pwfile=$pwFile --auth=scram-sha-256 -E UTF8 --locale=C | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'initdb failed' }
  } finally { Remove-Item $pwFile -Force }
  Write-Host "Installed. Run: scripts\local-db.ps1 start"
}

function Test-Running {
  & (Join-Path $Bin 'pg_ctl.exe') -D $Data status *> $null
  return $LASTEXITCODE -eq 0
}

function Invoke-Start {
  if (-not (Test-Path $Data)) { throw "Not installed. Run: scripts\local-db.ps1 install" }
  if (-not (Test-Running)) {
    # Launch detached: piping pg_ctl's output makes PowerShell wait forever, because the server
    # inherits the pipe handle. Wait on pg_isready instead.
    Start-Process -FilePath (Join-Path $Bin 'pg_ctl.exe') -WindowStyle Hidden `
      -ArgumentList @('-D', "`"$Data`"", '-l', "`"$Log`"", '-o', "`"-p $Port -c listen_addresses=localhost`"", 'start') | Out-Null
    $deadline = (Get-Date).AddSeconds(30)
    do {
      & (Join-Path $Bin 'pg_isready.exe') -h localhost -p $Port *> $null
      if ($LASTEXITCODE -eq 0) { break }
      Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $deadline)
    if ($LASTEXITCODE -ne 0) { throw "Server did not become ready within 30 s; see $Log" }
  }
  $env:PGPASSWORD = $Password
  $exists = & (Join-Path $Bin 'psql.exe') -h localhost -p $Port -U afield -d postgres -tAc "select 1 from pg_database where datname = 'afield'"
  if ($exists -ne '1') {
    & (Join-Path $Bin 'psql.exe') -h localhost -p $Port -U afield -d postgres -c 'create database afield' | Out-Host
  }
  Write-Host "Postgres $PgVersion + PostGIS $PostgisVersion running on localhost:$Port (db afield, user afield)"
}

switch ($Action) {
  'install' { Invoke-Install }
  'start' { Invoke-Start }
  'stop' { & (Join-Path $Bin 'pg_ctl.exe') -D $Data -w stop | Out-Host }
  'status' { if (Test-Running) { "running on localhost:$Port" } else { 'stopped' } }
}
