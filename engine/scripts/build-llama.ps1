# Builds the vendored llama.cpp (CUDA, shared libs) into build-llama\ : llama.dll, ggml*.dll and the
# upstream llama-bench / llama-cli / llama-server used as baselines. The WeightStream MoE tools link
# against these DLLs (see build-ws-tools.ps1). A first configure + CUDA build takes ~20-30 min; later
# builds are incremental (only changed llama.cpp sources recompile).
# -Src / -BuildDir : construire une autre copie de llama.cpp (ex. llama.cpp officiel récent, pour comparer) sans toucher à build-llama\.
param([string[]]$Targets = @("llama", "llama-bench", "llama-cli", "llama-server"), [string]$Src = "", [string]$BuildDir = "", [ValidateSet("2019", "2022")][string]$Vs = "2019")

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
if (-not $BuildDir) { $BuildDir = Join-Path $Root "build-llama" }
if (-not $Src) { $Src = Join-Path $Root "third_party\llama.cpp" }

# -Vs 2022 : le llama.cpp récent fait planter le compilateur de VS 2019 (erreur interne C1001) ; CUDA 12.3 ne connaît pas encore
# ce compilateur, d'où -allow-unsupported-compiler (testé : voir Docs/BOOST_2026-12.md).
$VsDev = "C:\Program Files (x86)\Microsoft Visual Studio\$Vs\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
$CudaFlags = if ($Vs -eq "2022") { "-allow-unsupported-compiler -D_ALLOW_COMPILER_AND_STL_VERSION_MISMATCH" } else { "" }
$Cmake = "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe"
$Ninja = "C:\Program Files (x86)\Microsoft Visual Studio\2019\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja\ninja.exe"
$Nvcc = "C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.3\bin\nvcc.exe"

$vars = cmd /c "`"$VsDev`" >nul 2>&1 && set"
foreach ($line in $vars) { if ($line -match '^([^=]+)=(.*)$') { [System.Environment]::SetEnvironmentVariable($matches[1], $matches[2]) } }

# a cache configured from another checkout path (e.g. after moving the repo) cannot be reused
$cache = Join-Path $BuildDir "CMakeCache.txt"
if ((Test-Path $cache) -and -not (Select-String -Path $cache -SimpleMatch -Quiet ("CMAKE_HOME_DIRECTORY:INTERNAL=" + (($Src) -replace '\\', '/')))) {
    Write-Host "build-llama was configured for another path, reconfiguring" -ForegroundColor Yellow
    Remove-Item $cache
    Remove-Item (Join-Path $BuildDir "CMakeFiles") -Recurse -Force -ErrorAction SilentlyContinue
}

& $Cmake -G Ninja -S $Src -B $BuildDir -DCMAKE_BUILD_TYPE=Release -DGGML_CUDA=ON `
    -DCMAKE_CUDA_ARCHITECTURES=86 -DCMAKE_CUDA_COMPILER="$Nvcc" -DCMAKE_MAKE_PROGRAM="$Ninja" -DLLAMA_CURL=OFF -DLLAMA_BUILD_TESTS=OFF -DCMAKE_CUDA_FLAGS="$CudaFlags"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& $Cmake --build $BuildDir --target @Targets
exit $LASTEXITCODE
