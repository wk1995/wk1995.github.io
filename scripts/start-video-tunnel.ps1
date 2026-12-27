param(
  [ValidateSet("cloudflare", "cpolar")]
  [string]$Provider = "cloudflare",
  [int]$Port = 8024,
  [string]$Origin = "https://wk1995.github.io",
  [string]$Protocol = "http2",
  [string]$CpolarToken = "",
  [int]$TunnelAttempts = 3,
  [switch]$NoCommit,
  [switch]$NoPush
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

function Write-Step([string]$Message) {
  Write-Host "[WK1995] $Message"
}

function Show-LogTail([string]$Path, [int]$Lines = 15) {
  if (Test-Path $Path) {
    Get-Content $Path -Tail $Lines -ErrorAction SilentlyContinue | ForEach-Object {
      Write-Host "    $_"
    }
  }
}

# Windows 上部分代理软件会同时设置 HTTPS_PROXY 与 https_proxy，
# PowerShell 5.1 的 Start-Process 遇到大小写重复的环境变量会直接报错，这里先合并去重。
function Repair-DuplicateEnvironmentVariables {
  $all = [Environment]::GetEnvironmentVariables()
  $groups = $all.Keys | Group-Object { $_.ToLowerInvariant() }
  foreach ($group in $groups) {
    if ($group.Count -le 1) {
      continue
    }
    $names = @($group.Group)
    $preferred = $names | Where-Object { $_ -ceq $_.ToUpperInvariant() } | Select-Object -First 1
    if (-not $preferred) {
      $preferred = $names[0]
    }
    $value = $all[$preferred]
    foreach ($name in $names) {
      [Environment]::SetEnvironmentVariable($name, $null, "Process")
    }
    [Environment]::SetEnvironmentVariable($preferred, $value, "Process")
  }
}

function Show-CpolarAuthHint {
  Write-Host "[WK1995] cpolar 需要先登录授权："
  Write-Host "    1. 注册并登录 https://www.cpolar.com/ ，在后台「验证」页面复制 authtoken；"
  Write-Host "    2. 执行：cpolar authtoken <你的token>"
  Write-Host "    3. 重新运行：scripts\start-video-tunnel.cmd -Provider cpolar"
  Write-Host "[WK1995] 也可以直接传参：scripts\start-video-tunnel.cmd -Provider cpolar -CpolarToken <你的token>"
}

Write-Step "检查依赖（隧道提供方：$Provider）..."

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "[WK1995] 未找到 Node.js，请先安装 LTS 版本后重开终端：https://nodejs.org/"
  exit 1
}
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Host "[WK1995] 未找到 git，请先安装 Git for Windows。"
  exit 1
}

if ($Provider -eq "cloudflare") {
  $tunnelCommand = "cloudflared"
  $urlPattern = "https://[a-z0-9-]+\.trycloudflare\.com"
  if (-not (Get-Command cloudflared -ErrorAction SilentlyContinue)) {
    Write-Host "[WK1995] 未找到 cloudflared，请先执行：winget install --id Cloudflare.cloudflared"
    Write-Host "[WK1995] 安装后需要重新打开终端（让 PATH 生效）再运行本脚本。"
    exit 1
  }
} else {
  $tunnelCommand = "cpolar"
  $urlPattern = "https://[a-z0-9-]+(?:\.[a-z0-9-]+)*\.cpolar\.(?:top|cn|io)"
  if (-not (Get-Command cpolar -ErrorAction SilentlyContinue)) {
    Write-Host "[WK1995] 未找到 cpolar，请先安装："
    Write-Host "    1. 打开 https://www.cpolar.com/download 下载 Windows 版并解压；"
    Write-Host "    2. 把解压目录加入 PATH（或把 cpolar.exe 复制到已在 PATH 中的目录）；"
    Write-Host "    3. 打开新终端执行：cpolar authtoken <你的token>；"
    Write-Host "    4. 重新运行本脚本。"
    exit 1
  }
}

