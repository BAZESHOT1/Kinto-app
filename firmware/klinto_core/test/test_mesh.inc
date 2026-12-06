/* Симулятор радиосети: много настоящих KlintoRouter, линки с транспортом, RSSI, задержкой и потерями. */
#include <memory>
#include <set>
#include <vector>

namespace mesh {

struct Net;

struct Node {
  Net *net;
  int index;
  uint32_t id;
  KlintoRouter router;
  std::set<uint64_t> got;
  int deliveries = 0; /* вместе с повторными, если бы они были */
  std::set<uint64_t> confirmed;
  std::set<uint64_t> failed;
};

struct Link {
  int a, b;
  uint8_t iface;
  int16_t rssi;
  bool up;
};

struct Frame {
  uint32_t due;
  int from, to;
  int16_t rssi;
  uint8_t iface;
  kl_packet_t pkt;
};

struct Net {
  std::vector<std::unique_ptr<Node>> nodes;
  std::vector<Link> links;
  std::vector<Frame> air;
  uint32_t now = 1000;
  uint32_t tx[KL_IFACE_COUNT] = {0, 0};
  uint32_t loss_every = 0; /* терять каждый N-й принятый кадр */
  uint32_t seen_frames = 0;
  uint32_t loss_pct = 0; /* случайные потери, %: без совпадений с ритмом повторов */
  uint32_t rnd = 1;
  int drop_type = -1; /* однократно потерять кадр этого типа на пути к узлу drop_to */
  int drop_to = -1;

  static bool send(void *ctx, const kl_packet_t *pkt, uint8_t iface, uint32_t) {
    Node *n = (Node *)ctx;
    Net &net = *n->net;
    net.tx[iface]++;
    for (const Link &l : net.links) {
      if (!l.up || l.iface != iface) continue;
      const int peer = l.a == n->index ? l.b : l.b == n->index ? l.a : -1;
      if (peer < 0) continue;
      Frame f;
      f.due = net.now + (iface == KL_IFACE_LORA ? 120u : 6u);
      f.from = n->index;
      f.to = peer;
      f.rssi = l.rssi;
      f.iface = iface;
      f.pkt = *pkt;
      net.air.push_back(f);
    }
    return true;
  }
  static void deliver(void *ctx, const kl_packet_t *pkt, int16_t, uint8_t) {
    if (pkt->type != KL_TYPE_DATA_PAYLOAD) return;
    Node *n = (Node *)ctx;
    n->deliveries++;
    n->got.insert(pkt->msg_uuid);
  }
  static void status(void *ctx, uint64_t uuid, uint32_t, uint8_t s) {
    Node *n = (Node *)ctx;
    if (s == KL_STATUS_ACKED_BY_GATEWAY || s == KL_STATUS_DELIVERED_TO_PEER) n->confirmed.insert(uuid);
    if (s == KL_STATUS_FAILED) n->failed.insert(uuid);
  }

  int add(uint32_t id, kl_role_t role, bool lora) {
    std::unique_ptr<Node> n(new Node());
    n->net = this;
    n->index = (int)nodes.size();
    n->id = id;
    kl_config_t c;
    kl_config_defaults(&c);
    c.node_id = id;
    c.role = role;
    c.espnow_enabled = true;
    c.lora_present = lora;
    c.lora.present = lora;
    kl_router_sink_t sink = {n.get(), send, deliver, status, NULL, NULL, NULL};
    n->router.init(&c, &sink);
    nodes.push_back(std::move(n));
    return (int)nodes.size() - 1;
  }
  int link(int a, int b, uint8_t iface = KL_IFACE_ESPNOW, int16_t rssi = -60) {
    links.push_back(Link{a, b, iface, rssi, true});
    return (int)links.size() - 1;
  }
  KlintoRouter &r(int i) { return nodes[(size_t)i]->router; }
  Node &n(int i) { return *nodes[(size_t)i]; }

  void run(uint32_t ms) {
    const uint32_t until = now + ms;
    while (now < until) {
      now += 5;
      std::vector<Frame> due, later;
      for (const Frame &f : air) (f.due <= now ? due : later).push_back(f);
      air.swap(later);
      for (const Frame &f : due) {
        if (loss_every && ++seen_frames % loss_every == 0) continue;
        if (loss_pct && ((rnd = rnd * 1103515245u + 12345u) >> 16) % 100u < loss_pct) continue;
        if (drop_to == f.to && drop_type == f.pkt.type) {
          drop_to = -1;
          continue;
        }
        bool alive = false;
        for (const Link &l : links) {
          alive = alive ||
                  (l.up && l.iface == f.iface && ((l.a == f.from && l.b == f.to) || (l.b == f.from && l.a == f.to)));
        }
        if (alive) r(f.to).on_packet(&f.pkt, f.iface, f.rssi, now);
      }
      for (auto &node : nodes) node->router.tick(now);
    }
  }

