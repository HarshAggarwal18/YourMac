; Included by electron-builder's NSIS uninstaller (package.json build.nsis.include).
; Runs before the app's files are removed, so the helper is still there.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ; Put back whatever YourMac changed in Windows: the taskbar and the screen
    ; space the menu bar and Dock reserved. Does nothing if nothing was changed.
    nsExec::Exec '"$INSTDIR\resources\native\yourmac-helper.exe" --restore'
    Pop $0
    ; Remove "Open YourMac when you sign in" (Electron's per-user Run entry).
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "YourMac"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "YourMac"
  ${endIf}
!macroend
