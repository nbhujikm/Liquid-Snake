param(
    [Parameter(Mandatory=$true)][ValidateSet("Watch","Shorts")][string]$Kind,
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-zA-Z0-9_-]{11}$')][string]$ContentId,
    [ValidateSet("Local","Live","Pilot")][string]$Mode = "Local"
)
$ErrorActionPreference = "Stop"
Push-Location (Split-Path -Parent $PSScriptRoot)
$previous = $env:LIQUID_SNAKE_PROBE
try {
    $run = Join-Path (Get-Location) ("build\probe\" + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $run | Out-Null
    $sha = git rev-parse HEAD
    if ($LASTEXITCODE) { throw "Cannot read HEAD" }
    $dirty = (git status --porcelain --untracked-files=all | Measure-Object).Count -gt 0
    @($sha,$Kind,$ContentId,$Mode,$dirty) | Set-Content -LiteralPath "$run\input.txt" -Encoding Ascii
    if ($Mode -eq "Pilot") {
        $ref = '9e77f0734a764caf8bb27fb602e958eb68974eee'
        $vendor = Join-Path (Get-Location) "build\pilot\$ref"
        New-Item -ItemType Directory -Path $vendor -Force | Out-Null
        git archive --format=zip --output="$vendor\source.zip" $ref AndroidApp-Pilot
        if ($LASTEXITCODE) { throw "Pilot revision unavailable. Fetch origin/Authorized-player." }
        Expand-Archive -LiteralPath "$vendor\source.zip" -DestinationPath $vendor -Force
        $app = "$vendor\AndroidApp-Pilot\app"
        $lib = "$app\libs\*"
        javac -proc:none -encoding UTF-8 -cp $lib -d "$vendor\classes" "$app\src\main\java\dev\l9shz\yt\Streams.java" tools/PilotProbe.java
        if ($LASTEXITCODE) { throw "Pilot compilation failed" }
        java -ea -cp "$vendor\classes;$lib" dev.l9shz.yt.PilotProbe $ContentId |
            Where-Object { $_ -cmatch '^(FORMATS|VIDEO_RANGE|AUDIO_RANGE|REDIRECT) [012] -?\d+ -?\d+ -?\d+ (OK|FAILED)$' } |
            Set-Content -LiteralPath "$run\pilot.txt" -Encoding Ascii
        if ($LASTEXITCODE) { throw "Pilot run failed" }
    }
    $env:LIQUID_SNAKE_PROBE = $run
    .\gradlew.bat :shared:desktopTest --rerun --tests liquidsnake.ProbeTest --console=plain
    if ($LASTEXITCODE) { throw "Probe failed. Results in $run" }
    Get-Content -LiteralPath "$run\outcome.txt" -Encoding UTF8
    Write-Output "$run\diagnostics.zip"
} finally {
    $env:LIQUID_SNAKE_PROBE = $previous
    Pop-Location
}