  uint64_t uplink(int from, uint64_t uuid) {
    kl_packet_t p;
    kl_packet_init(&p, KL_TYPE_DATA_PAYLOAD, 0, KL_ANY_GATEWAY_ID, 0, KL_FLAG_TO_INTERNET);
    p.msg_uuid = uuid;
    kl_packet_set_payload(&p, "up", 2);
    r(from).send(&p, now, 0xFF, true);
    return uuid;
  }
  uint64_t downlink(int gateway, uint32_t dst, uint64_t uuid) {
    kl_packet_t p;
    kl_packet_init(&p, KL_TYPE_DATA_PAYLOAD, 0, dst, 0, 0);
    p.msg_uuid = uuid;
    kl_packet_set_payload(&p, "down", 4);
    r(gateway).send(&p, now, 0xFF, true);
    return uuid;
  }
  bool parent_is(int node, int parent, uint8_t iface) {
    const kl_gw_route_t *g = r(node).gateway_route();
    return g->valid && g->next_hop_id == n(parent).id && g->iface == iface;
  }
};

}  // namespace mesh

/* Подписанный маяк ретрансляторы не переписывают: next hop обязан браться из заголовка. */
static void test_mesh_signed_relay_beacon(void) {
  mesh::Net net;
  const int g = net.add(100, KL_ROLE_GATEWAY, false);
  const int c = net.add(7, KL_ROLE_CLIENT, false);
  (void)g;
  kl_packet_t b;
  kl_packet_init(&b, KL_TYPE_GW_BEACON, 100, KL_BROADCAST_ID, KL_BROADCAST_ID, 0);
  uint8_t payload[11] = {0};
  kl_write_le32(payload, 100);
  kl_write_le32(payload + 4, 100);
  kl_packet_set_payload(&b, payload, sizeof(payload));
  b.packet_id = 5555;
  b.ttl = 10;
  b.hop_count = 1;
  b.last_hop_id = 50; /* так выглядит копия от ретранслятора 50 */
  net.r(c).on_packet(&b, KL_IFACE_ESPNOW, -70, 2000);
  CHECK(net.r(c).gateway_route()->valid);
  CHECK(net.r(c).gateway_route()->next_hop_id == 50);
}

/* ESP-NOW -> ESP-NOW -> LoRa -> ESP-NOW -> шлюз; тот же пакет, подтверждение возвращается. */
static void test_mesh_mixed_path(void) {
  mesh::Net net;
  const int a = net.add(11, KL_ROLE_CLIENT, false);
  const int r1 = net.add(21, KL_ROLE_ROUTER, false);
  const int r2 = net.add(22, KL_ROLE_ROUTER, true);
  const int r3 = net.add(23, KL_ROLE_ROUTER, true);
  const int g = net.add(99, KL_ROLE_GATEWAY, false);
  net.link(a, r1);
  net.link(r1, r2);
  net.link(r2, r3, KL_IFACE_LORA, -95);
  net.link(r3, g);
  net.run(16000);
  CHECK(net.parent_is(a, r1, KL_IFACE_ESPNOW));
  CHECK(net.parent_is(r2, r3, KL_IFACE_LORA));
  const uint64_t m = net.uplink(a, 0x501);
  net.run(3000);
  CHECK(net.n(g).got.count(m) == 1);
  CHECK(net.n(a).confirmed.count(m) == 1);
  const uint64_t d = net.downlink(g, 11, 0x502);
  net.run(3000);
  CHECK(net.n(a).got.count(d) == 1);
  CHECK(net.n(g).confirmed.count(d) == 1);
}

/* Телефоны без Hub и шлюза: широковещательные данные проходят несколько прыжков (и по LoRa), по разу каждому. */
static void test_mesh_peer_broadcast(void) {
  mesh::Net net;
  const int a = net.add(11, KL_ROLE_ROUTER, false);
  const int b = net.add(12, KL_ROLE_ROUTER, true);
  const int c = net.add(13, KL_ROLE_ROUTER, true);
  const int d = net.add(14, KL_ROLE_ROUTER, false);
  net.link(a, b);
  net.link(b, c, KL_IFACE_LORA, -95);
  net.link(c, d);
  net.link(a, d, KL_IFACE_ESPNOW, -88);
  net.run(2000);
  kl_packet_t p;
  kl_packet_init(&p, KL_TYPE_DATA_PAYLOAD, 0, KL_BROADCAST_ID, 0, 0);
  p.msg_uuid = 0x777;
  kl_packet_set_payload(&p, "peer", 4);
  CHECK(net.r(a).send(&p, net.now, 0xFF, true));
  net.run(6000);
  CHECK(net.n(b).got.count(0x777) == 1 && net.n(c).got.count(0x777) == 1 && net.n(d).got.count(0x777) == 1);
  CHECK(net.n(b).deliveries == 1 && net.n(c).deliveries == 1 && net.n(d).deliveries == 1);
  CHECK(net.n(a).deliveries == 0);
}

