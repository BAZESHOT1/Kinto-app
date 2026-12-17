/* Доступ клиентов к модулю: права, очередь, адресация ответов. Подключается из test_core.cpp. */

struct MultiLink : public IClientLink {
  bool conn[KL_CLIENT_SLOTS];
  uint8_t gen[KL_CLIENT_SLOTS];
  bool kicked[KL_CLIENT_SLOTS];
  uint8_t out[KL_CLIENT_SLOTS][8192];
  size_t out_len[KL_CLIENT_SLOTS];
  MultiLink() {
    memset(conn, 0, sizeof(conn));
    memset(gen, 0, sizeof(gen));
    memset(kicked, 0, sizeof(kicked));
    memset(out_len, 0, sizeof(out_len));
  }
  bool send(const uint8_t *d, size_t n) override { return send_to(0, d, n); }
  bool connected() const override {
    for (int i = 0; i < KL_CLIENT_SLOTS; ++i) if (conn[i]) return true;
    return false;
  }
  uint16_t mtu() const override { return 250; }
  void poll(uint32_t) override {}
  void setReceiveCallback(kl_rx_callback_t, void *) override {}
  const char *name() const override { return "MULTI"; }
  uint8_t slots() const override { return KL_CLIENT_SLOTS; }
  bool client_connected(uint8_t c) const override { return c < KL_CLIENT_SLOTS && conn[c]; }
  uint8_t generation(uint8_t c) const override { return gen[c]; }
  bool trusted() const override { return false; }
  void kick(uint8_t c) override { kicked[c] = true; conn[c] = false; }
  bool send_to(uint8_t c, const uint8_t *d, size_t n) override {
    if (!conn[c] || out_len[c] + n > sizeof(out[c])) return false;
    memcpy(out[c] + out_len[c], d, n);
    out_len[c] += n;
    return true;
  }
  void join(uint8_t c) { conn[c] = true; gen[c]++; }
  void clear() { memset(out_len, 0, sizeof(out_len)); }
  /* Последний кадр указанного типа, отправленный клиенту. */
  const uint8_t *last(uint8_t c, uint8_t type) const {
    const uint8_t *found = nullptr;
    for (size_t i = 0; i + KL_CLIENT_HEADER_SIZE < out_len[c];) {
      const size_t n = KL_CLIENT_HEADER_SIZE + (out[c][i + 7] | (out[c][i + 8] << 8)) + 2;
      if (out[c][i] != KL_CLIENT_MAGIC0) break;
      if (out[c][i + 3] == type) found = out[c] + i + KL_CLIENT_HEADER_SIZE;
      i += n;
    }
    return found;
  }
};

/* В тестах «подпись» — 8 байт: первые байты дайджеста. Так проверяется, что подписано именно то, что нужно. */
static bool acc_verify(void *, const uint8_t digest[32], const uint8_t *sig, size_t len) {
  return len == 8 && memcmp(digest, sig, 8) == 0;
}
static bool acc_proof(void *, const uint8_t digest[32], const uint8_t desc[97]) { return memcmp(digest, desc + 33, 8) == 0; }
static int g_cfg_owner = -1;
static void acc_config(void *, const char *, size_t, bool owner) { g_cfg_owner = owner ? 1 : 0; }
static bool g_radio_ready = true;
static bool acc_ready(void *) { return g_radio_ready; }

static void acc_frame(KlintoClientBridge &b, uint8_t client, uint8_t type, const uint8_t *p, size_t n) {
  uint8_t f[800];
  b.on_link_data(f, build_client_frame(f, type, p, n), client);
}

