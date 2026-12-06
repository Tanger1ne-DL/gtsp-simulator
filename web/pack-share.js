/* Shared "get the resource pack from Baidu" helper.
 * The actual share URL/code lives in /pack-share.json, which is injected at
 * build time and is not committed to the public repository. */
(function () {
  "use strict";

  var G = window.GTSP || null;
  var config = null;
  var loading = null;
  var watcher = null;

  function load() {
    if (config) return Promise.resolve(config);
    if (loading) return loading;
    loading = fetch("/pack-share.json", { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (data && typeof data.url === "string" && /^https?:\/\//i.test(data.url)) {
          config = data;
          return data;
        }
        return null;
      })
      .catch(function () { return null; })
      .then(function (data) { loading = null; return data; });
    return loading;
  }

  function shareUrl() {
    if (!config) return "";
    var url = String(config.url || "");
    var code = String(config.code || "").trim();
    if (code && !/[?&]pwd=/i.test(url)) {
      url += (url.indexOf("?") >= 0 ? "&" : "?") + "pwd=" + encodeURIComponent(code);
    }
    return url;
  }

  function open() {
    return load().then(function (data) {
      if (!data) throw new Error("百度网盘链接未配置");
      if (!G || typeof G.openExternal !== "function") throw new Error("当前环境不支持打开外部链接");
      return G.openExternal(shareUrl()).then(function (result) {
        if (result && result.mode) data.openMode = result.mode;
        return data;
      });
    });
  }

  function canWatch() {
    return !!(G && typeof G.findLocalPacks === "function");
  }

  function watch(onFound) {
    if (!canWatch() || !config || watcher) return null;
    var started = Date.now();
    var stopped = false;
    function stop() {
      stopped = true;
      if (watcher) { clearInterval(watcher); watcher = null; }
    }
    watcher = setInterval(function () {
      if (stopped) return;
      if (Date.now() - started > 90 * 60 * 1000) { stop(); return; }
      G.findLocalPacks().then(function (result) {
        if (stopped) return;
        var packs = (result && result.packs) || [];
        var expected = Number(config.size) || 0;
        var hit = packs.filter(function (p) {
          if (!p || !p.path) return false;
          if (p.mtimeMs && p.mtimeMs < started - 30 * 60 * 1000) return false;
          if (expected && Math.abs(Number(p.size) - expected) > 4096) return false;
          return true;
        })[0];
        if (hit) { stop(); onFound(hit); }
      }).catch(function () { /* keep waiting */ });
    }, 8000);
    return { stop: stop };
  }

  window.GTSP_SHARE = {
    load: load,
    open: open,
    canWatch: canWatch,
    watch: watch,
    config: function () { return config; }
  };
})();
