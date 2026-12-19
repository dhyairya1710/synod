# Disposable GitHub-hosted runners only. The tests never create accounts on a developer PC.
param([Parameter(Mandatory)][ValidateSet('msi','npm','zip','upgrade')][string]$Route)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:SYNOD_HOST -ne 'github-hosted' -or !$env:ImageVersion) {
    throw 'This provisioning script requires a disposable GitHub-hosted Windows image.'
}
$identity = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (!$identity.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'The runner must provision an unprivileged account before the test.'
}
Get-CimInstance Win32_OperatingSystem | Format-List Caption,Version,OSArchitecture
Write-Output "Image $env:ImageVersion. Preinstalled tools on the base VM"
Get-Command git.exe, node.exe, npm.cmd, rustc.exe, cargo.exe, python.exe -ErrorAction SilentlyContinue |
    Select-Object Name, Source | Format-Table
$testId = [Guid]::NewGuid().ToString('N').Substring(0,10)
$dir = New-Item -ItemType Directory -Path "C:\SynodCI$testId"
$python = (Get-Command python.exe).Source
$node = (Get-Command node.exe).Source
Set-Content -Encoding ASCII -LiteralPath "$dir\node.txt" -Value $node
Set-Content -Encoding ASCII -LiteralPath "$dir\route.txt" -Value $Route
foreach ($name in 'windows-install.py','windows-bare-launch.py','private_console.py','windows_upgrade.py') {
    Copy-Item -LiteralPath "tests\e2e\$name" -Destination $dir
}
$utf8 = [Text.UTF8Encoding]::new($false)
foreach ($file in 'SHA256SUMS.txt','MSI_SHA256SUMS.txt','NPM_SHA256SUMS.txt') {
    $line = (Get-Content -Raw -LiteralPath "release\$file").Trim()
    if ($line -notmatch '^([a-f0-9]{64}) \*?([\w.-]+)$') { throw "Invalid $file" }
    $name = $Matches[2]
    $sha = $Matches[1]
    if ((Get-FileHash -LiteralPath "release\$name").Hash -ne $sha) { throw "Bad checksum for $name" }
    Write-Output "$name SHA-256 $sha"
    $suffix = [IO.Path]::GetExtension($name)
    Copy-Item -LiteralPath "release\$name" -Destination "$dir\candidate$suffix"
}
Expand-Archive -LiteralPath "$dir\candidate.zip" -DestinationPath "$dir\reference"
$expected = (Get-FileHash -LiteralPath "$dir\reference\synod.exe").Hash.ToLowerInvariant()
[IO.File]::WriteAllText("$dir\expected.txt", $expected, $utf8)
if ($Route -eq 'upgrade') {
    Invoke-WebRequest -UseBasicParsing 'https://github.com/dhyairya1710/synod/releases/download/v0.1.0/synod-v0.1.0-windows-x64.msi' -OutFile "$dir\preview.msi"
    if ((Get-FileHash "$dir\preview.msi").Hash -ne '3c3ddd748981b142c4312dcf9227f614145608ad21f88b92baa02ba88712f397') {
        throw 'Preview MSI digest mismatch'
    }
}
$name = "SynodCI$testId"
$pw = ConvertTo-SecureString (([Guid]::NewGuid().ToString('N')) + 'S!1a') -AsPlainText -Force
$policy = 'HKLM:\Software\Policies\Microsoft\Windows\Installer'
$provisioned = $false
$account = New-LocalUser -Name $name -Password $pw
try {
    if ($Route -in 'msi','upgrade') {
        # This ephemeral Server image rejects unmanaged per-user MSI packages
        # (1625). Model a desktop that permits them. Never change an explicit
        # policy, elevate the install, or use this fixture on a developer PC.
        $setting = Get-ItemProperty -LiteralPath $policy -ErrorAction SilentlyContinue
        if ($setting.AlwaysInstallElevated -eq 1) { throw 'Unexpected elevated install policy' }
        if ($null -eq $setting.DisableMSI) {
            if (!(Test-Path -LiteralPath $policy)) { New-Item -Path $policy | Out-Null }
            New-ItemProperty -LiteralPath $policy -Name DisableMSI -PropertyType DWord -Value 0 | Out-Null
            $provisioned = $true
            Write-Output 'Disposable Server image provisioned for unmanaged MSI. Standard user, no elevation.'
        } elseif ($setting.DisableMSI -ne 0) {
            throw 'Explicit installer policy blocks this scenario'
        }
    }
    $users = Get-LocalGroup -SID 'S-1-5-32-545'
    if ($account.SID.Value -notin (Get-LocalGroupMember $users).SID.Value) {
        Add-LocalGroupMember -Group $users -Member $account
    }
    # Only allow the test identity to append its own log. Code is read-only.
    $report = New-Item -ItemType File -Path "$dir\result.txt"
    icacls.exe $dir.FullName /grant "*$($account.SID.Value):(OI)(CI)RX" | Out-Null
    if ($LASTEXITCODE) { throw 'Cannot grant read access' }
    icacls.exe $report.FullName /grant "*$($account.SID.Value):M" | Out-Null
    if ($LASTEXITCODE) { throw 'Cannot grant log access' }
    Start-Service seclogon
    $credential = [PSCredential]::new("$env:COMPUTERNAME\$name", $pw)
    $proc = Start-Process -FilePath $python -Credential $credential -LoadUserProfile -WindowStyle Hidden -PassThru -WorkingDirectory $dir.FullName -ArgumentList "$dir\windows-install.py"
    # Cache the process handle before it exits (Windows PowerShell 5.1).
    $null = $proc.Handle
    if (!$proc.WaitForExit(420000)) { throw 'Install test timed out' }
    Get-Content -LiteralPath $report.FullName
    if (($null -ne $proc.ExitCode -and $proc.ExitCode -ne 0) -or (Get-Content -LiteralPath $report.FullName -Tail 1) -ne 'PASS complete') {
        throw "Standard-user $Route check failed with $($proc.ExitCode)"
    }
} finally {
    if ($provisioned) { Remove-ItemProperty -LiteralPath $policy -Name DisableMSI }
    Remove-LocalUser -SID $account.SID
    $pw.Dispose()
}
