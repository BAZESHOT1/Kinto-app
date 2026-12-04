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

# Готовые библиотеки ESP32-C3/S3/C6 объявляют предел в 3 соединения BLE, и это значение перебивает флаги сборки. Сам NimBLE
# собирается из исходников, поэтому достаточно поправить заголовок: модуль обслуживает 6 клиентов и держит соединение про запас.
import glob
import re

libs = env.PioPlatform().get_package_dir("framework-arduinoespressif32-libs")  # noqa: F821
for path in glob.glob(os.path.join(libs or "", env.BoardConfig().get("build.mcu", ""), "*", "include", "sdkconfig.h")):  # noqa: F821
    text = open(path, encoding="utf-8").read()
    fixed = re.sub(r"(#define CONFIG_BT_NIMBLE_MAX_CONNECTIONS) \d+", r"\1 7", text)
    if fixed != text:
        open(path, "w", encoding="utf-8", newline="").write(fixed)
