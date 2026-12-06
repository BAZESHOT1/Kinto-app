/* Бан по MAC на уровне радио, расчёт нагрузки и маршрутизация с учётом нагрузки соседей. */
#include <string>

static bool gw_inject_dummy(void *, const kl_packet_t *) { return true; }

/* Подставная подпись Hub: первые 8 байт дайджеста (настоящая — ECDSA ключом OTA, на хосте её нет). */
static bool ban_fake_verify(void *, const uint8_t digest[32], const uint8_t *sig, size_t sig_len) {
  return sig_len == 8 && !memcmp(sig, digest, 8);
}

static kl_ban_event_t ban_ev(uint8_t kind, uint32_t seq, uint32_t id, uint32_t ttl, uint32_t elapsed = 0) {
  kl_ban_event_t e;
  memset(&e, 0, sizeof(e));
  e.kind = kind;
  e.seq = seq;
  e.id = id;
  e.ttl_s = ttl;
  e.elapsed_s = elapsed;
  uint8_t digest[32];
  kl_ban_event_digest(kind, seq, id, ttl, digest);
  memcpy(e.sig, digest, 8);
  e.sig_len = 8;
  return e;
}

static kl_packet_t ban_frame(const kl_ban_event_t *e, uint32_t src) {
  kl_packet_t pkt;
  kl_packet_init(&pkt, KL_TYPE_NODE_CONFIG, src, KL_BROADCAST_ID, KL_BROADCAST_ID, 0);
  uint8_t payload[KL_MAX_PAYLOAD];
  const size_t n = kl_ban_encode_event(e, payload, sizeof(payload));
  kl_packet_set_payload(&pkt, payload, n);
  return pkt;
}

