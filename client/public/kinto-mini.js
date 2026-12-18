/*
 * Kinto Mini SDK v2. Подключение: <script src="https://<kinto>/kinto-mini.js"></script>
 *
 *   const k = await Kinto.ready();        // { ticket, declared, granted, denied, theme }
 *   // офлайн-запуск: { ticket: null, offline: true, ... } — свои серверные вызовы недоступны,
 *   // вызовы Kinto отклоняются сразу с code 'offline'
 *   const me = await Kinto.user.get();    // только разрешённые поля: username, email, name, avatar (data:-URL), birthday, city
 *   await Kinto.modules.list();           // право kmesh.modules
 *   await Kinto.storage.set('settings', { lang: 'ru' });  // право storage: значение хранится в Kinto
 *   const settings = await Kinto.storage.get('settings'); // то же значение с любого устройства, или null
 *   await Kinto.permissions.request(['avatar','city']);   // повторный запрос (окно покажет Kinto)
 *   Kinto.close();
 *
 * Хранилище (Kinto.storage, право storage): ключ — строка до 128 символов, значение — любой
 * JSON (до 64 КБ в JSON-представлении, до 200 ключей на пользователя). Значения синхронизируются
 * между устройствами пользователя (хранятся в Hub); кеша в SDK нет — каждый get ходит в Hub.
 * set() отклоняется TypeError при несериализуемом значении (цикл, undefined, функция и т.п.);
 * превышение размера — KintoError {code:'value_too_large'}, исчерпание ключей — {code:'storage_full'}.
 * Сервер приложения к хранилищу доступа не имеет (v1): только эти вызовы из страницы приложения.
 *
 * Если пользователь запретил право, вызов отклоняется: ошибка KintoError {code:'permission_denied', scope}.
 * Приложение само решает: работать без права, повторно запросить его или закрыться.
 * Билет (ticket) одноразовый, живёт 2 минуты: передайте его на СВОЙ сервер и проверьте через Hub
 * (POST /v1/mini/v1/verify, Authorization: Bearer <секрет приложения>, тело {"ticket":"..."}).
 * Серверный API (с секретом): /v1/mini/v1/users/get, /v1/mini/v1/messages/send, /v1/mini/v1/updates.
 * Секрет приложения никогда не кладите в код страницы.
 *
 * Таймауты: каждый вызов (call) и ready() отклоняются через 15 секунд ошибкой
 * KintoError {code:'timeout'}, если Kinto не ответил. ready() также отклоняется,
 * если запуск не удался (code:'launch_failed').
 *
 * Назад («Back»): вызовите Kinto.back() из своей кнопки «назад» — Kinto либо вернёт
 * ваше приложение на страницу назад (native WebView), либо пришлёт вам событие
 * 'back', либо закроет экран мини-приложения. Чтобы обрабатывать «назад» самому
 * (своё дерево страниц), зарегистрируйте обработчик:
 *
 *   Kinto.onBack(function () {
 *     if (myRouter.canGoBack()) { myRouter.back(); return true; } // обработано
 *     return false; // не обработано: Kinto закроет экран приложения
 *   });
 *
 * Вернуть true — значит «назад» поглощено вашим приложением. Слушается также
 * DOM-событие CustomEvent('kinto:back'), но его слушатели не могут поглотить
 * «назад» (return true работает только в Kinto.onBack).
 * Честное ограничение веба: родительское окно не видит историю iframe, а
 * history.length монотонна и popstate у корня не отличить от обычной страницы,
 * поэтому кнопка браузера «назад» внутри iframe не перехватывается — вызывайте
 * Kinto.back() из своей кнопки «назад».
 *
 * Внешние ссылки: Kinto.openLink(url) — санкционный выход наружу (только http/https):
 * Kinto покажет пользователю домен и подтверждение «Открыть в браузере?», при согласии
 * откроет ссылку снаружи; промис разрешится {opened: true|false}. Обычные ссылки на свой
 * origin работают как обычно; чужие http(s)-переходы в native блокируются с тем же
 * подтверждением, на вебе target=_blank браузер открывает сам (без подтверждения Kinto) —
 * для предсказуемого UX используйте openLink.
 *
 * Камера/геопозиция/микрофон: это нативные API страницы, отдельного SDK-метода нет —
 * navigator.mediaDevices.getUserMedia(...) и navigator.geolocation.watchPosition(...)
 * контейнер разрешает всегда, а фактический доступ решает промпт браузера/OS.
 * Права scopes 'camera'/'geolocation' при этом — только строка согласия (намерение
 * приложения): запросите их через Kinto.permissions.request(['camera','geolocation']),
 * чтобы пользователь видел запрос в Kinto до системного промпта.
 *
 * Загрузки файлов: SDK-метода нет — обычные загрузки страницы (<a download>, blob:-URL,
 * ответы с Content-Disposition: attachment). На вебе их ведёт браузер; в native скачивание
 * перехватывает контейнер (iOS — в кэш устройства с уведомлением, Android — DownloadManager).
 *
 * Боты/мини (Kinto.bots.*, Kinto.minis.*): управление своими ботами из father
 * mini-приложения — list/create/rotateToken/patch/setCommands/linkMini/
 * unlinkMini/setSuspended и minis.list/create. Диспетчер живёт на Hub и
 * доступен только father-приложению; параметры — как у REST-эндпоинтов владельца
 * (bots.create {username, displayName|name, description|bio}, patch — поля
 * canReadAllMessages/webhookUrl/webhookSecret/description/commands и т.п.).
 *
 * Кошелёк Koin (Kinto.wallet.*, только wallet mini-app):
 *   me()                       — баланс (balanceMilli), сумма в эскроу (pendingMilli), поля walletMiniAppId/walletBotUsername
 *   history(params?)           — история ledger (entries[])
 *   transfer(username, milli)  — перевод KOIN по username (amountMilli в милии KOIN)
 *   market()                   — модули на продаже (modules[])
 *   buyModule(mac)             — покупка: создаёт эскроу (48 ч), возвращает сделку и chatId чата с продавцом
 *   myEscrows()                — мои сделки {buyer[], seller[]} или плоский список escrows[]
 *   confirmHandover(escrowId)  — продавец подтверждает передачу модуля покупателю
 *   appeal(escrowId, reason)   — покупатель открывает спор по сделке
 *   setSalePrice(mac, milli)   — выставить свой модуль на продажу (0 — снять)
 *   myModulesSale()            — мои модули с ценами продажи, если Hub их отдаёт этим методом
 *   invoices(params?)          — счета к оплате (pending/paid/…)
 *   payInvoice(invoiceId)      — подтвердить оплату счёта своим балансом
 *   cancelInvoice(invoiceId)   — отменить неоплаченный счёт
 *   subscriptions()            — мои подписки (боты и мини)
 *   topupRequests(params?)     — заявки на пополнение
 *   requestTopup(milli, note?)  — попросить пополнение (подтверждает поддержка)
 * Параметры шлются дублирующими именами (camel + snake_case): диспетчер Hub может
 * читать любой вариант; суммы — только целые милии KOIN (1 KOIN = 1000 милии).
 *
 * Платежи и подписки мини-приложения (Kinto.pay.*, Kinto.subscriptions.*):
 *   pay.create({amountMilli, description, payload, clientId?, expiresInSec?})
 *                              — СОЗДАТЬ счёт пользователю; деньги не двигаются
 *   pay.status(invoiceId)      — состояние счёта (pending/paid/canceled/expired)
 *   pay.cancel(invoiceId)      — отменить свой счёт
 *   pay.list(params?)          — счета приложения
 *   subscriptions.plans()      — тарифы приложения
 *   subscriptions.current()    — моя подписка
 * Создание счёта не даёт приложению права списать баланс: оплату пользователь
 * подтверждает сам в Kinto (кошелёк/хост), приложение узнаёт статус pay.status.
 * Оформление и отмена подписок доступны только кошельку (wallet.subscribe,
 * wallet.cancelSubscription): приложение не может списать деньги без согласия.
 * События об оплате приходят серверу приложения через GET /mini/v1/payments.
 *
 * Чаты: Kinto.openChat(chatId) — закрыть мини-экран и открыть чат в Kinto
 * (хост навигирует на /chat/<id>, кадр мини остаётся в пуле скрытым);
 * промис разрешается {opened: true}. Если передать username участника вместо
 * id чата, хост создаст/откроет прямой чат с ним и вернёт его chatId.
 */