Repair-DuplicateEnvironmentVariables

if ($Provider -eq "cpolar" -and $CpolarToken) {
  Write-Step "写入 cpolar authtoken..."
  & cpolar authtoken $CpolarToken | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Write-Host "[WK1995] cpolar authtoken 执行失败，请检查 token 是否正确。"
    exit 1
  }
}

$envConfig = Join-Path $RepoRoot ".video-resolver-env.json"
if (-not (Test-Path $envConfig)) {
  $nodeVersion = (& node -v).Trim()
  $config = @{
    configured = $true
    platform   = "video"
    node       = $nodeVersion
    updated_at = (Get-Date).ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
  } | ConvertTo-Json
  Set-Content -Path $envConfig -Value $config -Encoding UTF8
  Write-Step "已生成 .video-resolver-env.json（本地解析环境标记）"
}

$serverOut = Join-Path $RepoRoot "preview-tunnel-server.log"
$serverErr = Join-Path $RepoRoot "preview-tunnel-server.err.log"
$tunnelOut = Join-Path $RepoRoot "preview-tunnel-$Provider.log"
$tunnelErr = Join-Path $RepoRoot "preview-tunnel-$Provider.err.log"
foreach ($log in @($serverOut, $serverErr, $tunnelOut, $tunnelErr)) {
  Remove-Item $log -ErrorAction SilentlyContinue
}

$server = $null
$tunnelProc = $null