/* Рабочий ESP-NOW предпочтительнее LoRa; при его потере — LoRa; после восстановления — обратно. */
static void test_mesh_transport_failover(void) {
  mesh::Net net;
  const int a = net.add(11, KL_ROLE_ROUTER, true);
  const int b = net.add(12, KL_ROLE_ROUTER, false);
  const int c = net.add(13, KL_ROLE_ROUTER, false);
  const int g = net.add(99, KL_ROLE_GATEWAY, true);
  const int e1 = net.link(a, b);
  net.link(b, c);
  net.link(c, g);
  net.link(a, g, KL_IFACE_LORA, -90);
  net.run(21000);
  /* Три прыжка ESP-NOW выигрывают у одного прыжка LoRa. */
  CHECK(net.parent_is(a, b, KL_IFACE_ESPNOW));
  CHECK(net.r(a).gateway_backups(net.now) >= 1);

  net.links[(size_t)e1].up = false;
  const uint64_t m = net.uplink(a, 0x601);
  net.run(9000); /* первый же повтор уходит по LoRa, не дожидаясь, пока истечёт маршрут */
  CHECK(net.n(g).got.count(m) == 1);
  CHECK(net.n(a).confirmed.count(m) == 1);
  CHECK(net.parent_is(a, g, KL_IFACE_LORA));
  CHECK(net.r(a).stats()->failovers >= 1);

  net.links[(size_t)e1].up = true;
  net.run(70000);
  CHECK(net.parent_is(a, b, KL_IFACE_ESPNOW));
  const uint32_t lora_before = net.tx[KL_IFACE_LORA];
  const uint64_t m2 = net.uplink(a, 0x602);
  net.run(1000);
  CHECK(net.n(g).got.count(m2) == 1);
  CHECK(net.tx[KL_IFACE_LORA] - lora_before <= 2); /* разве что маяк по расписанию */
}

/* Отказ промежуточного узла: переход на резервный путь без ожидания истечения маршрута. */
static void test_mesh_node_failure(void) {
  mesh::Net net;
  const int a = net.add(11, KL_ROLE_CLIENT, false);
  const int r1 = net.add(21, KL_ROLE_ROUTER, false);
  const int r2 = net.add(22, KL_ROLE_ROUTER, false);
  const int g = net.add(99, KL_ROLE_GATEWAY, false);
  const int e1 = net.link(a, r1, KL_IFACE_ESPNOW, -55);
  const int e2 = net.link(a, r2, KL_IFACE_ESPNOW, -86);
  const int e3 = net.link(r1, g);
  net.link(r2, g);
  (void)e2;
  net.run(26000);
  CHECK(net.parent_is(a, r1, KL_IFACE_ESPNOW));
  CHECK(net.r(a).gateway_backups(net.now) >= 1);
  net.links[(size_t)e1].up = false;
  net.links[(size_t)e3].up = false;
  const uint64_t m = net.uplink(a, 0x701);
  net.run(9000);
  CHECK(net.n(g).got.count(m) == 1);
  CHECK(net.parent_is(a, r2, KL_IFACE_ESPNOW));
}

/* Потеряно только подтверждение: получатель подтверждает повтор, а приложение получает сообщение один раз. */
static void test_mesh_lost_ack_and_lost_hop(void) {
  mesh::Net net;
  const int a = net.add(11, KL_ROLE_CLIENT, false);
  const int r1 = net.add(21, KL_ROLE_ROUTER, false);
  const int r2 = net.add(22, KL_ROLE_ROUTER, false);
  const int g = net.add(99, KL_ROLE_GATEWAY, false);
  net.link(a, r1);
  net.link(r1, r2);
  net.link(r2, g);
  net.run(12000);
  net.drop_to = a;
  net.drop_type = KL_TYPE_ACK;
  const uint64_t m = net.uplink(a, 0x801);
  net.run(12000);
  CHECK(net.n(a).confirmed.count(m) == 1);
  CHECK(net.n(g).deliveries == 1);
  /* Потеря дальше первого прыжка: повтор обязан пройти через ретранслятор, а не погибнуть в дедупликации. */
  net.drop_to = g;
  net.drop_type = KL_TYPE_DATA_PAYLOAD;
  const uint64_t m2 = net.uplink(a, 0x802);
  net.run(12000);
  CHECK(net.n(g).got.count(m2) == 1);
  CHECK(net.n(a).confirmed.count(m2) == 1);
  CHECK(net.n(g).deliveries == 2);
}

