; NSIS hooks for the StoryCut installer (ADR 0078).
;
; Windows Smart App Control blocks the unsigned Python builds that uv downloads, so the installer
; puts the signed python.org Python 3.12 into the user's profile when it is missing. The engine
; launcher (src/engine.rs) prefers that interpreter. Failure here is not fatal: the app then
; falls back to the Python uv manages.

!define STORYCUT_PY_VERSION "3.12.10"
!define STORYCUT_PY_URL "https://www.python.org/ftp/python/${STORYCUT_PY_VERSION}/python-${STORYCUT_PY_VERSION}-amd64.exe"

!macro NSIS_HOOK_POSTINSTALL
  IfFileExists "$LOCALAPPDATA\Programs\Python\Python312\python.exe" storycut_py_done 0
  IfFileExists "$PROGRAMFILES64\Python312\python.exe" storycut_py_done 0
    DetailPrint "Downloading Python ${STORYCUT_PY_VERSION} (python.org)..."
    nsExec::ExecToLog `powershell -NoProfile -ExecutionPolicy Bypass -Command "$$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -UseBasicParsing '${STORYCUT_PY_URL}' -OutFile '$TEMP\storycut-python.exe'"`
    Pop $0
    IfFileExists "$TEMP\storycut-python.exe" 0 storycut_py_failed
    DetailPrint "Installing Python ${STORYCUT_PY_VERSION}..."
    ExecWait '"$TEMP\storycut-python.exe" /quiet InstallAllUsers=0 PrependPath=0 Include_launcher=0 Include_test=0 Include_doc=0 Include_tcltk=0 Shortcuts=0' $0
    Delete "$TEMP\storycut-python.exe"
    IntCmp $0 0 storycut_py_done
  storycut_py_failed:
    DetailPrint "Python was not installed; StoryCut will download its own on first start."
  storycut_py_done:
!macroend
