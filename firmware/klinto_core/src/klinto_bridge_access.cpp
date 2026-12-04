/**
 * KlintoClientBridge: клиенты модуля — права, вход по пропуску, очередь и место для владельца.
 */
#include "klinto_bridge.h"
#include "klinto_codec.h"
#include "klinto_util.h"

#include <stdlib.h>
#include <string.h>

bool KlintoClientBridge::bound() const {
  return cfg_.owner_net_id != 0 && cfg_.owner_ble_prefix[0] && strncmp(cfg_.owner_ble_prefix, "00000000", 8) != 0;
}

void KlintoClientBridge::reset_client(uint8_t client) {
  Client &c = clients_[client];
  free(c.rx);
  free(c.frag);
  memset(&c, 0, sizeof(c));
  sched_.drop_client(client);
  if (inet_client_ == (int8_t)client) {
    /* Телефон, через который модуль выходил в интернет, отключился. */
    inet_client_ = -1;
    if (sink_.inet_status) sink_.inet_status(sink_.ctx, false, 0, access_.relay_enabled);
  }
}

KlintoClientBridge::Client *KlintoClientBridge::touch(uint8_t client) {
  if (!link_ || client >= KL_CLIENT_SLOTS || client >= link_->slots()) return nullptr;
  Client &c = clients_[client];
  const uint8_t gen = link_->generation(client);
  if (c.active && c.gen != gen) reset_client(client);
  if (!c.active) {
    if (!link_->client_connected(client)) return nullptr;
    c.active = true;
    c.gen = gen;
    c.since_ms = c.active_ms = kl_uptime_ms();
    c.last_level = 0xFF;
  }
  return &c;
}

uint8_t KlintoClientBridge::client_level(uint8_t client) const {
  if (!link_ || client >= KL_CLIENT_SLOTS || !link_->client_connected(client)) return KL_ACCESS_NONE;
  if (link_->trusted()) return KL_ACCESS_OWNER;
  const Client &c = clients_[client];
  /* Новое соединение в этом слоте ещё не разобрано: права прежнего клиента ему не достаются. */
  const bool fresh = c.active && c.gen == link_->generation(client);
  /* Модуль без владельца помогает всем, но настроить его нельзя, пока он не привязан. */
  if (!bound()) return KL_ACCESS_GUEST;
  if (fresh && c.authed && c.net_id == cfg_.owner_net_id) return KL_ACCESS_OWNER;
  if (fresh && c.over) return KL_ACCESS_NONE;
  if (!access_.guests_enabled) return KL_ACCESS_NONE;
  if (access_.is_public) return KL_ACCESS_GUEST;
  if (!fresh || !c.authed || !c.has_grant) return KL_ACCESS_NONE;
  if (c.grant_left_ms && kl_uptime_ms() - c.grant_at_ms >= c.grant_left_ms) return KL_ACCESS_NONE;
  kl_grant_t g;
  memset(&g, 0, sizeof(g));
  g.net_id = c.net_id;
  g.iat = c.grant_iat;
  return revoked_.revoked(g) ? KL_ACCESS_NONE : KL_ACCESS_GUEST;
}

bool KlintoClientBridge::waiting(uint8_t client) const {
  if (!link_ || client >= KL_CLIENT_SLOTS || !link_->client_connected(client) || link_->trusted()) return false;
  const Client &c = clients_[client];
  return c.active && c.gen == link_->generation(client) && c.authed && access_.guests_enabled && access_.requests_enabled &&
         client_level(client) == KL_ACCESS_NONE;
}

uint8_t KlintoClientBridge::clients_count() const {
  uint8_t n = 0;
  for (uint8_t i = 0; link_ && i < link_->slots() && i < KL_CLIENT_SLOTS; ++i) {
    if (link_->client_connected(i)) n++;
  }
  return n;
}

uint8_t KlintoClientBridge::mask_level(uint8_t min_level) const {
  uint8_t mask = 0;
  for (uint8_t i = 0; link_ && i < link_->slots() && i < KL_CLIENT_SLOTS; ++i) {
    if (link_->client_connected(i) && client_level(i) >= min_level) mask = (uint8_t)(mask | (1u << i));
  }
  return mask;
}

/** Кому отдать пакет из сети: телефону с нужной меткой, а без метки — владельцу. */
uint8_t KlintoClientBridge::mask_for(uint64_t msg_uuid) const {
  const uint8_t allowed = mask_level(KL_ACCESS_GUEST);
  const uint16_t tag = kl_uuid_tag(msg_uuid);
  uint8_t tagged = 0, untagged = 0;
  for (uint8_t i = 0; i < KL_CLIENT_SLOTS; ++i) {
    /* Ожидающий разрешения получает только ответы на свои запросы. */
    if (!(allowed & (1u << i)) && !(tag && clients_[i].tag == tag && waiting(i))) continue;
    if (!clients_[i].tag) untagged = (uint8_t)(untagged | (1u << i));
    else if (tag && clients_[i].tag == tag) tagged = (uint8_t)(tagged | (1u << i));
  }
  if (tagged) return tagged;
  /* Метки других узлов сети здесь не значат ничего: такой пакет, как и раньше, получает владелец. */
  const uint8_t owners = mask_level(KL_ACCESS_OWNER);
  return untagged ? untagged : (tag ? 0 : (owners ? owners : allowed));
}