/* Модуль переезжает во время обмена; ответ сервера идёт уже новым путём. */
static void test_mesh_mobility(void) {
  mesh::Net net;
  const int m_ = net.add(11, KL_ROLE_CLIENT, false);
  const int west = net.add(21, KL_ROLE_ROUTER, false);
  const int east = net.add(22, KL_ROLE_ROUTER, false);
  const int g = net.add(99, KL_ROLE_GATEWAY, false);
  const int lw = net.link(m_, west);
  const int le = net.link(m_, east);
  net.link(west, g);
  net.link(east, g);
  net.links[(size_t)le].up = false;
  net.run(12000);
  CHECK(net.parent_is(m_, west, KL_IFACE_ESPNOW));
  int confirmed = 0;
  for (int step = 0; step < 6; ++step) {
    /* Туда-обратно между двумя соседями, каждый раз в середине обмена. */
    const uint64_t up = net.uplink(m_, 0x900 + (uint64_t)step);
    net.run(3);
    net.links[(size_t)lw].up = step % 2 != 0;
    net.links[(size_t)le].up = step % 2 == 0;
    net.run(17000);
    confirmed += (int)net.n(m_).confirmed.count(up);
    const uint64_t down = net.downlink(g, 11, 0xA00 + (uint64_t)step);
    net.run(14000);
    CHECK(net.n(m_).got.count(down) == 1);
  }
  CHECK(confirmed == 6);
  CHECK(net.n(g).deliveries == 6);
}

/* 30 узлов в кластере: решётка 6x5, все достигают шлюза, эфир не захлёбывается. */
static void test_mesh_cluster_30(void) {
  mesh::Net net;
  const int g = net.add(99, KL_ROLE_GATEWAY, false);
  std::vector<int> ids;
  ids.push_back(g);
  for (int i = 1; i < 30; ++i) ids.push_back(net.add(1000 + (uint32_t)i, KL_ROLE_ROUTER, false));
  const int w = 6;
  for (int i = 0; i < 30; ++i) {
    if (i % w != w - 1) net.link(ids[(size_t)i], ids[(size_t)i + 1], KL_IFACE_ESPNOW, -68);
    if (i + w < 30) net.link(ids[(size_t)i], ids[(size_t)i + w], KL_IFACE_ESPNOW, -68);
  }
  net.run(30000);
  int routed = 0;
  for (int i = 1; i < 30; ++i) routed += net.r(i).gateway_route()->valid ? 1 : 0;
  CHECK(routed == 29);
  /* Эфир в покое: за минуту не больше нескольких кадров на узел за интервал маяка. */
  const uint32_t before = net.tx[0];
  net.run(60000);
  const uint32_t idle = net.tx[0] - before;
  printf("  cluster30: idle tx per minute = %u\n", (unsigned)idle);
  CHECK(idle < 30 * 12 * 3);
  /* Параллельные запросы: по четыре с каждого узла. */
  for (int round = 0; round < 4; ++round) {
    for (int i = 1; i < 30; ++i) {
      net.uplink(i, 0xC0000ull + (uint64_t)(round * 100 + i));
      net.run(40);
    }
    net.run(3000);
  }
  net.run(30000);
  printf("  cluster30: delivered %u of %u\n", (unsigned)net.n(g).got.size(), 29u * 4u);
  CHECK(net.n(g).got.size() == 29u * 4u);
  CHECK(net.n(g).deliveries == 29 * 4);
}