static void test_ban_store(void) {
  /* Формат подписываемой строки совпадает с Hub (signBanEvent в ota.ts). */
  uint8_t d1[32], d2[32];
  kl_ban_event_digest(KL_BAN_KIND_BAN, 7, 42, KL_BAN_TTL_S, d1);
  const char *canon = "KLINTO-BAN2|b|7|0000002a|259200";
  kl_sha256(canon, strlen(canon), d2);
  CHECK(!memcmp(d1, d2, 32));
  kl_ban_event_digest(KL_BAN_KIND_UNBAN, 8, 42, 100, d1);
  canon = "KLINTO-BAN2|u|8|0000002a|100";
  kl_sha256(canon, strlen(canon), d2);
  CHECK(!memcmp(d1, d2, 32));

  /* Кадр туда и обратно; обрезанный не разбирается. */
  kl_ban_event_t e = ban_ev(KL_BAN_KIND_BAN, 7, 5000, KL_BAN_TTL_S, 12);
  uint8_t wire[KL_MAX_PAYLOAD];
  const size_t wl = kl_ban_encode_event(&e, wire, sizeof(wire));
  CHECK(wl == KL_BAN_FIXED_LEN + 8 && wire[0] == KL_RPC_BAN_EVENT && KL_RPC_BAN_EVENT == 0x35);
  kl_ban_event_t back;
  CHECK(kl_ban_decode_event(wire, wl, &back) && back.id == 5000 && back.seq == 7 && back.ttl_s == KL_BAN_TTL_S &&
        back.elapsed_s == 12 && back.kind == KL_BAN_KIND_BAN);
  CHECK(!kl_ban_decode_event(wire, wl - 1, &back));

  KlintoBanStore st;
  st.set_verifier(ban_fake_verify, nullptr);
  CHECK(st.accept(&e) == KL_BAN_APPLIED);
  CHECK(st.banned(5000) && !st.banned(5001) && st.count() == 1);
  CHECK(st.entries()[0].rem_s == KL_BAN_TTL_S - 12);
  /* Повтор того же события срок не продлевает. */
  kl_ban_event_t again = e;
  again.elapsed_s = 0;
  CHECK(st.accept(&again) == KL_BAN_SAME && st.entries()[0].rem_s == KL_BAN_TTL_S - 12);
  /* Подделка и узел без проверяющего. */
  kl_ban_event_t forged = ban_ev(KL_BAN_KIND_BAN, 9, 6000, KL_BAN_TTL_S);
  forged.sig[0] ^= 0xFF;
  CHECK(st.accept(&forged) == KL_BAN_REJECTED && !st.banned(6000));
  KlintoBanStore bare;
  CHECK(bare.accept(&e) == KL_BAN_REJECTED);
  CHECK(bare.apply_trusted(&e) == KL_BAN_APPLIED && bare.banned(5000)); /* Hub по TLS */

  /* TTL 72 ч: уменьшается по uptime, по истечении запись удаляется. */
  KlintoBanStore t;
  t.set_verifier(ban_fake_verify, nullptr);
  kl_ban_event_t te = ban_ev(KL_BAN_KIND_BAN, 1, 77, KL_BAN_TTL_S);
  CHECK(t.accept(&te) == KL_BAN_APPLIED);
  const uint32_t t0 = 4000000000u; /* uptime у границы переполнения: разность беззнаковая */
  CHECK(!t.expire(t0));
  CHECK(!t.expire(t0 + 259199u * 1000u) && t.banned(77) && t.entries()[0].rem_s == 1);
  CHECK(t.expire(t0 + 259200u * 1000u) && !t.banned(77) && t.count() == 0);
  /* Событие с уже вышедшим сроком не применяется. */
  kl_ban_event_t late = ban_ev(KL_BAN_KIND_BAN, 2, 78, 100, 100);
  CHECK(t.accept(&late) == KL_BAN_OLD && !t.banned(78));

  /* Unban: бан снят, «надгробие» не даёт повтору старого ban-кадра вернуть блокировку. */
  CHECK(st.accept(&e) == KL_BAN_SAME);
  kl_ban_event_t un = ban_ev(KL_BAN_KIND_UNBAN, 10, 5000, 600);
  CHECK(st.accept(&un) == KL_BAN_APPLIED && !st.banned(5000));
  CHECK(st.count() == 1 && st.entries()[0].kind == KL_BAN_KIND_UNBAN);
  CHECK(st.accept(&e) == KL_BAN_OLD && !st.banned(5000));
  /* Новый бан (seq больше) снова действует. */
  kl_ban_event_t reban = ban_ev(KL_BAN_KIND_BAN, 11, 5000, KL_BAN_TTL_S);
  CHECK(st.accept(&reban) == KL_BAN_APPLIED && st.banned(5000));
  /* Надгробие живёт свой срок и исчезает. */
  KlintoBanStore u;
  u.set_verifier(ban_fake_verify, nullptr);
  kl_ban_event_t b1 = ban_ev(KL_BAN_KIND_BAN, 1, 9, KL_BAN_TTL_S);
  kl_ban_event_t u1 = ban_ev(KL_BAN_KIND_UNBAN, 2, 9, 30);
  CHECK(u.accept(&b1) == KL_BAN_APPLIED && u.accept(&u1) == KL_BAN_APPLIED && u.count() == 1);
  u.expire(1000);
  CHECK(u.expire(1000 + 31000) && u.count() == 0);

  /* Таблица на 32 записи: при переполнении вытесняется запись с наименьшим остатком. */
  KlintoBanStore full;
  full.set_verifier(ban_fake_verify, nullptr);
  for (uint32_t i = 0; i < KL_BAN_MAX; ++i) {
    kl_ban_event_t x = ban_ev(KL_BAN_KIND_BAN, 100 + i, 1000 + i, KL_BAN_TTL_S, i == 3 ? 200000u : 0u);
    CHECK(full.accept(&x) == KL_BAN_APPLIED);
  }
  CHECK(full.count() == KL_BAN_MAX);
  kl_ban_event_t extra = ban_ev(KL_BAN_KIND_BAN, 500, 2000, KL_BAN_TTL_S);
  CHECK(full.accept(&extra) == KL_BAN_APPLIED && full.count() == KL_BAN_MAX);
  CHECK(full.banned(2000) && !full.banned(1003) && full.banned(1004));

  /* JSON от Hub. */
  const char *json =
      "{\"ok\":true,\"seq\":12,\"more\":true,\"events\":[{\"k\":\"b\",\"id\":42,\"seq\":11,\"ttl\":259200,\"el\":5,"
      "\"sig\":\"0102030405060708\"},{\"k\":\"u\",\"id\":43,\"seq\":12,\"ttl\":600,\"el\":0,\"sig\":\"0a0b\"}]}";
  kl_ban_event_t evs[4];
  uint8_t n = 0;
  bool more = false;
  CHECK(kl_ban_parse_events(json, strlen(json), evs, 4, &n, &more) && n == 2 && more);
  CHECK(evs[0].kind == KL_BAN_KIND_BAN && evs[0].id == 42 && evs[0].seq == 11 && evs[0].elapsed_s == 5 &&
        evs[0].sig_len == 8);
  CHECK(evs[1].kind == KL_BAN_KIND_UNBAN && evs[1].id == 43 && evs[1].ttl_s == 600 && evs[1].sig_len == 2);
  const char *none = "{\"ok\":true,\"seq\":0,\"more\":false,\"events\":[]}";
  CHECK(kl_ban_parse_events(none, strlen(none), evs, 4, &n, &more) && n == 0 && !more);
  CHECK(!kl_ban_parse_events("{}", 2, evs, 4, &n, &more));

  /* NVS: hex туда и обратно (подписи не хранятся). */
  char hex[KL_BAN_HEX_MAX];
  CHECK(kl_ban_to_hex(full.entries(), full.count(), hex, sizeof(hex)) > 0);
  kl_ban_entry_t rd[KL_BAN_MAX];
  CHECK(kl_ban_from_hex(hex, rd, KL_BAN_MAX) == KL_BAN_MAX && rd[0].id == full.entries()[0].id &&
        rd[0].rem_s == full.entries()[0].rem_s && rd[0].sig_len == 0);
  CHECK(kl_ban_from_hex("00", rd, KL_BAN_MAX) == 0);
}

