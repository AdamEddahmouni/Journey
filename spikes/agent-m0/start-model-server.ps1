param(
  [string]$Model = 'C:\Users\adame\models\gguf\Qwen2.5-VL-3B-Instruct-Q4_K_M.gguf',
  [string]$Mmproj = 'C:\Users\adame\models\gguf\mmproj-Qwen2.5-VL-3B-Instruct-Q8_0.gguf',
  [int]$Port = 8080
)
$server = 'C:\Users\adame\tools\llama.cpp\b13638-vulkan\llama-server.exe'
$existing = Get-Process llama-server -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $server }
if ($existing) { "already running: $($existing.Id -join ', ')"; exit 0 }
$p = Start-Process -FilePath $server -ArgumentList @(
  '-m', $Model,
  '--mmproj', $Mmproj,
  '--host', '127.0.0.1',
  '--port', $Port,
  '-c', '8192',
  '-ngl', '99'
) -PassThru -RedirectStandardOutput model-server.log -RedirectStandardError model-server-err.log -WindowStyle Hidden
"started llama-server pid $($p.Id) on port $Port"
