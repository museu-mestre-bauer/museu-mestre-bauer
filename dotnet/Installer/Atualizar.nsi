Unicode true
!include "MUI2.nsh"
!include "x64.nsh"
!include "LogicLib.nsh"

Name "Atualização do Museu Mestre Bauer"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\Museu Mestre Bauer\"
InstallButtonText "Atualizar"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ShowInstDetails show
BrandingText "Museu Mestre Bauer"

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Atualizar o catálogo do Museu Mestre Bauer"
!define MUI_WELCOMEPAGE_TEXT "Este assistente aplica o novo visual à versão Windows em C#/.NET.$\r$\n$\r$\nFeche o catálogo e selecione a pasta onde você extraiu a versão anterior. O acervo, as fotos e os anexos continuam na pasta de dados que você já utiliza."
!define MUI_DIRECTORYPAGE_TEXT_TOP "Selecione a pasta que já contém MuseuMestreBauer.exe da versão C#/.NET."
!define MUI_DIRECTORYPAGE_VERIFYONLEAVE
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE VerifyDirectory
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Atualização concluída"
!define MUI_FINISHPAGE_TEXT "Abra o catálogo pelo mesmo executável ou atalho de antes. Se você já usava um caminho de dados personalizado, continue usando o mesmo atalho."
!define MUI_FINISHPAGE_NOAUTOCLOSE
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "PortugueseBR"

Var stage
Var changedServer
Var changedApp
Var alreadyUpdated
Var compareLeft
Var compareRight
Var matches
Var updaterLock

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Este pacote requer o Windows de 64 bits."
    Abort
  ${EndIf}
  System::Call 'kernel32::CreateMutexW(p 0, i 1, w "Local\MuseuMestreBauer-Atualizador") p .r0 ?e'
  Pop $1
  StrCpy $updaterLock $0
  ${If} $updaterLock P= 0
  ${OrIf} $1 = 183
    MessageBox MB_ICONSTOP "Feche a outra janela de atualização antes de continuar."
    Abort
  ${EndIf}
  IfFileExists "$EXEDIR\MuseuMestreBauer.exe" 0 +2
    StrCpy $INSTDIR "$EXEDIR"

  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=anterior-servidor.dll "${PREVIOUS}\Acervo.Server.dll"
  File /oname=anterior-aplicativo.dll "${PREVIOUS}\MuseuMestreBauer.dll"
  File /oname=novo-servidor.dll "${UPDATED}\Acervo.Server.dll"
  File /oname=novo-aplicativo.dll "${UPDATED}\MuseuMestreBauer.dll"
FunctionEnd

Function VerifyDirectory
  IfFileExists "$INSTDIR\MuseuMestreBauer.exe" 0 incompatible
  IfFileExists "$INSTDIR\MuseuMestreBauer.runtimeconfig.json" 0 incompatible
  IfFileExists "$INSTDIR\coreclr.dll" 0 incompatible
  IfFileExists "$INSTDIR\WebView2Loader.dll" 0 incompatible
  FindWindow $0 "" "Acervo | Museu Mestre Bauer"
  ${If} $0 P<> 0
    MessageBox MB_ICONEXCLAMATION "Feche o catálogo antes de atualizar."
    Abort
  ${EndIf}
  Call CheckVersions
  ${If} $matches = 1
    Return
  ${EndIf}
incompatible:
  MessageBox MB_ICONEXCLAMATION "A pasta selecionada precisa conter a versão anterior em C#/.NET compatível ou a edição já atualizada. Escolha a pasta extraída do ZIP Windows em C#/.NET."
  Abort
FunctionEnd

; Compara os dois arquivos com os binários conhecidos do pacote. Também
; aceita uma atualização interrompida se ambos os arquivos forem identificáveis.
Function CheckVersions
  StrCpy $alreadyUpdated 1
  StrCpy $compareLeft "$INSTDIR\Acervo.Server.dll"
  StrCpy $compareRight "$PLUGINSDIR\novo-servidor.dll"
  Call CompareFiles
  ${If} $matches = 0
    StrCpy $alreadyUpdated 0
    StrCpy $compareRight "$PLUGINSDIR\anterior-servidor.dll"
    Call CompareFiles
    ${If} $matches = 0
      Return
    ${EndIf}
  ${EndIf}
  StrCpy $compareLeft "$INSTDIR\MuseuMestreBauer.dll"
  StrCpy $compareRight "$PLUGINSDIR\novo-aplicativo.dll"
  Call CompareFiles
  ${If} $matches = 0
    StrCpy $alreadyUpdated 0
    StrCpy $compareRight "$PLUGINSDIR\anterior-aplicativo.dll"
    Call CompareFiles
  ${EndIf}