static void test_ban_router_direct(void) {
  kl_config_t cfg;
  kl_config_defaults(&cfg);
  cfg.node_id = 100;
  cfg.role = KL_ROLE_GATEWAY;
  FakeWorld w;
  memset(&w, 0, sizeof(w));
  kl_router_sink_t sink = {&w, fake_send, fake_deliver, fake_status, fake_archive, NULL, NULL, NULL};
  KlintoRouter g;
  g.init(&cfg, &sink);

  const auto uplink_from = [&](uint32_t src, uint32_t t) {
    kl_packet_t p;
    kl_packet_init(&p, KL_TYPE_DATA, src, KL_ANY_GATEWAY_ID, 100, KL_FLAG_TO_INTERNET | KL_FLAG_NEED_ACK);
    p.msg_uuid = 0x1000 + src;
    kl_packet_set_payload(&p, "hi", 2);
    g.on_packet(&p, KL_IFACE_ESPNOW, -60, t);
  };
  kl_ban_event_t ev = ban_ev(KL_BAN_KIND_BAN, 1, 666, KL_BAN_TTL_S);
  CHECK(g.apply_ban_event(&ev));
  CHECK(g.is_banned(666) && !g.is_banned(667) && g.ban_count() == 1);

  uplink_from(667, 1000);
  CHECK(w.delivered == 1);
  CHECK(w.sent_count >= 1 && w.sent[w.sent_count - 1].type == KL_TYPE_ACK);
  const int sent_before = w.sent_count;
  const int delivered_before = w.delivered;
  uplink_from(666, 1100);
  /* Бан-источник: не доставлено, ACK не отправлен, ничего не передано, счётчик растёт. */
  CHECK(w.delivered == delivered_before);
  CHECK(w.sent_count == sent_before);
  CHECK(g.stats()->dropped_banned == 1);
  /* Повтор как передатчик (last_hop) тоже отбрасывается. */
  kl_packet_t relayed;
  kl_packet_init(&relayed, KL_TYPE_DATA, 700, KL_ANY_GATEWAY_ID, 100, KL_FLAG_TO_INTERNET);
  relayed.last_hop_id = 666;
  relayed.hop_count = 1;
  kl_packet_set_payload(&relayed, "x", 1);
  g.on_packet(&relayed, KL_IFACE_ESPNOW, -60, 1200);
  CHECK(g.stats()->dropped_banned == 2 && w.delivered == delivered_before);
  /* Старое событие не заменяет новое; unban — событие отмены. */
  kl_ban_event_t old = ban_ev(KL_BAN_KIND_BAN, 0 + 1, 666, KL_BAN_TTL_S);
  CHECK(!g.apply_ban_event(&old));
  kl_ban_event_t un = ban_ev(KL_BAN_KIND_UNBAN, 2, 666, 3600);
  CHECK(g.apply_ban_event(&un));
  CHECK(!g.is_banned(666));
  uplink_from(666, 1300);
  CHECK(w.delivered == delivered_before + 1);
}

struct BanSinkCtx {
  FakeWorld w;
  int changed;
  uint8_t count;
  kl_ban_entry_t last[KL_BAN_MAX];
};
static void ban_changed_cb(void *ctx, const kl_ban_entry_t *e, uint8_t n) {
  BanSinkCtx *c = (BanSinkCtx *)ctx;
  c->changed++;
  c->count = n;
  for (uint8_t i = 0; i < n; ++i) c->last[i] = e[i];
}

