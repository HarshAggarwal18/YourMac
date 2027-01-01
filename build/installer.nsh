; Included by electron-builder's NSIS uninstaller (package.json build.nsis.include).
; Runs before the app's files are removed, so the helper is still there.
!macro customUnInstall
  ; Put back whatever YourMac changed in Windows: the taskbar and the screen
  ; space the menu bar and Dock reserved. Does nothing if nothing was changed.
  ; Also runs on an update: the installer has just closed YourMac, and the new
  ; version hides the taskbar again when it starts in desktop mode.
  nsExec::Exec '"$INSTDIR\resources\native\yourmac-helper.exe" --restore'
  Pop $0
  ${ifNot} ${isUpdated}
    ; Remove "Open YourMac when you sign in" (Electron's per-user Run entry).
    ; The installer is per-user only, so HKCU is the person who installed it.
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "YourMac"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "YourMac"
  ${endIf}
!macroend
