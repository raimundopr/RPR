param([string]$acao)
if ($acao -eq 'fechar') {
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like 'python*' -and $_.CommandLine -match '[\\/]RPR_instalado[\\/]programa[\\/]servidor\.py' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  exit 0
}
try {
  $casca = New-Object -ComObject WScript.Shell
  $area = [Environment]::GetFolderPath('Desktop')
  $programa = Join-Path $env:RPRDEST 'servidor.py'
  $lista = @(
    @{ nome = 'RPR.lnk'; exe = 'pythonw.exe'; arg = ''; desc = 'RPR, baixador de videos' },
    @{ nome = 'RPR no celular.lnk'; exe = 'python.exe'; arg = ' --celular'; desc = 'Abre o RPR para o celular no mesmo Wi-Fi' }
  )
  foreach ($x in $lista) {
    $arq = Join-Path $area $x.nome
    $s = $casca.CreateShortcut($arq)
    $s.TargetPath = Join-Path $env:RPRVENV ('Scripts\' + $x.exe)
    $s.Arguments = '"' + $programa + '"' + $x.arg
    $s.WorkingDirectory = $env:RPRDEST
    $s.IconLocation = (Join-Path $env:RPRDEST 'rpr.ico') + ',0'
    $s.Description = $x.desc
    $s.Save()
    if (-not (Test-Path -LiteralPath $arq)) { throw "nao criou $arq" }
  }
  exit 0
} catch {
  Write-Host "  ERRO NO ATALHO: $_"
  exit 1
}