/* Узел принимает события из эфира: только с подписью Hub, сохраняет, ретранслирует, TTL истекает, после «перезагрузки» помнит. */
static void test_ban_node_air(void) {
  kl_config_t cfg;
  kl_config_defaults(&cfg);
  cfg.node_id = 50;
  cfg.role = KL_ROLE_ROUTER;
  BanSinkCtx ctx;
  memset(&ctx, 0, sizeof(ctx));
  kl_router_sink_t sink = {&ctx, fake_send, fake_deliver, nullptr, nullptr, NULL, NULL, ban_changed_cb};
  KlintoRouter n;
  n.init(&cfg, &sink);
  n.set_ban_verifier(ban_fake_verify, nullptr);

  kl_ban_event_t ev = ban_ev(KL_BAN_KIND_BAN, 1, 32, KL_BAN_TTL_S);
  kl_packet_t f = ban_frame(&ev, 100);
  n.on_packet(&f, KL_IFACE_ESPNOW, -60, 1000);
  CHECK(n.is_banned(32) && n.ban_count() == 1);
  CHECK(ctx.changed == 1 && ctx.count == 1);
  n.tick(1300);
  bool relayed = false;
  for (int i = 0; i < ctx.w.sent_count; ++i) relayed = relayed || ctx.w.sent[i].type == KL_TYPE_NODE_CONFIG;
  CHECK(relayed);
  /* Подделка (событие без подписи Hub) отвергается. */
  kl_ban_event_t evil = ban_ev(KL_BAN_KIND_BAN, 2, 31, KL_BAN_TTL_S);
  evil.sig[0] ^= 0xFF;
  kl_packet_t ef = ban_frame(&evil, 101);
  n.on_packet(&ef, KL_IFACE_ESPNOW, -60, 2000);
  CHECK(!n.is_banned(31) && ctx.changed == 1);
  /* Дубль того же события (повторная рассылка шлюза с новым packet_id): применён один раз. */
  kl_packet_t again = ban_frame(&ev, 100);
  n.on_packet(&again, KL_IFACE_ESPNOW, -60, 3000);
  CHECK(ctx.changed == 1);
  /* Кадры бан-источника отбрасываются и не ретранслируются. */
  const auto data_sent = [&]() {
    int k = 0;
    for (int i = 0; i < ctx.w.sent_count; ++i) k += ctx.w.sent[i].type == KL_TYPE_DATA_PAYLOAD ? 1 : 0;
    return k;
  };
  const int before = data_sent();
  kl_packet_t b;
  kl_packet_init(&b, KL_TYPE_DATA, 32, KL_BROADCAST_ID, KL_BROADCAST_ID, 0);
  b.msg_uuid = 5;
  kl_packet_set_payload(&b, "spam", 4);
  n.on_packet(&b, KL_IFACE_ESPNOW, -60, 4000);
  n.tick(4400);
  CHECK(data_sent() == before);
  CHECK(n.stats()->dropped_banned == 1);

  /* Unban из эфира снимает блокировку. */
  kl_ban_event_t un = ban_ev(KL_BAN_KIND_UNBAN, 3, 32, 3600);
  kl_packet_t uf = ban_frame(&un, 100);
  n.on_packet(&uf, KL_IFACE_ESPNOW, -60, 5000);
  CHECK(!n.is_banned(32) && ctx.changed == 2);

  /* TTL: запись со сроком 10 с исчезает по uptime, NVS получает пустую таблицу. */
  KlintoRouter m;
  BanSinkCtx mctx;
  memset(&mctx, 0, sizeof(mctx));
  kl_router_sink_t msink = {&mctx, fake_send, fake_deliver, nullptr, nullptr, NULL, NULL, ban_changed_cb};
  m.init(&cfg, &msink);
  m.set_ban_verifier(ban_fake_verify, nullptr);
  kl_ban_event_t shortb = ban_ev(KL_BAN_KIND_BAN, 1, 40, KL_BAN_TTL_S, KL_BAN_TTL_S - 10);
  kl_packet_t sf = ban_frame(&shortb, 100);
  m.on_packet(&sf, KL_IFACE_ESPNOW, -60, 1000);
  CHECK(m.is_banned(40) && mctx.changed == 1);
  m.tick(1000);
  m.tick(9000);
  CHECK(m.is_banned(40));
  m.tick(12000);
  CHECK(!m.is_banned(40) && mctx.changed == 2 && mctx.count == 0);

  /* «Перезагрузка»: таблица из NVS действует сразу, сроки продолжают идти. */
  KlintoRouter n2;
  n2.init(&cfg, &sink);
  kl_ban_entry_t saved[1];
  memset(saved, 0, sizeof(saved));
  saved[0].id = 33;
  saved[0].seq = 4;
  saved[0].ttl_s = KL_BAN_TTL_S;
  saved[0].rem_s = 5;
  saved[0].kind = KL_BAN_KIND_BAN;
  n2.restore_bans(saved, 1);
  CHECK(n2.is_banned(33) && !n2.is_banned(34));
  n2.tick(1000);
  n2.tick(7000);
  CHECK(!n2.is_banned(33));
  /* Узел без проверяющего подпись не принимает ничего из эфира. */
  KlintoRouter n3;
  n3.init(&cfg, &sink);
  kl_packet_t f3 = ban_frame(&ev, 100);
  n3.on_packet(&f3, KL_IFACE_ESPNOW, -60, 1000);
  CHECK(!n3.is_banned(32));
}