/* Три кластера с разным радио, связанные только LoRa; плюс потери в эфире. */
static void test_mesh_clusters_lora(void) {
  mesh::Net net;
  const int g = net.add(99, KL_ROLE_GATEWAY, true);
  int bridge[3], member[3][8];
  for (int k = 0; k < 3; ++k) {
    bridge[k] = net.add(200 + (uint32_t)k, KL_ROLE_ROUTER, true);
    for (int i = 0; i < 8; ++i) {
      /* Часть узлов только с ESP-NOW, часть с обоими радио. */
      member[k][i] = net.add(3000 + (uint32_t)(k * 100 + i), KL_ROLE_ROUTER, i % 3 == 0);
      net.link(member[k][i], bridge[k], KL_IFACE_ESPNOW, -65);
      if (i) net.link(member[k][i], member[k][i - 1], KL_IFACE_ESPNOW, -60);
    }
  }
  net.link(bridge[0], g, KL_IFACE_LORA, -100);
  net.link(bridge[1], bridge[0], KL_IFACE_LORA, -100);
  net.link(bridge[2], bridge[1], KL_IFACE_LORA, -100);
  net.run(60000);
  for (int k = 0; k < 3; ++k) CHECK(net.r(member[k][5]).gateway_route()->valid);
  net.loss_every = 17;
  std::vector<uint64_t> sent;
  for (int k = 0; k < 3; ++k) {
    sent.push_back(net.uplink(member[k][4], 0xD00 + (uint64_t)k));
    net.run(2000);
  }
  net.run(60000);
  for (size_t i = 0; i < sent.size(); ++i) CHECK(net.n(g).got.count(sent[i]) == 1);
  CHECK(net.n(g).deliveries == 3);
}

/* Нагрузка: 200 узлов в одном процессе, цепочка кластеров; петель и бесконечных пересылок нет. */
static void test_mesh_load(void) {
  mesh::Net net;
  const int g = net.add(99, KL_ROLE_GATEWAY, false);
  std::vector<int> hubs;
  int prev = g;
  for (int k = 0; k < 6; ++k) {
    const int hub = net.add(500 + (uint32_t)k, KL_ROLE_ROUTER, false);
    net.link(hub, prev);
    for (int i = 0; i < 32; ++i) {
      const int leaf = net.add(10000 + (uint32_t)(k * 100 + i), KL_ROLE_CLIENT, false);
      net.link(leaf, hub);
    }
    hubs.push_back(hub);
    prev = hub;
  }
  net.run(30000);
  for (int k = 0; k < 6; ++k) CHECK(net.r(hubs[(size_t)k]).gateway_route()->valid);
  const uint32_t before = net.tx[0];
  int count = 0;
  for (size_t i = 1; i < net.nodes.size(); i += 4) {
    net.uplink((int)i, 0xE0000ull + i);
    net.run(150);
    count++;
  }
  net.run(30000);
  printf("  load: nodes=%u delivered %u of %d, tx=%u\n", (unsigned)net.nodes.size(), (unsigned)net.n(g).got.size(),
         count, (unsigned)(net.tx[0] - before));
  CHECK((int)net.n(g).got.size() == count);
  CHECK(net.n(g).deliveries == count);
  net.links.clear(); /* сеть распалась: всё должно затихнуть */
  net.run(120000);
  CHECK(net.air.empty());
}

/* OTA через смешанный маршрут: источник =LoRa= транзитный узел другого чипа =ESP-NOW= приёмник, с потерями кусков. */
namespace otat {

struct Dev {
  KlintoOta ota;
  std::vector<uint8_t> file = std::vector<uint8_t>(9000, 0);
  std::vector<uint8_t> slot = std::vector<uint8_t>(9000, 0);
  bool finished = false;
  std::vector<std::pair<uint8_t, std::vector<uint8_t>>> out;
  uint32_t sent = 0;
};
static bool file_read(void *c, uint32_t off, uint8_t *o, size_t n) {
  memcpy(o, ((Dev *)c)->file.data() + off, n);
  return true;
}
static bool slot_begin(void *, uint32_t) { return true; }
static bool slot_write(void *c, uint32_t off, const uint8_t *d, size_t n) {
  memcpy(((Dev *)c)->slot.data() + off, d, n);
  return true;
}
static bool slot_finish(void *c, const kl_ota_manifest_t *) {
  ((Dev *)c)->finished = true;
  return true;
}
static bool verify(void *, const uint8_t *, const uint8_t *sig, size_t n) { return n == 4 && !memcmp(sig, "SIGN", 4); }
static bool send(void *c, uint8_t type, const uint8_t *p, size_t n, bool) {
  Dev *d = (Dev *)c;
  d->out.push_back({type, std::vector<uint8_t>(p, p + n)});
  d->sent++;
  return true;
}

}  // namespace otat