int8_t KlintoClientBridge::sender_of(uint64_t msg_uuid) const {
  if (!msg_uuid) return -1;
  for (int i = 0; i < 24; ++i) {
    if (sent_[i].uuid != msg_uuid) continue;
    const uint8_t c = sent_[i].client;
    if (clients_[c].active && clients_[c].gen == sent_[i].gen) return (int8_t)c;
  }
  return -1;
}

void KlintoClientBridge::push_info_burst(uint8_t client) {
  /* Вызывается из колбэка BLE: только отметка, остальное сделает clientTask. */
  if (client < KL_CLIENT_SLOTS) info_due_[client] = true;
}

void KlintoClientBridge::handle_auth_begin(uint8_t client, const uint8_t *payload, size_t len) {
  Client *c = touch(client);
  if (!c || !payload || len < 21 || payload[0] != 1) return;
  /* Проверка подписи стоит сотен миллисекунд: перебором модуль не загрузить. */
  if (c->attempts >= 6) return;
  c->attempts++;
  if (!c->authed) c->tag = kl_client_tag(kl_read_le32(payload + 1));
  memcpy(c->peer_nonce, payload + 5, 16);
  kl_random_bytes(c->nonce, sizeof(c->nonce));
  c->challenged = true;
  log_line("[access] client %u: запрос входа %u/6", (unsigned)client, (unsigned)c->attempts);
  uint8_t out[2 + 16 + 97];
  out[0] = 1;
  out[1] = access_.is_public ? 1 : 0;
  memcpy(out + 2, c->nonce, 16);
  uint8_t digest[32];
  kl_module_digest(cfg_.ble_mod6, c->peer_nonce, digest);
  const bool ok = sink_.sign_module && sink_.sign_module(sink_.ctx, digest, out + 18);
  send_frame(client, KL_CF_AUTH_CHALLENGE, out, ok ? sizeof(out) : 18);
}

/** Разобрать и проверить пропуск, подпись телефона и разрешение владельца. Возвращает причину отказа. */
uint8_t KlintoClientBridge::check_auth(Client &c, const uint8_t *p, size_t len, uint32_t now) {
  kl_pass_t pass;
  const size_t pl = kl_pass_parse(p, len, &pass);
  if (!pl || len < pl + 64 || !sink_.verify_owner_claim || !sink_.verify_proof) return KL_ACC_BAD_SIGNATURE;
  uint8_t digest[32];
  kl_pass_digest(&pass, digest);
  if (!sink_.verify_owner_claim(sink_.ctx, digest, pass.sig, pass.sig_len)) return KL_ACC_BAD_SIGNATURE;
  uint8_t desc[97];
  memcpy(desc, pass.pub, 33);
  memcpy(desc + 33, p + pl, 64);
  kl_proof_digest(cfg_.ble_mod6, c.nonce, c.peer_nonce, digest);
  if (!sink_.verify_proof(sink_.ctx, digest, desc)) return KL_ACC_BAD_SIGNATURE;
  clock_.note(pass.iat, now);
  if (pass.exp && clock_.now(now) > pass.exp) return KL_ACC_EXPIRED;
  c.authed = true;
  c.net_id = pass.net_id;
  c.tag = kl_client_tag(pass.key_id);
  memcpy(c.prefix, pass.prefix, sizeof(c.prefix));

  const size_t pos = pl + 64;
  kl_grant_t g;
  if (pos >= len || !p[pos] || len < pos + 1 + p[pos]) return KL_ACC_NEED_GRANT;
  if (!kl_grant_parse(p + pos + 1, p[pos], &g) || g.net_id != pass.net_id) return KL_ACC_NEED_GRANT;
  kl_grant_digest(cfg_.ble_mod6, &g, digest);
  if (!sink_.verify_owner_claim(sink_.ctx, digest, g.sig, g.sig_len)) return KL_ACC_BAD_SIGNATURE;
  clock_.note(g.iat, now);
  const uint32_t t = clock_.now(now);
  if (revoked_.revoked(g)) return KL_ACC_REVOKED;
  if (g.exp && t >= g.exp) return KL_ACC_EXPIRED;
  c.has_grant = true;
  c.grant_iat = g.iat;
  c.grant_at_ms = now;
  const uint32_t left = g.exp ? g.exp - t : 0;
  c.grant_left_ms = left > 2000000u ? 2000000000u : left * 1000u;
  return KL_ACC_OK;
}

