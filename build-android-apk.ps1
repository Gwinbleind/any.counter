$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$androidDir = Join-Path $projectRoot "android"
$apkPath = Join-Path $androidDir "app\build\outputs\apk\debug\app-debug.apk"

$jdkCandidates = @(
  "C:\Program Files\Eclipse Adoptium\jdk-21.0.11.10-hotspot",
  "C:\Program Files\Eclipse Adoptium\jdk-17.0.19.10-hotspot"
)

$jdkHome = $jdkCandidates | Where-Object { Test-Path (Join-Path $_ "bin\java.exe") } | Select-Object -First 1
if (-not $jdkHome) {
  throw "No supported JDK found. Install Temurin JDK 21, then rerun this script."
}

$sdkHome = Join-Path $env:LOCALAPPDATA "Android\Sdk"
if (-not (Test-Path $sdkHome)) {
  throw "Android SDK not found at $sdkHome"
}

$env:JAVA_HOME = $jdkHome
$env:ANDROID_HOME = $sdkHome
$env:ANDROID_SDK_ROOT = $sdkHome
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:Path"

Write-Host "Using JAVA_HOME: $env:JAVA_HOME"
Write-Host "Using ANDROID_HOME: $env:ANDROID_HOME"

Push-Location $projectRoot
try {
  Write-Host "`nBuilding web assets and syncing Capacitor..."
  npm run mobile:sync

  Write-Host "`nBuilding Android debug APK..."
  Push-Location $androidDir
  try {
    .\gradlew.bat assembleDebug
  } finally {
    Pop-Location
  }
} finally {
  Pop-Location
}

if (-not (Test-Path $apkPath)) {
  throw "Build finished, but APK was not found at $apkPath"
}

$apk = Get-Item $apkPath
Write-Host "`nAPK built successfully:"
Write-Host $apk.FullName
Write-Host ("Size: {0} MB" -f [math]::Round($apk.Length / 1MB, 2))
