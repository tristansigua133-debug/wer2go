$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$javaHomePath = Join-Path $projectRoot '.tooling\jdk21'
$sdkPath = Join-Path $projectRoot '.tooling\sdk'
$gradleHomePath = Join-Path $projectRoot '.tooling\gradle-home'
$nodeCompatPath = Join-Path $projectRoot '.tooling\cap-os-userinfo.cjs'

if (-not (Test-Path (Join-Path $javaHomePath 'jdk-21.0.13+9\bin\java.exe'))) {
  $jdkDirectory = Get-ChildItem -LiteralPath $javaHomePath -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $jdkDirectory -or -not (Test-Path (Join-Path $jdkDirectory.FullName 'bin\java.exe'))) {
    throw 'Portable JDK 21 is missing. Install it under .tooling\jdk21 first.'
  }
  $javaHomePath = $jdkDirectory.FullName
} else {
  $javaHomePath = Join-Path $javaHomePath 'jdk-21.0.13+9'
}
if (-not (Test-Path (Join-Path $sdkPath 'cmdline-tools\latest\bin\sdkmanager.bat'))) { throw 'Android SDK is missing under .tooling\sdk.' }

$env:JAVA_HOME = $javaHomePath
$env:ANDROID_HOME = $sdkPath
$env:ANDROID_SDK_ROOT = $sdkPath
$env:ANDROID_USER_HOME = Join-Path $projectRoot '.tooling\android-user-home'
$env:ANDROID_EMULATOR_HOME = Join-Path $projectRoot '.tooling\android-emulator-home'
$env:GRADLE_USER_HOME = $gradleHomePath
$env:JAVA_TOOL_OPTIONS = "-Duser.home=$projectRoot\.tooling"
if (Test-Path $nodeCompatPath) { $env:NODE_OPTIONS = "--require=$nodeCompatPath" }

Push-Location $projectRoot
try {
  npm.cmd run android:sync
  if ($LASTEXITCODE -ne 0) { throw 'Capacitor asset sync failed.' }
  Push-Location (Join-Path $projectRoot 'android')
  try {
    .\gradlew.bat --no-daemon assembleDebug
    if ($LASTEXITCODE -ne 0) { throw 'Gradle APK build failed.' }
  } finally { Pop-Location }
  $apkSource = Join-Path $projectRoot 'android\app\build\outputs\apk\debug\app-debug.apk'
  $distDirectory = Join-Path $projectRoot 'dist'
  New-Item -ItemType Directory -Force -Path $distDirectory | Out-Null
  Copy-Item -LiteralPath $apkSource -Destination (Join-Path $distDirectory 'Wer2Go-debug.apk') -Force
  Write-Output "APK created at $distDirectory\Wer2Go-debug.apk"
} finally { Pop-Location }
