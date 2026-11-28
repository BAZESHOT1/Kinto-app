# Сборка и прошивка kMesh

Основной путь — **мастер прошивки в приложении** (раздел «Модули» → «Добавить модуль»): сервер собирает образ под ваш модуль (PlatformIO) и приложение прошивает его по USB (WebSerial / OTG) либо отдаёт `.bin`.

## Локальная сборка (PlatformIO)

Нужны Python 3.9+ и `pip install platformio`. Проект — `firmware/klinto_core/platformio.ini`; точка входа `src/main.cpp`.

```bash
cd firmware/klinto_core
pio run -e gateway_c3        # шлюз ESP32-C3
pio run -e wearable_esp32    # носимый ESP32
pio run -e esp32c3 | esp32 | esp32s3 | esp32c6   # окружения плат (как у сервера-сборщика)
```

Локальные сборки используют `pio/config.h` (нулевой ключ mesh): такая прошивка в рабочую сеть не попадёт. Боевой `config.h` (ключ сети, Wi-Fi шлюза, токен модуля, LoRa-пины) генерирует `services/firmware-builder`.

На Windows PlatformIO требует включённых длинных путей (пакет framework-arduinoespressif32-libs); проще собирать на Linux/сервере.

## Прошивка готового образа

`merged.bin` пишется с адреса `0x0`:

```bash
esptool.py --chip esp32c3 --baud 460800 write_flash 0x0 kmesh-merged.bin
```

Для ESP32-S3 с USB — удерживайте BOOT при подключении. Логи: `pio device monitor -b 115200`.

## Разделы флеша

`firmware/klinto_core/partitions/`: `klinto_4mb_ota.csv` (два слота по 1.75 МБ + LittleFS), `klinto_4mb_ota_big.csv` (ESP32 classic: слоты по 1.875 МБ), `klinto_8mb_ota.csv` (S3). Обновление по радио (OTA) — подписанные образы, см. `docs/operations.md`.
