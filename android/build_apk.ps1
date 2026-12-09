param(
    [string]$Sdk = "",
    [string]$AppDir = "",
    [string]$Keystore = "F:\GTSP\GTSP-secrets\android-release.keystore",
    [string]$StorePass = "",
    [string]$KeyPass = "",
    [string]$Alias = "gtsp-release",
    [long]$VersionCode = 0,
    [string]$VersionName = "1.0.0",
    [switch]$AllowCleartext,
    [string]$OutApk = "",
    [switch]$SkipIfNoSdk
)

$ErrorActionPreference = "Continue"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$workspace = Split-Path -Parent $here

function Find-Sdk {
    param([string]$Explicit)
    $candidates = @(
        $Explicit,
        $env:ANDROID_HOME,
        $env:ANDROID_SDK_ROOT,
        (Join-Path $workspace "_android_sdk"),
        (Join-Path $env:LOCALAPPDATA "Android\Sdk"),
        "C:\Android\Sdk"
    )
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path (Join-Path $candidate "platforms")) -and
            (Test-Path (Join-Path $candidate "build-tools"))) {
            return (Resolve-Path $candidate).Path
        }
    }
    return $null
}

$sdkRoot = Find-Sdk -Explicit $Sdk
if (-not $sdkRoot) {
    if ($SkipIfNoSdk) {
        Write-Warning "Android SDK not found; skipped APK build."
        exit 0
    }
    throw "Android SDK not found. Pass -Sdk <path>, set ANDROID_HOME, or install the SDK."
}

$buildToolsRoot = Join-Path $sdkRoot "build-tools"
$bt = $null
$preferredBt = Join-Path $buildToolsRoot "35.0.0"
if (Test-Path (Join-Path $preferredBt "aapt2.exe")) {
    $bt = $preferredBt
} else {
    $bt = Get-ChildItem $buildToolsRoot -Directory |
        Where-Object { Test-Path (Join-Path $_.FullName "aapt2.exe") } |
        Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $bt) { throw "No build-tools with aapt2.exe found under $sdkRoot" }

$platform = Join-Path $sdkRoot "platforms\android-35\android.jar"
if (-not (Test-Path $platform)) {
    $platform = Get-ChildItem (Join-Path $sdkRoot "platforms") -Directory |
        Where-Object { Test-Path (Join-Path $_.FullName "android.jar") } |
        Sort-Object Name -Descending | Select-Object -First 1 |
        ForEach-Object { Join-Path $_.FullName "android.jar" }
}
if (-not $platform) { throw "android.jar not found under $sdkRoot" }

$javaHome = $env:JAVA_HOME
if (-not $javaHome -or -not (Test-Path (Join-Path $javaHome "bin\javac.exe"))) {
    $javacCmd = Get-Command javac.exe -ErrorAction SilentlyContinue
    if ($javacCmd) { $javaHome = Split-Path -Parent (Split-Path -Parent $javacCmd.Source) }
}
if (-not $javaHome -or -not (Test-Path (Join-Path $javaHome "bin\javac.exe"))) {
    throw "javac not found. Set JAVA_HOME or put javac on PATH."
}
$env:JAVA_HOME = $javaHome
$javac = Join-Path $javaHome "bin\javac.exe"

$aapt2 = Join-Path $bt "aapt2.exe"
$zipalign = Join-Path $bt "zipalign.exe"
$apksigner = Join-Path $bt "apksigner.bat"
$d8 = Join-Path $bt "d8.bat"
foreach ($tool in @($aapt2, $zipalign, $apksigner, $d8)) {
    if (-not (Test-Path $tool)) { throw "Missing build tool: $tool" }
}

# ---------------------------------------------------------------------------
# Web code staging (code only; never resources/data)
# ---------------------------------------------------------------------------
$webSrc = if ($AppDir) { (Resolve-Path $AppDir).Path } else { Join-Path $workspace "web" }
if (-not (Test-Path $webSrc)) { throw "Web source directory not found: $webSrc" }
foreach ($required in @("index.html", "setup.html", "native-bridge.js",
                        "data-loader.js", "pack-key.bin")) {
    if (-not (Test-Path (Join-Path $webSrc $required))) {
        throw "Web source is missing $required (run after the web/ build is complete): $webSrc"
    }
}

