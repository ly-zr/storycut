; NSIS hooks for the StoryCut installer (ADR 0078).
;
; Windows Smart App Control blocks the unsigned Python builds that uv downloads, so the installer
; puts the signed python.org Python 3.12 into the user's profile when it is missing. The engine
; launcher (src/engine.rs) prefers that interpreter. Failure here is not fatal: the app then
; falls back to the Python uv manages.

!define STORYCUT_PY_VERSION "3.12.10"
!define STORYCUT_PY_URL "https://www.python.org/ftp/python/${STORYCUT_PY_VERSION}/python-${STORYCUT_PY_VERSION}-amd64.exe"

; FFmpeg is not part of the installer (ADR 0097): it is put once into the data folder, which
; updates leave alone, so each update does not unpack it again. A copy from an older install
; (bundled next to the app before 0.10.2) is moved there instead of being downloaded.
; A release branch, not master: BtbN builds FFmpeg 8.x with NVENC SDK 13.0 (NVIDIA driver 570+),
; master and 9.x with SDK 13.1, which needs driver 610+ (ADR 0008).
!define STORYCUT_FFMPEG_URL "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n8.1-latest-win64-gpl-8.1.zip"
!define STORYCUT_FFMPEG_DIR "$LOCALAPPDATA\StoryCut\ffmpeg"

; An update runs while the engine of the closing app may still be stopping: uv.exe (and the
; Python it started) keep files of $INSTDIR open, and copying fails with "cannot open the file
; for writing". Every process started from the install folder is stopped first, with its
; children (taskkill /T), then the installer waits for the files to be released.
!macro NSIS_HOOK_PREINSTALL
  DetailPrint "Stopping StoryCut engine processes..."
  nsExec::ExecToLog `powershell -NoProfile -ExecutionPolicy Bypass -Command "$$dir=[IO.Path]::GetFullPath('$INSTDIR').TrimEnd('\') + '\'; $$procs=Get-CimInstance Win32_Process | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$dir, [StringComparison]::OrdinalIgnoreCase) -and $$_.ProcessId -ne $$PID }; foreach ($$p in $$procs) { taskkill /F /T /PID $$p.ProcessId 2>$$null | Out-Null }; $$deadline=(Get-Date).AddSeconds(10); while ((Get-Date) -lt $$deadline) { if (-not (Get-CimInstance Win32_Process | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$dir, [StringComparison]::OrdinalIgnoreCase) })) { break }; Start-Sleep -Milliseconds 300 }"`
  Pop $0
!macroend

!macro NSIS_HOOK_POSTINSTALL
  IfFileExists "${STORYCUT_FFMPEG_DIR}\ffmpeg.exe" storycut_ff_done 0
  CreateDirectory "${STORYCUT_FFMPEG_DIR}"
  IfFileExists "$INSTDIR\ffmpeg\ffmpeg.exe" 0 storycut_ff_download
    DetailPrint "Moving FFmpeg to the data folder..."
    CopyFiles /SILENT "$INSTDIR\ffmpeg\*.*" "${STORYCUT_FFMPEG_DIR}"
    Goto storycut_ff_done
  storycut_ff_download:
    DetailPrint "Downloading FFmpeg (BtbN n8.1 GPL)..."
    nsExec::ExecToLog `powershell -NoProfile -ExecutionPolicy Bypass -Command "$$ProgressPreference='SilentlyContinue'; $$ErrorActionPreference='Stop'; $$zip=Join-Path $$env:TEMP 'storycut-ffmpeg.zip'; $$tmp=Join-Path $$env:TEMP 'storycut-ffmpeg'; Invoke-WebRequest -UseBasicParsing '${STORYCUT_FFMPEG_URL}' -OutFile $$zip; Remove-Item -Recurse -Force $$tmp -ErrorAction SilentlyContinue; Expand-Archive $$zip -DestinationPath $$tmp; Get-ChildItem $$tmp -Recurse -Include ffmpeg.exe,ffprobe.exe | Copy-Item -Destination '${STORYCUT_FFMPEG_DIR}'; Get-ChildItem $$tmp -Recurse -Filter LICENSE.txt | Select-Object -First 1 | Copy-Item -Destination '${STORYCUT_FFMPEG_DIR}\LICENSE.txt'; Remove-Item -Recurse -Force $$tmp, $$zip"`
    Pop $0
    IfFileExists "${STORYCUT_FFMPEG_DIR}\ffmpeg.exe" storycut_ff_done 0
    DetailPrint "FFmpeg was not downloaded; StoryCut will use FFmpeg from PATH if there is one."
  storycut_ff_done:
  ; The copy an older version bundled is no longer used.
  RMDir /r "$INSTDIR\ffmpeg"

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
