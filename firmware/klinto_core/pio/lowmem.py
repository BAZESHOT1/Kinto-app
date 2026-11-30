# Если библиотеки ESP32-C3 заменены на нашу сборку с компактными буферами TLS/Wi-Fi (метка kinto_lowmem в их каталоге,
# см. scripts/install-lowmem-libs.sh), убираем флаги, с которыми она не собирается. Со стандартными библиотеками ничего
# не меняется.
import os

Import("env")  # noqa: F821

libs = env.PioPlatform().get_package_dir("framework-arduinoespressif32-libs")  # noqa: F821
chip = env.BoardConfig().get("build.mcu", "")  # noqa: F821
if libs and os.path.exists(os.path.join(libs, chip, "kinto_lowmem")):
    drop = ("-Wl,--wrap=log_printf", "-mdisable-hardware-atomics")
    for key in ("LINKFLAGS", "CCFLAGS", "CFLAGS", "CXXFLAGS", "ASFLAGS", "ASPPFLAGS"):
        flags = env.get(key, [])  # noqa: F821
        env.Replace(**{key: [f for f in flags if str(f) not in drop]})  # noqa: F821
    print("[kinto] low-memory ESP-IDF libraries for %s" % chip)