/* Шлюз рассылает события соте: новые сразу, остальные по одному раз в KL_BAN_ANNOUNCE_MS; без подписи не рассылает. */
static void test_ban_gateway_announce(void) {
  kl_config_t cfg;
  kl_config_defaults(&cfg);
  cfg.node_id = 100;
  cfg.role = KL_ROLE_GATEWAY;
  FakeWorld w;
  memset(&w, 0, sizeof(w));
  kl_router_sink_t sink = {&w, fake_send, fake_deliver, fake_status, nullptr, NULL, NULL, NULL};
  KlintoRouter g;
  g.init(&cfg, &sink);
  const auto configs = [&]() {
    int n = 0;
    for (int i = 0; i < w.sent_count; ++i) n += w.sent[i].type == KL_TYPE_NODE_CONFIG ? 1 : 0;
    return n;
  };
  g.tick(1000);
  CHECK(configs() == 0); /* событий ещё нет */
  kl_ban_event_t a = ban_ev(KL_BAN_KIND_BAN, 1, 7001, KL_BAN_TTL_S);
  kl_ban_event_t b = ban_ev(KL_BAN_KIND_BAN, 2, 7002, KL_BAN_TTL_S);
  CHECK(g.apply_ban_event(&a) && g.apply_ban_event(&b));
  g.tick(2000);
  CHECK(configs() == 2); /* каждое событие — свой кадр, сразу */
  w.sent_count = 0;
  g.tick(10000);
  CHECK(configs() == 0);
  g.tick(2000 + KL_BAN_ANNOUNCE_MS + 10);
  CHECK(configs() == 1); /* по одному за период, по кругу */
  w.sent_count = 0;
  g.tick(2000 + 2 * KL_BAN_ANNOUNCE_MS + 20);
  CHECK(configs() == 1);
  /* Кадр — broadcast без шифрования, op 0x35; elapsed_s растёт вместе с uptime шлюза. */
  kl_ban_event_t got;
  for (int i = 0; i < w.sent_count; ++i) {
    if (w.sent[i].type != KL_TYPE_NODE_CONFIG) continue;
    CHECK(w.sent[i].dst_id == KL_BROADCAST_ID && w.sent[i].payload[0] == KL_RPC_BAN_EVENT);
    CHECK(!(w.sent[i].flags & KL_FLAG_TEMP_MESH_KEY));
    CHECK(kl_ban_decode_event(w.sent[i].payload, w.sent[i].payload_len, &got) && got.ttl_s == KL_BAN_TTL_S);
    CHECK(got.elapsed_s >= 60 && got.elapsed_s <= 62);
  }
  /* Без подписи (восстановлено из NVS) рассылать нечего. */
  KlintoRouter g2;
  FakeWorld w2;
  memset(&w2, 0, sizeof(w2));
  kl_router_sink_t sink2 = {&w2, fake_send, fake_deliver, fake_status, nullptr, NULL, NULL, NULL};
  g2.init(&cfg, &sink2);
  kl_ban_entry_t rs[1];
  memset(rs, 0, sizeof(rs));
  rs[0] = {7005, 9, KL_BAN_TTL_S, 1000, KL_BAN_KIND_BAN, 0, 0, {0}};
  g2.restore_bans(rs, 1);
  g2.tick(1000);
  g2.tick(1000 + 3 * KL_BAN_ANNOUNCE_MS);
  CHECK(g2.is_banned(7005));
  int c2 = 0;
  for (int i = 0; i < w2.sent_count; ++i) c2 += w2.sent[i].type == KL_TYPE_NODE_CONFIG ? 1 : 0;
  CHECK(c2 == 0);
}

struct BanFetchTransport : public FakeTransport {
  const char *body = nullptr;
  int fetches = 0;
  uint32_t last_since = 0;
  bool fetch_bans(uint32_t since, kl_ban_event_t *out, uint8_t max, uint8_t *n, bool *more) override {
    fetches++;
    last_since = since;
    return body && kl_ban_parse_events(body, strlen(body), out, max, n, more);
  }
};

struct BanGwCtx {
  int events;
  kl_ban_event_t last;
};
static void gw_ban_event(void *ctx, const kl_ban_event_t *e) {
  BanGwCtx *c = (BanGwCtx *)ctx;
  c->events++;
  c->last = *e;
}

static void test_ban_gateway_poll(void) {
  kl_config_t cfg;
  kl_config_defaults(&cfg);
  cfg.node_id = 100;
  cfg.role = KL_ROLE_GATEWAY;
  cfg.gateway_id = 100;
  BanFetchTransport t;
  KlintoFlashQueue q;
  BanGwCtx ctx;
  memset(&ctx, 0, sizeof(ctx));
  GatewayCtx gctx = {0, {}};
  (void)gctx;
  kl_gateway_sink_t sink = {&ctx, gw_inject_dummy, nullptr, gw_ban_event};
  KlintoGateway gw;
  gw.init(&cfg, &t, &q, &sink);
  t.body = "{\"ok\":true,\"seq\":4,\"more\":true,\"events\":[{\"k\":\"b\",\"id\":10,\"seq\":4,\"ttl\":259200,\"el\":0,"
           "\"sig\":\"0102030405060708\"}]}";
  gw.loop(1000);
  CHECK(t.fetches == 1 && ctx.events == 1 && ctx.last.id == 10 && ctx.last.seq == 4);
  /* Hub сказал «есть ещё»: следующий опрос сразу, с курсором. */
  t.body = "{\"ok\":true,\"seq\":5,\"more\":false,\"events\":[{\"k\":\"u\",\"id\":10,\"seq\":5,\"ttl\":600,\"el\":0,"
           "\"sig\":\"0102030405060708\"}]}";
  gw.loop(1100);
  CHECK(t.fetches == 2 && t.last_since == 4 && ctx.events == 2 && ctx.last.kind == KL_BAN_KIND_UNBAN);
  gw.loop(5000); /* раньше срока опроса */
  CHECK(t.fetches == 2);
  t.body = "{\"ok\":true,\"seq\":5,\"more\":false,\"events\":[]}";
  gw.loop(1100 + KL_BAN_POLL_MS + 1);
  CHECK(t.fetches == 3 && t.last_since == 5 && ctx.events == 2);
}

