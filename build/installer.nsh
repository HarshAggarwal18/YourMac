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

    ; Deep theme (Windhawk, docs/deep-theme.md): if YourMac set it up, offer
    ; to undo it. The helper's runner removes YourMac's mods, puts back the
    ; settings of mods that were already there, and uninstalls Windhawk only
    ; if YourMac installed it. It needs one administrator prompt; if that is
    ; declined (or the uninstall is silent), Windhawk stays and can be removed
    ; in Windows Settings > Apps > Installed apps.
    Push $R0
    Push $R1
    ReadEnvStr $R0 PROGRAMDATA
    ${if} $R0 != ""
    ${andIf} ${FileExists} "$R0\YourMac\deep-theme\journal.json"
    ${andIf} ${FileExists} "$INSTDIR\resources\native\yourmac-helper.exe"
    ${andIf} ${Cmd} `MessageBox MB_YESNO|MB_ICONQUESTION "YourMac also set up Deep theme (Windhawk). Remove it too?$\r$\n$\r$\nWindows will ask for administrator permission once. If you choose No, Windhawk stays installed and you can remove it later in Windows Settings > Apps > Installed apps." /SD IDNO IDYES`
      ClearErrors
      FileOpen $R1 "$TEMP\yourmac-deep-theme-uninstall.json" w
      ${ifNot} ${Errors}
        FileWrite $R1 '{"schema":1,"action":"uninstall","nonce":"uninstaller"}'
        FileClose $R1
        ; Waits for the runner. A declined prompt sets the error flag and
        ; changes nothing.
        ExecShellWait "runas" "$INSTDIR\resources\native\yourmac-helper.exe" '--deep-theme "$TEMP\yourmac-deep-theme-uninstall.json" --result "$R0\YourMac\deep-theme\uninstall-result.json"' SW_HIDE
        Delete "$TEMP\yourmac-deep-theme-uninstall.json"
      ${endIf}
    ${endIf}
    Pop $R1
    Pop $R0
  ${endIf}
!macroend
