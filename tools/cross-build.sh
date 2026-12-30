#!/usr/bin/env bash
# Optional Linux check. Put LLVM-MinGW UCRT on PATH before system Clang.
set -euo pipefail
cd "$(dirname "$0")/.."
out="$PWD"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
BLOOD_CPU=x86-64 blood build --target x86_64-pc-windows-msvc --emit ir -o "$tmp/ir"
cd "$tmp/ir"
printf '%s\n' *.ll | xargs -P4 -n1 clang --target=x86_64-pc-windows-msvc -march=x86-64 -Wno-override-module -O2 -c
# MSVC and MinGW use different names for the Win64 stack probe and FP marker.
x86_64-w64-mingw32-clang -c -x assembler - -o compat.o <<'ASM'
.text
.globl __chkstk
__chkstk: jmp ___chkstk_ms
.data
.globl _fltused
_fltused: .long 0x9875
ASM
x86_64-w64-mingw32-clang -mwindows -Wl,--gc-sections -o "$out/Tide.exe" *.o blood0.res \
    -luser32 -lgdi32 -ldwmapi -lshell32 -lgdiplus -lws2_32 -lbcrypt -ladvapi32 -lole32 -lntdll -luserenv -lsynchronization
