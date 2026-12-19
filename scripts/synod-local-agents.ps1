# Run Synod with a separate, loopback provider for Claude Code and OpenCode.
# Start with powershell.exe -File in its own process so the caller keeps its settings.
[CmdletBinding()]
param(
    [string]$HomeDir = (Join-Path $env:LOCALAPPDATA 'Programs\Synod Local Agents'),
    [switch]$OpenCodeOnly,
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$llama = Join-Path $HomeDir 'llama\llama-server.exe'
$weights = Join-Path $HomeDir 'qwen.gguf'
foreach ($path in @($llama, $weights)) {
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw "Missing local runner file $path" }
}
$synod = (Get-Command synod.cmd -CommandType Application).Source
$port = 11436
$url = "http://127.0.0.1:$port"
$model = 'qwen2.5-coder:1.5b'
if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $port) {
    throw "Port $port is in use. Close the previous local session first."
}

$server = Start-Process -FilePath $llama -WorkingDirectory $HomeDir -WindowStyle Hidden -PassThru -ArgumentList @(
    '-m', 'qwen.gguf', '--host', '127.0.0.1', '--port', $port, '--alias', $model,
    '-c', '8192', '-np', '1', '-t', '5', '--threads-http', '2', '--temp', '0', '--seed', '41',
    '--no-ui', '--cors-origins', 'localhost', '--no-cors-credentials', '--no-warmup', '--no-slots', '--offline'
)
try {
    $deadline = (Get-Date).AddMinutes(2)
    do {
        if ($server.HasExited -or (Get-Date) -gt $deadline) { throw 'Local model server failed to start.' }
        Start-Sleep -Milliseconds 500
        try { $health = Invoke-RestMethod -Uri "$url/health" -TimeoutSec 2 -MaximumRedirection 0 }
        catch { $health = $null }
    } until ($health.status -eq 'ok')
    if ($server.HasExited) { throw 'Local model stopped.' }

    # Never write to the user's normal CLI profiles or use cloud credentials for the loopback endpoint.
    if (!$OpenCodeOnly) {
        $env:CLAUDE_CONFIG_DIR = (New-Item -ItemType Directory -Path (Join-Path $HomeDir 'claude') -Force).FullName
        $env:ANTHROPIC_BASE_URL = $url
        $env:ANTHROPIC_AUTH_TOKEN = $null
        $env:ANTHROPIC_API_KEY = 'local'
        $env:ANTHROPIC_MODEL = $model
        $env:CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
    }
    $env:OPENCODE_CONFIG = Join-Path $HomeDir 'synod-provider.json'
    $env:SYNOD_LOCAL_TOKEN = 'local'
    @{
        model = "synod/$model"
        providers = @{
            synod = @{
                name = 'Synod local'
                env = @('SYNOD_LOCAL_TOKEN')
                package = '@opencode/ai/providers/openai-compatible'
                settings = @{ baseURL = "$url/v1" }
                models = @{ $model = @{ name = 'Qwen Coder 1.5B' } }
            }
        }
    } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $env:OPENCODE_CONFIG -Encoding Ascii

    if ($OpenCodeOnly) {
        Write-Output "OpenCode uses synod/$model on loopback. Claude Code keeps its configured provider."
    } else {
        Write-Output "Claude Code and OpenCode use $model on loopback. Other agents keep their own providers."
    }
    if ($CheckOnly) {
        if ((Invoke-RestMethod -Uri "$url/v1/models").data.id -notcontains $model) { throw 'Local model is missing.' }
        & $synod --version
    } else {
        & $synod ui
    }
    if ($LASTEXITCODE) { throw "Synod exited with code $LASTEXITCODE" }
} finally {
    if (!$server.HasExited) { Stop-Process -InputObject $server }
}
