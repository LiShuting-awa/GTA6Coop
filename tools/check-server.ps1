# GTA6Coop 伺服器連線檢查（朋友端用；只需要 Windows 內建 PowerShell，不用裝 Node）
#
# 用途：進遊戲前先確認「你的電腦到伺服器」這條 UDP 路能通、密碼對不對。
#       省得開遊戲等兩分鐘才發現連不上。
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File .\check-server.ps1 -Server 1.2.3.4 -Port 24888
#   powershell -ExecutionPolicy Bypass -File .\check-server.ps1 -Server 1.2.3.4 -Password 你的密碼
param(
    [Parameter(Mandatory=$true)][string]$Server,
    [int]$Port = 24888,
    [string]$Password = "",
    [string]$PlayerName = "檢查",
    [int]$TimeoutMs = 1500,
    [int]$Retries = 3
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

function Good($m) { Write-Host "[OK] $m" -ForegroundColor Green }
function Bad($m)  { Write-Host "[X]  $m" -ForegroundColor Red }
function Info($m) { Write-Host "[i]  $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host "[!]  $m" -ForegroundColor Yellow }

function Get-Fnv1a32([string]$s) {
    # 注意：PowerShell 的 0xFFFFFFFF 是 Int32 的 -1，不能拿來當遮罩；
    # 一定要用 [uint64]4294967295。
    $mask = [uint64]4294967295
    $h = [uint64]2166136261
    foreach ($b in [Text.Encoding]::UTF8.GetBytes($s)) {
        $h = $h -bxor ([uint64]$b)
        $h = ($h * [uint64]16777619) -band $mask
    }
    return [uint32]$h
}

function New-List { return ,([System.Collections.Generic.List[byte]]::new()) }

function Add-U8 ($l, [byte]$v)   { $l.Add($v) }
function Add-U16 ($l, [uint16]$v){ foreach ($b in [BitConverter]::GetBytes($v))  { $l.Add($b) } }
function Add-U32 ($l, [uint32]$v){ foreach ($b in [BitConverter]::GetBytes($v))  { $l.Add($b) } }
function Add-U64 ($l, [uint64]$v){ foreach ($b in [BitConverter]::GetBytes($v))  { $l.Add($b) } }

function New-Packet([byte]$type, [scriptblock]$body) {
    $l = New-List
    Add-U32 $l ([uint32]0x50433647)   # magic "G6CP"
    Add-U8  $l ([byte]2)              # version（G6CP v2）
    Add-U8  $l $type
    Add-U16 $l ([uint16]0)
    if ($body) { & $body $l }
    return ,$l.ToArray()
}

Write-Host ""
Write-Host "GTA6Coop 伺服器連線檢查" -ForegroundColor White
Info "目標：${Server}:${Port}（UDP）"
if ($Password) { Info "密碼：已提供" } else { Info "密碼：無" }
Write-Host ""

# ---- HELLO ----
$nameBytes = [Text.Encoding]::UTF8.GetBytes($PlayerName)
if ($nameBytes.Length -gt 24) { $nameBytes = $nameBytes[0..23] }
$pwHash = if ($Password) { Get-Fnv1a32 $Password } else { [uint32]0 }
$nonce = [uint32](Get-Random -Minimum 1 -Maximum 2147483647)

$hello = New-Packet 0x01 {
    param($l)
    Add-U32 $l $nonce
    Add-U32 $l $pwHash
    Add-U8  $l ([byte]$nameBytes.Length)
    foreach ($b in $nameBytes) { $l.Add($b) }
    Add-U64 $l ([uint64]0)   # modelKey
    Add-U8  $l ([byte]1)     # wantSync
}

# ---- 位址解析（支援 IPv4 / IPv6 / 主機名）----
$hostOnly = $Server.Trim()
if ($hostOnly.StartsWith('[') -and $hostOnly.EndsWith(']')) { $hostOnly = $hostOnly.Substring(1, $hostOnly.Length - 2) }
$resolveTimer = [Diagnostics.Stopwatch]::StartNew()
try {
    if ($hostOnly.Contains(':')) {
        $ip = [System.Net.IPAddress]::Parse($hostOnly)
    } else {
        $ip = $null
        $all = @([System.Net.Dns]::GetHostAddresses($hostOnly))
        $ip = @($all | Where-Object { $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork }) | Select-Object -First 1
        if (-not $ip) { $ip = @($all | Select-Object -First 1) }
        if (-not $ip) { throw "解析不到任何位址" }
    }
    $udp = New-Object System.Net.Sockets.UdpClient($ip.AddressFamily)
} catch {
    Bad ("無法解析或連線到 {0}：{1}" -f $Server, $_.Exception.Message)
    Info "檢查：IP 有沒有打錯？伺服器有沒有開？"
    exit 2
}
try {
    $udp.Client.ReceiveTimeout = $TimeoutMs
    $udp.Client.SendTimeout = $TimeoutMs
    try {
        $udp.Connect($ip, $Port)
    } catch {
        Bad "無法連線到 $($ip):$Port：$($_.Exception.Message)"
        exit 2
    }
    $resolveTimer.Stop()
    Good ("位址解析 + socket 建立：{0} ms（{1}）" -f $resolveTimer.ElapsedMilliseconds, $ip.AddressFamily)

    $answer = $null
    $rtt = 0
    $endpoint = $null
    for ($i = 1; $i -le $Retries; $i++) {
        $sw = [Diagnostics.Stopwatch]::StartNew()
        try {
            [void]$udp.Send($hello, $hello.Length)
            $remote = New-Object System.Net.IPEndPoint ([System.Net.IPAddress]::Any), 0
            $data = $udp.Receive([ref]$remote)
        } catch {
            $sw.Stop()
            Warn ("第 {0}/{1} 次沒有回應（{2} ms）" -f $i, $Retries, $sw.ElapsedMilliseconds)
            continue
        }
        $sw.Stop()
        $rtt = $sw.ElapsedMilliseconds
        $answer = $data
        break
    }

    if (-not $answer) {
        Bad "伺服器沒有回應（重試 $Retries 次）"
        Write-Host ""
        Warn "可能原因（依機率排序）："
        Write-Host "   1. 雲廠商「安全組 / 防火牆」沒開 UDP $Port"
        Write-Host "   2. 伺服器沒在跑（在伺服器上： sudo journalctl -u gta6coop -n 30）"
        Write-Host "   3. IP 或 Port 打錯"
        Write-Host "   4. 你所在網路（公司/學校/部分行動網路）擋 UDP 對外連線"
        Write-Host "      → 換手機熱點再試一次，就能判斷是不是網路環境問題"
        exit 1
    }

    # ---- 解析回應 ----
    if ($answer.Length -lt 8) { Bad "回應太短（$($answer.Length) bytes），不是 G6CP 封包"; exit 1 }
    $magic = [BitConverter]::ToUInt32($answer, 0)
    if ($magic -ne 0x50433647) { Bad "回應不是 G6CP 協定（magic 不符）"; exit 1 }
    $ver = $answer[4]
    $type = $answer[5]
    if ($ver -ne 2) { Bad "協定版本不符：伺服器 v$ver，客戶端 v2"; exit 3 }

    switch ($type) {
        0x02 {
            $playerId  = [BitConverter]::ToUInt32($answer, 8)
            $sessionId = [BitConverter]::ToUInt32($answer, 12)
            $serverTime= [BitConverter]::ToUInt64($answer, 16)
            $maxPlayers= $answer[24]
            $count     = $answer[25]
            $hz        = [BitConverter]::ToUInt16($answer, 26)

            Good "伺服器有回應！"
            Write-Host ""
            Write-Host "  ── 連線結果 ──────────────────────────"
            Write-Host ("  往返延遲 RTT   : {0} ms" -f $rtt) -ForegroundColor $(if ($rtt -lt 50) { "Green" } elseif ($rtt -lt 120) { "Yellow" } else { "Red" })
            Write-Host ("  你的 playerId  : {0}" -f $playerId)
            Write-Host ("  線上人數       : {0} / {1}" -f $count, $maxPlayers)
            Write-Host ("  快照頻率       : {0} Hz" -f $hz)
            Write-Host ("  伺服器 session : 0x{0:X8}" -f $sessionId)
            Write-Host "  ──────────────────────────────────────"
            Write-Host ""
            Good "可以進遊戲了！啟動 LARP 後左上角會出現 GTA6Coop 面板。"
            if ($rtt -gt 120) { Warn "延遲偏高（>120 ms）。聯機位置更新會比較頓，考慮換更近的區域開伺服器。" }
        }
        0x03 {
            $reason = $answer[8]
            $msgLen = $answer[9]
            $msg = ""
            if ($answer.Length -ge 10 + $msgLen) {
                $msg = [Text.Encoding]::UTF8.GetString($answer, 10, $msgLen)
            }
            $reasonText = switch ($reason) {
                1 { "伺服器滿了" }
                2 { "協定版本不符" }
                3 { "密碼錯誤" }
                4 { "暱稱不合法" }
                5 { "被踢 / 黑名單" }
                default { "其他原因" }
            }
            Bad "伺服器拒絕連線：$reasonText（$msg）"
            if ($reason -eq 3) { Info "檢查 GTA6Coop.ini 的 password，或啟動參數 --password 是否一致。" }
            if ($reason -eq 1) { Info "等人少一點，或請伺服器主人把 MAX_PLAYERS 調高。" }
            exit 4
        }
        default {
            Bad ("收到未預期的封包型別 0x{0:X2}" -f $type)
            exit 1
        }
    }

    # ---- 禮貌地說再見（避免伺服器留一個 6 秒的幽靈玩家）----
    try {
        $bye = New-Packet 0x06 { param($l) Add-U32 $l ([uint32]$playerId) }
        [void]$udp.Send($bye, $bye.Length)
    } catch { }
    exit 0
}
finally {
    try { $udp.Close(); $udp.Dispose() } catch { }
}
