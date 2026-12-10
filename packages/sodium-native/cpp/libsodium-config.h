// What libsodium's `configure` would define, for the builds here that compile
// its source without running it. Both builds put this in front of every
// libsodium file (`-include`).
//
// Each list is what `configure` of libsodium 1.0.22 printed as DEFS for that
// system: on Android with NDK 27 for API 24 and each of the four ABIs, on iOS
// with Xcode 27.2 for a phone and for both simulators, as libsodium's own
// `dist-build` scripts call it. `docs/mobile.md` says how to print them again
// for a new release.
#ifndef WIKISTOW_LIBSODIUM_CONFIG_H
#define WIKISTOW_LIBSODIUM_CONFIG_H

#define CONFIGURED 1
#define _COSMO_SOURCE 1
#ifndef _GNU_SOURCE
#define _GNU_SOURCE 1
#endif
#define NATIVE_LITTLE_ENDIAN 1
// `configure` picks `thread_local` on iOS, which C only has from C23 on. This
// is the same thing under the name every C11 compiler takes.
#define TLS _Thread_local

#define HAVE_ALLOCA 1
#define HAVE_ALLOCA_H 1
#define HAVE_ARC4RANDOM 1
#define HAVE_ARC4RANDOM_BUF 1
#define HAVE_ATOMIC_OPS 1
#define HAVE_C11_MEMORY_FENCES 1
#define HAVE_CET_H 1
#define HAVE_CLOCK_GETTIME 1
#define HAVE_C_VARARRAYS 1
#define HAVE_GCC_MEMORY_FENCES 1
#define HAVE_GETPID 1
#define HAVE_INLINE_ASM 1
#define HAVE_INTTYPES_H 1
#define HAVE_MADVISE 1
#define HAVE_MLOCK 1
#define HAVE_MMAP 1
#define HAVE_MPROTECT 1
#define HAVE_NANOSLEEP 1
#define HAVE_POSIX_MEMALIGN 1
#define HAVE_PTHREAD 1
#define HAVE_PTHREAD_PRIO_INHERIT 1
#define HAVE_RAISE 1
#define HAVE_STDINT_H 1
#define HAVE_SYSCONF 1
#define HAVE_SYS_MMAN_H 1
#define HAVE_SYS_PARAM_H 1
#define HAVE_WEAK_SYMBOLS 1

#if defined(__ANDROID__)
#define ASM_HIDE_SYMBOL .hidden
#define HAVE_GETAUXVAL 1
#define HAVE_SYS_AUXV_H 1
#define HAVE_SYS_RANDOM_H 1
#define HAVE_THREADS_H 1
#elif defined(__APPLE__)
#define ASM_HIDE_SYMBOL .private_extern
#define HAVE_COMMONCRYPTO_COMMONRANDOM_H 1
#define HAVE_MEMSET_S 1
#else
#error "libsodium-config.h covers Android and iOS only"
#endif

#if defined(__aarch64__)
#define HAVE_ARMCRYPTO 1
#define HAVE_TI_MODE 1
#elif defined(__x86_64__) || defined(__i386__)
#define HAVE_CPUID 1
#define HAVE_RDRAND 1
#define HAVE_MMINTRIN_H 1
#define HAVE_EMMINTRIN_H 1
#define HAVE_PMMINTRIN_H 1
#define HAVE_TMMINTRIN_H 1
#define HAVE_SMMINTRIN_H 1
#define HAVE_WMMINTRIN_H 1
#define HAVE_AVXINTRIN_H 1
#define HAVE_AVX2INTRIN_H 1
#define HAVE_AVX512FINTRIN_H 1
#if defined(__x86_64__)
#define HAVE_AMD64_ASM 1
#define HAVE_AVX_ASM 1
#define HAVE_TI_MODE 1
#endif
#endif

#endif
