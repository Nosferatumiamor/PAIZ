# Moteur par défaut de PAIZ : llama.cpp officiel, à un commit fixé, avec nos petits ajouts (Docs/patches/llama-paiz-official-<commit>.patch),
# compilé ici et copié dans engine\llama-official\ (avec les DLL CUDA). Voir Docs/BOOST_2026-12.md.
# Usage :  .\scripts\build-llama-official.ps1 [-Work C:\llm-work]
param([string]$Work = "C:\llm-work", [string]$Commit = "39e07487")
$ErrorActionPreference = "Stop"
$Root = Split-Path $PSScriptRoot -Parent
$Src = Join-Path $Work "llama-official-src"; $Build = Join-Path $Work "llama-official-build"
$Patch = Join-Path $Root "Docs\patches\llama-paiz-official-$Commit.patch"
$Sub = Join-Path $Root "third_party\llama.cpp"
if (-not (Test-Path $Src)) {
  git -C $Sub fetch https://github.com/ggml-org/llama.cpp $Commit
  git -C $Sub worktree add --detach $Src $Commit
}
git -C $Src checkout -- .
git -C $Src apply --ignore-whitespace $Patch
& (Join-Path $PSScriptRoot "build-llama.ps1") -Vs 2022 -Src $Src -BuildDir $Build -Targets @("llama-server")
if ($LASTEXITCODE -ne 0) { throw "compilation échouée" }
$Dest = Join-Path $Root "llama-official"; New-Item -ItemType Directory -Force $Dest | Out-Null
Copy-Item (Join-Path $Build "bin\llama-server.exe"), (Join-Path $Build "bin\*.dll") $Dest -Force
$Cuda = Join-Path $env:CUDA_PATH "bin"
foreach ($d in "cudart64_12.dll", "cublas64_12.dll", "cublasLt64_12.dll") { Copy-Item (Join-Path $Cuda $d) $Dest -Force }
Write-Host "Moteur llama.cpp officiel (PAIZ) prêt : $Dest"
