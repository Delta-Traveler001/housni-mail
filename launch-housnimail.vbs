Option Explicit
Dim shell
' The real app lives on Cloudflare, so the desktop shortcut opens the deployed
' dashboard. legacy/launcher.mjs and legacy/server.mjs stay for local development only.
Set shell = CreateObject("WScript.Shell")
shell.Run "rundll32.exe url.dll,FileProtocolHandler https://clairmail.clairmail-tracker.workers.dev/", 0, False
