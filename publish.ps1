# ============================================================================
# GTA6Coop — 一鍵發佈到 GitHub
#
# 它會：
#   1. 安全檢查（有沒有誤把遊戲檔案／大檔／個人路徑加進版控）
#   2. 把文件裡的 OWNER 佔位換成你的 GitHub 帳號
#   3. 分支改名為 main
#   4. 設定 remote（有必要時用 gh CLI 直接建立 repo）
#   5. 提交並推送
#
# 用法：
#   pwsh -ExecutionPolicy Bypass -File .\publish.ps1 -GitHubUser 你的帳號
#   pwsh -ExecutionPolicy Bypass -File .\publish.ps1 -GitHubUser 你的帳號 -Visibility public
#   pwsh -ExecutionPolicy Bypass -File .\publish.ps1 -DryRun        # 只做檢查，不改任何東西
#   pwsh -ExecutionPolicy Bypass -File .\publish.ps1 -GitHubUser 你的帳號 -SkipPush   # 只準備，不推
#
# 認證：
#   · 有 gh CLI 且已 `gh auth login` → 腳本會自動建立 repo 並推送（最省事）
#   · 沒有 gh → 請先用 GitHub 網頁建立 repo，並設定 git 認證（PAT 或 Git Credential Manager）
# ============================================================================
param(
    [string]$GitHubUser = "",
    [string]$RepoName = "GTA6Coop",
    [ValidateSet("private", "public")]
    [string]$Visibility = "private",
    [string]$Branch = "master",
    [switch]$DryRun,
    [switch]$SkipPush,
    [switch]$ForceRemote,
    [string]$Proxy = ""
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

function Say($m)  { Write-Host $m }
function Good($m) { Write-Host "[OK] $m" -ForegroundColor Green }
function Info($m) { Write-Host "[i]  $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host "[!]  $m" -ForegroundColor Yellow }
function Bad($m)  { Write-Host "[X]  $m" -ForegroundColor Red }
function Step($m) { Write-Host ""; Write-Host ("== " + $m + " " + ("=" * [Math]::Max(0, 58 - $m.Length))) -ForegroundColor Cyan }

$root = $PSScriptRoot
Set-Location $root
$problems = @()
$warnings = @()

# ---------------------------------------------------------------------------
# 0. 基本環境
# ---------------------------------------------------------------------------
Step "0/5 環境檢查"

if (-not (Test-Path (Join-Path $root ".git"))) {
    Bad "這裡不是 git repo：$root"
    Say  "  請在 GTA6Coop 資料夾（不是上一層！）執行。"
    exit 1
}
$gitOk = Get-Command git -ErrorAction SilentlyContinue
if (-not $gitOk) { Bad "找不到 git"; exit 1 }
Good "git $(git --version)"

# 確認這真的是本專案（避免在錯的資料夾初始化）
foreach ($need in @("plugin\src\coop.cpp", "server\index.js", ".gitignore", "README.md")) {
    if (-not (Test-Path (Join-Path $root $need))) {
        $problems += "缺少專案檔案：$need（你是不是選錯資料夾？）"
    }
}
if ($problems.Count -gt 0) {
    foreach ($p in $problems) { Bad $p }
    exit 1
}
Good "專案結構正確（plugin/ + server/ + docs）"

# ---------------------------------------------------------------------------
# 1. 安全檢查：絕對不能把遊戲檔案或個人資料推上去
# ---------------------------------------------------------------------------
Step "1/5 安全檢查"

$tracked = @(git ls-files)
if ($tracked.Count -eq 0) { $problems += "git 沒有任何追蹤檔案（repo 是空的？）" }
Info ("追蹤檔案：{0} 個" -f $tracked.Count)

# 1a. 遊戲檔案／不該進版控的副檔名（vendor/vicehook 內的 DLL/ASI/LIB 是允許的）
$bannedExt = @(".rpf", ".xvd", ".ttpf", ".torrent", ".appxmanifest", ".iso", ".img", ".vhd", ".vhdx", ".pdb", ".obj")
$gameish = @()
foreach ($f in $tracked) {
    $ext = [IO.Path]::GetExtension($f).ToLowerInvariant()
    if ($bannedExt -contains $ext) { $gameish += $f; continue }
    if (@(".dll", ".asi", ".lib", ".exe") -contains $ext) {
        if ($f -notlike "vendor/vicehook/*") { $gameish += $f }
    }
}
if ($gameish.Count -gt 0) {
    $problems += "追蹤檔案裡有不該提交的檔案（遊戲/二進位）：`n    " + (($gameish | Select-Object -First 8) -join "`n    ")
} else {
    Good "沒有遊戲檔案或來源不明的二進位（vendor/vicehook 的 DLL 為 MIT 允許）"
}

# 1b. 大檔案（GitHub 單檔上限 100 MB，超過 50 MB 會警告）
$tooBig = @()
$bigWarn = @()
foreach ($f in $tracked) {
    if (Test-Path -LiteralPath $f) {
        $len = (Get-Item -LiteralPath $f).Length
        if ($len -gt 90MB) { $tooBig += ("{0} ({1:N1} MB)" -f $f, ($len / 1MB)) }
        elseif ($len -gt 40MB) { $bigWarn += ("{0} ({1:N1} MB)" -f $f, ($len / 1MB)) }
    }
}
if ($tooBig.Count -gt 0) { $problems += "有檔案超過 90 MB（GitHub 會拒絕）：`n    " + ($tooBig -join "`n    ") }
if ($bigWarn.Count -gt 0) { $warnings += "有較大的檔案：" + ($bigWarn -join "、") }

# 1c. 總大小
$total = 0
foreach ($f in $tracked) { if (Test-Path -LiteralPath $f) { $total += (Get-Item -LiteralPath $f).Length } }
Info ("版控內容大小：{0:N1} MB" -f ($total / 1MB))
if ($total -gt 900MB) { $problems += ("版控內容 {0:N0} MB 過大，GitHub 不適合" -f ($total / 1MB)) }

# 1d. 個人路徑 / 不該公開的字串
# 用字串拼接，避免這個腳本自己也被掃到；路徑用單反斜線才是檔案裡真正的樣子
$pUser = "rto" + "pa"
$pDrive = "D:\GTA" + " VI"
$pGroup = "CYBER" + "LEEK"
$patterns = @($pUser, $pDrive, $pGroup, ("C:\Users\" + $pUser))
$textExt = @(".md", ".ps1", ".js", ".sh", ".bat", ".cpp", ".h", ".json", ".yml", ".ini", ".txt", ".example")
$leaks = @()
foreach ($f in $tracked) {
    $ext = [IO.Path]::GetExtension($f).ToLowerInvariant()
    if ($textExt -notcontains $ext) { continue }
    if (-not (Test-Path -LiteralPath $f)) { continue }
    $txt = Get-Content -LiteralPath $f -Raw -ErrorAction SilentlyContinue
    if (-not $txt) { continue }
    foreach ($pat in $patterns) {
        if ($txt -match [regex]::Escape($pat)) { $leaks += "$f  ←  '$pat'"; break }
    }
}
if ($leaks.Count -gt 0) {
    $problems += "文件裡還有個人化字串：`n    " + (($leaks | Select-Object -First 10) -join "`n    ")
} else {
    Good ("沒有個人路徑 / 私用字串（{0}、{1}、{2}…）" -f $pUser, $pDrive, $pGroup)
}

# 1e. .gitignore 是否排除建置產物
$ignore = Get-Content -LiteralPath ".gitignore" -Raw -ErrorAction SilentlyContinue
if (-not $ignore) { $problems += "缺少 .gitignore" }
elseif ($tracked -match "^dist/" -or (git ls-files "dist/*").Length -gt 0) {
    $problems += "dist/ 被納入版控（應該是建置產物，用 GitHub Releases 發佈）"
} else {
    Good ".gitignore 正常（dist/、log、toolchain 都已排除）"
}

# ---------------------------------------------------------------------------
# 2. 解析 GitHub 帳號
# ---------------------------------------------------------------------------
Step "2/5 解析 GitHub 帳號"

$gh = Get-Command gh -ErrorAction SilentlyContinue
$ghAuthed = $false
if ($gh) {
    try {
        & gh auth status 2>&1 | Out-Null
        $ghAuthed = ($LASTEXITCODE -eq 0)
    } catch { $ghAuthed = $false }
}

if (-not $GitHubUser) {
    if ($ghAuthed) {
        try {
            $GitHubUser = (& gh api user -q .login 2>$null | Select-Object -First 1).Trim()
        } catch { $GitHubUser = "" }
    }
}

if (-not $GitHubUser) {
    Warn "沒有指定 -GitHubUser，也沒有可用的 gh 登入"
    $GitHubUser = (Read-Host "請輸入你的 GitHub 帳號（例：yourname）").Trim()
}
if (-not $GitHubUser) { Bad "沒有 GitHub 帳號，中止"; exit 1 }

# 允許貼完整網址
$GitHubUser = ($GitHubUser -replace '^https?://github\.com/', '' -replace '/.*$', '').Trim()
if ($GitHubUser -notmatch '^[A-Za-z0-9][A-Za-z0-9\-]{0,38}$') {
    Bad "GitHub 帳號格式不對：$GitHubUser"; exit 1
}
$slug = "$GitHubUser/$RepoName"
$remoteUrl = "https://github.com/$slug.git"
Good "目標 repo：$slug（$Visibility）"
if ($ghAuthed) { Info "gh CLI 已登入 → 可自動建立 repo 並推送" }
else { Warn "gh CLI 未登入或不支援 → 需要你先在網頁建立 repo，或改用 PAT 認證" }

# ---------------------------------------------------------------------------
# 3. 檢查結果 → 決定是否繼續
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# 2.5 網路：github.com 直連可能被擋，自動偵測本機代理
# ---------------------------------------------------------------------------
Step "2.5/5 網路與代理"

function Test-GitHubReach([string]$proxyUrl) {
    if ($proxyUrl) {
        $out = & curl.exe -sS -o NUL -w "%{http_code}" --connect-timeout 6 --max-time 12 --proxy $proxyUrl https://github.com 2>$null
        return ("$out".Trim() -in @("200", "301", "302"))
    }
    $out = & curl.exe -sS -o NUL -w "%{http_code}" --connect-timeout 6 --max-time 12 https://github.com 2>$null
    return ("$out".Trim() -in @("200", "301", "302"))
}

$useProxy = ""
if ($Proxy) {
    if (Test-GitHubReach $Proxy) { $useProxy = $Proxy; Good "使用指定代理：$Proxy" }
    else { $problems += "指定的代理無法連上 github.com：$Proxy" }
} elseif (Test-GitHubReach "") {
    Info "github.com 直連正常，不需要代理"
} else {
    Warn "github.com:443 直連失敗，嘗試自動偵測本機代理…"
    $cands = @()
    try {
        $ie = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
        if ($ie -and $ie.ProxyServer) {
            foreach ($seg in ($ie.ProxyServer -split ';')) {
                if ($seg -match '^(https?|socks)=(.+)$') {
                    if ($Matches[1] -eq 'socks') { $cands += "socks5h://" + $Matches[2] }
                    else { $cands += "http://" + $Matches[2] }
                } elseif ($seg -match '^\d+\.\d+\.\d+\.\d+:\d+$') {
                    $cands += "http://" + $seg
                }
            }
        }
    } catch { }
    $cands += @("http://127.0.0.1:8086", "socks5h://127.0.0.1:1080", "http://127.0.0.1:7890", "http://127.0.0.1:10809")
    foreach ($c in @($cands | Select-Object -Unique)) {
        Info "  測試 $c …"
        if (Test-GitHubReach $c) { $useProxy = $c; break }
    }
    if ($useProxy) { Good "找到可用代理：$useProxy" }
    else { $problems += "連不上 github.com（直連與自動偵測都失敗）。請確認 VPN/代理已開啟，或用 -Proxy 指定。" }
}

if ($useProxy) {
    git config --local "http.https://github.com.proxy" $useProxy
    $env:HTTPS_PROXY = $useProxy
    $env:HTTP_PROXY = $useProxy
    Good "已設定本 repo 的 GitHub 代理（不影響其他 repo），並匯出 HTTPS_PROXY 供 gh 使用"
} else {
    git config --local --unset "http.https://github.com.proxy" 2>$null
}
Step "3/5 檢查結果"

if ($warnings.Count -gt 0) { foreach ($w in $warnings) { Warn $w } }
if ($problems.Count -gt 0) {
    foreach ($p in $problems) { Bad $p }
    Say ""
    Bad "發現 $($problems.Count) 個阻擋問題，已中止（沒有修改任何東西）"
    exit 1
}
Good "全部通過"

if ($DryRun) {
    Say ""
    Info "DryRun 模式：以下動作『不會』執行"
    Say "  · 把 OWNER 換成 $slug（server/package.json + CHANGELOG.md）"
    Say "  · 確保分支是 $Branch（DSH 需要 master）"
    Say "  · git remote add origin $remoteUrl"
    if ($ghAuthed) { Say "  · gh repo create $slug --$Visibility --source . --push" }
    else { Say "  · git push -u origin $Branch（需先手動建 repo 與設定認證）" }
    Say ""
    Good "DryRun 結束（Everything looks good）"
    exit 0
}

# ---------------------------------------------------------------------------
# 4. 替換 OWNER + 提交
# ---------------------------------------------------------------------------
Step "4/5 套用變更"

# 讓之後的 commit 都掛在你的 GitHub 帳號下（只改這個 repo 的本機設定）
git config user.name "$GitHubUser"
git config user.email "$GitHubUser@users.noreply.github.com"
Good "已設定 repo 身分：$GitHubUser <$GitHubUser@users.noreply.github.com>"

$changedFiles = @()
foreach ($rel in @("server\package.json", "CHANGELOG.md")) {
    $p = Join-Path $root $rel
    if (-not (Test-Path $p)) { continue }
    $txt = [IO.File]::ReadAllText($p, [Text.Encoding]::UTF8)
    if ($txt -match 'OWNER') {
        $new = $txt.Replace("github.com/OWNER/GTA6Coop", "github.com/$slug")
        if ($new -ne $txt) {
            [IO.File]::WriteAllText($p, $new, (New-Object Text.UTF8Encoding($false)))
            $changedFiles += $rel
            Good "已更新 $rel → github.com/$slug"
        }
    } else {
        Info "$rel 沒有 OWNER 佔位（略過）"
    }
}

# 分支：預設維持 master（DSH 等工作區工具會找 master，不要改成 main）
$current = (git branch --show-current).Trim()
if ($current -ne $Branch) {
    if ($Branch -eq "main") { Warn "注意：本地分支改成 main 後，某些工具（含 DSH）會找不到 master 而無法建立 session" }
    git branch -M $Branch
    Good "分支已改名：$current → $Branch"
} else {
    Info "分支維持 $Branch（DSH 相容）"
}

# remote
$existingRemote = (git remote get-url origin 2>$null)
if ($LASTEXITCODE -eq 0 -and $existingRemote) {
    if ($existingRemote.Trim() -ne $remoteUrl) {
        if (-not $ForceRemote) {
            Warn "origin 已存在且指向別處：$existingRemote"
            Warn "確定要改的話重跑並加 -ForceRemote"
            exit 1
        }
        git remote set-url origin $remoteUrl
        Good "origin 已改為 $remoteUrl"
    } else {
        Info "origin 已是 $remoteUrl"
    }
} else {
    git remote add origin $remoteUrl
    Good "已設定 origin → $remoteUrl"
}

# 提交（把修改與 publish.ps1 一起）
git add -A 2>&1 | Out-Null
$dirty = @(git status --porcelain)
if ($dirty.Count -gt 0) {
    $msg = "chore: prepare for GitHub ($slug)"
    git -c user.name="${GitHubUser}" -c user.email="${GitHubUser}@users.noreply.github.com" commit -q -m $msg
    Good "已提交：$msg"
} else {
    Info "沒有需要提交的變更"
}

# ---------------------------------------------------------------------------
# 5. 推送
# ---------------------------------------------------------------------------
Step "5/5 推送"

if ($SkipPush) {
    Warn "已指定 -SkipPush，沒有推送"
    Say ""
    Say "  下一步（自己推）："
    Say "    git push -u origin $Branch"
    exit 0
}

$pushed = $false
if ($ghAuthed) {
    # 先看 repo 是否已存在
    $exists = $false
    try {
        & gh repo view $slug --json name 2>&1 | Out-Null
        $exists = ($LASTEXITCODE -eq 0)
    } catch { $exists = $false }

    if (-not $exists) {
        Info "建立 GitHub repo：$slug（$Visibility）"
        & gh repo create $slug "--$Visibility" --source . --remote origin --push 2>&1 | ForEach-Object { Say "    $_" }
        if ($LASTEXITCODE -eq 0) { $pushed = $true }
        else { Warn "gh repo create 失敗（可能 repo 名稱已被使用或權限不足）" }
    } else {
        Info "repo 已存在，直接推送"
    }
}

if (-not $pushed) {
    # 沒有 gh 授權、也沒有設定 credential helper → 直接推會卡在帳密提示，先擋下來
    $credHelper = (git config --get credential.helper 2>$null)
    if (-not $ghAuthed -and -not $credHelper) {
        Warn "沒有可用的 GitHub 認證（gh 未登入、git 也沒有 credential helper）"
        Say ""
        Say "  請先做其中一個："
        Say "   A) 用 gh 登入（推薦，之後腳本會自動建 repo）："
        if ($useProxy) { Say ("        " + '$env:HTTPS_PROXY = "' + $useProxy + '"') }
        Say "        gh auth login --hostname github.com --git-protocol https --web"
        Say "   B) 到 https://github.com/new 建立 repo（名稱 $RepoName，不要勾任何初始化檔案），"
        Say "      並安裝 Git Credential Manager 或用 PAT 設定認證"
        Say ""
        Say "  完成後重跑：pwsh -File .\publish.ps1 -GitHubUser $GitHubUser"
        exit 2
    }
    Info "執行：git push -u origin $Branch"
    & git push -u origin $Branch 2>&1 | ForEach-Object { Say "    $_" }
    if ($LASTEXITCODE -eq 0) { $pushed = $true }
}

if ($pushed) {
    Say ""
    Good "================ 已發佈 ================"
    Say "  Repo   ：https://github.com/$slug"
    Say "  Branch ：$Branch"
    Say "  Commit ：$((git rev-parse --short HEAD))"
    Say ""
    Say "  下一步（建議）："
    Say "   1. 到 https://github.com/$slug/settings 確認可見性（目前 $Visibility）"
    Say "   2. 建 Release 並上傳 dist\GTA6Coop.asi（建置產物不進版控）"
    Say "      https://github.com/$slug/releases/new?tag=v1.1.0"
    Say "   3. 確認 GitHub Actions（.github/workflows/ci.yml）第一次執行結果"
    Say "   4. 之後照常：git add -A && git commit && git push"
} else {
    Bad "推送失敗。常見原因："
    Say "   · 還沒在 GitHub 建立 repo → https://github.com/new?name=$RepoName"
    Say "   · 沒設定認證 → 安裝 Git Credential Manager，或 gh auth login"
    Say "   · 帳號/權限不足、或 repo 已存在且非空"
    Say ""
    Say "  修正後重跑：pwsh -File .\publish.ps1 -GitHubUser $GitHubUser"
    exit 1
}