try {
  Write-Step "启动本机解析服务（端口 $Port，允许来源 $Origin）..."
  $env:ALLOWED_ORIGINS = $Origin
  $env:PORT = "$Port"
  $server = Start-Process -FilePath "node" `
    -ArgumentList @("scripts\video-resolver-server.cjs") `
    -WorkingDirectory $RepoRoot `
    -PassThru -WindowStyle Hidden `
    -RedirectStandardOutput $serverOut -RedirectStandardError $serverErr

  $ready = $false
  for ($i = 0; $i -lt 40; $i++) {
    try {
      $probe = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/video/env" -UseBasicParsing -TimeoutSec 2
      if ($probe.StatusCode -eq 200) {
        $ready = $true
        break
      }
    } catch {
      # 服务尚未就绪，继续等待
    }
    if ($server.HasExited) {
      break
    }
    Start-Sleep -Milliseconds 300
  }

  if (-not $ready) {
    Write-Host "[WK1995] 本机解析服务启动失败，日志如下："
    Show-LogTail $serverErr
    Show-LogTail $serverOut
    exit 1
  }

  if ($Provider -eq "cloudflare") {
    $tunnelArgs = @(
      "tunnel",
      "--url", "http://127.0.0.1:$Port",
      "--no-autoupdate",
      "--protocol", $Protocol
    )
  } else {
    $tunnelArgs = @("http", "$Port")
  }

  $tunnelUrl = $null
  $rateLimited = $false
  $attempt = 0

  while ($attempt -lt $TunnelAttempts -and -not $tunnelUrl) {
    $attempt += 1
    if ($attempt -eq 1) {
      if ($Provider -eq "cloudflare") {
        Write-Step "启动 Cloudflare 临时隧道（协议 $Protocol）..."
      } else {
        Write-Step "启动 cpolar 隧道（免费版约 1Mbps，域名 24 小时内会变化）..."
      }
    } else {
      Write-Step "第 $attempt/$TunnelAttempts 次重试创建隧道..."
    }

    Remove-Item $tunnelOut, $tunnelErr -ErrorAction SilentlyContinue
    $tunnelProc = Start-Process -FilePath $tunnelCommand `
      -ArgumentList $tunnelArgs `
      -WorkingDirectory $RepoRoot `
      -PassThru -WindowStyle Hidden `
      -RedirectStandardOutput $tunnelOut -RedirectStandardError $tunnelErr

    for ($i = 0; $i -lt 120; $i++) {
      foreach ($log in @($tunnelErr, $tunnelOut)) {
        if (Test-Path $log) {
          $text = Get-Content $log -Raw -ErrorAction SilentlyContinue
          if ($text) {
            $match = [regex]::Match($text, $urlPattern)
            if ($match.Success) {
              $tunnelUrl = $match.Value
              break
            }
          }
        }
      }
      if ($tunnelUrl) {
        break
      }
      if ($tunnelProc.HasExited) {
        break
      }
      Start-Sleep -Milliseconds 500
    }

    if ($tunnelUrl) {
      break
    }

    $tunnelLogText = ""
    foreach ($log in @($tunnelErr, $tunnelOut)) {
      if (Test-Path $log) {
        $tunnelLogText += (Get-Content $log -Raw -ErrorAction SilentlyContinue)
      }
    }
    if ($tunnelProc -and -not $tunnelProc.HasExited) {
      Stop-Process -Id $tunnelProc.Id -Force -ErrorAction SilentlyContinue
    }
    $tunnelProc = $null

    if ($Provider -eq "cloudflare" -and $tunnelLogText -match "status\s*429|429") {
      $rateLimited = $true
      if ($attempt -lt $TunnelAttempts) {
        $waitSeconds = 15 * $attempt
        Write-Step "Cloudflare 返回 429（匿名隧道创建被限流），$waitSeconds 秒后重试..."
        Start-Sleep -Seconds $waitSeconds
      }
    } else {
      Write-Host "[WK1995] 未能从 $tunnelCommand 输出中解析到隧道地址，日志如下："
      Show-LogTail $tunnelErr
      Show-LogTail $tunnelOut
      if ($Provider -eq "cpolar") {
        if ($tunnelLogText -match "authtoken|4018|unauthorized|未登录|token") {
          Show-CpolarAuthHint
        } else {
          Write-Host "[WK1995] 请检查："
          Write-Host "    1. cpolar 是否已完成授权（cpolar authtoken <token>）；"
          Write-Host "    2. 免费版同时只允许 1 条隧道，是否已有其他 cpolar 进程在运行；"
          Write-Host "    3. 日志文件：preview-tunnel-cpolar*.log"
        }
      }
      exit 1
    }
  }

  if (-not $tunnelUrl) {
    if ($rateLimited) {
      Write-Host "[WK1995] Cloudflare 匿名隧道（trycloudflare.com）被限流（HTTP 429），已重试 $TunnelAttempts 次仍失败。"
      Write-Host "[WK1995] 这不是脚本问题：Cloudflare 按出口 IP 限制匿名隧道创建频率，国内运营商共享出口 IP 时更容易触发。"
      Write-Host "[WK1995] 可尝试："
      Write-Host "    1. 等几分钟后重新运行本脚本；"
      Write-Host "    2. 换一个网络出口（例如手机热点）再运行；"
      Write-Host "    3. 改用 cpolar：scripts\start-video-tunnel.cmd -Provider cpolar（国内节点，免费版约 1Mbps）。"
      Write-Host "[WK1995] 本机解析服务已自动关闭。"
    } else {
      Write-Host "[WK1995] 隧道创建失败，日志如下："
      Show-LogTail $tunnelErr
      Show-LogTail $tunnelOut
    }
    exit 1
  }

  Write-Step "隧道地址：$tunnelUrl"

  # 验证隧道是否可达：请求应落到本机解析服务并返回带 status 字段的 JSON
  $reachable = $false
  for ($i = 0; $i -lt 4; $i++) {
    try {
      $probeResp = Invoke-WebRequest -Uri $tunnelUrl `
        -Method Post `
        -Body '{"shareText":"probe"}' `
        -ContentType "application/json" `
        -Headers @{ Origin = $Origin } `
        -UseBasicParsing -TimeoutSec 6
      if ($probeResp.Content -match '"status"') {
        $reachable = $true
        break
      }
    } catch {
      $response = $_.Exception.Response
      if ($response) {
        try {
          $reader = New-Object System.IO.StreamReader($response.GetResponseStream())
          $body = $reader.ReadToEnd()
          $reader.Close()
          if ($body -match '"status"') {
            $reachable = $true
            break
          }
        } catch {
          # 读取响应体失败，继续重试
        }
      }
      Start-Sleep -Seconds 2
    }
  }
  if ($reachable) {
    Write-Step "隧道连通性验证通过"
  } else {
    Write-Step "警告：本机暂时访问不到隧道地址（可能返回的是隧道服务的默认页或网络波动），配置仍会写入，请稍后用手机实测"
  }

  $configPath = Join-Path $RepoRoot "assets\video-resolver-config.js"
  $content = [System.IO.File]::ReadAllText($configPath, [System.Text.Encoding]::UTF8)
  $pattern = '(?m)(var PUBLIC_VIDEO_RESOLVER = ")[^"]*(";)'
  if (-not [regex]::IsMatch($content, $pattern)) {
    Write-Host "[WK1995] 未在 assets\video-resolver-config.js 中找到 PUBLIC_VIDEO_RESOLVER，请检查文件格式。"
    exit 1
  }
  $updated = [regex]::Replace($content, $pattern, {
      param($m)
      $m.Groups[1].Value + $tunnelUrl + $m.Groups[2].Value
    })

  if ($updated -ne $content) {
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($configPath, $updated, $utf8NoBom)
    Write-Step "已写入 assets/video-resolver-config.js"
  } else {
    Write-Step "配置中的隧道地址未变化，跳过写入"
  }

  if (-not $NoCommit) {
    $branch = (& git -C $RepoRoot rev-parse --abbrev-ref HEAD).Trim()
    $status = & git -C $RepoRoot status --porcelain -- assets/video-resolver-config.js
    if ($status) {
      & git -C $RepoRoot add -- assets/video-resolver-config.js
      & git -C $RepoRoot commit -m "chore(video): 更新视频解析隧道地址" -- assets/video-resolver-config.js | Out-Host
      if ($LASTEXITCODE -ne 0) {
        Write-Step "git commit 失败，请手动检查后提交"
      } elseif (-not $NoPush) {
        Write-Step "推送分支 $branch ..."
        & git -C $RepoRoot push | Out-Host
        if ($LASTEXITCODE -ne 0) {
          Write-Step "git push 失败，请手动执行：git push origin $branch"
        } else {
          Write-Step "已推送，GitHub Pages 部署完成后生效（通常 1~2 分钟）"
        }
      }
    } else {
      Write-Step "配置无变更，无需提交"
    }
  }

  Write-Host ""
  Write-Host "  隧道提供方   : $Provider"
  Write-Host "  本机解析服务 : http://127.0.0.1:$Port/video/"
  Write-Host "  公网隧道地址 : $tunnelUrl"
  Write-Host "  日志文件     : preview-tunnel-server*.log / preview-tunnel-$Provider*.log"
  if ($Provider -eq "cpolar") {
    Write-Host "  注意         : cpolar 免费版约 1Mbps，随机域名每 24 小时变化一次，失效后重新运行本脚本"
  } else {
    Write-Host "  注意         : 临时隧道地址重启后会变化，需要重新运行本脚本"
  }
  Write-Host "  按 Ctrl+C 停止服务并关闭隧道"
  Write-Host ""

  while (-not $tunnelProc.HasExited) {
    Start-Sleep -Seconds 2
  }
  Write-Step "$tunnelCommand 已退出，隧道已关闭（日志见 preview-tunnel-$Provider*.log）"
}
finally {
  foreach ($proc in @($tunnelProc, $server)) {
    if ($proc -and -not $proc.HasExited) {
      Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    }
  }
}
