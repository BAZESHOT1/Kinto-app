/**
 * API Kinto для самого модуля через kMesh — без Wi-Fi и без телефона. Для пейджеров, табло, датчиков.
 *
 * Ключ выдаёт владелец в приложении (страница модуля → «API-ключ модуля»). Он приходит зашифрованным, хранится в NVS и
 * действует только с этого модуля. Подключённые к модулю люди ключ не получают: запросы модуля шифруются его ключом, а
 * ответы не передаются по Bluetooth.
 *
 *   KlintoMeshApi &api = KlintoNode::instance().api();
 *   api.request("GET", "/v1/chats?limit=3", nullptr, [](void *, int status, const char *body, size_t len) { ... }, nullptr);
 *
 * Одновременно выполняется один запрос; ответ — до 6 КБ. status: HTTP-код, 0 — нет ответа.
 */
#ifndef KLINTO_MESH_API_H
#define KLINTO_MESH_API_H

#include "klinto_router.h"

#define KL_API_SCHEME 3
#define KL_API_MAX_BODY 6144

typedef void (*kl_api_cb_t)(void *ctx, int status, const char *body, size_t len);

class KlintoMeshApi {
 public:
  void begin(KlintoRouter *router, const char *key);
  bool ready() const { return has_key_ && router_; }
  bool busy() const { return pending_; }
  bool request(const char *method, const char *path, const char *json_body, kl_api_cb_t cb, void *ctx);
  /** Пакет из сети. true — это ответ модулю, клиентам его отдавать нельзя. */
  bool on_packet(const kl_packet_t *pkt);
  /** Вызывать из своей задачи: отдаёт готовый ответ в cb и следит за временем ожидания. */
  void loop(uint32_t now_ms);

 private:
  void finish(int status, const char *body, size_t len);
  void drop_rx();
  KlintoRouter *router_ = nullptr;
  bool has_key_ = false;
  uint8_t aes_[32] = {0};
  uint32_t key_id_ = 0;
  volatile bool pending_ = false;
  uint16_t req_id_ = 0;
  uint32_t started_ms_ = 0;
  kl_api_cb_t cb_ = nullptr;
  void *ctx_ = nullptr;
  uint8_t *rx_ = nullptr; /* конверт ответа; память берётся на время запроса */
  uint16_t rx_msg_ = 0;
  uint8_t rx_total_ = 0;
  uint32_t rx_mask_ = 0;
  size_t rx_len_ = 0;
  volatile bool rx_ready_ = false;
};

#endif  // KLINTO_MESH_API_H