/* Пройти вход от имени пользователя net; grant_iat != 0 — приложить разрешение. Возвращает [level, reason]. */
static uint16_t acc_login(KlintoClientBridge &b, MultiLink &l, uint8_t c, uint32_t net, uint32_t key, uint32_t iat,
                          uint32_t grant_iat, uint32_t grant_exp, bool forge = false) {
  uint8_t begin[21] = {1};
  kl_write_le32(begin + 1, key);
  for (int i = 0; i < 16; ++i) begin[5 + i] = (uint8_t)(i + c);
  acc_frame(b, c, KL_CF_AUTH_BEGIN, begin, sizeof(begin));
  const uint8_t *ch = l.last(c, KL_CF_AUTH_CHALLENGE);
  if (!ch) return 0xFFFF;
  uint8_t out[300] = {1};
  size_t n = 1;
  kl_pass_t p;
  memset(&p, 0, sizeof(p));
  memcpy(p.prefix, "aabbccdd", 8);
  p.net_id = net; p.key_id = key; p.iat = iat; p.exp = iat + 1000000;
  p.pub[0] = 2;
  uint8_t d[32];
  kl_pass_digest(&p, d);
  memcpy(out + n, p.prefix, 8);
  kl_write_le32(out + n + 8, net); kl_write_le32(out + n + 12, key);
  kl_write_le32(out + n + 16, iat); kl_write_le32(out + n + 20, p.exp);
  memcpy(out + n + 24, p.pub, 33);
  out[n + 57] = 8;
  memcpy(out + n + 58, d, 8);
  n += 66;
  kl_proof_digest("7bd24c", ch + 2, begin + 5, d);
  if (forge) d[0] ^= 1;
  memset(out + n, 0, 64);
  memcpy(out + n, d, 8);
  n += 64;
  if (grant_iat) {
    kl_grant_t g;
    memset(&g, 0, sizeof(g));
    g.net_id = net; g.iat = grant_iat; g.exp = grant_exp;
    kl_grant_digest("7bd24c", &g, d);
    out[n++] = 21;
    kl_write_le32(out + n, net); kl_write_le32(out + n + 4, grant_iat); kl_write_le32(out + n + 8, grant_exp);
    out[n + 12] = 8;
    memcpy(out + n + 13, d, 8);
    n += 21;
  } else {
    out[n++] = 0;
  }
  acc_frame(b, c, KL_CF_AUTH, out, n);
  const uint8_t *r = l.last(c, KL_CF_AUTH_RESULT);
  return r ? (uint16_t)((r[1] << 8) | r[2]) : 0xFFFE;
}

static void acc_rpc(KlintoClientBridge &b, uint8_t c, uint64_t uuid) {
  uint8_t up[KL_CLIENT_UP_HEADER + 6] = {0};
  kl_write_le32(up, KL_ANY_GATEWAY_ID);
  kl_write_le64(up + 5, uuid);
  up[KL_CLIENT_UP_HEADER] = KL_RPC_DATA_PAYLOAD;
  acc_frame(b, c, KL_CF_RPC_UP, up, sizeof(up));
}

static int acc_sent(const BridgeWorld &w) {
  int n = 0;
  for (int i = 0; i < w.world.sent_count; ++i) n += w.world.sent[i].type == KL_TYPE_DATA_PAYLOAD ? 1 : 0;
  return n;
}

