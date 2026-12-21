; Postplant installer hooks (bundle.windows.nsis.installerHooks).
;
; Remember whether a desktop shortcut is wanted, so a reinstall doesn't tick it again and an update
; doesn't put a deleted one back. The choice is kept as "DesktopShortcut" (1 or 0) under the
; installer's own key, Software\<manufacturer>\<product>, which the uninstaller only removes when
; asked to delete the app's data.

; The finish page's checkbox, declared here instead of by Modern UI (which then skips it), so the
; functions below can read and set it.
!define MUI_FINISHPAGE_SHOWREADME_VARIABLES
Var mui.FinishPage.ShowReadme

!macro NSIS_HOOK_PREFINISHPAGE
  !define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW PostplantFinishShow
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE PostplantFinishLeave

  ; Ticked as chosen last time. The first time, ticked if there's a desktop shortcut already.
  Function PostplantFinishShow
    ClearErrors
    ReadRegDWORD $0 SHCTX "${MANUPRODUCTKEY}" "DesktopShortcut"
    ${If} ${Errors}
      StrCpy $0 0
      ${If} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
        StrCpy $0 1
      ${EndIf}
    ${EndIf}
    ${If} $0 = 1
      SendMessage $mui.FinishPage.ShowReadme ${BM_SETCHECK} ${BST_CHECKED} 0
    ${EndIf}
  FunctionEnd

  ; Keeps the choice. Unticked also removes a shortcut left by an earlier install.
  Function PostplantFinishLeave
    SendMessage $mui.FinishPage.ShowReadme ${BM_GETCHECK} 0 0 $0
    ${If} $0 = ${BST_CHECKED}
      WriteRegDWORD SHCTX "${MANUPRODUCTKEY}" "DesktopShortcut" 1
    ${Else}
      WriteRegDWORD SHCTX "${MANUPRODUCTKEY}" "DesktopShortcut" 0
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  FunctionEnd
!macroend

; Silent and passive installs skip the finish page and always make the shortcut: take it away
; again when it was turned off.
!macro NSIS_HOOK_POSTINSTALL
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ClearErrors
    ReadRegDWORD $0 SHCTX "${MANUPRODUCTKEY}" "DesktopShortcut"
    ${IfNot} ${Errors}
    ${AndIf} $0 = 0
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}
!macroend
