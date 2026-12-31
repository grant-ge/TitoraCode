; Offer the browser in Windows Settings without changing the user's default.
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKLM "Software\Classes\TitoraCode.URL" "" "Titora Browser"
  WriteRegStr HKLM "Software\Classes\TitoraCode.URL" "URL Protocol" ""
  WriteRegStr HKLM "Software\Classes\TitoraCode.URL\DefaultIcon" "" "$INSTDIR\titora-desktop.exe,0"
  WriteRegStr HKLM "Software\Classes\TitoraCode.URL\shell\open\command" "" '"$INSTDIR\titora-desktop.exe" --browser "%1"'
  WriteRegStr HKLM "Software\TitoraCode\Capabilities" "ApplicationName" "Titora Browser"
  WriteRegStr HKLM "Software\TitoraCode\Capabilities" "ApplicationDescription" "TitoraCode web browser"
  WriteRegStr HKLM "Software\TitoraCode\Capabilities\URLAssociations" "http" "TitoraCode.URL"
  WriteRegStr HKLM "Software\TitoraCode\Capabilities\URLAssociations" "https" "TitoraCode.URL"
  WriteRegStr HKLM "Software\RegisteredApplications" "Titora Browser" "Software\TitoraCode\Capabilities"
  CreateShortcut "$SMPROGRAMS\Titora Browser.lnk" "$INSTDIR\titora-desktop.exe" "--browser"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegValue HKLM "Software\RegisteredApplications" "Titora Browser"
  DeleteRegKey HKLM "Software\TitoraCode\Capabilities"
  DeleteRegKey HKLM "Software\Classes\TitoraCode.URL"
  Delete "$SMPROGRAMS\Titora Browser.lnk"
!macroend