FunctionEnd

Function CompareFiles
  StrCpy $matches 0
  ClearErrors
  FileOpen $0 "$compareLeft" r
  IfErrors done
  FileOpen $1 "$compareRight" r
  IfErrors close_left
  FileSeek $0 0 END $2
  FileSeek $1 0 END $3
  IntCmp $2 $3 compare_start close_both close_both
compare_start:
  FileSeek $0 0 SET
  FileSeek $1 0 SET
compare_next:
  IntCmp $2 0 equal
  ClearErrors
  FileReadByte $0 $R0
  FileReadByte $1 $R1
  IfErrors close_both
  IntCmp $R0 $R1 advance close_both close_both
advance:
  IntOp $2 $2 - 1
  Goto compare_next
equal:
  StrCpy $matches 1
close_both:
  FileClose $1
close_left:
  FileClose $0
done:
FunctionEnd

; O arquivo de origem é preparado ao lado do destino, no mesmo volume.
!macro MoveReplace source destination result
  System::Call 'kernel32::MoveFileExW(w "${source}", w "${destination}", i 9) i .r0'
  StrCpy ${result} $0
!macroend

!macro StageCopy source destination
  System::Call 'kernel32::CopyFileW(w "${source}", w "${destination}", i 1) i .r0'
  ${If} $0 = 0
    Goto rollback
  ${EndIf}
!macroend

Section "Atualizar o catálogo"
  Call VerifyDirectory
  ${If} $alreadyUpdated = 1
    DetailPrint "O catálogo já está atualizado."
    Goto finished
  ${EndIf}

  StrCpy $changedServer 0
  StrCpy $changedApp 0
  ClearErrors
  GetTempFileName $stage "$INSTDIR"
  IfErrors failed
  Delete "$stage"
  CreateDirectory "$stage"
  IfErrors failed
  SetOutPath "$stage"
  !insertmacro StageCopy "$INSTDIR\Acervo.Server.dll" "$stage\servidor-anterior.dll"
  !insertmacro StageCopy "$INSTDIR\MuseuMestreBauer.dll" "$stage\aplicativo-anterior.dll"
  !insertmacro StageCopy "$PLUGINSDIR\novo-servidor.dll" "$stage\Acervo.Server.dll"
  !insertmacro StageCopy "$PLUGINSDIR\novo-aplicativo.dll" "$stage\MuseuMestreBauer.dll"

  !insertmacro MoveReplace "$stage\Acervo.Server.dll" "$INSTDIR\Acervo.Server.dll" $changedServer
  ${If} $changedServer = 0
    Goto rollback
  ${EndIf}
  !insertmacro MoveReplace "$stage\MuseuMestreBauer.dll" "$INSTDIR\MuseuMestreBauer.dll" $changedApp
  ${If} $changedApp = 0
    Goto rollback
  ${EndIf}
  Call CheckVersions
  ${If} $alreadyUpdated = 1
  ${AndIf} $matches = 1
    Call CleanStage
    DetailPrint "Atualização instalada."
    Goto finished
  ${EndIf}

rollback:
  ${If} $changedApp = 1
    !insertmacro MoveReplace "$stage\aplicativo-anterior.dll" "$INSTDIR\MuseuMestreBauer.dll" $1
    ${If} $1 = 0
      Goto recovery
    ${EndIf}
  ${EndIf}
  ${If} $changedServer = 1
    !insertmacro MoveReplace "$stage\servidor-anterior.dll" "$INSTDIR\Acervo.Server.dll" $1
    ${If} $1 = 0
      Goto recovery
    ${EndIf}
  ${EndIf}
  Call CleanStage
failed:
  MessageBox MB_ICONSTOP "Não foi possível atualizar. Feche o catálogo, verifique se a pasta permite gravação e tente novamente."
  Abort
recovery:
  MessageBox MB_ICONSTOP "A atualização foi interrompida. Feche o catálogo e execute o atualizador novamente. As cópias dos arquivos do programa estão em:$\r$\n$stage"
  Abort
finished:
SectionEnd

Function CleanStage
  SetOutPath "$INSTDIR"
  Delete "$stage\Acervo.Server.dll"
  Delete "$stage\MuseuMestreBauer.dll"
  Delete "$stage\servidor-anterior.dll"
  Delete "$stage\aplicativo-anterior.dll"
  RMDir "$stage"
FunctionEnd
