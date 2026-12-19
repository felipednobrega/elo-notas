[CmdletBinding()]
param(
  [ValidateSet('Check','Prepare','Licenses','Install','Build')][string]$Action = 'Check',
  [switch]$SdkDownloadAuthorized,
  [string]$JavaHome,
  [string]$SdkRoot
)
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$toolsRoot = Join-Path $projectRoot '.tools'
$downloads = Join-Path $toolsRoot 'downloads'
$localSdk = Join-Path $toolsRoot 'android-sdk'
$localJdk = Join-Path $toolsRoot 'jdk'
function Assert-LocalToolPath([string]$Path) {
  $resolved = [IO.Path]::GetFullPath($Path)
  if (-not $resolved.StartsWith($toolsRoot + [IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { throw "Tool path is outside workspace .tools: $resolved" }
  return $resolved
}
function Save-VerifiedDownload([string]$Url,[string]$Destination,[string]$Checksum,[string]$Algorithm='SHA256') {
  $destinationPath = Assert-LocalToolPath $Destination
  if ((Test-Path -LiteralPath $destinationPath) -and (Get-FileHash -LiteralPath $destinationPath -Algorithm $Algorithm).Hash -eq $Checksum) { return }
  Write-Host "Downloading $Url"
  & node (Join-Path $PSScriptRoot 'download-file.mjs') $Url $destinationPath $Checksum $Algorithm
  if ($LASTEXITCODE -ne 0) { throw 'Tool download failed.' }
  $actual = (Get-FileHash -LiteralPath $destinationPath -Algorithm $Algorithm).Hash
  if ($actual -ne $Checksum) { throw "Checksum mismatch for $destinationPath. Delete this download and retry." }
}
function Resolve-Java {
  if ($JavaHome -and (Test-Path -LiteralPath (Join-Path $JavaHome 'bin\java.exe'))) { return $JavaHome }
  if ($env:JAVA_HOME -and (Test-Path -LiteralPath (Join-Path $env:JAVA_HOME 'bin\java.exe'))) { return $env:JAVA_HOME }
  if (Test-Path -LiteralPath $localJdk) {
    $found = Get-ChildItem -LiteralPath $localJdk -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'bin\java.exe') } | Select-Object -First 1
    if ($found) { return $found.FullName }
  }
  $javaCommand = Get-Command java.exe -ErrorAction SilentlyContinue
  if ($javaCommand) { return Split-Path (Split-Path $javaCommand.Source) }
  return $null
}
function Resolve-Sdk {
  foreach ($candidate in @($SdkRoot,$env:ANDROID_HOME,$env:ANDROID_SDK_ROOT,(Join-Path $env:LOCALAPPDATA 'Android\Sdk'),$localSdk)) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) { return [IO.Path]::GetFullPath($candidate) }
  }
  return $localSdk
}
if ($Action -eq 'Prepare') {
  New-Item -ItemType Directory -Force -Path $downloads,$localJdk | Out-Null
  if (-not (Resolve-Java)) {
    $assets = Invoke-RestMethod -Uri 'https://api.adoptium.net/v3/assets/latest/21/hotspot?architecture=x64&image_type=jdk&os=windows&vendor=eclipse' -TimeoutSec 60
    $package = $assets[0].binary.package
    $jdkZip = Join-Path $downloads $package.name
    Save-VerifiedDownload $package.link $jdkZip $package.checksum
    Expand-Archive -LiteralPath $jdkZip -DestinationPath (Assert-LocalToolPath $localJdk) -Force
  }
  if (-not $SdkDownloadAuthorized) {
    Write-Warning 'JDK ready. Android tools have NOT been downloaded: SDK license authorization is required. Read https://developer.android.com/studio#command-tools before rerunning with -SdkDownloadAuthorized.'
    return
  }
  if (-not (Test-Path -LiteralPath (Join-Path $localSdk 'cmdline-tools\latest\bin\sdkmanager.bat'))) {
    [xml]$repository = (Invoke-WebRequest -Uri 'https://dl.google.com/android/repository/repository2-1.xml' -TimeoutSec 60).Content
    $package = $repository.SelectNodes("//*[local-name()='remotePackage']") | Where-Object { $_.path -eq 'cmdline-tools;latest' }
    $archive = $package.archives.archive | Where-Object { $_.'host-os' -eq 'windows' }
    $archiveName = [string]$archive.complete.url
    if ($archiveName -notmatch '^commandlinetools-win-[0-9]+_latest\.zip$') { throw 'Unexpected SDK download metadata. Review the official repository.' }
    $sdkZip = Join-Path $downloads $archiveName
    Save-VerifiedDownload ('https://dl.google.com/android/repository/' + $archiveName) $sdkZip ([string]$archive.complete.checksum) 'SHA1'
    $extractRoot = Assert-LocalToolPath (Join-Path $downloads 'android-tools-extracted')
    Expand-Archive -LiteralPath $sdkZip -DestinationPath $extractRoot -Force
    $source = Assert-LocalToolPath (Join-Path $extractRoot 'cmdline-tools')
    $destination = Assert-LocalToolPath (Join-Path $localSdk 'cmdline-tools\latest')
    New-Item -ItemType Directory -Force -Path (Split-Path $destination) | Out-Null
    Copy-Item -LiteralPath $source -Destination $destination -Recurse -Force
  }
}
$resolvedJava = Resolve-Java
$resolvedSdk = Resolve-Sdk
$sdkManager = Join-Path $resolvedSdk 'cmdline-tools\latest\bin\sdkmanager.bat'
$licensePath = Join-Path $resolvedSdk 'licenses\android-sdk-license'
if ($Action -eq 'Check' -or $Action -eq 'Prepare') {
  [pscustomobject]@{
    JavaHome=$resolvedJava
    AndroidSdk=$resolvedSdk
    SdkManagerReady=(Test-Path -LiteralPath $sdkManager)
    SdkLicensePresent=(Test-Path -LiteralPath $licensePath)
    Api36Present=(Test-Path -LiteralPath (Join-Path $resolvedSdk 'platforms\android-36\android.jar'))
    BuildToolsPresent=(Test-Path -LiteralPath (Join-Path $resolvedSdk 'build-tools\35.0.0\aapt2.exe'))
    ApkPath=(Join-Path $projectRoot 'release\1.2.2\Elo-Android-1.2.2-teste.apk')
  } | Format-List
  return
}
if (-not $resolvedJava) { throw 'JDK 21 is missing. Run this script with -Action Prepare.' }
if (-not (Test-Path -LiteralPath $sdkManager)) { throw 'Android SDK command-line tools are missing. Review the license and prepare tools first.' }
$previous = @{}
foreach ($key in @('JAVA_HOME','ANDROID_HOME','ANDROID_SDK_ROOT','ANDROID_USER_HOME','ANDROID_PREFS_ROOT','GRADLE_USER_HOME','PATH')) { $previous[$key]=[Environment]::GetEnvironmentVariable($key,'Process') }
try {
  $env:JAVA_HOME=$resolvedJava
  $env:ANDROID_HOME=$resolvedSdk
  $env:ANDROID_SDK_ROOT=$resolvedSdk
  $env:ANDROID_USER_HOME=Join-Path $toolsRoot 'android-user'
  $env:ANDROID_PREFS_ROOT=$null
  $env:GRADLE_USER_HOME=Join-Path $toolsRoot 'gradle'
  $env:PATH=(Join-Path $resolvedJava 'bin') + ';' + $env:PATH
  New-Item -ItemType Directory -Force -Path $env:ANDROID_USER_HOME,$env:GRADLE_USER_HOME | Out-Null
  if ($Action -eq 'Licenses') {
    Write-Host 'Review each Android SDK license and answer manually. This script never answers yes on your behalf.'
    & $sdkManager "--sdk_root=$resolvedSdk" --licenses
    if ($LASTEXITCODE -ne 0) { throw 'SDK license review did not complete.' }
    return
  }
  if (-not (Test-Path -LiteralPath $licensePath)) { throw 'Android SDK license has not been accepted. Run -Action Licenses and review it yourself. No licenses were accepted automatically.' }
  if ($Action -eq 'Install') {
    & $sdkManager "--sdk_root=$resolvedSdk" 'platform-tools' 'platforms/android-36' 'build-tools/35.0.0' 'build-tools/36.0.0'
    if ($LASTEXITCODE -ne 0) { throw 'Android SDK package installation failed.' }
    return
  }
  if ($Action -eq 'Build') {
    if (-not (Test-Path -LiteralPath (Join-Path $resolvedSdk 'platforms\android-36\android.jar'))) { throw 'Android API 36 is missing. Run -Action Install first.' }
    $sdkProperty = $resolvedSdk.Replace('\','/')
    Set-Content -LiteralPath (Join-Path $projectRoot 'android\local.properties') -Value ('sdk.dir=' + $sdkProperty) -Encoding ascii
    Push-Location $projectRoot
    try {
      & node 'node_modules\vite\bin\vite.js' build
      if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
      & node 'node_modules\@capacitor\cli\bin\capacitor' sync android
      if ($LASTEXITCODE -ne 0) { throw 'Capacitor Android sync failed.' }
      Push-Location (Join-Path $projectRoot 'android')
      try { & '.\gradlew.bat' --no-daemon assembleDebug; if ($LASTEXITCODE -ne 0) { throw 'Android APK build failed.' } }
      finally { Pop-Location }
    } finally { Pop-Location }
    $apk = Join-Path $projectRoot 'android\app\build\outputs\apk\debug\app-debug.apk'
    if (-not (Test-Path -LiteralPath $apk)) { throw 'Gradle finished without the expected APK.' }
    New-Item -ItemType Directory -Force -Path (Join-Path $projectRoot 'release\1.2.2') | Out-Null
    $destination = Join-Path $projectRoot 'release\1.2.2\Elo-Android-1.2.2-teste.apk'
    Copy-Item -LiteralPath $apk -Destination $destination -Force
    Get-Item -LiteralPath $destination | Select-Object FullName,Length
    Get-FileHash -LiteralPath $destination -Algorithm SHA256
  }
} finally {
  foreach ($key in $previous.Keys) { [Environment]::SetEnvironmentVariable($key,$previous[$key],'Process') }
}
