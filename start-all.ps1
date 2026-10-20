# Запуск всей системы локально одной командой (каждый компонент — в своём окне PowerShell):
#   backend :3000, админка :5173, сайт :8080, клиентский Telegram-бот и туннель ngrok для VK-бота.
#
# VK присылает сообщения на вебхук, поэтому нужен публичный адрес. Постоянный бесплатный домен
# ngrok ниже уже вписан в Callback API сообщества — после перезапуска ничего во ВКонтакте менять
# не нужно. Если домен поменяется, исправьте $NgrokDomain и адрес в Callback API.
#
# Запуск:  powershell -ExecutionPolicy Bypass -File .\start-all.ps1

$NgrokDomain = "pardon-panoramic-outline.ngrok-free.dev"
$Root = $PSScriptRoot

$ngrok = (Get-Command ngrok -ErrorAction SilentlyContinue).Source
if (-not $ngrok) {
  $ngrok = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Recurse -Filter ngrok.exe -ErrorAction SilentlyContinue |
    Select-Object -First 1 -ExpandProperty FullName
}

function Start-Window($title, $command) {
  Start-Process powershell -ArgumentList "-NoExit", "-Command", "`$Host.UI.RawUI.WindowTitle = '$title'; Set-Location '$Root'; $command"
}

Start-Window "SlotGuard backend :3000" "npm --prefix backend run dev"
Start-Sleep -Seconds 5  # бот и туннель обращаются к бэкенду — даём ему подняться
Start-Window "SlotGuard admin :5173" "npm --prefix admin run dev"
Start-Window "SlotGuard site :8080" "npx -y http-server site -a 127.0.0.1 -p 8080 -c-1"
Start-Window "SlotGuard Telegram bot" "npm --prefix backend run bot:client"

if ($ngrok) {
  Start-Window "SlotGuard ngrok (VK webhook)" "& '$ngrok' http --url=https://$NgrokDomain 3000"
  Write-Host "VK webhook: https://$NgrokDomain/webhook/vk"
} else {
  Write-Warning "ngrok не найден — VK-бот не получит сообщения. Установите: winget install ngrok.ngrok"
}

Write-Host "Сайт: http://localhost:8080   Админка: http://localhost:5173   API: http://localhost:3000"
