# Дополнительные настройки сборки PlatformIO: -Wl,--gc-sections для итогового ELF (как в arduino-сборке).
Import("env")  # noqa: F821
env.Append(LINKFLAGS=["-Wl,--gc-sections"])  # noqa: F821
