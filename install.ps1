# Builds SkyPlanDL from its source and installs it for you, on Windows 10 or 11, from PowerShell:
#   irm https://raw.githubusercontent.com/plandl/skyplandl/main/install.ps1 | iex
# Node.js and Rust are used if they are here and new enough. If not, they are fetched from their makers into a temporary
# folder, which is deleted at the end. No administrator's rights are asked for.
#   $env:SKYPLANDL_REF = '<branch, tag or commit>'   another version than the newest
#   $env:SKYPLANDL_FRESH = '1'                       fetch Node.js and Rust even if they are here

function Install-SkyPlanDL {
    $ErrorActionPreference = 'Stop'
    # Its bar makes downloads many times slower in Windows PowerShell.
    $ProgressPreference = 'SilentlyContinue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    function Say($text) { Write-Host $text -ForegroundColor Cyan }
    function Have($name) { [bool](Get-Command $name -CommandType Application -ErrorAction SilentlyContinue) }
    function AtLeast($have, $want) { $have -match '(\d+)\.(\d+)\.(\d+)' -and [version]$Matches[0] -ge [version]$want }
    function Fetch($from, $to) { Invoke-WebRequest -UseBasicParsing -Uri $from -OutFile $to }
    # What a program says on its error stream is no error by itself; its exit code tells.
    function Run($what, [scriptblock]$command) {
        $ErrorActionPreference = 'Continue'
        & $command 2>&1 | ForEach-Object { Write-Host "$_" }
        if ($LASTEXITCODE -ne 0) { throw "$what did not work (exit code $LASTEXITCODE)." }
    }

    if ($env:OS -ne 'Windows_NT') { throw 'This is for Windows. For macOS and Linux, see https://github.com/plandl/skyplandl#install' }
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    $part = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'Microsoft.VisualStudio.Component.VC.Tools.ARM64' } else { 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64' }
    if (-not (Test-Path $vswhere) -or -not (& $vswhere -products * -latest -requires $part -property installationPath)) {
        throw @'
Microsoft's C++ build tools are missing. Install them (several GB) with
  winget install Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
and run this again.
'@
    }

    $folder = Join-Path $env:LOCALAPPDATA 'Programs\SkyPlanDL'
    $app = Join-Path $folder 'SkyPlanDL.exe'
    # That very one, not a build from a checkout.
    function IsOpen { [bool](Get-Process -Name SkyPlanDL -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $app }) }
    # Before anything is fetched or built.
    if (IsOpen) { throw 'SkyPlanDL is open, so nothing was installed. Save your plan, quit the app with Ctrl+Q, and run this again.' }

    $work = Join-Path ([IO.Path]::GetTempPath()) "skyplandl-$([IO.Path]::GetRandomFileName().Substring(0, 8))"
    New-Item -ItemType Directory $work | Out-Null
    $kept = @{}
    foreach ($name in 'PATH', 'CARGO_HOME', 'RUSTUP_HOME', 'RUSTUP_TOOLCHAIN', 'CARGO_TARGET_DIR') { $kept[$name] = [Environment]::GetEnvironmentVariable($name) }
    Push-Location $work
    try {
        # Windows' own tar; Git brings another, which takes C: for a computer's name.
        $tar = Join-Path $env:SystemRoot 'System32\tar.exe'

        Say 'Fetching SkyPlanDL'
        $ref = if ($env:SKYPLANDL_REF) { $env:SKYPLANDL_REF } else { 'main' }
        Fetch "https://codeload.github.com/plandl/skyplandl/tar.gz/$ref" "$work\source.tar.gz"
        New-Item -ItemType Directory "$work\source" | Out-Null
        Run 'Unpacking SkyPlanDL' { & $tar -xzf "$work\source.tar.gz" -C "$work\source" --strip-components 1 }

        if ($env:SKYPLANDL_FRESH -or -not (Have node) -or -not (Have npm) -or -not (AtLeast (node --version) '22.18.0')) {
            Say 'Fetching Node.js'
            $from = 'https://nodejs.org/dist/latest-v24.x'
            $processor = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
            Fetch "$from/SHASUMS256.txt" "$work\sums"
            $line = Get-Content "$work\sums" | Where-Object { $_ -match "-win-$processor\.zip$" } | Select-Object -First 1
            if (-not $line) { throw "Node.js was not found at $from." }
            $sum, $name = $line -split '\s+'
            Fetch "$from/$name" "$work\node.zip"
            if ((Get-FileHash "$work\node.zip" -Algorithm SHA256).Hash -ne $sum) { throw 'The Node.js that came is not the one its makers published.' }
            New-Item -ItemType Directory "$work\node" | Out-Null
            Run 'Unpacking Node.js' { & $tar -xf "$work\node.zip" -C "$work\node" --strip-components 1 }
            $env:PATH = "$work\node;$env:PATH"
        }
        if ($env:SKYPLANDL_FRESH -or -not (Have cargo) -or -not (Have rustc) -or -not (AtLeast (rustc --version) '1.94.0')) {
            Say 'Fetching Rust'
            $env:CARGO_HOME = "$work\cargo"
            $env:RUSTUP_HOME = "$work\rustup"
            Remove-Item Env:RUSTUP_TOOLCHAIN -ErrorAction SilentlyContinue
            $target = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'aarch64-pc-windows-msvc' } else { 'x86_64-pc-windows-msvc' }
            Fetch "https://static.rust-lang.org/rustup/dist/$target/rustup-init.exe" "$work\rustup-init.exe"
            Run 'Fetching Rust' { & "$work\rustup-init.exe" -y --quiet --profile minimal --default-toolchain stable --no-modify-path }
            $env:PATH = "$work\cargo\bin;$env:PATH"
        }

        Say 'Building it, which takes a few minutes'
        Set-Location "$work\source"
        $env:CARGO_TARGET_DIR = "$work\target"
        # The packages' own install scripts are not needed, and are not run. npm.cmd: npm.ps1 may be forbidden here.
        Run 'Fetching the packages' { npm.cmd ci --ignore-scripts --no-audit --no-fund --loglevel=error }
        Run 'Building SkyPlanDL' { npx.cmd tauri build --ci --no-bundle }

        # It may have been opened while the new one was built. Then the new one waits.
        if (IsOpen) {
            Say 'The new SkyPlanDL is built, and the old one is open.'
            Say 'Save your plan and quit the app with Ctrl+Q. The new one is then installed.'
            Say 'Ctrl+C here stops without installing it.'
            while (IsOpen) { Start-Sleep 1 }
            # Windows lets go of its file a moment later.
            Start-Sleep 1
        }
        New-Item -ItemType Directory -Force $folder | Out-Null
        Copy-Item "$work\target\release\skyplandl.exe" $app -Force
        $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Programs')) 'SkyPlanDL.lnk'))
        $shortcut.TargetPath = $app
        $shortcut.WorkingDirectory = $folder
        $shortcut.Description = 'Talk, and a floor plan is built as you speak'
        $shortcut.Save()
        Say 'SkyPlanDL is in the Start menu.'
    }
    finally {
        Pop-Location
        foreach ($name in $kept.Keys) { [Environment]::SetEnvironmentVariable($name, $kept[$name]) }
        Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
    }
}

Install-SkyPlanDL
