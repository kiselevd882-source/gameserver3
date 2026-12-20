# 1. Скопируй этот файл в start.ps1 и впиши свои значения.
# 2. start.ps1 НЕ загружай в GitHub: там токен.
$env:ADMIN_PASSWORD = "придумай_пароль"
$env:GITHUB_REPO    = "твой_логин/название_репозитория"
$env:GITHUB_TOKEN   = "вставь_токен_сюда"
$env:GITHUB_BRANCH  = "main"
node server.js