static void test_access(void) {
  const uint32_t T = 1800000000u;
  const uint32_t OWNER = 0xAABBCCDDu, GUEST = 777u;
  kl_config_t cfg;
  kl_config_defaults(&cfg);
  cfg.node_id = 11;
  cfg.owner_net_id = OWNER;
  memcpy(cfg.owner_ble_prefix, "aabbccdd", 9);
  memcpy(cfg.ble_mod6, "7bd24c", 7);
  static BridgeWorld w;
  memset(&w, 0, sizeof(w));
  kl_router_sink_t rs = {&w, bw_send, bw_deliver, bw_status, bw_archive, NULL, NULL};
  static KlintoRouter router;
  router.init(&cfg, &rs);
  router.seed_route(22, 22, KL_IFACE_ESPNOW, 1, -50, 5000);
  static MultiLink link;
  static KlintoFlashQueue q;
  static KlintoClientBridge b;
  kl_bridge_sink_t sink;
  memset(&sink, 0, sizeof(sink));
  sink.config = acc_config;
  sink.verify_owner_claim = acc_verify;
  sink.verify_proof = acc_proof;
  sink.radio_ready = acc_ready;
  b.init(&router, &cfg, &link, &q, &sink);
  w.bridge_ctx.bridge = &b;

  /* Личный модуль: без пропуска и разрешения передавать нельзя. */
  link.join(0);
  CHECK(b.client_level(0) == KL_ACCESS_NONE);
  acc_rpc(b, 0, 1);
  CHECK(acc_sent(w) == 0);
  CHECK(acc_login(b, link, 0, GUEST, 5, T, 0, 0) == ((KL_ACCESS_NONE << 8) | KL_ACC_NEED_GRANT));
  /* Ждёт решения владельца: может отправить запрос (немного) и получить ответ, но не больше. */
  CHECK(b.waiting(0));
  int passed = 0;
  for (int i = 0; i < 30; ++i) { acc_rpc(b, 0, 1000 + i); }
  passed = acc_sent(w);
  CHECK(passed == 12);
  w.world.sent_count = 0;
  /* Разрешение на 10 минут; чужая подпись не проходит. */
  CHECK(acc_login(b, link, 0, GUEST, 5, T, T, T + 600, true) == ((KL_ACCESS_NONE << 8) | KL_ACC_BAD_SIGNATURE));
  CHECK(acc_login(b, link, 0, GUEST, 5, T, T, T + 600) == (KL_ACCESS_GUEST << 8));
  acc_rpc(b, 0, 2);
  CHECK(acc_sent(w) == 1);

  /* Гость не владелец: настройки приходят с признаком «не владелец», привязка по Bluetooth закрыта. */
  acc_frame(b, 0, KL_CF_CONFIG, (const uint8_t *)"{\"name\":\"x\"}", 12);
  CHECK(g_cfg_owner == 0);

  /* Владелец определяется по пропуску. */
  link.join(1);
  CHECK(acc_login(b, link, 1, OWNER, 9, T, 0, 0) == (KL_ACCESS_OWNER << 8));
  acc_frame(b, 1, KL_CF_CONFIG, (const uint8_t *)"{\"name\":\"x\"}", 12);
  CHECK(g_cfg_owner == 1);

  /* Ответ из сети получает только тот телефон, чья метка стоит в msg_uuid; без метки — владелец. */
  kl_packet_t down;
  kl_packet_init(&down, KL_TYPE_DATA_PAYLOAD, 22, 11, KL_BROADCAST_ID, 0);
  kl_packet_set_payload(&down, "x", 1);
  link.clear();
  down.msg_uuid = ((uint64_t)kl_client_tag(5) << 52) | 10;
  b.deliver_mesh(&down);
  CHECK(link.last(0, KL_CF_RPC_DOWN) && !link.last(1, KL_CF_RPC_DOWN));
  link.clear();
  down.msg_uuid = 11;
  b.deliver_mesh(&down);
  CHECK(!link.last(0, KL_CF_RPC_DOWN) && link.last(1, KL_CF_RPC_DOWN));

  /* Отзыв во время сессии. Новое разрешение после отзыва снова действует. */
  b.revocations().revoke(GUEST, T + 5);
  CHECK(b.client_level(0) == KL_ACCESS_NONE);
  CHECK(acc_login(b, link, 0, GUEST, 5, T, T, T + 600) == ((KL_ACCESS_NONE << 8) | KL_ACC_REVOKED));
  CHECK(acc_login(b, link, 0, GUEST, 5, T, T + 6, 0) == (KL_ACCESS_GUEST << 8));
  /* Просроченное разрешение: время модуля уже известно из более свежего документа. */
  CHECK(acc_login(b, link, 0, GUEST, 5, T + 2000, T + 10, T + 600) == ((KL_ACCESS_NONE << 8) | KL_ACC_EXPIRED));

  /* Новое соединение в том же слоте прав не наследует. */
  link.join(1);
  CHECK(b.client_level(1) == KL_ACCESS_NONE);

  /* Личный → публичный: гость допускается без разрешения; гостей можно запретить совсем. */
  kl_access_cfg_t a = b.access();
  a.is_public = true;
  b.set_access(a);
  CHECK(b.client_level(1) == KL_ACCESS_GUEST);
  a.guests_enabled = false;
  b.set_access(a);
  CHECK(b.client_level(1) == KL_ACCESS_NONE);

  /* Отзыв не теряется при переполнении списка. */
  KlintoRevocations r;
  for (uint32_t i = 0; i < KL_REVOKED_SLOTS + 1; ++i) r.revoke(100 + i, T + i);
  kl_grant_t g;
  memset(&g, 0, sizeof(g));
  g.net_id = 100;
  g.iat = T;
  CHECK(r.revoked(g));
  g.iat = T + 100;
  CHECK(!r.revoked(g));

  /* Очередь: владелец раньше гостей, гости по кругу, один гость очередь не занимает. */
  static KlintoClientScheduler s;
  kl_packet_t p;
  kl_packet_init(&p, KL_TYPE_DATA_PAYLOAD, 1, 2, 3, 0);
  int accepted = 0;
  for (int i = 0; i < 15; ++i) accepted += s.push(2, false, &p, 0) ? 1 : 0;
  CHECK(accepted == KL_SCHED_GUEST_MAX);
  CHECK(s.push(3, false, &p, 0));
  CHECK(s.push(0, true, &p, 0));
  uint8_t who = 9;
  CHECK(s.pop(&p, &who, 0) && who == 0);
  CHECK(s.pop(&p, &who, 0) && who == 2);
  CHECK(s.pop(&p, &who, 0) && who == 3);
  for (int i = 0; i < 12; ++i) s.push(0, true, &p, 0);
  int owner_first = 0;
  for (int i = 0; i < 5; ++i) { s.pop(&p, &who, 0); owner_first += who == 0 ? 1 : 0; }
  CHECK(owner_first == 4); /* гостей совсем не забываем */
  s.drop_client(0);
  s.drop_client(2);
  CHECK(s.depth() == 0);

  /* Файловый поток не задерживает сообщения: DATA_PAYLOAD обгоняет FILE_CHUNK того же владельца. */
  kl_packet_t filep;
  kl_packet_init(&filep, KL_TYPE_FILE_CHUNK, 1, 2, 3, 0);
  kl_packet_init(&p, KL_TYPE_DATA_PAYLOAD, 1, 2, 3, 0);
  CHECK(s.push(0, true, &filep, 0));
  CHECK(s.push(0, true, &p, 0));
  CHECK(s.pop(&p, &who, 0) && p.type == KL_TYPE_DATA_PAYLOAD);
  CHECK(s.pop(&p, &who, 0) && p.type == KL_TYPE_FILE_CHUNK);
  CHECK(s.depth() == 0);

  /* Честность: большой отправитель не задерживает маленького.
   * Владельцы идут по кругу: A забил очередь (19 пакетов — больше мест нет), B поставил один —
   * B уходит за 2 хода, а не после всех 19 пакетов A (как было бы при FIFO по order). */
  static KlintoClientScheduler fair;
  int a_accepted = 0;
  for (int i = 0; i < KL_SCHED_SLOTS - 1; ++i) a_accepted += fair.push(0, true, &p, 0) ? 1 : 0;
  CHECK(a_accepted == KL_SCHED_SLOTS - 1);
  CHECK(fair.push(1, true, &p, 0));
  int turns = 0;
  bool b_served = false;
  while (turns < 10 && !b_served) {
    CHECK(fair.pop(&p, &who, 0));
    turns += 1;
    b_served = who == 1;
  }
  CHECK(b_served && turns <= 2);
  fair.drop_client(0);
  fair.drop_client(1);

  /* Гости тоже по кругу: очередь одного гостя ограничена, второй не ждёт её целиком. */
  static KlintoClientScheduler fair_guests;
  for (int i = 0; i < KL_SCHED_GUEST_MAX; ++i) CHECK(fair_guests.push(2, false, &p, 0));
  CHECK(fair_guests.push(3, false, &p, 0));
  turns = 0;
  bool guest3 = false;
  while (turns < 10 && !guest3) {
    CHECK(fair_guests.pop(&p, &who, 0));
    turns += 1;
    guest3 = who == 3;
  }
  CHECK(guest3 && turns <= 2);

  /* Старение: непрерывный голос не морит обычный пакет дольше KL_SCHED_AGE_MS. */
  static KlintoClientScheduler aging;
  kl_packet_t voicep;
  kl_packet_init(&voicep, KL_TYPE_DATA_PAYLOAD, 1, 2, 3, 0);
  voicep.qos = KL_QOS_VOICE;
  kl_packet_init(&p, KL_TYPE_DATA_PAYLOAD, 1, 2, 3, 0);
  p.qos = KL_QOS_NORMAL;
  for (int i = 0; i < KL_SCHED_SLOTS - 1; ++i) CHECK(aging.push(0, true, &voicep, 0));
  CHECK(aging.push(1, true, &p, 0));
  CHECK(aging.pop(&p, &who, KL_SCHED_AGE_MS) && who == 1);

  /* Радио занято — пакеты ждут в очереди и уходят позже. */
  a.guests_enabled = true;
  b.set_access(a);
  const int before = acc_sent(w);
  g_radio_ready = false;
  acc_rpc(b, 1, 50);
  CHECK(acc_sent(w) == before);
  g_radio_ready = true;
  b.loop(100);
  CHECK(acc_sent(w) == before + 1);
}