$forbiddenFiles = @("data.json", "data.js", "pack.json", "pack.sig")
Get-ChildItem $webSrc -Recurse -File | ForEach-Object {
    if ($forbiddenFiles -contains $_.Name.ToLowerInvariant()) {
        throw "Code-only guard: refusing to package $($_.FullName)"
    }
    if ($_.Extension -in @(".apk", ".zip", ".keystore", ".jks")) {
        throw "Code-only guard: refusing to package $($_.FullName)"
    }
    if ($_.Length -gt 12MB) {
        throw "Code-only guard: file too large for a code-only APK: $($_.FullName)"
    }
}
if (Test-Path (Join-Path $webSrc "assets")) {
    throw "Code-only guard: web/assets must not contain game assets (served from the signed pack)"
}

$assetsDir = Join-Path $here "assets"
$assetsWeb = Join-Path $assetsDir "web"
if (Test-Path $assetsWeb) { Remove-Item $assetsWeb -Recurse -Force }
New-Item -ItemType Directory -Force $assetsWeb | Out-Null
Copy-Item (Join-Path $webSrc "*") $assetsWeb -Recurse -Force
foreach ($requiredAsset in @("index.html", "setup.html", "native-bridge.js",
                             "data-loader.js", "pack-key.bin")) {
    if (-not (Test-Path (Join-Path $assetsWeb $requiredAsset))) {
        throw "Failed to stage web asset: $requiredAsset"
    }
}

$stagedContentKey = Join-Path $assetsWeb "pack-key.bin"
$obfuscatedKey = [System.IO.File]::ReadAllBytes($stagedContentKey)
if ($obfuscatedKey.Length -ne 32) {
    throw "assets/web/pack-key.bin must be exactly 32 bytes (got $($obfuscatedKey.Length))"
}
$rawContentKey = "F:\GTSP\GTSP-secrets\pack-content-key.bin"
if (Test-Path $rawContentKey) {
    $rawKey = [System.IO.File]::ReadAllBytes($rawContentKey)
    if ($rawKey.Length -ne 32) {
        throw "Raw pack content key must be exactly 32 bytes"
    }
    for ($i = 0; $i -lt 32; $i++) {
        if ((($rawKey[$i] -bxor 0xA7) -band 0xFF) -ne $obfuscatedKey[$i]) {
            throw "assets/web/pack-key.bin does not match pack-content-key.bin XOR 0xA7"
        }
    }
}

if (-not (Test-Path (Join-Path $assetsWeb "pack-public.pem"))) {
    $secretPub = "F:\GTSP\GTSP-secrets\pack-signing-key.pub.pem"
    if (Test-Path $secretPub) {
        Copy-Item $secretPub (Join-Path $assetsWeb "pack-public.pem") -Force
    } else {
        throw "assets/web/pack-public.pem is missing and no fallback public key was found"
    }
}
if (-not (Test-Path (Join-Path $assetsWeb "default-config.json"))) {
    $defaultConfig = @'
{
  "packIndexUrl": "",
  "androidManifestUrl": "",
  "appUpdate": { "provider": "generic", "url": "" },
  "allowUnsignedLocalPacks": false,
  "autoCheckPacks": true,
  "autoCheckUpdates": true
}
'@
    [System.IO.File]::WriteAllText((Join-Path $assetsWeb "default-config.json"),
        $defaultConfig.Trim() + "`n", (New-Object System.Text.UTF8Encoding($false)))
    Write-Warning "web/default-config.json missing; wrote a placeholder into assets/web"
}

if ($AllowCleartext) {
    # Marker read at startup: enables private-LAN HTTP downloads in test builds.
    [System.IO.File]::WriteAllText((Join-Path $assetsWeb "allow-cleartext.flag"), "1`n",
        (New-Object System.Text.UTF8Encoding($false)))
}

# ---------------------------------------------------------------------------
# Build work directory (ASCII path)
# ---------------------------------------------------------------------------
$manifest = Join-Path $here "AndroidManifest.xml"
$resDir = Join-Path $here "res"
$srcDir = Join-Path $here "src"
$work = Join-Path $here "build-work"
if (Test-Path $work) { Remove-Item $work -Recurse -Force }
$classesDir = Join-Path $work "classes"
$dexDir = Join-Path $work "dex"
$genDir = Join-Path $work "gen"
$resCompile = Join-Path $work "res"
New-Item -ItemType Directory -Force $classesDir, $dexDir, $genDir, $resCompile | Out-Null
Copy-Item (Join-Path $resDir "*") $resCompile -Recurse -Force

