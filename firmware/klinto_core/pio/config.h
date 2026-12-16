// Конфигурация для локальных сборок PlatformIO (dev). Боевые прошивки собирает firmware-builder:
// он кладёт свой сгенерированный config.h в src/ рядом с исходниками — тот файл имеет приоритет над этим.
// Ключ mesh здесь нулевой: прошивка с ним НЕ входит ни в одну рабочую сеть.
#pragma once
/* Локальные секреты (Wi-Fi шлюза, ключ mesh): pio/local.h в .gitignore, в репозиторий не попадает. */
#if __has_include("local.h")
#include "local.h"
#endif
/* Классический ESP32: DRAM впритык (Wi-Fi + NimBLE) — урезанные таблицы, как в конфиге сборщика. */
#ifdef KL_BOARD_ESP32
#define KL_DEDUP_SIZE 192
#define KL_ROUTE_TABLE_SIZE 96
#define KL_NEIGHBOR_TABLE 24
#define KL_PENDING_QUEUE 6
#define KL_ACK_TABLE 8
#define KL_BCAST_QUEUE 4
#endif
#ifndef KL_ROLE
#define KL_ROLE "wearable"
#endif
#define KL_BOARD "dev"
#ifndef KL_IS_GATEWAY
#define KL_IS_GATEWAY 0
#endif
#ifndef KL_IS_WEARABLE
#define KL_IS_WEARABLE 1
#endif
#ifndef KL_HYBRID_PORTABLE
#define KL_HYBRID_PORTABLE 1
#endif
#define KL_RELAY_ALLOWED 1
#ifndef KL_CHIP_ARCH
#define KL_CHIP_ARCH 2
#endif
#define KL_HAS_LORA 1
/* Своя сборка получает личный ключ у Hub сама, как только увидит шлюз. */
#ifndef KL_AUTO_ENROLL
#define KL_AUTO_ENROLL 1
#endif
#ifndef KL_HAS_BLE
#define KL_HAS_BLE 1
#endif
#ifndef KL_HAS_MQTT
#define KL_HAS_MQTT 0
#endif
#define KL_CONNECTIVITY "wifi_lora"
#define KL_MODULE_NAME ""
#define KL_USE_WIFI_MESH 1
#define KL_USE_ESP_MESH 0
#ifndef KL_WIFI_SSID
#define KL_WIFI_SSID ""
#endif
#ifndef KL_WIFI_PASS
#define KL_WIFI_PASS ""
#endif
#define KL_MESH_SSID "SG-MESH"
#define KL_MESH_PASS ""
#define KL_MESH_ID "SG-MESH"
#define KL_MESH_HIDDEN 0
#define KL_MESH_CHANNEL 11
#define KL_WIFI_MAX_HOPS 14
#define KL_LORA_MAX_HOPS 12
#define KL_MESH_V2 0
#define KL_KMESH_V1 1
#ifndef KL_HUB_URL
#define KL_HUB_URL "https://hub.kintoapp.xyz"
#endif
#define KL_MODULE_TOKEN ""
#define KL_USE_LORA 1
#ifndef KL_OTA
#define KL_OTA 0
#endif
#define KL_DEEP_SLEEP 0
/* ---- LoRa: пины по умолчанию для локальных dev-сборок ----
 * Матрица плата × чип и обоснование каждого пина: docs/firmware-pinout.md.
 * Онлайн-сборщик передаёт те же значения явно (services/hub/src/routes/firmware.ts,
 * services/firmware-builder/server.mjs). Здесь пины только для `pio run -e <плата>`.
 * Правило выбора: не занимать strapping, flash/PSRAM, USB и UART0-пины. */