void KlintoClientBridge::handle_auth(uint8_t client, const uint8_t *payload, size_t len) {
  Client *c = touch(client);
  if (!c || !c->challenged || !payload || len < 2 || payload[0] != 1) return;
  c->challenged = false; /* одно случайное число — одна попытка */
  c->authed = false;
  c->has_grant = false;
  c->reason = check_auth(*c, payload + 1, len - 1, kl_uptime_ms());
  log_line("[access] client %u: net=%lu level=%u reason=%u", (unsigned)client, (unsigned long)c->net_id,
           (unsigned)client_level(client), (unsigned)c->reason);
  send_auth_result(client);
  c->info_left = 1;
  c->info_next_ms = 0;
}

void KlintoClientBridge::send_auth_result(uint8_t client) {
  Client &c = clients_[client];
  const uint8_t level = client_level(client);
  c.last_level = level;
  uint8_t out[6] = {1, level, KL_ACC_OK, (uint8_t)(access_.is_public ? 1 : 0), clients_count(), access_.max_clients};
  if (level == KL_ACCESS_NONE) {
    out[2] = !access_.guests_enabled ? (uint8_t)KL_ACC_GUESTS_OFF : c.reason ? c.reason : (uint8_t)KL_ACC_NEED_AUTH;
  }
  send_frame(client, KL_CF_AUTH_RESULT, out, sizeof(out), KL_CF_FLAG_URGENT);
}

/** Раз в секунду: отключившиеся, истёкшие и отозванные разрешения, лишние клиенты. */
void KlintoClientBridge::tick_clients(uint32_t now_ms) {
  const uint8_t slots = link_->slots() < KL_CLIENT_SLOTS ? link_->slots() : (uint8_t)KL_CLIENT_SLOTS;
  uint8_t count = 0;
  int newest = -1, idle_guest = -1;
  for (uint8_t i = 0; i < slots; ++i) {
    Client &c = clients_[i];
    if (!link_->client_connected(i)) {
      if (c.active) reset_client(i);
      continue;
    }
    if (!touch(i) || link_->trusted()) continue;
    /* Возраст соединения — по тем же часам, что и этот тик: по нему выбирается «лишний». */
    if (c.last_level == 0xFF) c.since_ms = now_ms;
    count++;
    const uint8_t level = client_level(i);
    if (c.last_level != 0xFF && c.last_level != level) {
      if (level == KL_ACCESS_NONE) {
        sched_.drop_client(i);
        c.since_ms = now_ms;
        const bool over = c.grant_left_ms && now_ms - c.grant_at_ms >= c.grant_left_ms;
        if (c.has_grant) c.reason = over ? KL_ACC_EXPIRED : KL_ACC_REVOKED;
      }
      send_auth_result(i);
    }
    c.last_level = level;
    if (newest < 0 || (int32_t)(c.since_ms - clients_[newest].since_ms) > 0) newest = i;
    const bool idler = idle_guest < 0 || (int32_t)(c.active_ms - clients_[idle_guest].active_ms) < 0;
    if (level != KL_ACCESS_OWNER && idler) idle_guest = i;
    /* Без доступа соединение держать незачем: место нужно другим. */
    if (level == KL_ACCESS_NONE && now_ms - c.since_ms > (waiting(i) ? 1800000u : 25000u)) {
      log_line("[access] client %u: отключён без доступа (вход %s, reason=%u)", (unsigned)i,
               c.authed ? "выполнен" : c.challenged ? "не завершён" : "не начат", (unsigned)c.reason);
      link_->kick(i);
    }
  }
  if (count <= access_.max_clients || newest < 0) {
    for (uint8_t i = 0; i < slots; ++i) {
      if (!clients_[i].over) continue;
      /* Место освободилось. */
      clients_[i].over = false;
      clients_[i].reason = KL_ACC_OK;
      clients_[i].since_ms = now_ms;
    }
    return;
  }
  /* Лишний — новый клиент; если подключился владелец, уступает самый неактивный гость. */
  const bool owner_came = client_level((uint8_t)newest) == KL_ACCESS_OWNER;
  const int victim = owner_came ? idle_guest : newest;
  if (victim < 0) return;
  Client &v = clients_[victim];
  if (!v.over) {
    v.over = true;
    v.reason = KL_ACC_BUSY;
    sched_.drop_client((uint8_t)victim);
    send_auth_result((uint8_t)victim);
  }
  /* Новому даём время доказать, что он владелец. */
  if (owner_came || now_ms - v.since_ms > 8000u) link_->kick((uint8_t)victim);
}


/** Передать пакеты клиентов в сеть: общая очередь, владелец вперёд. */
void KlintoClientBridge::pump_clients(uint32_t now_ms) {
  if (!router_) return;
  for (int budget = 6; budget > 0; --budget) {
    if (sink_.radio_ready && !sink_.radio_ready(sink_.ctx)) return;
    kl_packet_t pkt;
    uint8_t client = 0;
    if (!sched_.pop(&pkt, &client, now_ms)) return;
    if (client_level(client) == KL_ACCESS_OWNER) up_owner_++;
    else up_guest_++;
    const bool sent = router_->send(&pkt, now_ms, 0xFF, true);
    status(pkt.msg_uuid, pkt.packet_id, sent ? KL_STATUS_QUEUED : KL_STATUS_FAILED);
  }
}
