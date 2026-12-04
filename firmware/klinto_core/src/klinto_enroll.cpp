#include "klinto_enroll.h"

#include <stdio.h>
#include <string.h>

#include "klinto_crypto.h"
#include "klinto_util.h"

bool kl_enroll_is(const uint8_t *payload, size_t len, uint8_t kind) {
  const size_t want = kind == 1 ? KL_ENROLL_REQUEST_LEN : KL_ENROLL_RESPONSE_LEN;
  return payload && len == want && payload[0] == 'K' && payload[1] == 'E' && payload[2] == 1 && payload[3] == kind;
}

void kl_enroll_digest(uint32_t node_id, const uint8_t nonce[8], const uint8_t pub[33], uint8_t out[32]) {
  char nonce_hex[17], pub_hex[67], text[128];
  kl_hex_encode(nonce, 8, nonce_hex, sizeof(nonce_hex), false);
  kl_hex_encode(pub, 33, pub_hex, sizeof(pub_hex), false);
  const int n = snprintf(text, sizeof(text), "KLINTO-ENROLL1|%lu|%s|%s", (unsigned long)node_id, nonce_hex, pub_hex);
  kl_sha256(text, n > 0 ? (size_t)n : 0, out);
}

#if defined(ESP_PLATFORM)

#include <mbedtls/gcm.h>

bool kl_enroll_request(uint32_t node_id, const uint8_t nonce[8], uint8_t out[KL_ENROLL_REQUEST_LEN]) {
  uint8_t pub[33];
  if (!kl_ctrl_pubkey(pub)) return false;
  uint8_t digest[32];
  kl_enroll_digest(node_id, nonce, pub, digest);
  uint8_t desc[97];
  size_t n = sizeof(desc);
  if (!kl_ctrl_descriptor(digest, desc, &n) || n != sizeof(desc)) return false;
  const uint8_t head[4] = {'K', 'E', 1, 1};
  memcpy(out, head, 4);
  memcpy(out + 4, nonce, 8);
  memcpy(out + 12, desc, sizeof(desc));
  return true;
}

bool kl_enroll_open(const uint8_t *response, size_t len, const uint8_t nonce[8], uint8_t key[32]) {
  if (!kl_enroll_is(response, len, 2)) return false;
  uint8_t material[16 + 32 + 8];
  memcpy(material, "KLINTO-ENROLL1-K", 16);
  if (!kl_ctrl_ecdh(response + 4, material + 16)) return false;
  memcpy(material + 48, nonce, 8);
  uint8_t aes[32];
  kl_sha256(material, sizeof(material), aes);
  const uint8_t *iv = response + 37;
  const uint8_t *data = response + 49;
  mbedtls_gcm_context g;
  mbedtls_gcm_init(&g);
  const bool ok = mbedtls_gcm_setkey(&g, MBEDTLS_CIPHER_ID_AES, aes, 256) == 0 &&
                  mbedtls_gcm_auth_decrypt(&g, 32, iv, 12, nullptr, 0, data + 32, 16, data, key) == 0;
  mbedtls_gcm_free(&g);
  return ok;
}

#else

bool kl_enroll_request(uint32_t, const uint8_t *, uint8_t *) { return false; }
bool kl_enroll_open(const uint8_t *, size_t, const uint8_t *, uint8_t *) { return false; }

#endif