(function () {
  var waiting = [];
  var pending = {};
  var backHandlers = [];
  var seq = 0;
  var state = null;
  var TIMEOUT_MS = 15000;

  function KintoError(code, scope) {
    var e = new Error(code);
    e.name = 'KintoError';
    e.code = code;
    if (scope) e.scope = scope;
    return e;
  }
  function post(msg) {
    msg.kinto = 1;
    // Нативный мост проверяем при каждой отправке, а не один раз при загрузке SDK:
    // интерфейс может появиться позже выполнения скрипта — тогда ready() ушёл бы
    // в window.parent (в нативном WebView это сам кадр, сообщение теряется навсегда).
    var rnw = typeof window.ReactNativeWebView !== 'undefined' ? window.ReactNativeWebView : null;
    if (rnw && typeof rnw.postMessage === 'function') rnw.postMessage(JSON.stringify(msg));
    else window.parent.postMessage(msg, '*');
  }
  function call(method, params) {
    return new Promise(function (resolve, reject) {
      var id = ++seq;
      var timer = setTimeout(function () {
        if (pending[id]) {
          delete pending[id];
          reject(KintoError('timeout'));
        }
      }, TIMEOUT_MS);
      pending[id] = { resolve: resolve, reject: reject, timer: timer };
      post({ type: 'call', id: id, method: method, params: params || {} });
    });
  }
  function onBackFromHost() {
    var consumed = false;
    try { window.dispatchEvent(new CustomEvent('kinto:back')); } catch (_) { /* старые браузеры */ }
    backHandlers.slice().forEach(function (h) {
      try { if (h() === true) consumed = true; } catch (_) { /* обработчик приложения не должен ронять SDK */ }
    });
    // Приложение не поглотило «назад» — сообщаем Kinto, что экран можно закрывать.
    if (!consumed) post({ type: 'back-attempt', fromHost: true });
  }
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch (_) { return; } }
    if (!d || d.kinto !== 1) return;
    if (d.type === 'init') {
      state = d.error ? { error: d.error } : {
        ticket: d.ticket, declared: d.declared || [], granted: d.granted || [], denied: d.denied || [], theme: d.theme || 'dark'
      };
      // Офлайн-запуск (сеть недоступна, страница поднялась из кэша): ticket=null, offline=true —
      // ready() разрешается обычным init, presence тикета SDK не проверяет; вызовы хост отклоняет
      // мгновенно с code 'offline'. Серверную сессию по такому ticket строить нельзя.
      if (!state.error && d.offline) state.offline = true;
      waiting.splice(0).forEach(function (w) {
        if (w.timer) clearTimeout(w.timer);
        if (state.error) w.reject(KintoError(state.error));
        else w.resolve(state);
      });
    } else if (d.type === 'result' && pending[d.id]) {
      var p = pending[d.id];
      delete pending[d.id];
      if (p.timer) clearTimeout(p.timer);
      if (d.ok) p.resolve(d.data); else p.reject(KintoError(d.error || 'error', d.scope));
    } else if (d.type === 'back') {
      onBackFromHost();
    } else if (d.type === 'probe') {
      // Хост проверяет, что SDK жив: 'ready' мог потеряться до подписки хоста.
      // До init повторяем ready (хост ответит init), после init подтверждаем
      // присутствие одним 'sdk' — второй ready выпустил бы лишний билет.
      if (state) post({ type: 'sdk' });
      else post({ type: 'ready' });
    }
  });

  // Идемпотентный clientId для денежных операций Hub (transfer/buyModule): один на вызов.
  function newClientId(prefix) {
    return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  window.Kinto = {
    ready: function () {
      if (state) {
        return state.error ? Promise.reject(KintoError(state.error)) : Promise.resolve(state);
      }
      return new Promise(function (resolve, reject) {
        var timer = setTimeout(function () {
          waiting = waiting.filter(function (w) { return w.timer !== timer; });
          reject(KintoError('timeout'));
        }, TIMEOUT_MS);
        waiting.push({ resolve: resolve, reject: reject, timer: timer });
        post({ type: 'ready' });
      });
    },
    close: function () { post({ type: 'close' }); },
    back: function () { post({ type: 'back-attempt' }); },
    onBack: function (handler) {
      if (typeof handler === 'function') backHandlers.push(handler);
    },
    openLink: function (url) {
      var u;
      try { u = new URL(String(url)); } catch (_) { return Promise.reject(KintoError('invalid_url')); }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return Promise.reject(KintoError('invalid_url'));
      return call('openLink', { url: u.href }).then(function (d) { return { opened: Boolean(d && d.opened) }; });
    },
    user: { get: function () { return call('user.get'); } },
    modules: { list: function () { return call('modules.list'); } },
    permissions: {
      get: function () { return call('permissions.get'); },
      request: function (scopes) { return call('permissions.request', { scopes: scopes }); }
    },
    messages: {
      send: function (text) { return call('messages.send', { text: text }); },
      history: function () { return call('messages.history'); }
    },
    storage: {
      get: function (key) {
        return call('storage.get', { key: key }).then(function (d) { return d && 'value' in d ? d.value : null; });
      },
      set: function (key, value) {
        var serialized;
        try { serialized = JSON.stringify(value); } catch (_) {
          return Promise.reject(new TypeError('Kinto.storage.set: value must be JSON-serializable'));
        }
        if (serialized === undefined) {
          return Promise.reject(new TypeError('Kinto.storage.set: value must be JSON-serializable'));
        }
        return call('storage.set', { key: key, value: value }).then(function () { return undefined; });
      },
      delete: function (key) {
        return call('storage.delete', { key: key }).then(function (d) { return Boolean(d && d.deleted); });
      },
      keys: function () {
        return call('storage.keys').then(function (d) { return (d && d.keys) || []; });
      }
    },
    // Управление своими ботами/мини-приложениями (только father mini-app @kintobots_app;
    // Hub проверяет владельца на каждый вызов). Все методы — промисы как storage.*:
    // ошибки KintoError {code} (permission_denied/unknown_method/…), пока не приземлился
    // hub-диспетчер /call, приложение обязано показывать их пользователю тостом.
    bots: {
      list: function () { return call('bots.list'); },
      create: function (params) { return call('bots.create', params || {}); },
      rotateToken: function (botId) { return call('bots.rotateToken', { botId: botId }); },
      patch: function (botId, patch) {
        var p = { botId: botId };
        if (patch) for (var k in patch) { if (Object.prototype.hasOwnProperty.call(patch, k)) p[k] = patch[k]; }
        return call('bots.patch', p);
      },
      setCommands: function (botId, commands) { return call('bots.setCommands', { botId: botId, commands: commands }); },
      linkMini: function (botId, miniAppId) { return call('bots.linkMini', { botId: botId, miniAppId: miniAppId }); },
      unlinkMini: function (botId) { return call('bots.unlinkMini', { botId: botId }); },
      setSuspended: function (botId, suspended) { return call('bots.setSuspended', { botId: botId, suspended: Boolean(suspended) }); }
    },
    minis: {
      list: function () { return call('minis.list'); },
      create: function (params) { return call('minis.create', params || {}); }
    },
    // Koin-кошелёк (только wallet mini-app; Hub проверяет приложение на каждый вызов).
    // Имена полей дублируются camel/snake_case — диспетчер на Hub читает любой вариант.
    wallet: {
      me: function () { return call('wallet.me'); },
      history: function (params) { return call('wallet.history', params || {}); },
      transfer: function (username, amountMilli) {
        var u = String(username || '').replace(/^@/, '').trim().toLowerCase();
        var m = Math.round(Number(amountMilli) || 0);
        // Hub требует clientId (идемпотентность перевода) — генерируем на каждый вызов.
        var cid = newClientId('tx');
        return call('wallet.transfer', { username: u, toUsername: u, amountMilli: m, amount_milli: m, clientId: cid, client_id: cid });
      },
      market: function () { return call('wallet.market'); },
      buyModule: function (mac) {
        var id = String(mac || '');
        var cid = newClientId('buy');
        return call('wallet.buyModule', { mac: id, moduleMac: id, module_mac: id, clientId: cid, client_id: cid });
      },
      myEscrows: function () { return call('wallet.myEscrows'); },
      confirmHandover: function (escrowId) {
        var id = String(escrowId || '');
        return call('wallet.confirmHandover', { escrowId: id, escrow_id: id, id: id });
      },
      appeal: function (escrowId, reason) {
        var id = String(escrowId || '');
        return call('wallet.appeal', { escrowId: id, escrow_id: id, id: id, reason: String(reason || '') });
      },
      setSalePrice: function (mac, priceMilli) {
        var id = String(mac || '');
        var m = Math.round(Number(priceMilli) || 0);
        return call('wallet.setSalePrice', {
          mac: id, moduleMac: id, module_mac: id,
          priceMilli: m, price_milli: m, salePriceMilli: m, sale_price_milli: m
        });
      },
      myModulesSale: function () { return call('wallet.myModulesSale'); },
      invoices: function (params) { return call('wallet.invoices', params || {}); },
      payInvoice: function (invoiceId) {
        return call('wallet.payInvoice', { invoiceId: String(invoiceId || ''), invoice_id: String(invoiceId || '') });
      },
      cancelInvoice: function (invoiceId) {
        return call('wallet.cancelInvoice', { invoiceId: String(invoiceId || ''), invoice_id: String(invoiceId || '') });
      },
      subscriptions: function () { return call('wallet.subscriptions'); },
      plans: function (merchantKind, merchantId) {
        return call('wallet.plans', { merchantKind: String(merchantKind || ''), merchantId: String(merchantId || '') });
      },
      subscribe: function (merchantKind, merchantId, plan) {
        return call('wallet.subscribe', {
          merchantKind: String(merchantKind || ''), merchantId: String(merchantId || ''), plan: String(plan || '')
        });
      },
      cancelSubscription: function (subscriptionId) {
        return call('wallet.cancelSubscription', { subscriptionId: String(subscriptionId || '') });
      },
      resumeSubscription: function (subscriptionId) {
        return call('wallet.resumeSubscription', { subscriptionId: String(subscriptionId || '') });
      },
      topupRequests: function (params) { return call('wallet.topupRequests', params || {}); },
      requestTopup: function (amountMilli, note) {
        var m = Math.round(Number(amountMilli) || 0);
        var cid = newClientId('topup');
        return call('wallet.requestTopup', {
          amountMilli: m, amount_milli: m, note: String(note || ''),
          clientId: cid, client_id: cid
        });
      }
    },
    // Платежи мини-приложения. pay.create только создаёт счёт: списать баланс
    // пользователя приложение не может — оплату подтверждает сам пользователь
    // в Kinto, статус узнаётся pay.status (или серверным /mini/v1/payments).
    pay: {
      create: function (params) {
        var p = {};
        if (params) for (var k in params) { if (Object.prototype.hasOwnProperty.call(params, k)) p[k] = params[k]; }
        // Идемпотентность: повтор того же вызова не создаст второй счёт.
        if (!p.clientId) p.clientId = newClientId('inv');
        return call('pay.create', p);
      },
      status: function (invoiceId) { return call('pay.status', { invoiceId: String(invoiceId || '') }); },
      cancel: function (invoiceId) { return call('pay.cancel', { invoiceId: String(invoiceId || '') }); },
      list: function (params) { return call('pay.list', params || {}); }
    },
    // Подписки на услуги мини-приложения (тот же движок, что у ботов).
    // Только чтение: оформить/отменить подписку может лишь кошелёк, где
    // пользователь подтверждает списание (Kinto.wallet.subscribe и т.п.).
    subscriptions: {
      plans: function () { return call('subscriptions.plans'); },
      current: function () { return call('subscriptions.current'); }
    },
    // Парсер-бот: доступно только мини-приложению «Kinto Parser» (гейт на
    // стороне Hub по идентичности приложения, не по scope). CRUD парсеров,
    // список каналов и подписка оплачиваются/отменяются по явному нажатию.
    parser: {
      config: function () { return call('parser.config'); },
      list: function () { return call('parser.list'); },
      channels: function () { return call('parser.channels'); },
      create: function (params) { return call('parser.create', params || {}); },
      update: function (parserId, patch) {
        var p = { parserId: String(parserId || '') };
        if (patch) for (var k in patch) { if (Object.prototype.hasOwnProperty.call(patch, k)) p[k] = patch[k]; }
        return call('parser.update', p);
      },
      remove: function (parserId) { return call('parser.delete', { parserId: String(parserId || '') }); },
      check: function (parserId) { return call('parser.check', { parserId: String(parserId || '') }); },
      subscribe: function (plan) { return call('parser.subscribe', { plan: String(plan || 'pro') }); },
      cancelSubscription: function () { return call('parser.cancelSubscription'); },
      resumeSubscription: function () { return call('parser.resumeSubscription'); },
      retrySubscription: function () { return call('parser.retrySubscription'); },
      // Личные ключи источников: секреты уходят в сервис и никогда не возвращаются.
      credentialsStatus: function () { return call('parser.credentialsStatus'); },
      setCredentials: function (reddit, vk) {
        var p = {};
        if (reddit) p.reddit = { clientId: String(reddit.clientId || ''), clientSecret: String(reddit.clientSecret || '') };
        if (vk) p.vk = { apiToken: String(vk.apiToken || vk.token || '') };
        return call('parser.setCredentials', p);
      },
      deleteCredentials: function (source) { return call('parser.deleteCredentials', { source: String(source || 'all') }); }
    },
    // Открыть чат в Kinto из мини-приложения (напр. чат сделки с продавцом).
    // Хост навигирует на /chat/<id> и прячет кадр (пул keep-alive не уничтожает):
    // chatId — id чата; username участника — хост создаст прямой чат сам.
    openChat: function (chatId) {
      var id = String(chatId || '').trim();
      if (!id) return Promise.reject(KintoError('invalid_chat'));
      return call('openChat', { chatId: id }).then(function (d) {
        return { opened: Boolean(d && d.opened), chatId: (d && d.chatId) || id };
      });
    }
  };
})();
