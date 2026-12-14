/*
 * Kinto Mini SDK v2. Подключение: <script src="https://<kinto>/kinto-mini.js"></script>
 *
 *   const k = await Kinto.ready();        // { ticket, declared, granted, denied, theme }
 *   const me = await Kinto.user.get();    // только разрешённые поля: username, email, name, avatar (data:-URL), birthday, city
 *   await Kinto.modules.list();           // право kmesh.modules
 *   await Kinto.permissions.request(['avatar','city']);   // повторный запрос (окно покажет Kinto)
 *   Kinto.close();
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
 */
(function () {
  var native = typeof window.ReactNativeWebView !== 'undefined';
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
    if (native) window.ReactNativeWebView.postMessage(JSON.stringify(msg));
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
    }
  });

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
    user: { get: function () { return call('user.get'); } },
    modules: { list: function () { return call('modules.list'); } },
    permissions: {
      get: function () { return call('permissions.get'); },
      request: function (scopes) { return call('permissions.request', { scopes: scopes }); }
    },
    messages: {
      send: function (text) { return call('messages.send', { text: text }); },
      history: function () { return call('messages.history'); }
    }
  };
})();
