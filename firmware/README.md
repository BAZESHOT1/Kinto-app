# Прошивка kMesh

Единственная актуальная прошивка — `klinto_core` (портируемое C++-ядро + платформенный слой ESP32). Сборка — PlatformIO.

- `klinto_core/` — исходники (`src/`, `include/`), `platformio.ini`, `partitions/`, host-тесты (`Makefile`, `run_tests.ps1`).
- `FLASHING.md` — сборка и прошивка.

Версия — `klinto_core/VERSION`, монотонный номер сборки — `klinto_core/BUILD` (поднимаются при любом изменении прошивки). Платформа pioarduino 55.03.312 (Arduino-ESP32 3.3.12), библиотеки зафиксированы: RadioLib 8.0.0, ArduinoJson 7.4.3, NimBLE-Arduino 2.5.2.

Боевые образы собирает `services/firmware-builder` (PlatformIO в Docker, `config.h` из мастера клиента кладётся в `src/`).