/* ------------------------------------------------------------- нагрузка --- */

struct PresenceCap {
  FakeWorld w;
  kl_packet_t pres;
  int count;
};
static void cap_presence(void *ctx, const kl_packet_t *pkt, int16_t, uint8_t) {
  PresenceCap *c = (PresenceCap *)ctx;
  c->pres = *pkt;
  c->count++;
}

static void test_load_score(void) {
  CHECK(kl_load_raw(0, 0, 0) == 0);
  CHECK(kl_load_raw(100, 100, 100) == 255);
  CHECK(kl_load_raw(100, 0, 0) == 153); /* только эфир: 60 % шкалы */
  CHECK(kl_load_raw(0, 100, 0) == 63 && kl_load_raw(0, 0, 100) == 38);
  CHECK(kl_load_raw(200, 200, 200) == 255); /* мусор не выходит за шкалу */
  /* Сглаживание: одиночный всплеск не раскачивает значение, устойчивая нагрузка достигается без перелёта. */
  CHECK(kl_load_smooth(0, 255) == 64);
  uint8_t v = 0;
  int steps = 0;
  while (v != 255 && steps < 40) {
    const uint8_t nv = kl_load_smooth(v, 255);
    CHECK(nv > v);
    v = nv;
    steps++;
  }
  CHECK(v == 255 && steps < 25);
  while (v && steps < 100) {
    v = kl_load_smooth(v, 0);
    steps++;
  }
  CHECK(v == 0);
  CHECK(kl_load_score_pct(0) == 0 && kl_load_score_pct(255) == 100 && kl_load_score_pct(128) == 50);
  /* Перегрузка с гистерезисом 80/65. */
  CHECK(!kl_load_overloaded(false, 80) && kl_load_overloaded(false, 81));
  CHECK(kl_load_overloaded(true, 65) && !kl_load_overloaded(true, 64));

  /* Узел: оценка по эфиру растёт, у отсутствующего LoRa — ноль; в присутствии идёт хвостом 0xA2 и помещается под подпись. */
  kl_load_reset(kl_load_meter());
  kl_config_t cfg;
  kl_config_defaults(&cfg);
  cfg.node_id = 100;
  cfg.role = KL_ROLE_GATEWAY;
  PresenceCap cap;
  memset(&cap, 0, sizeof(cap));
  kl_router_sink_t sink = {&cap, fake_send, fake_deliver, fake_status, nullptr, cap_presence, NULL, NULL};
  KlintoRouter r;
  r.init(&cfg, &sink);
  r.set_interface_mask(KL_IFACE_MASK_ESPNOW);
  /* Соседи: 2 по ESP-NOW и 6 по LoRa — самый тяжёлый случай для размера кадра. */
  for (uint32_t i = 0; i < 8; ++i) {
    kl_packet_t p;
    kl_packet_init(&p, KL_TYPE_DATA, 2001 + i, KL_BROADCAST_ID, KL_BROADCAST_ID, 0);
    p.msg_uuid = 900 + i;
    kl_packet_set_payload(&p, "n", 1);
    r.on_packet(&p, i < 2 ? KL_IFACE_ESPNOW : KL_IFACE_LORA, -80, 1000);
  }
  for (uint32_t sec = 0; sec < 30; ++sec) {
    kl_load_note(kl_load_meter(), KL_IFACE_ESPNOW, 900000u, 1000u * sec + 10u);
    if (sec % 2 == 0) r.tick(1000u * sec + 20u);
  }
  CHECK(r.load_score(KL_IFACE_ESPNOW) > 110 && r.load_score(KL_IFACE_ESPNOW) < 150);
  CHECK(r.load_score(KL_IFACE_LORA) == 0);
  r.request_presence();
  r.tick(30000);
  CHECK(cap.count >= 1);
  CHECK(cap.pres.payload_len <= KL_MAX_PAYLOAD - KL_CTRL_DESC_LEN);
  uint8_t le = 0, ll = 255;
  CHECK(kl_codec_presence_load(cap.pres.payload, cap.pres.payload_len, &le, &ll));
  CHECK(le == r.load_score(KL_IFACE_ESPNOW) && ll == 0);
  /* Телеметрия версии читается по-прежнему. */
  kl_presence_telemetry_t tel;
  CHECK(kl_codec_decode_presence_telemetry(cap.pres.payload, cap.pres.payload_len, &tel));
  /* Шлюз передаёт нагрузку Hub отдельными полями JSON. */
  FakeTransport t;
  KlintoFlashQueue q;
  kl_gateway_sink_t gsink = {nullptr, gw_inject_dummy, nullptr};
  KlintoGateway gw;
  gw.init(&cfg, &t, &q, &gsink);
  CHECK(gw.publish_presence(&cap.pres, -60, KL_IFACE_ESPNOW, 31000));
  char want[32];
  snprintf(want, sizeof(want), "\"load_e\":%u,\"load_l\":0", (unsigned)le);
  CHECK(strstr(t.up, want) != nullptr);
  /* Старый формат без хвоста: поля нагрузки нет. */
  uint8_t oldp[24];
  const size_t on = kl_codec_encode_presence(oldp, sizeof(oldp), 50, -80, 0, 1);
  CHECK(!kl_codec_presence_load(oldp, on, &le, &ll));
  kl_load_reset(kl_load_meter());
}