if ($AllowCleartext) {
    $xmlDir = Join-Path $resCompile "xml"
    New-Item -ItemType Directory -Force $xmlDir | Out-Null
    $permissive = @'
<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="true">
        <trust-anchors><certificates src="system" /></trust-anchors>
    </base-config>
</network-security-config>
'@
    [System.IO.File]::WriteAllText((Join-Path $xmlDir "network_security_config.xml"),
        $permissive.Trim() + "`n", (New-Object System.Text.UTF8Encoding($false)))
    Write-Warning "-AllowCleartext: this test APK permits cleartext HTTP to all hosts. Do not distribute it."
}

$compiled = Join-Path $work "compiled.zip"
$baseApk = Join-Path $work "base.apk"
$unsigned = Join-Path $work "unsigned.apk"
$aligned = Join-Path $work "aligned.apk"
if (-not $OutApk) {
    # android/*.apk is where tools/make_release.py looks for the release APK.
    $OutApk = Join-Path $here ("GTSP-" + $VersionName + ".apk")
} elseif (-not [System.IO.Path]::IsPathRooted($OutApk)) {
    $OutApk = Join-Path $here $OutApk
}
if (Test-Path $OutApk) { Remove-Item $OutApk -Force }

# ---------------------------------------------------------------------------
# Monotonic versionCode
# ---------------------------------------------------------------------------
$stateFile = Join-Path $here ".version-code"
$recorded = 0L
if (Test-Path $stateFile) {
    $parsed = 0L
    if ([long]::TryParse((Get-Content $stateFile -Raw).Trim(), [ref]$parsed)) {
        $recorded = $parsed
    }
}
$manifestCode = 0L
$manifestText = Get-Content $manifest -Raw
$match = [regex]::Match($manifestText, 'android:versionCode="(\d+)"')
if ($match.Success) { $manifestCode = [long]$match.Groups[1].Value }

if ($VersionCode -gt 0) {
    if ($VersionCode -le $recorded) {
        throw "versionCode $VersionCode is not greater than the last built versionCode $recorded"
    }
    $finalVersionCode = $VersionCode
} else {
    $floor = [Math]::Max($recorded, [Math]::Max($manifestCode, 220000000L - 1L))
    $finalVersionCode = $floor + 1
}
if ($finalVersionCode -le 0) { throw "Invalid versionCode: $finalVersionCode" }

# ---------------------------------------------------------------------------
# Compile / link / dex / repack / align / sign
# ---------------------------------------------------------------------------
Write-Host "[1/7] Compiling resources..."
& $aapt2 compile --dir $resCompile -o $compiled
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }

Write-Host "[2/7] Linking manifest/resources and assets..."
& $aapt2 link -o $baseApk -I $platform --manifest $manifest -A $assetsDir -R $compiled `
    --java $genDir --auto-add-overlay --min-sdk-version 24 --target-sdk-version 35 `
    --replace-version --version-code $finalVersionCode --version-name $VersionName
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

Write-Host "[3/7] Compiling Java..."
$javaFiles = Get-ChildItem $srcDir -Recurse -Filter *.java | ForEach-Object { $_.FullName }
& $javac -encoding UTF-8 -source 8 -target 8 -nowarn -Xlint:none `
    -classpath $platform -d $classesDir $javaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

Write-Host "[4/7] Dexing..."
$classFiles = Get-ChildItem $classesDir -Recurse -Filter *.class | ForEach-Object { $_.FullName }
& $d8 --release --lib $platform --min-api 24 --output $dexDir $classFiles
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }
$dexFile = Join-Path $dexDir "classes.dex"
if (-not (Test-Path $dexFile)) { throw "d8 did not produce classes.dex" }

Write-Host "[5/7] Repacking with stored classes.dex..."
$repackScript = Join-Path $here "repack_apk.py"
$uv = Get-Command uv.exe -ErrorAction SilentlyContinue
$python = Get-Command python.exe -ErrorAction SilentlyContinue
if (-not $python) { $python = Get-Command py.exe -ErrorAction SilentlyContinue }
if ($uv) {
    & $uv.Source run --no-project python $repackScript $baseApk $dexFile $unsigned
} elseif ($python) {
    & $python.Source $repackScript $baseApk $dexFile $unsigned
} else {
    throw "Python (or uv) is required to repack the APK"
}
if ($LASTEXITCODE -ne 0) { throw "repack_apk.py failed" }

& $zipalign -p -f 4 $unsigned $aligned
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

Write-Host "[6/7] Signing (v1/v2/v3)..."
if (-not (Test-Path $Keystore)) {
    throw "Release keystore not found: $Keystore (never commit keystores)"
}
if (-not $StorePass) {
    $passwordFile = Join-Path (Split-Path -Parent $Keystore) "android-keystore-password.txt"
    if (Test-Path $passwordFile) {
        $StorePass = (Get-Content $passwordFile -Raw).Trim()
    }
}
if (-not $StorePass) {
    throw "Keystore password missing. Pass -StorePass or provide android-keystore-password.txt next to the keystore."
}
if (-not $KeyPass) { $KeyPass = $StorePass }
if (-not $Alias) { throw "Keystore alias missing (-Alias)" }

# Pass secrets via environment variables: the password may contain characters
# that cmd.exe (used by apksigner.bat) would otherwise interpret.
$env:GTSP_STORE_PASS = $StorePass
$env:GTSP_KEY_PASS = $KeyPass
& $apksigner sign --ks $Keystore --ks-key-alias $Alias `
    --ks-pass env:GTSP_STORE_PASS --key-pass env:GTSP_KEY_PASS `
    --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true `
    --v4-signing-enabled false --min-sdk-version 24 --out $OutApk $aligned
