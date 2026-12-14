# Host-тесты для Windows. Сначала используется zig (без Visual Studio),
# затем g++, если он есть в PATH.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$zig = $env:ZIG_EXE
if (-not $zig) {
  $zig = Join-Path $env:LOCALAPPDATA 'zig\zig-windows-x86_64-0.13.0\zig.exe'
}
if (-not (Test-Path $zig)) { $zig = $null }

# Portable host-test sources come from test/portable_sources.txt, the single
# list shared with the Makefile (see the header there for why ESP32-only
# src/*.cpp files are excluded; PlatformIO still builds all of src/).
$core = @(
  Get-Content 'test/portable_sources.txt' | ForEach-Object {
    $line = $_.Trim()
    if ($line -and -not $line.StartsWith('#')) { $line }
  }
)
if ($core.Count -eq 0) { throw 'test/portable_sources.txt yielded no sources' }

if ($zig) {
  Write-Host "Using zig: $zig"
  & $zig cc -O2 -I include -c src/unishox2.c -o unishox2.o
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  & $zig c++ -std=c++11 -O2 -Wall -Wextra -Wno-unused-parameter -I include -I src `
    test/test_core.cpp @core unishox2.o -o test_core.exe
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
  Write-Host 'zig not found, trying g++'
  gcc -O2 -I include -c src/unishox2.c -o unishox2.o
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  g++ -std=c++11 -O2 -Wall -Wextra -Wno-unused-parameter -I include -I src `
    test/test_core.cpp @core unishox2.o -o test_core.exe
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

./test_core.exe
exit $LASTEXITCODE