/* ---------------------------------------------------- маршрутизация --- */

static void route_feed(KlintoRouter &c, uint32_t relay, int16_t rssi, int pct, uint32_t t, uint32_t pid) {
  kl_packet_t b;
  kl_packet_init(&b, KL_TYPE_GW_BEACON, 100, KL_BROADCAST_ID, KL_BROADCAST_ID, 0);
  uint8_t pl[11] = {0};
  kl_write_le32(pl, relay);
  kl_write_le32(pl + 4, 100);
  kl_packet_set_payload(&b, pl, sizeof(pl));
  b.packet_id = pid;
  b.ttl = 10;
  b.hop_count = 1;
  b.last_hop_id = relay;
  b.qos = KL_COST_ESPNOW_HOP;
  b.frag_total = pct < 0 ? 0 : kl_load_code((uint8_t)pct, KL_LOAD_STEP_ESPNOW);
  c.on_packet(&b, KL_IFACE_ESPNOW, rssi, t);
}

static void test_route_load_aware(void) {
  kl_load_reset(kl_load_meter());
  CHECK(kl_load_decode(kl_load_code(91, KL_LOAD_STEP_ESPNOW), KL_LOAD_STEP_ESPNOW) == 91);
  /* Стоимость линка: перегруженный сосед заметно дороже, но не закрыт. */
  kl_link_quality_t q = {};
  q.iface = KL_IFACE_ESPNOW;
  q.rssi = -50;
  const uint8_t base = kl_link_cost(q);
  q.nbr_load_pct = 91;
  q.nbr_overloaded = true;
  CHECK(kl_link_cost(q) >= base + KL_COST_OVERLOAD);
  q.nbr_load_pct = 30;
  q.nbr_overloaded = false;
  CHECK(kl_link_cost(q) == base);

  kl_config_t cfg;
  kl_config_defaults(&cfg);
  cfg.node_id = 7;
  cfg.role = KL_ROLE_CLIENT;
  FakeWorld w;
  memset(&w, 0, sizeof(w));
  kl_router_sink_t sink = {&w, fake_send, fake_deliver, fake_status, nullptr, NULL, NULL, NULL};
  KlintoRouter c;
  c.init(&cfg, &sink);
  const uint32_t A = 21, B = 22;
  uint32_t t = 1000, pid = 1;
  const auto round = [&](int pa, int pb) {
    route_feed(c, A, -50, pa, t, pid++);
    route_feed(c, B, -78, pb, t + 10, pid++);
    t += 5000;
  };
  /* Оба спокойны: идём через ближний A. */
  for (int i = 0; i < 3; ++i) round(0, 0);
  CHECK(c.gateway_route()->valid && c.gateway_route()->next_hop_id == A);
  /* A перегружен (>80 %): обходим через B. */
  for (int i = 0; i < 3; ++i) round(91, 0);
  CHECK(c.gateway_route()->next_hop_id == B);
  /* Нагрузка A «дышит» около порога (70 <-> 84): гистерезис держит выбор, переключений нет. */
  const uint32_t fo = c.stats()->failovers;
  for (int i = 0; i < 10; ++i) round(i % 2 ? 84 : 70, 0);
  CHECK(c.gateway_route()->next_hop_id == B);
  CHECK(c.stats()->failovers == fo);
  /* Нагрузка A упала ниже 65 %: путь возвращается. */
  for (int i = 0; i < 4; ++i) round(0, 0);
  CHECK(c.gateway_route()->next_hop_id == A);

  /* Нет альтернативы: единственный перегруженный ретранслятор всё равно используется. */
  KlintoRouter solo;
  FakeWorld ws;
  memset(&ws, 0, sizeof(ws));
  kl_router_sink_t ssink = {&ws, fake_send, fake_deliver, fake_status, nullptr, NULL, NULL, NULL};
  solo.init(&cfg, &ssink);
  for (int i = 0; i < 3; ++i) route_feed(solo, A, -50, 98, 1000 + 5000u * (uint32_t)i, 100u + (uint32_t)i);
  CHECK(solo.gateway_route()->valid && solo.gateway_route()->next_hop_id == A);
  kl_packet_t up;
  kl_packet_init(&up, KL_TYPE_DATA, 0, KL_ANY_GATEWAY_ID, 0, KL_FLAG_TO_INTERNET | KL_FLAG_NEED_ACK);
  up.msg_uuid = 0x55;
  kl_packet_set_payload(&up, "up", 2);
  CHECK(solo.send(&up, 17000));
  CHECK(ws.sent_count > 0 && ws.sent_next[ws.sent_count - 1] == A);

  /* Данные о нагрузке устаревают: через минуту без маяков пик не держит путь закрытым. */
  KlintoRouter old;
  FakeWorld wo;
  memset(&wo, 0, sizeof(wo));
  kl_router_sink_t osink = {&wo, fake_send, fake_deliver, fake_status, nullptr, NULL, NULL, NULL};
  old.init(&cfg, &osink);
  for (int i = 0; i < 3; ++i) route_feed(old, A, -50, 98, 1000 + 5000u * (uint32_t)i, 300u + (uint32_t)i);
  for (int i = 0; i < 3; ++i) route_feed(old, B, -78, 0, 16000 + 5000u * (uint32_t)i, 310u + (uint32_t)i);
  CHECK(old.gateway_route()->next_hop_id == B);
}

