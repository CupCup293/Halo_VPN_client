; Деинсталляция Halo: удалить службу Halo Service, если она установлена.
; При обновлении (isUpdated) службу не трогаем — она работает из своей копии в Program Files.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::Exec 'sc.exe query HaloService'
    Pop $0
    ${if} $0 == 0
      ExecShellWait "runas" "$INSTDIR\resources\service\halo-service.exe" "uninstall" SW_HIDE
    ${endIf}
    nsExec::Exec `"$SYSDIR\reg.exe" query "HKLM\SOFTWARE\Halo VPN\Application Protection" /reg:64`
    Pop $0
    ${if} $0 == 0
      StrCpy $1 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
      ${if} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
        StrCpy $1 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
      ${endIf}
      ClearErrors
      ExecShellWait "runas" "$1" `-NoProfile -NonInteractive -Command "$$ErrorActionPreference = 'Stop'; Get-NetFirewallRule -Group 'Halo VPN Application Protection' -PolicyStore PersistentStore -ErrorAction SilentlyContinue | Remove-NetFirewallRule; Remove-Item 'HKLM:\SOFTWARE\Halo VPN\Application Protection'"` SW_HIDE $0
      ${if} ${Errors}
      ${orIf} $0 != 0
        Abort "Не удалось снять правила брандмауэра Halo VPN. Повторите удаление и подтвердите запрос Windows."
      ${endIf}
    ${endIf}
  ${endIf}
!macroend