static void test_mesh_ota_transit(void) {
  using namespace otat;
  static Dev dev[3]; /* 0 источник, 1 транзит (другой чип), 2 приёмник */
  kl_ota_platform_t plat;
  memset(&plat, 0, sizeof(plat));
  plat.verify_signature = verify;
  plat.patch_read = file_read;
  plat.slot_begin = slot_begin;
  plat.slot_write = slot_write;
  plat.slot_finish = slot_finish;
  const uint8_t chips[3] = {KL_CHIP_ESP32C3, KL_CHIP_ESP32, KL_CHIP_ESP32C3};
  for (int i = 0; i < 3; ++i) {
    kl_ota_platform_t p = plat;
    p.ctx = &dev[i];
    dev[i].ota.init(&p, chips[i], i == 0 ? 300 : 200, 0);
    dev[i].ota.set_battery(100, true);
    dev[i].ota.set_send(send, &dev[i]);
  }
  dev[1].ota.set_transit(true);
  for (size_t i = 0; i < dev[0].file.size(); ++i) dev[0].file[i] = (uint8_t)(i * 13 + 7);
  kl_ota_manifest_t m;
  memset(&m, 0, sizeof(m));
  m.patch_id = 41;
  m.chip = KL_CHIP_ESP32C3;
  m.base_build = 0;
  m.target_build = 300;
  m.patch_size = (uint32_t)dev[0].file.size();
  m.total_chunks = (uint16_t)((m.patch_size + KL_OTA_CHUNK_DATA - 1) / KL_OTA_CHUNK_DATA);
  kl_sha256(dev[0].file.data(), dev[0].file.size(), m.patch_sha256);
  memcpy(m.target_sha256, m.patch_sha256, 32);
  m.sig_len = 4;
  memcpy(m.sig, "SIGN", 4);
  m.ifc_mask = KL_IFACE_MASK_ESPNOW | KL_IFACE_MASK_LORA;
  CHECK(kl_ota_manifest_is_full(&m));
  CHECK(dev[0].ota.start_source(m));
  uint32_t now = kl_uptime_ms();
  uint32_t frames = 0, lost = 0;
  bool outage = false;
  for (int step = 0; step < 20000 && !dev[2].finished; ++step) {
    now += 20;
    for (int i = 0; i < 3; ++i) dev[i].ota.tick(now);
    for (int i = 0; i < 3; ++i) {
      std::vector<std::pair<uint8_t, std::vector<uint8_t>>> batch;
      batch.swap(dev[i].out);
      for (auto &f : batch) {
        kl_packet_t pkt;
        kl_packet_init(&pkt, f.first, 100 + i, KL_BROADCAST_ID, KL_BROADCAST_ID, 0);
        kl_packet_set_payload(&pkt, f.second.data(), f.second.size());
        for (int peer = 0; peer < 3; ++peer) {
          if (peer != i + 1 && peer != i - 1) continue;
          if (f.first == KL_TYPE_OTA_CHUNK && (++frames % 7 == 0 || outage)) {
            lost++;
            continue;
          }
          dev[peer].ota.handle_packet(&pkt, now);
        }
      }
    }
    outage = step > 150 && step < 600; /* связь пропадала почти на девять секунд */
  }
  printf("  ota transit: chunks forwarded=%u lost=%u source sent=%u\n", (unsigned)dev[1].ota.transit_chunks(),
         (unsigned)lost, (unsigned)dev[0].sent);
  CHECK(dev[2].finished);
  CHECK(!dev[1].finished); /* чужую прошивку транзитный узел не ставит */
  CHECK(dev[2].slot == dev[0].file);
  CHECK(lost > 0);
  /* Эхо не гоняется по кругу: передач транзита не на порядок больше числа кусков. */
  CHECK(dev[1].sent < (uint32_t)m.total_chunks * 8);
  /* Неподписанная раздача транзитом не идёт. */
  const uint32_t before = dev[1].sent;
  kl_ota_manifest_t bad = m;
  bad.patch_id = 42;
  memcpy(bad.sig, "FAKE", 4);
  uint8_t payload[200];
  const size_t len = kl_ota_encode_announce(&bad, payload, sizeof(payload));
  kl_packet_t pkt;
  kl_packet_init(&pkt, KL_TYPE_OTA_ANNOUNCE, 100, KL_BROADCAST_ID, KL_BROADCAST_ID, 0);
  kl_packet_set_payload(&pkt, payload, len);
  dev[1].ota.handle_packet(&pkt, now + 700000u);
  CHECK(dev[1].sent == before);
}

