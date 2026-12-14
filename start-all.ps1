# Изолированная локальная разработка с синтетическими данными.
$Root = $PSScriptRoot
$env:DATA_POLICY = "RU_STRICT"
$env:RU_APPROVED = ""
$env:TELEGRAM_ENABLED = "false"
function Start-Window($title, $command) {
  Start-Process powershell -ArgumentList "-NoExit", "-Command", "`$Host.UI.RawUI.WindowTitle = '$title'; Set-Location '$Root'; $command"
}

Start-Window "SlotGuard backend :3000" "npm --prefix backend run dev"
Start-Sleep -Seconds 5  # даём ему подняться
Start-Window "SlotGuard admin :5173" "npm --prefix admin run dev"
Start-Window "SlotGuard site :8080" "python -m http.server 8080 --bind 127.0.0.1 --directory site"
Write-Host "Сайт: http://localhost:8080   Админка: http://localhost:5173   API: http://localhost:3000"
