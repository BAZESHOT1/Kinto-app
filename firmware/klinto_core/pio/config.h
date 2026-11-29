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
#ifndef KL_TEMP_MESH_KEY
#define KL_TEMP_MESH_KEY "0000000000000000000000000000000000000000000000000000000000000000"
#endif
#define KL_USE_LORA 1
#ifndef KL_OTA
#define KL_OTA 0
#endif
#define KL_DEEP_SLEEP 0
#define KL_LORA_CHIP "sx1262"
#define KL_LORA_CHIP_SX1262 1
#define KL_LORA_CHIP_ID 1
#define KL_LORA_FREQ 869.525
#define KL_LORA_SF 9
#define KL_LORA_BW 125.0
#define KL_LORA_CR 5
#define KL_LORA_SYNC 0x12
#define KL_LORA_POWER 17
#define KL_LORA_SCK 4
#define KL_LORA_MISO 5
#define KL_LORA_MOSI 6
#define KL_LORA_CS 7
#define KL_LORA_RST 3
#define KL_LORA_DIO0 2
#define KL_LORA_BUSY 10
#define KL_BATT_ENABLED 0
#define KL_BATT_PIN 0
#define KL_BATT_CHARGING_PIN -1
#define KL_BATT_RATIO 2.0
#define KL_LED_PIN -1
#define KL_BATT_INTERVAL 300