/* Общая LoRa: соты на разных каналах слышат друг друга, но канал своей соты из-за этого не бросают. */
static void test_mesh_inter_cell(void) {
  mesh::Net net;
  const int bridge = net.add(200, KL_ROLE_ROUTER, true);
  kl_packet_t b;
  kl_packet_init(&b, KL_TYPE_GW_BEACON, 100, KL_BROADCAST_ID, KL_BROADCAST_ID, 0);
  uint8_t payload[11] = {0};
  kl_write_le32(payload, 100);
  kl_write_le32(payload + 4, 100);
  payload[10] = 12; /* шлюз другой соты */
  kl_packet_set_payload(&b, payload, sizeof(payload));
  b.packet_id = 7001;
  b.ttl = 10;
  b.last_hop_id = 100;
  const int near = net.add(201, KL_ROLE_ROUTER, false);
  net.link(bridge, near);
  net.r(bridge).on_packet(&b, KL_IFACE_LORA, -95, net.now);
  net.run(300);
  CHECK(net.r(near).gateway_route()->valid); /* путь в чужую соту через мост */
  CHECK(net.r(near).gateway_route()->next_hop_id == 200);

  static uint8_t applied;
  applied = 0;
  kl_cell_host_t host;
  memset(&host, 0, sizeof(host));
  host.apply_channel = [](void *, uint8_t ch) {
    applied = ch;
    return true;
  };
  kl_config_t cfg;
  kl_config_defaults(&cfg);
  cfg.wifi_channel = 6;
  static KlintoCellManager cell;
  cell.init(&cfg, &host);
  cell.start_scan(1000, 0);
  cell.on_radio_beacon(KL_IFACE_ESPNOW, 50, 0, -60, 1100, 6, 0);
  cell.tick(1110);
  CHECK(cell.channel() == 6);
  cell.on_radio_beacon(KL_IFACE_LORA, 100, 0, -90, 2000, 12, 0); /* своя сота жива */
  cell.tick(2010);
  CHECK(cell.channel() == 6);
  cell.on_radio_beacon(KL_IFACE_ESPNOW, 100, 1, -70, 3000, 12, 6); /* мост из своей соты */
  cell.tick(3010);
  CHECK(cell.channel() == 6);
  cell.on_radio_beacon(KL_IFACE_LORA, 100, 0, -90, 40000, 12, 0); /* своей соты давно не слышно */
  cell.tick(40010);
  CHECK(cell.channel() == 12);
  cell.on_radio_beacon(KL_IFACE_LORA, 300, 0, -60, 41000, 3, 0); /* второй дальний шлюз не уводит обратно */
  cell.tick(41010);
  CHECK(cell.channel() == 12);
}

/* Стенд: модуль только с ESP-NOW -> ретранслятор ESP-NOW + LoRa -> шлюз по LoRa. Обе стороны, пачки, голос, потери. */
static void test_mesh_cross_hop(void) {
  mesh::Net net;
  const int a = net.add(11, KL_ROLE_CLIENT, false);
  const int r = net.add(21, KL_ROLE_ROUTER, true);
  const int g = net.add(99, KL_ROLE_GATEWAY, true);
  net.link(a, r, KL_IFACE_ESPNOW, -87);
  net.link(r, g, KL_IFACE_LORA, -112);
  net.run(20000);
  CHECK(net.parent_is(a, r, KL_IFACE_ESPNOW));
  CHECK(net.parent_is(r, g, KL_IFACE_LORA));
  /* Первый прыжок клиента — ESP-NOW, но он знает, что дальше есть LoRa. */
  CHECK(net.r(a).gateway_route()->via_lora && net.r(r).gateway_route()->via_lora);
  /* Нагрузку LoRa знает и модуль без LoRa: она приходит в маяке. */
  CHECK(net.r(a).cluster_load(KL_IFACE_LORA, net.now) != 255);
  {
    mesh::Net pure;
    const int x = pure.add(12, KL_ROLE_CLIENT, false);
    const int y = pure.add(22, KL_ROLE_ROUTER, false);
    const int z = pure.add(98, KL_ROLE_GATEWAY, false);
    pure.link(x, y, KL_IFACE_ESPNOW, -70);
    pure.link(y, z, KL_IFACE_ESPNOW, -70);
    pure.run(20000);
    CHECK(pure.r(x).gateway_route()->valid && !pure.r(x).gateway_route()->via_lora);
  }
  /* Запрос из нескольких сегментов вверх и ответ из нескольких сегментов вниз. */
  for (uint64_t i = 0; i < 6; ++i) {
    const uint64_t up = net.uplink(a, 0x900 + i);
    const uint64_t down = net.downlink(g, 11, 0xa00 + i);
    net.run(1500);
    CHECK(net.n(g).got.count(up) == 1);
    CHECK(net.n(a).got.count(down) == 1);
  }
  net.run(8000);
  CHECK(net.n(a).confirmed.size() == 6 && net.n(g).confirmed.size() == 6);
  /* Случайно теряется каждый пятый кадр (на пути из двух прыжков — до трети пакетов): повторы доводят всё, без дублей. */
  net.loss_pct = 20;
  int up_ok = 0, down_ok = 0;
  const int sent = 24, before = net.n(a).deliveries;
  const size_t up_failed = net.n(a).failed.size(), down_failed = net.n(g).failed.size();
  for (int i = 0; i < sent; ++i) {
    net.uplink(a, 0xb00 + i);
    net.downlink(g, 11, 0xc00 + i);
    net.run(6000);
  }
  net.run(60000);
  for (int i = 0; i < sent; ++i) {
    up_ok += (int)net.n(g).got.count(0xb00 + i);
    down_ok += (int)net.n(a).got.count(0xc00 + i);
  }
  printf("  cross hop, loss 20%%: up %d/%d down %d/%d, reported failed %d/%d\n", up_ok, sent, down_ok, sent,
         (int)(net.n(a).failed.size() - up_failed), (int)(net.n(g).failed.size() - down_failed));
  CHECK(up_ok >= sent - 1 && down_ok >= sent - 1);
  CHECK(net.n(a).deliveries - before == down_ok);
  /* Маяк шлюза за LoRa доходит редко и с потерями: путь не должен пропадать между услышанными. */
  net.loss_pct = 30;
  int gone = 0;
  for (int i = 0; i < 120; ++i) {
    net.run(1000);
    if (!net.r(a).gateway_route()->valid) ++gone;
  }
  printf("  cross hop, loss 30%%: gateway route missing %d of 120 s\n", gone);
  CHECK(gone == 0);
}

