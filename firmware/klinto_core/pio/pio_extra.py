# Дополнительные настройки сборки PlatformIO: -Wl,--gc-sections для итогового ELF и версия/номер сборки из файлов VERSION/BUILD.
import os
Import("env")  # noqa: F821
env.Append(LINKFLAGS=["-Wl,--gc-sections"])  # noqa: F821
root = env.subst("$PROJECT_DIR")  # noqa: F821
try:
    ver = open(os.path.join(root, "VERSION"), encoding="utf-8").read().strip()
    build = int(open(os.path.join(root, "BUILD"), encoding="utf-8").read().strip())
    env.Append(CPPDEFINES=[("KL_FIRMWARE_VERSION", env.StringifyMacro(ver)), ("KL_FIRMWARE_BUILD", build)])  # noqa: F821
except Exception:
    pass
