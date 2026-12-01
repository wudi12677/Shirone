<#
.SYNOPSIS
    一键提交并推送博客改动，推送成功后 Vercel 会自动重新部署。

.EXAMPLE
    .\push.ps1
    提交 src/content 与 public 下的改动，自动生成提交信息。

.EXAMPLE
    .\push.ps1 -Message "content: add new post"
    自定义提交信息。

.EXAMPLE
    .\push.ps1 -All
    提交所有改动（自动排除构建产物 src/generated、dist、.astro）。

.EXAMPLE
    .\push.ps1 -Proxy http://127.0.0.1:7897
    直连失败时改用代理推送（默认 7897，会自动尝试）。
#>
param(
    [string]$Message = "",
    [switch]$All,
    [string]$Proxy = "http://127.0.0.1:7897",
    [string]$Branch = "main"
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Set-Location -LiteralPath $PSScriptRoot

# 上次异常退出可能留下锁文件，直接清掉
$lock = Join-Path $PSScriptRoot ".git\index.lock"
if (Test-Path -LiteralPath $lock) {
    Remove-Item -LiteralPath $lock -Force
    Write-Host "已清理残留的 .git/index.lock" -ForegroundColor DarkYellow
}

if (-not $Message) {
    $Message = "content: update posts " + (Get-Date -Format "yyyy-MM-dd HH:mm")
}

Write-Host "==> 暂存改动" -ForegroundColor Cyan
if ($All) {
    git add -A -- . ":(exclude)src/generated" ":(exclude)dist" ":(exclude).astro"
} else {
    git add -A -- src/content public
}

$staged = git diff --cached --name-only
if (-not $staged) {
    Write-Host "没有需要提交的改动，已是最新。" -ForegroundColor Yellow
    exit 0
}

Write-Host $staged
Write-Host ""

Write-Host "==> 提交：$Message" -ForegroundColor Cyan
git commit -m $Message
if ($LASTEXITCODE -ne 0) {
    Write-Host "提交失败，已中止。" -ForegroundColor Red
    exit 1
}

Write-Host ""
Write-Host "==> 推送到 origin/$Branch" -ForegroundColor Cyan
$env:GIT_TERMINAL_PROMPT = "0"
$env:GCM_INTERACTIVE = "never"

git push origin $Branch 2>&1 | Out-Host
if ($LASTEXITCODE -ne 0) {
    Write-Host "直连失败，改用代理 $Proxy 重试..." -ForegroundColor DarkYellow
    git -c "http.proxy=$Proxy" -c "https.proxy=$Proxy" `
        -c "http.sslBackend=openssl" -c "http.version=HTTP/1.1" `
        push origin $Branch 2>&1 | Out-Host
    if ($LASTEXITCODE -ne 0) {
        Write-Host "推送失败：请检查网络或代理端口（当前 $Proxy）。" -ForegroundColor Red
        exit 1
    }
}

Write-Host ""
git log "$Branch" -1 --oneline
Write-Host "推送完成，Vercel 将在 1~2 分钟内自动部署：" -ForegroundColor Green
Write-Host "  https://shirone-five.vercel.app/" -ForegroundColor Green