static void test_mesh_cluster_load(void) {
  CHECK(kl_load_decode(kl_load_code(0, KL_LOAD_STEP_LORA), KL_LOAD_STEP_LORA) == 0);
  CHECK(kl_load_decode(kl_load_code(30, KL_LOAD_STEP_LORA), KL_LOAD_STEP_LORA) == 32);
  CHECK(kl_load_decode(kl_load_code(100, KL_LOAD_STEP_ESPNOW), KL_LOAD_STEP_ESPNOW) == 98);
  CHECK(kl_load_decode(0, KL_LOAD_STEP_LORA) == 255);
  CHECK(kl_load_merge(0x21, 0x13) == 0x23);
  CHECK(kl_load_merge(0x00, 0x52) == 0x52);
  CHECK(kl_load_up_decode(kl_load_up_code(0x53)) == 0x53);
  CHECK(kl_load_up_decode(kl_load_up_code(0xF0)) == 0xF0);
  CHECK(kl_load_up_code(0x00) > 13);
  CHECK(kl_load_up_decode(5) == 0);
}

/* Шлюз только с ESP-NOW -- узел с обоими -- узел только с ESP-NOW; за средним по LoRa ещё один. Все знают обе нагрузки. */
static void test_mesh_cluster_load_spread(void) {
  mesh::Net net;
  const int g = net.add(99, KL_ROLE_GATEWAY, false);
  const int m = net.add(21, KL_ROLE_ROUTER, true);
  const int e = net.add(31, KL_ROLE_ROUTER, false);
  const int l = net.add(41, KL_ROLE_ROUTER, true);
  net.link(g, m);
  net.link(g, e);
  net.link(m, l, KL_IFACE_LORA, -95);
  kl_load_reset(kl_load_meter());
  net.run(40000);
  CHECK(net.r(g).cluster_load(KL_IFACE_LORA, net.now) != 255);
  CHECK(net.r(e).cluster_load(KL_IFACE_LORA, net.now) != 255);
  CHECK(net.r(m).cluster_load(KL_IFACE_ESPNOW, net.now) != 255);
  CHECK(net.r(l).cluster_load(KL_IFACE_ESPNOW, net.now) != 255);
  /* Узел с LoRa пропал — старое значение не остаётся ходить по кругу. */
  for (auto &link : net.links)
    if (link.a == m || link.b == m) link.up = false;
  net.run(120000);
  CHECK(net.r(g).cluster_load(KL_IFACE_LORA, net.now) == 255);
  CHECK(net.r(e).cluster_load(KL_IFACE_LORA, net.now) == 255);
}

static void test_mesh(void) {
  kl_load_reset(kl_load_meter());
  test_mesh_cluster_load();
  test_mesh_cluster_load_spread();
  test_mesh_signed_relay_beacon();
  test_mesh_mixed_path();
  test_mesh_cross_hop();
  test_mesh_peer_broadcast();
  test_mesh_transport_failover();
  test_mesh_node_failure();
  test_mesh_lost_ack_and_lost_hop();
  test_mesh_mobility();
  test_mesh_cluster_30();
  test_mesh_clusters_lora();
  test_mesh_load();
  test_mesh_ota_transit();
  test_mesh_inter_cell();
}
