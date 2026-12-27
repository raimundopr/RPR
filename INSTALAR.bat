@echo off
chcp 65001 >nul
title Instalador do RPR
cd /d "%~dp0"
echo.
echo   INSTALANDO O RPR 1.0
echo   Demora alguns minutos. Nao feche esta janela.
echo.
if not exist "%~dp0servidor.py" goto fora
if not exist "%~dp0site\cena.js" goto fora
set "RPRDEST=%USERPROFILE%\RPR_instalado\programa"
if /i "%~dp0"=="%RPRDEST%\" goto fora
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0atalho.ps1" fechar
set "PY="
call :testa "%USERPROFILE%\anaconda3\python.exe"
call :testa "%USERPROFILE%\miniconda3\python.exe"
call :testa "%ProgramData%\anaconda3\python.exe"
call :testa "%LOCALAPPDATA%\anaconda3\python.exe"
for /f "delims=" %%i in ('where python 2^>nul') do call :testa "%%i"
for /f "delims=" %%i in ('py -3 -c "import sys;print(sys.executable)" 2^>nul') do call :testa "%%i"
if not defined PY goto sempython
echo   Python encontrado: %PY%
set "RPRVENV=%USERPROFILE%\RPR_instalado\venv"
if not exist "%RPRVENV%\Scripts\python.exe" "%PY%" -m venv "%RPRVENV%"
if not exist "%RPRVENV%\Scripts\python.exe" set "ONDE=ao preparar o Python"& goto falhou
echo   [1 de 2] Baixando as pecas do programa...
"%RPRVENV%\Scripts\python.exe" -m pip install --upgrade pip -q
"%RPRVENV%\Scripts\python.exe" -m pip install -q -U -r "%~dp0requirements.txt"
if errorlevel 1 set "ONDE=ao baixar as pecas da internet"& goto falhou
echo   [2 de 2] Copiando o programa e criando os atalhos na Area de Trabalho...
"%RPRVENV%\Scripts\python.exe" -c "import shutil,sys;shutil.copytree(sys.argv[1],sys.argv[2],dirs_exist_ok=True,ignore=shutil.ignore_patterns('RPR','__pycache__','.git'))" "%~dp0." "%RPRDEST%"
if errorlevel 1 set "ONDE=ao copiar o programa"& goto falhou
powershell -NoProfile -ExecutionPolicy Bypass -File "%RPRDEST%\atalho.ps1" criar
if errorlevel 1 set "ONDE=ao criar os atalhos"& goto falhou
echo.
echo   PRONTO! O RPR vai abrir no navegador. Nas proximas vezes, use o atalho RPR na Area de Trabalho.
start "" "%RPRVENV%\Scripts\pythonw.exe" "%RPRDEST%\servidor.py"
echo.
pause
exit /b 0

:testa
if defined PY exit /b
if not exist "%~1" exit /b
"%~1" -c "import sys;sys.exit(0 if sys.version_info>=(3,10) else 1)" >nul 2>nul
if not errorlevel 1 set "PY=%~1"
exit /b

:sempython
echo   Nao achei o Python 3.10 ou mais novo neste computador.
echo   Baixe em https://www.python.org/downloads/ , marque "Add python.exe to PATH"
echo   na primeira tela da instalacao e abra este instalador de novo.
pause
exit /b 1

:fora
echo   Abra o INSTALAR.bat de dentro da pasta RPR, junto com os outros arquivos dela.
pause
exit /b 1

:falhou
echo.
echo   Algo deu errado %ONDE%. Tire uma foto desta janela e mande para o Claude.
pause
exit /b 1
