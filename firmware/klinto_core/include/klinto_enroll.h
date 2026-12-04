/**
 * Автовыдача личного ключа модулю с собственной сборкой прошивки (Hub: POST /v1/kmesh/v1/enroll).
 *
 * Модуль без ключа подписывает запрос своим ключом управления и получает личный ключ, зашифрованный так, что прочитать
 * его может только он. Шлюз отправляет запрос сам по HTTPS, узел без интернета — пакетом до шлюза, а тот передаёт.
 * Формат описан в services/hub/src/enrollCrypto.ts.
 */
#ifndef KLINTO_ENROLL_H
#define KLINTO_ENROLL_H

#include <stddef.h>
#include <stdint.h>

#include "klinto_config.h"

/* Самосборные прошивки (pio/config.h) включают; прошивки сборщика получают ключ при сборке. */
#ifndef KL_AUTO_ENROLL
#define KL_AUTO_ENROLL 0
#endif

#define KL_ENROLL_REQUEST_LEN (4 + 8 + 33 + 64)
#define KL_ENROLL_RESPONSE_LEN (4 + 33 + 12 + 32 + 16)

/** Это запрос (kind 1) или ответ (kind 2) выдачи ключа? */
bool kl_enroll_is(const uint8_t *payload, size_t len, uint8_t kind);

/** Дайджест, который подписывает модуль. */
void kl_enroll_digest(uint32_t node_id, const uint8_t nonce[8], const uint8_t pub[33], uint8_t out[32]);

/** Собрать подписанный запрос; nonce запоминается вызывающим для разбора ответа. */
bool kl_enroll_request(uint32_t node_id, const uint8_t nonce[8], uint8_t out[KL_ENROLL_REQUEST_LEN]);

/** Расшифровать ответ Hub. false — ответ не на этот запрос или повреждён. */
bool kl_enroll_open(const uint8_t *response, size_t len, const uint8_t nonce[8], uint8_t key[32]);

#endif  // KLINTO_ENROLL_H
