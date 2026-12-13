@echo off
echo Starting tchat on http://127.0.0.1:3001 ...
if not exist dist\index.html (
  call npm.cmd run build
)
node dist-server\server\index.js