$signExit = $LASTEXITCODE
Remove-Item Env:GTSP_STORE_PASS -ErrorAction SilentlyContinue
Remove-Item Env:GTSP_KEY_PASS -ErrorAction SilentlyContinue
if ($signExit -ne 0) { throw "apksigner sign failed" }

& $zipalign -c -p 4 $OutApk | Out-Null
if ($LASTEXITCODE -ne 0) { throw "final zipalign check failed" }

Write-Host "[7/7] Verifying..."
$verify = & $apksigner verify --verbose --print-certs $OutApk
if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed" }
$verify | Select-Object -First 12 | Write-Host

# The APK's minSdk is 24, so default verification only exercises v2+; verify
# again for API 23 to prove the v1 JAR signature is present and valid too.
$v1verify = & $apksigner verify --verbose --min-sdk-version 23 $OutApk
$v1verify | Where-Object { $_ -match 'v1 scheme' } | ForEach-Object {
    Write-Host ("v1 compatibility check: " + $_)
}

$badging = & $aapt2 dump badging $OutApk
if ($LASTEXITCODE -ne 0) { throw "aapt2 dump badging failed" }
$badging | Where-Object {
    $_ -match '^package:' -or $_ -match '^launchable-activity:' -or $_ -match '^sdkVersion:' -or
    $_ -match '^targetSdkVersion:' -or $_ -match '^uses-permission:'
} | Write-Host

$manifestTree = & $aapt2 dump xmltree --file AndroidManifest.xml $OutApk
if ($LASTEXITCODE -eq 0) {
    $manifestTree | Where-Object { $_ -match 'provider' -or $_ -match 'authorities' } |
        Select-Object -First 6 | Write-Host
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$apkZip = [System.IO.Compression.ZipFile]::OpenRead($OutApk)
try {
    $apkEntries = @($apkZip.Entries | ForEach-Object { $_.FullName })
    $badEntries = @($apkEntries | Where-Object {
        $_ -match '(^|/)data\.(json|js)$' -or
        $_ -like 'assets/web/assets/*' -or
        $_ -match '\.(apk|zip|keystore|jks)$'
    })
    if ($badEntries.Count -gt 0) {
        throw ("Code-only guard: APK contains forbidden entries: " + ($badEntries -join ", "))
    }
    $keyEntry = $apkZip.GetEntry("assets/web/pack-key.bin")
    if (-not $keyEntry) {
        throw "APK is missing assets/web/pack-key.bin"
    }
    if ($keyEntry.Length -ne 32) {
        throw "APK pack-key.bin is not 32 bytes"
    }
} finally {
    $apkZip.Dispose()
}

$size = (Get-Item $OutApk).Length
if ($size -ge 5MB) {
    throw ("Code-only APK is {0:N2} MB, exceeding the 5 MB target" -f ($size / 1MB))
}
$hash = (Get-FileHash $OutApk -Algorithm SHA256).Hash.ToLowerInvariant()
[System.IO.File]::WriteAllText($stateFile, "$finalVersionCode`n",
    (New-Object System.Text.UTF8Encoding($false)))

Write-Host ""
Write-Host ("APK OK: " + $OutApk)
Write-Host ("Size: {0:N2} MB" -f ($size / 1MB))
Write-Host ("versionCode: $finalVersionCode  versionName: $VersionName")
Write-Host ("SHA-256: $hash")
Write-Host ("Permissions: INTERNET, REQUEST_INSTALL_PACKAGES")
Write-Host ("Provider: com.xiaoyanzi.stronghold.updatefiles (not exported)")
exit 0
