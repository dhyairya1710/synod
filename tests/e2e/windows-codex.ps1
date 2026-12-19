# Only for fresh Windows CI machines. Never install or reconfigure a developer CLI.
$ErrorActionPreference = 'Stop'
if ($env:SYNOD_HOST -ne 'github-hosted' -or $env:GITHUB_ACTIONS -ne 'true') {
    throw 'Use the documented local sandbox tests on developer machines'
}
# Give Windows a normal, readable application location for the pinned binary.
$root = New-Item -ItemType Directory -Path (Join-Path $env:ProgramFiles 'Synod-Test-Codex')
$env:TMP = $env:TEMP = Join-Path $env:LOCALAPPDATA 'Temp'
npm.cmd pack '@openai/codex@0.177.4-win32-x64' --pack-destination $root.FullName --ignore-scripts --silent
if ($LASTEXITCODE) { throw 'Could not download pinned Codex' }
$archive = Get-ChildItem -LiteralPath $root.FullName -Filter '*.tgz'
$digest = [Convert]::ToBase64String([Security.Cryptography.SHA512]::HashData([IO.File]::ReadAllBytes($archive.FullName)))
if ($digest -cne 'DYswDG//5F6E1/a5g16ymZV5lx5/zdhiY0tIMGqj2mYOD2/LO3/ymubqjP/HFdMfYv3Lx30mYrz8Fx/YscL+dg==') {
  throw 'Unexpected Codex archive'
}
tar.exe -xf $archive.FullName -C $root.FullName
if ($LASTEXITCODE) { throw 'Codex extraction failed' }
$env:SYNOD_CODEX_EXE = (Get-ChildItem -LiteralPath $root.FullName -Recurse -Filter codex.exe).FullName
if ((Get-FileHash $env:SYNOD_CODEX_EXE).Hash -ne 'A7E945068D6EEE4C2F6FFBAF0E7532FB1F2FBEE787F87C967C0303D81A19B03B') {
  throw 'Unexpected Codex binary'
}

function Invoke-RestrictedTests {
    param([string]$Filter, [string[]]$Flags)
    $lines = cargo test --locked --manifest-path engine/Cargo.toml -p synod-web $Filter -- @Flags --nocapture --test-threads=1 2>&1
    $exit = $LASTEXITCODE
    $lines | ForEach-Object { Write-Host $_ }
    if ($exit) { throw "Restricted runner check failed for $Filter" }
    return $lines
}

# Neither the OS boundary nor the signed-out check may be inferred from a timeout.
$null = Invoke-RestrictedTests 'sandbox::'
$probe = Invoke-RestrictedTests 'sandbox::installed_codex_home_capability' @('--ignored')
if ($probe -match 'ISOLATED_HOME_OS_DENIAL') {
    $status = 'BLOCKED. AppContainer denied CODEX_HOME canonicalization (Windows error 5). No native workflow passed.'
    Write-Host "::warning::$status"
    $expected = 'agent_scratch_home'
} elseif ($probe -match 'ISOLATED_HOME_SIGNED_OUT') {
    $null = Invoke-RestrictedTests 'sandbox::' @('--ignored')
    $status = 'Controlled native Codex workflow passed with synthetic responses. No live account.'
    $expected = 'agent_api_key'
} else {
    throw 'Missing signed-out or explicit OS denial result'
}
"Restricted Codex on $env:ImageOS — $status" >> $env:GITHUB_STEP_SUMMARY
"expected=$expected" >> $env:GITHUB_OUTPUT