/* Бан в целой сети: событие расходится только по соте своего шлюза, кадры забаненного не доходят,
 * после unban — снова доходят, по TTL запись исчезает на всех узлах кластера. */
static void test_ban_mesh(void) {
  mesh::Net net;
  const int g = net.add(100, KL_ROLE_GATEWAY, false);
  const int r = net.add(50, KL_ROLE_ROUTER, false);
  const int c = net.add(7, KL_ROLE_CLIENT, false);
  const int b = net.add(66, KL_ROLE_CLIENT, false);
  /* Чужой кластер: свой шлюз и узел, с первым не связан. */
  const int g2 = net.add(200, KL_ROLE_GATEWAY, false);
  const int d = net.add(8, KL_ROLE_CLIENT, false);
  net.link(g, r);
  net.link(r, c);
  net.link(r, b);
  net.link(g2, d);
  for (int i = 0; i < 6; ++i) net.r(i).set_ban_verifier(ban_fake_verify, nullptr);
  net.run(16000);
  const uint64_t m1 = net.uplink(b, 0x701);
  net.run(3000);
  CHECK(net.n(g).got.count(m1) == 1); /* до бана доставляется */

  kl_ban_event_t ev = ban_ev(KL_BAN_KIND_BAN, 1, 66, 60); /* TTL 60 с для теста */
  CHECK(net.r(g).apply_ban_event(&ev));
  net.run(4000);
  CHECK(net.r(r).is_banned(66) && net.r(c).is_banned(66) && !net.r(c).is_banned(7));
  CHECK(!net.r(g2).is_banned(66) && !net.r(d).is_banned(66)); /* другой кластер не получает */

  const uint32_t acks = net.r(g).stats()->acks_sent;
  const uint64_t m2 = net.uplink(b, 0x702);
  const uint64_t m3 = net.uplink(c, 0x703);
  net.run(4000);
  CHECK(net.n(g).got.count(m2) == 0);
  CHECK(net.n(b).confirmed.count(m2) == 0);
  CHECK(net.r(r).stats()->dropped_banned > 0);
  CHECK(net.n(g).got.count(m3) == 1); /* остальные не затронуты */
  CHECK(net.r(g).stats()->acks_sent == acks + 1);

  /* Unban — событие отмены в тот же кластер. */
  kl_ban_event_t un = ban_ev(KL_BAN_KIND_UNBAN, 2, 66, 60);
  CHECK(net.r(g).apply_ban_event(&un));
  net.run(4000);
  CHECK(!net.r(r).is_banned(66) && !net.r(c).is_banned(66));
  const uint64_t m4 = net.uplink(b, 0x704);
  net.run(4000);
  CHECK(net.n(g).got.count(m4) == 1);

  /* TTL: новый бан с коротким сроком истекает на узлах сам, без события отмены. */
  kl_ban_event_t ev2 = ban_ev(KL_BAN_KIND_BAN, 3, 66, 20);
  CHECK(net.r(g).apply_ban_event(&ev2));
  net.run(4000);
  CHECK(net.r(r).is_banned(66) && net.r(c).is_banned(66));
  net.run(30000);
  CHECK(!net.r(g).is_banned(66) && !net.r(r).is_banned(66) && !net.r(c).is_banned(66));
}

static void test_extra(void) {
  test_ban_store();
  test_ban_router_direct();
  test_ban_node_air();
  test_ban_gateway_announce();
  test_ban_gateway_poll();
  test_load_score();
  test_route_load_aware();
  test_ban_mesh();
}
