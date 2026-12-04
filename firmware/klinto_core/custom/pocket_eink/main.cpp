/**
 * Карманный модуль сети с экраном: обычный модуль kMesh (BLE, ESP-NOW, LoRa, ретрансляция) плюс страницы состояния
 * и проверка API Kinto через сеть, без Wi-Fi и телефона.
 *
 * Кнопки: UP/DOWN — страницы, OK — действие страницы (обновить, отправить тестовый запрос).
 * Прошивка: pio run -e pocket_eink_s3 -t upload
 */
#include <Arduino.h>
#include <ArduinoJson.h>
#include <GxEPD2_BW.h>
#include <SPI.h>
#include <U8g2_for_Adafruit_GFX.h>

#include "config.h"
#include "klinto_ota_esp32.h"
#include "klinto_runtime.h"
#include "pins.h"

namespace {

/* Waveshare 2.13" V3/V4 (контроллер SSD1680), 250x122 в горизонтальном положении. */
GxEPD2_BW<GxEPD2_213_B74, GxEPD2_213_B74::HEIGHT> display(GxEPD2_213_B74(EPD_CS, EPD_DC, EPD_RST, EPD_BUSY));
U8G2_FOR_ADAFRUIT_GFX text;
SPIClass epd_spi(HSPI); /* своя шина: общая SPI занята радиомодулем */

enum Page : uint8_t { PAGE_NET, PAGE_RADIO, PAGE_CHATS, PAGE_API, PAGE_COUNT };
const char *const kTitles[PAGE_COUNT] = {"Сеть", "Радио", "Чаты", "Проверка API"};

constexpr uint8_t kLines = 6;
struct Screen {
  char line[kLines][64];
};

/* Результаты запросов пишет задача клиента, читает задача экрана. */
portMUX_TYPE lock = portMUX_INITIALIZER_UNLOCKED;
char chats[4][64];
uint8_t chat_count = 0;
char chats_note[64] = "OK — загрузить";
uint32_t chats_at_ms = 0;
int api_code = -1;
uint32_t api_ms = 0, api_ok = 0, api_failed = 0, api_sent_ms = 0;
volatile bool dirty = true;

KlintoNode &node() { return KlintoNode::instance(); }

/** Обрезать строку UTF-8, не разрывая букву. */
void copy_utf8(char *out, size_t cap, const char *in, size_t max_chars) {
  size_t used = 0, chars = 0;
  while (*in && chars < max_chars) {
    const uint8_t c = (uint8_t)*in;
    const size_t len = c < 0x80 ? 1 : (c >> 5) == 6 ? 2 : (c >> 4) == 14 ? 3 : 4;
    if (used + len + 1 > cap) break;
    memcpy(out + used, in, len);
    used += len;
    in += len;
    ++chars;
  }
  out[used] = '\0';
}

void on_chats(void *, int status, const char *body, size_t len) {
  char rows[4][64];
  uint8_t count = 0;
  char note[64] = "";
  JsonDocument doc;
  if (status == 200 && !deserializeJson(doc, body, len)) {
    for (JsonObject chat : doc.as<JsonArray>()) {
      if (count == 4) break;
      char title[48];
      copy_utf8(title, sizeof(title), chat["title"] | "Чат", 20);
      snprintf(rows[count++], sizeof(rows[0]), "%s: %d", title, (int)(chat["unread"] | 0));
    }
    if (!count) snprintf(note, sizeof(note), "Чатов нет");
  } else {
    snprintf(note, sizeof(note), status ? "Ошибка %d" : "Нет ответа", status);
  }
  portENTER_CRITICAL(&lock);
  memcpy(chats, rows, sizeof(rows));
  chat_count = count;
  memcpy(chats_note, note, sizeof(note));
  chats_at_ms = millis();
  portEXIT_CRITICAL(&lock);
  dirty = true;
}

void on_test(void *, int status, const char *, size_t) {
  api_code = status;
  api_ms = millis() - api_sent_ms;
  if (status >= 200 && status < 300) {
    ++api_ok;
  } else {
    ++api_failed;
  }
  Serial.printf("[pocket] api test status=%d time=%lu ms ok=%lu failed=%lu\n", status, (unsigned long)api_ms,
                (unsigned long)api_ok, (unsigned long)api_failed);
  dirty = true;
}

void action(Page page) {
  KlintoMeshApi &api = node().api();
  if (page != PAGE_CHATS && page != PAGE_API) {
    node().router().request_presence();
  } else if (!api.ready()) {
    snprintf(chats_note, sizeof(chats_note), "Нет API-ключа");
  } else if (api.busy()) {
    snprintf(chats_note, sizeof(chats_note), "Идёт запрос…");
  } else if (page == PAGE_CHATS) {
    snprintf(chats_note, sizeof(chats_note), api.request("GET", "/v1/chats?limit=4", nullptr, on_chats, nullptr)
                                                 ? "Загрузка…"
                                                 : "Не отправлено");
  } else {
    api_sent_ms = millis();
    api_code = api.request("GET", "/v1/chats?limit=1", nullptr, on_test, nullptr) ? -2 : -3;
  }
  dirty = true;
}

const char *radio_name(uint8_t iface) { return iface == KL_IFACE_LORA ? "LoRa" : "ESP-NOW"; }

void compose(Page page, Screen &s) {
  memset(&s, 0, sizeof(s));
  const kl_config_t &cfg = node().config();
  KlintoRouter &router = node().router();
  const uint32_t now = kl_uptime_ms();
  switch (page) {
    case PAGE_NET: {
      const kl_gw_route_t *gw = router.gateway_route();
      if (gw->valid) {
        snprintf(s.line[0], 64, "Шлюз %lu: %s", (unsigned long)gw->gateway_id, radio_name(gw->iface));
        snprintf(s.line[1], 64, "Прыжков %u  RSSI %d  запас %u", (unsigned)(gw->hops + 1), (int)gw->rssi,
                 (unsigned)router.gateway_backups(now));
      } else {
        snprintf(s.line[0], 64, "Шлюз не найден");
        snprintf(s.line[1], 64, "Поиск по ESP-NOW и LoRa");
      }
      snprintf(s.line[2], 64, "Соседей %u  канал %u", (unsigned)router.neighbor_count(), (unsigned)router.channel());
      snprintf(s.line[3], 64, "Телефонов по BLE: %u", (unsigned)node().bridge().clients_count());
      snprintf(s.line[4], 64, "Ключ модуля: %s", cfg.has_temp_key ? "есть" : "ожидается");
      snprintf(s.line[5], 64, "%s", cfg.owner_net_id ? "Владелец назначен" : "Добавьте в приложении");
      break;
    }
    case PAGE_RADIO: {
      const LoraInterface &lora = node().lora();
      const kl_router_stats_t *st = router.stats();
      snprintf(s.line[0], 64, "LoRa 868,95: %s", lora.initState() == 0 ? "чип отвечает" : "ошибка");
      snprintf(s.line[1], 64, "передано %lu, принято %lu", (unsigned long)lora.txPackets(),
               (unsigned long)lora.rxPackets());
      snprintf(s.line[2], 64, "RSSI %d  SNR %d  сбоев %lu", (int)lora.lastRssi(), (int)lora.lastSnr(),
               (unsigned long)lora.txFailed());
      snprintf(s.line[3], 64, "ESP-NOW: tx %lu, rx %lu", (unsigned long)node().espnow().txOk(),
               (unsigned long)node().espnow().rxRaw());
      snprintf(s.line[4], 64, "Ретрансляций %lu", (unsigned long)st->relayed);
      snprintf(s.line[5], 64, "Повторов %lu, переключений %lu", (unsigned long)st->retries,
               (unsigned long)st->failovers);
      break;
    }
    case PAGE_CHATS: {
      portENTER_CRITICAL(&lock);
      for (uint8_t i = 0; i < chat_count; ++i) memcpy(s.line[i], chats[i], 64);
      memcpy(s.line[4], chats_note, 64);
      const uint32_t at = chats_at_ms;
      portEXIT_CRITICAL(&lock);
      if (at) snprintf(s.line[5], 64, "Обновлено %lu мин назад", (unsigned long)((millis() - at) / 60000));
      break;
    }
    default: {
      snprintf(s.line[0], 64, "API-ключ: %s", node().api().ready() ? "выдан" : "нет");
      if (!node().api().ready()) {
        snprintf(s.line[1], 64, "Приложение: модуль → API-ключ");
      } else if (api_code == -1) {
        snprintf(s.line[1], 64, "OK — отправить запрос");
      } else if (api_code == -2) {
        snprintf(s.line[1], 64, "Запрос отправлен…");
      } else if (api_code == -3) {
        snprintf(s.line[1], 64, "Не отправлено");
      } else {
        snprintf(s.line[1], 64, api_code ? "Ответ %d за %lu мс" : "Нет ответа (%d) %lu мс", api_code,
                 (unsigned long)api_ms);
      }
      snprintf(s.line[3], 64, "Успешно %lu, неудачно %lu", (unsigned long)api_ok, (unsigned long)api_failed);
      const kl_gw_route_t *gw = router.gateway_route();
      snprintf(s.line[4], 64, "Путь: %s", gw->valid ? radio_name(gw->iface) : "нет шлюза");
      break;
    }
  }
}

void draw(Page page, const Screen &s, bool full) {
  const kl_config_t &cfg = node().config();
  char head[64];
  snprintf(head, sizeof(head), "%s  %u/%u", kTitles[page], (unsigned)page + 1, (unsigned)PAGE_COUNT);
  if (full) {
    display.setFullWindow();
  } else {
    display.setPartialWindow(0, 0, display.width(), display.height());
  }
  display.firstPage();
  do {
    display.fillScreen(GxEPD_WHITE);
    display.fillRect(0, 0, display.width(), 20, GxEPD_BLACK);
    text.setFont(u8g2_font_9x15_t_cyrillic);
    text.setForegroundColor(GxEPD_WHITE);
    text.setBackgroundColor(GxEPD_BLACK);
    text.setCursor(4, 15);
    text.print(head);
    text.setCursor(display.width() - 58, 15);
    text.print(cfg.ble_mod6);
    text.setFont(u8g2_font_6x13_t_cyrillic);
    text.setForegroundColor(GxEPD_BLACK);
    text.setBackgroundColor(GxEPD_WHITE);
    for (uint8_t i = 0; i < kLines; ++i) {
      text.setCursor(4, 36 + i * 16);
      text.print(s.line[i]);
    }
  } while (display.nextPage());
}

void ui_task(void *) {
  epd_spi.begin(EPD_CLK, -1, EPD_DIN, -1);
  display.epd2.selectSPI(epd_spi, SPISettings(4000000, MSBFIRST, SPI_MODE0));
  display.init(0, true, 10, false);
  display.setRotation(1);
  text.begin(display);
  const uint8_t pins[3] = {BTN_UP, BTN_OK, BTN_DOWN};
  bool was[3] = {false, false, false};
  for (uint8_t pin : pins) pinMode(pin, INPUT_PULLUP);

  Page page = PAGE_NET;
  Screen shown = {};
  uint32_t drawn_ms = 0, checked_ms = 0;
  uint8_t partials = 0;
  bool first = true, pressed = true;
  for (;;) {
    for (uint8_t i = 0; i < 3; ++i) {
      const bool down = digitalRead(pins[i]) == LOW;
      if (down && !was[i]) {
        if (i == 0) page = (Page)((page + PAGE_COUNT - 1) % PAGE_COUNT);
        if (i == 2) page = (Page)((page + 1) % PAGE_COUNT);
        if (i == 1) action(page);
        pressed = true;
      }
      was[i] = down;
    }
    const uint32_t now = millis();
    /* Электронные чернила обновляются медленно: сразу — по кнопке и ответу, иначе только если что-то изменилось. */
    const bool periodic = now - checked_ms >= 15000;
    if (first || pressed || (dirty && now - drawn_ms >= 1500) || periodic) {
      checked_ms = now;
      dirty = false;
      Screen next;
      compose(page, next);
      if (first || pressed || memcmp(&next, &shown, sizeof(next)) != 0) {
        const bool full = first || partials >= 20;
        draw(page, next, full);
        partials = full ? 0 : partials + 1;
        shown = next;
        drawn_ms = millis();
        first = pressed = false;
      }
    }
    vTaskDelay(pdMS_TO_TICKS(25));
  }
}

}  // namespace

void setup() {
  Serial.begin(115200);
  kl_ota_esp32_early_guard();
  node().begin();
  xTaskCreate(ui_task, "pocket_ui", 8192, nullptr, 1, nullptr);
}

void loop() { node().loop(); }