#if defined(KL_BOARD_ESP32)
/* ESP32 classic: flash 6–11, PSRAM 16/17 (WROVER), strapping 0/2/5/12/15, USB-UART 1/3. */
#define KL_LORA_BOARD_SCK 18
#define KL_LORA_BOARD_MISO 19
#define KL_LORA_BOARD_MOSI 23
#define KL_LORA_BOARD_CS 21
#define KL_LORA_BOARD_RST 22
#define KL_LORA_BOARD_DIO0 26
#define KL_LORA_BOARD_BUSY 27
#elif defined(KL_BOARD_ESP32S3)
/* ESP32-S3: flash/PSRAM 26–37, USB 19/20, strapping 0/3/45/46, UART0 43/44. */
#define KL_LORA_BOARD_SCK 12
#define KL_LORA_BOARD_MISO 13
#define KL_LORA_BOARD_MOSI 11
#define KL_LORA_BOARD_CS 10
#define KL_LORA_BOARD_RST 9
#define KL_LORA_BOARD_DIO0 8
#define KL_LORA_BOARD_BUSY 7
#elif defined(KL_BOARD_ESP32C6) || defined(KL_BOARD_ESP32C5)
/* C6/C5: flash 24–30, USB 12/13, strapping 8/9/15 (у C5 ещё 2/7/25/27/28). */
#define KL_LORA_BOARD_SCK 4
#define KL_LORA_BOARD_MISO 5
#define KL_LORA_BOARD_MOSI 6
#define KL_LORA_BOARD_CS 7
#define KL_LORA_BOARD_RST 3
#define KL_LORA_BOARD_DIO0 2
#define KL_LORA_BOARD_BUSY 10
#else
/* ESP32-C3 (по умолчанию для env:esp32c3 / gateway_c3): USB 18/19, strapping 2/8/9.
 * DIO0 = 1: GPIO0 занят АЦП батареи на большинстве плат C3. */
#define KL_LORA_BOARD_SCK 4
#define KL_LORA_BOARD_MISO 5
#define KL_LORA_BOARD_MOSI 6
#define KL_LORA_BOARD_CS 7
#define KL_LORA_BOARD_RST 3
#define KL_LORA_BOARD_DIO0 1
#define KL_LORA_BOARD_BUSY 10
#endif

#ifndef KL_LORA_CHIP
#define KL_LORA_CHIP "sx1262"
#endif
#ifndef KL_LORA_CHIP_ID
#define KL_LORA_CHIP_ID 1
#endif
#ifndef KL_LORA_CHIP_SX1262
#define KL_LORA_CHIP_SX1262 1
#endif
#ifndef KL_LORA_CHIP_LLCC68
#define KL_LORA_CHIP_LLCC68 0
#endif
#define KL_LORA_FREQ 868.95
#define KL_LORA_SF 7
#define KL_LORA_BW 250.0
#define KL_LORA_CR 5
#define KL_LORA_SYNC 0x12
#ifndef KL_LORA_POWER
#define KL_LORA_POWER 14
#endif
#ifndef KL_LORA_SCK
#define KL_LORA_SCK KL_LORA_BOARD_SCK
#endif
#ifndef KL_LORA_MISO
#define KL_LORA_MISO KL_LORA_BOARD_MISO
#endif
#ifndef KL_LORA_MOSI
#define KL_LORA_MOSI KL_LORA_BOARD_MOSI
#endif
#ifndef KL_LORA_CS
#define KL_LORA_CS KL_LORA_BOARD_CS
#endif
#ifndef KL_LORA_RST
#define KL_LORA_RST KL_LORA_BOARD_RST
#endif
#ifndef KL_LORA_DIO0
#define KL_LORA_DIO0 KL_LORA_BOARD_DIO0
#endif
#ifndef KL_LORA_BUSY
/* У SX127x (ID 0/2) линии BUSY нет: драйвер получает RADIOLIB_NC. */
#if KL_LORA_CHIP_ID == 0 || KL_LORA_CHIP_ID == 2
#define KL_LORA_BUSY -1
#else
#define KL_LORA_BUSY KL_LORA_BOARD_BUSY
#endif
#endif
#define KL_BATT_ENABLED 0
#define KL_BATT_PIN 0
#define KL_BATT_CHARGING_PIN -1
#define KL_BATT_RATIO 2.0
#define KL_LED_PIN -1
#define KL_BATT_INTERVAL 300
