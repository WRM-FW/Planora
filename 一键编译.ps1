<#
.SYNOPSIS
  一键编译 Planora：打包单文件 HTML + 编译 Planora.exe + 组装发布目录与 zip。

.DESCRIPTION
  双击同目录的「一键编译.bat」即可（它会以 ExecutionPolicy Bypass 调用本脚本）；
  也可以在 PowerShell 里直接运行：
      .\一键编译.ps1
      .\一键编译.ps1 -OutputRoot D:\PlanoraReleases -Shortcut "$env:USERPROFILE\Desktop\Planora.lnk"
  实际构建逻辑只有一份，就是 tools\make-release.mjs，本脚本只做环境检查与结果汇报，
  免得两处构建步骤漂移。前提：Node 18+、Windows 自带的 .NET Framework 4.x（csc）。

.PARAMETER OutputRoot
  发布包输出根目录，默认是项目旁边的 releases 文件夹。

.PARAMETER Shortcut
  可选：在这个路径建/更新一个指向 Planora.exe 的快捷方式（如桌面 .lnk）。

.PARAMETER NoOpen
  编译完不自动打开发布目录。

.PARAMETER NoPause
  结束时不等待回车（在终端里手动运行时可用；双击 bat 时别加，否则窗口一闪而过）。
#>
param(
    [string]$OutputRoot,
    [string]$Shortcut,
    [switch]$NoOpen,
    [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Set-Location $root

function Wait-Close {
    if (-not $NoPause) { [void](Read-Host '按回车关闭') }
}
function Fail([string]$message) {
    Write-Host ''
    Write-Host "  编译失败：$message" -ForegroundColor Red
    Write-Host ''
    Wait-Close
    exit 1
}

Write-Host ''
Write-Host '  Planora 一键编译' -ForegroundColor Cyan
Write-Host "  项目目录 : $root"

# 1) Node 18+
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    Fail '找不到 Node.js。装 Node 18+（https://nodejs.org/）后重新双击一键编译.bat。'
}
$nodeVersion = (& node --version).Trim()
$major = 0
if ($nodeVersion -match '^v(\d+)\.') { $major = [int]$Matches[1] }
if ($major -lt 18) {
    Fail "Node 版本太低（$nodeVersion），需要 18+。升级后重新双击一键编译.bat。"
}
Write-Host "  Node     : $nodeVersion"

# 2) csc（Windows 自带 .NET Framework 4.x），提前查，免得打包到一半才报错
$cscCandidates = @(
    "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
    "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)
$csc = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) {
    $cscCmd = Get-Command csc -ErrorAction SilentlyContinue
    if ($cscCmd) { $csc = $cscCmd.Source }
}
if (-not $csc) {
    Fail '找不到 csc.exe（需要 Windows 自带的 .NET Framework 4.x，一般 Win10/11 都有）。'
}
Write-Host "  csc      : $csc"

# 版本只认 src\config.js，与 make-release 同一口径
$configText = Get-Content (Join-Path $root 'src\config.js') -Raw
if ($configText -notmatch 'APP_VERSION\s*=\s*"([^"]+)"') {
    Fail '读不到 src\config.js 里的 APP_VERSION。'
}
$version = $Matches[1]
Write-Host "  版本     : $version"
Write-Host ''

# 3) 构建：全部交给 tools\make-release.mjs（打包 HTML、编译 exe、组装、打 zip、校验）
if (-not $OutputRoot) {
    $OutputRoot = Join-Path (Split-Path $root -Parent) 'releases'
}
$releaseArgs = @($OutputRoot)
if ($Shortcut) { $releaseArgs += $Shortcut }

& node (Join-Path $root 'tools\make-release.mjs') @releaseArgs
if ($LASTEXITCODE -ne 0) {
    Fail "tools\make-release.mjs 退出码 $LASTEXITCODE，上面的输出里有具体原因。"
}

$stage = Join-Path $OutputRoot "planora_$version"
$exe = Join-Path $stage 'Planora.exe'
$zip = Join-Path $OutputRoot "planora_$version.zip"
foreach ($file in @($exe, $zip)) {
    if (-not (Test-Path $file)) {
        Fail "构建脚本说成功了，但产物不存在：$file"
    }
}

Write-Host ''
Write-Host '  编译完成' -ForegroundColor Green
Write-Host "  程序     : $exe"
Write-Host "  一键启动 : $(Join-Path $stage '一键启动.bat')"
Write-Host "  发布包   : $zip"
Write-Host '  双击 Planora.exe（或一键启动.bat）就能用；数据存在发布目录的 data 文件夹里。'
Write-Host ''

if (-not $NoOpen) {
    Start-Process explorer.exe $stage
}
Wait-Close
