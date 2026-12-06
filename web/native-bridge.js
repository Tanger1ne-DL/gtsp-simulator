/* Normalize Electron preload and Android GTSPNative into window.GTSP. */
(function () {
  "use strict";
  if (window.GTSP && typeof window.GTSP.getState === "function") return;

  var native = window.GTSPNative;
  if (!native) return;

  function call(name) {
    var args = Array.prototype.slice.call(arguments, 1);
    try {
      var raw = native[name].apply(native, args);
      if (typeof raw !== "string") return Promise.resolve(raw);
      return Promise.resolve(JSON.parse(raw));
    } catch (e) {
      return Promise.reject(new Error(String(e && e.message || e)));
    }
  }

  function voidCall(name) {
    var args = Array.prototype.slice.call(arguments, 1);
    try {
      native[name].apply(native, args);
      return Promise.resolve();
    } catch (e) {
      return Promise.reject(new Error(String(e && e.message || e)));
    }
  }

  window.GTSP = {
    available: true,
    platform: "android",
    getState: function () { return call("stateJson"); },
    checkPack: function () { return call("checkPack"); },
    downloadPack: function (url) { return call("downloadPack", url || ""); },
    importPack: function () { return call("importPack"); },
    rollbackPack: function () { return call("rollbackPack"); },
    checkAppUpdate: function () { return call("checkAppUpdate"); },
    downloadAppUpdate: function () { return call("downloadApk"); },
    installAppUpdate: function () { return call("installApk"); },
    setSettings: function (patch) { return call("setSettings", JSON.stringify(patch || {})); },
    openExternal: function (url) {
      return call("openUrl", String(url || "")).then(function (res) {
        if (res && res.ok === false) throw new Error(res.error || "打开链接失败");
        return res || {};
      });
    },
    openLogs: function () { return voidCall("openLogs"); }
  };
})();