/* Шесть клиентов на модуле; седьмой получает отказ «занято», освободившееся место отдаётся новому. */
static void test_six_clients(void) {
  kl_config_t cfg;
  kl_config_defaults(&cfg);
  cfg.node_id = 11;
  cfg.owner_net_id = 0xAABBCCDDu;
  memcpy(cfg.owner_ble_prefix, "aabbccdd", 9);
  memcpy(cfg.ble_mod6, "7bd24c", 7);
  static BridgeWorld w;
  memset(&w, 0, sizeof(w));
  kl_router_sink_t rs = {&w, bw_send, bw_deliver, bw_status, bw_archive, NULL, NULL};
  static KlintoRouter router;
  router.init(&cfg, &rs);
  static MultiLink link;
  static KlintoFlashQueue q;
  static KlintoClientBridge b;
  kl_bridge_sink_t sink;
  memset(&sink, 0, sizeof(sink));
  sink.verify_owner_claim = acc_verify;
  sink.verify_proof = acc_proof;
  b.init(&router, &cfg, &link, &q, &sink);
  kl_access_cfg_t a = b.access();
  a.is_public = true;
  CHECK(a.max_clients == 6);
  b.set_access(a);
  uint32_t now = 10000;
  for (uint8_t i = 0; i < 6; ++i) {
    link.join(i);
    now += 1100;
    b.loop(now);
  }
  for (uint8_t i = 0; i < 6; ++i) CHECK(b.client_level(i) == KL_ACCESS_GUEST);
  link.join(6);
  now += 1100;
  b.loop(now);
  CHECK(b.client_level(6) == KL_ACCESS_NONE);
  const uint8_t *r = link.last(6, KL_CF_AUTH_RESULT);
  CHECK(r && r[1] == KL_ACCESS_NONE && r[2] == KL_ACC_BUSY);
  for (uint8_t i = 0; i < 6; ++i) CHECK(b.client_level(i) == KL_ACCESS_GUEST);
  /* Кто-то ушёл раньше, чем лишнего отключили: он занимает место. */
  link.conn[2] = false;
  now += 1100;
  b.loop(now);
  CHECK(b.client_level(6) == KL_ACCESS_GUEST);
  /* Снова полно; новый лишний отключается через несколько секунд. */
  link.join(2);
  for (int i = 0; i < 12; ++i) {
    now += 1000;
    b.loop(now);
  }
  CHECK(link.kicked[2] && !link.conn[2]);
  /* Владелец входит в заполненный модуль: уступает гость. */
  link.kicked[2] = false;
  link.join(2);
  CHECK(acc_login(b, link, 2, cfg.owner_net_id, 9, 1800000000u, 0, 0) == (KL_ACCESS_OWNER << 8));
  now += 1100;
  b.loop(now);
  CHECK(b.client_level(2) == KL_ACCESS_OWNER);
  CHECK(b.clients_count() == 6);
}
