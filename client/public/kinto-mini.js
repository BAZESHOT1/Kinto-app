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
 */
(function () {
  var native = typeof window.ReactNativeWebView !== 'undefined';
  var waiting = [];
  var pending = {};
  var seq = 0;
  var state = null;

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
      pending[id] = { resolve: resolve, reject: reject };
      post({ type: 'call', id: id, method: method, params: params || {} });
    });
  }
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch (_) { return; } }
    if (!d || d.kinto !== 1) return;
    if (d.type === 'init') {
      state = d.error ? { error: d.error } : {
        ticket: d.ticket, declared: d.declared || [], granted: d.granted || [], denied: d.denied || [], theme: d.theme || 'dark'
      };
      waiting.splice(0).forEach(function (r) { r(state); });
    } else if (d.type === 'result' && pending[d.id]) {
      var p = pending[d.id];
      delete pending[d.id];
      if (d.ok) p.resolve(d.data); else p.reject(KintoError(d.error || 'error', d.scope));
    }
  });

  window.Kinto = {
    ready: function () {
      return new Promise(function (resolve) {
        waiting.push(resolve);
        post({ type: 'ready' });
      });
    },
    close: function () { post({ type: 'close' }); },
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
