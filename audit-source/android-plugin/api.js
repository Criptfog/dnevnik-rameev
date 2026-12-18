(function () {
  // Читает данные напрямую из API портала (app-api.rameevcollege.ru) изнутри уже открытой, авторизованной страницы.
  // Так не нужно ждать, пока сайт нарисует таблицу, и разбирать вёрстку: оценки и долги приходят готовым JSON.
  // Результат кладётся в window.__rcApi; приложение опрашивает state, пока он не станет 'done'.
  var BASE = 'https://app-api.rameevcollege.ru';
  var out = (window.__rcApi = { state: 'run', ms: 0, ok: {}, err: {}, trace: [] });
  var t0 = Date.now();
  var MAX_BODY = 1500000;

  // Адрес API берём у самого портала, если он уже что-то запрашивал.
  var base = BASE;
  try {
    var seen = (window.__rc || []).map(function (e) { return e.u; }).filter(function (u) { return /^https:\/\/[^/]+\/api\//.test(u); })[0];
    if (seen) base = /^(https:\/\/[^/]+)/.exec(seen)[1];
  } catch (e) {}

  // Токен, если портал хранит его в localStorage (JWT). Нужен только когда перехватчик не успел увидеть заголовок.
  function storedToken() {
    var jwt = /^eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{4,}$/;
    function scan(v, depth) {
      if (typeof v === 'string') return jwt.test(v) ? v : '';
      if (v && typeof v === 'object' && depth < 3) {
        for (var k in v) { var r = scan(v[k], depth + 1); if (r) return r; }
      }
      return '';
    }
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var raw = localStorage.getItem(localStorage.key(i)) || '';
        var t = jwt.test(raw) ? raw : '';
        if (!t) { try { t = scan(JSON.parse(raw), 0); } catch (e) {} }
        if (t) return t;
      }
    } catch (e) {}
    return '';
  }

  function headers(extra) {
    var h = { Accept: 'application/json' };
    var a = window.__rcAuth || {};
    for (var k in a) h[k] = a[k];
    if (extra) for (var j in extra) h[j] = extra[j];
    return h;
  }

  // Диагностика контекста: сразу видно, не запущен ли скрипт в about:blank/iframe и есть ли заголовки авторизации (только имена, без значений).
  try {
    out.trace.push('контекст: ' + String(location.href).slice(0, 80) + ', readyState=' + document.readyState +
      ', __rcAuth=' + (window.__rcAuth ? '[' + Object.keys(window.__rcAuth).join(',') + ']' : 'нет') +
      ', нативный запрос=' + (window.RcNative ? 'есть' : 'нет'));
  } catch (e) {}

  // Режимы fetch. Браузер отклоняет credentials:'include', если сервер отвечает Allow-Origin:* (TypeError за ~300 мс), а портал сам
  // ходит без кук, с заголовком Authorization: поэтому при наличии токена сначала пробуем 'omit'.
  function modes() {
    var hasAuth = !!(window.__rcAuth && window.__rcAuth.Authorization);
    return hasAuth ? ['omit', 'include'] : ['include', 'omit'];
  }

  function viaFetch(path, extra, mode) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 15000) : 0;
    return fetch(base + path, { credentials: mode, headers: headers(extra), signal: ctl ? ctl.signal : undefined })
      .then(function (r) {
        return r.text().then(function (t) { clearTimeout(timer); return { status: r.status, text: t, via: mode }; });
      })
      .catch(function (e) { clearTimeout(timer); return { status: 0, text: '', abort: e && e.name === 'AbortError', via: mode }; });
  }

  // Нативный запрос (Java, без CORS и preflight): куки берутся из CookieManager, Authorization передаём как пойман перехватчиком.
  function viaNative(path, extra) {
    return new Promise(function (resolve) {
      try {
        if (!window.RcNative || typeof window.RcNative.get !== 'function') return resolve({ status: 0, text: '', via: 'native-нет' });
        var res = JSON.parse(window.RcNative.get(base + path, JSON.stringify(headers(extra))));
        resolve({ status: res.s || 0, text: res.b || '', via: 'native', abort: res.e === 'TIMEOUT' });
      } catch (e) { resolve({ status: 0, text: '', via: 'native-ошибка' }); }
    });
  }

  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  // Порядок: fetch в обоих режимах → нативный запрос → один повтор через 600 мс. Любой ответ сервера (даже 401) прекращает перебор.
  function once(path, extra) {
    var ms = modes();
    return viaFetch(path, extra, ms[0])
      .then(function (r) { return r.status || r.abort ? r : viaFetch(path, extra, ms[1]); })
      .then(function (r) { return r.status || r.abort ? r : viaNative(path, extra); })
      .then(function (r) { return r.status || r.abort ? r : sleep(600).then(function () { return viaFetch(path, extra, ms[0]); }); });
  }

  function call(name, path) {
    var started = Date.now();
    return once(path).then(function (r) {
      if ((r.status === 401 || r.status === 403) && !(window.__rcAuth && window.__rcAuth.Authorization)) {
        // Токен из хранилища страницы берём только когда сервер отказал без него; наружу он не уходит и в отчёт не пишется.
        var tok = storedToken();
        if (tok) return once(path, { Authorization: 'Bearer ' + tok });
      }
      return r;
    }).then(function (r) {
      out.trace.push(name + ' → ' + (r.status || (r.abort ? 'таймаут' : 'нет ответа')) + ' (' + (Date.now() - started) + ' мс, ' + (r.via || '?') + ')');
      if (r.status === 401 || r.status === 403) { out.err[name] = 'AUTH'; return null; }
      if (r.status < 200 || r.status >= 300) { out.err[name] = r.status ? 'HTTP ' + r.status : r.abort ? 'TIMEOUT' : 'NET'; return null; }
      if (r.text.length > MAX_BODY) { out.err[name] = 'BIG'; return null; }
      try { var j = JSON.parse(r.text); out.ok[name] = true; return j; } catch (e) { out.err[name] = 'JSON'; return null; }
    });
  }

  var unwrap = function (j) { return j && typeof j === 'object' && 'response' in j ? j.response : j; };

  var guard = 0;
  function finish() { clearTimeout(guard); out.state = 'done'; out.ms = Date.now() - t0; }

  call('profile', '/api/user/profile')
    .then(function (p) {
      // Только имя: телефон, почта и прочее приложению не нужны и не передаются.
      p = unwrap(p);
      if (p && typeof p === 'object') out.profile = { firstName: p.firstName || '', lastName: p.lastName || '', middleName: p.middleName || '' };
    })
    .then(function () { return call('groups', '/api/widget/spo-student/groups-short-info'); })
    .then(function (g) {
      var list = unwrap(g);
      if (!Array.isArray(list) || !list.length) { if (!out.err.groups) out.err.groups = 'EMPTY'; return null; }
      var grp = list.filter(function (x) { return x && x.currentSemesterId; })[0] || list[0];
      out.group = { id: grp.id, name: grp.name || '', profession: (grp.profession && grp.profession.name) || '', semesterId: grp.currentSemesterId || '', courseId: grp.currentCourseId || '' };
      var q = '?groupId=' + encodeURIComponent(grp.id);
      return Promise.all([
        call('diary', '/api/widget/spo-student/diary' + q).then(function (data) { out.diary = data; }),
        call('debts', '/api/widget/spo-student/debts' + q + (grp.currentSemesterId ? '&semesterId=' + encodeURIComponent(grp.currentSemesterId) : '')).then(function (data) { out.debts = data; }),
        call('dashboard', '/api/widget/spo-student/dashboard' + q).then(function (data) {
          var home = unwrap(data);
          if (home && Array.isArray(home.programsProgress)) out.programs = home.programsProgress;
        }),
      ]);
    })
    .then(finish, function (e) { out.err.script = String(e && e.message || e).slice(0, 120); finish(); });

  // Подстраховка: если что-то зависло, не держим приложение дольше 40 секунд.
  guard = setTimeout(function () { if (out.state !== 'done') { out.err.timeout = 'TIMEOUT'; finish(); } }, 40000);
  return 'started';
})()
