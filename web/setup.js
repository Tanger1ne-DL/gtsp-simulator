/* First-run resource pack setup. Uses the shared window.GTSP bridge. */
(function () {
  "use strict";
  var G = window.GTSP;
  var state = null;
  var timer = 0;
  var settingsLoaded = false;
  var autoEntered = false;
  var scanStarted = false;
  var scanBusy = false;
  var shareConfig = null;
  var shareWatcher = null;
  var sharePack = null;

  var $ = function (id) { return document.getElementById(id); };
  var el = {
    dot: $("setup-dot"),
    status: $("setup-status-text"),
    meta: $("setup-status-meta"),
    app: $("app-version"),
    pack: $("pack-version"),
    data: $("data-version"),
    platform: $("platform-name"),
    platformBadge: $("platform-badge"),
    download: $("btn-download"),
    share: $("btn-share"),
    sharePanel: $("setup-share"),
    shareStatus: $("share-status"),
    shareOpen: $("btn-share-open"),
    shareImport: $("btn-share-import"),
    shareNote: $("share-note"),
    scan: $("btn-scan"),
    scanPanel: $("setup-scan"),
    scanTitle: $("scan-title"),
    scanList: $("scan-list"),
    scanFolder: $("btn-scan-folder"),
    import: $("btn-import"),
    rollback: $("btn-rollback"),
    enter: $("btn-enter"),
    logs: $("btn-logs"),
    wrap: $("progress-wrap"),
    bar: $("progress-bar"),
    progress: $("progress-text"),
    error: $("setup-error"),
    msg: $("setup-msg"),
    packUrl: $("pack-url"),
    appUrl: $("app-url"),
    unsigned: $("allow-unsigned"),
    save: $("btn-save"),
    foot: $("setup-foot-version")
  };

  function showError(message) {
    if (!message) {
      el.error.hidden = true;
      el.error.textContent = "";
      return;
    }
    el.error.hidden = false;
    el.error.textContent = message;
  }

  function showMessage(message) {
    if (!message) {
      el.msg.hidden = true;
      el.msg.textContent = "";
      return;
    }
    el.msg.hidden = false;
    el.msg.textContent = message;
  }

  function platformName(p) {
    return p === "android" ? "Android" : p === "electron" ? "Windows / Electron" : "未知";
  }

  function formatSize(bytes) {
    var n = Number(bytes) || 0;
    if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
    return (n / (1024 * 1024)).toFixed(1) + " MB";
  }

  function scanSupported() {
    return !!(G && typeof G.findLocalPacks === "function");
  }

  function scanMessage(text) {
    while (el.scanList.firstChild) el.scanList.removeChild(el.scanList.firstChild);
    var empty = document.createElement("div");
    empty.className = "scan-empty";
    empty.textContent = text;
    el.scanList.appendChild(empty);
  }

  function renderScanResult(result) {
    el.scanPanel.hidden = false;
    while (el.scanList.firstChild) el.scanList.removeChild(el.scanList.firstChild);
    var packs = (result && result.packs) || [];
    if (!packs.length) {
      el.scanTitle.textContent = "没有自动找到资源包";
      scanMessage("请点「选择文件夹查找」选中你解压/下载 GTSP 的文件夹；资源包通常叫 gtsp-pack-v2-full.zip，在 ResourcePacks\\Packs 里。");
      return;
    }
    el.scanTitle.textContent = "找到 " + packs.length + " 个可用资源包";
    packs.forEach(function (pack) {
      var row = document.createElement("div");
      row.className = "scan-item";
      var main = document.createElement("div");
      main.className = "scan-item-main";
      var name = document.createElement("b");
      name.textContent = pack.fileName || "资源包";
      var meta = document.createElement("span");
      meta.textContent = [
        "r" + pack.packVersion,
        pack.dataVersion || "",
        pack.type === "delta" ? "增量包（需基础包）" : "完整包",
        formatSize(pack.size),
        "签名有效"
      ].filter(Boolean).join(" · ");
      var where = document.createElement("small");
      where.textContent = pack.path;
      main.appendChild(name);
      main.appendChild(meta);
      main.appendChild(where);
      var actions = document.createElement("div");
      actions.className = "scan-item-actions";
      var use = document.createElement("button");
      use.className = "btn gold";
      use.type = "button";
      use.textContent = "导入";
      use.addEventListener("click", function () {
        confirmInstall(function () { action(G.importPackFile(pack.path)); });
      });
      actions.appendChild(use);
      if (typeof G.showPackInFolder === "function") {
        var open = document.createElement("button");
        open.className = "btn";
        open.type = "button";
        open.textContent = "打开位置";
        open.addEventListener("click", function () {
          G.showPackInFolder(pack.path).catch(function (e) {
            showError(String(e && e.message || e));
          });
        });
        actions.appendChild(open);
      }
      row.appendChild(main);
      row.appendChild(actions);
      el.scanList.appendChild(row);
    });
  }

  function runScan(chooseFolder) {
    if (!scanSupported() || scanBusy) return;
    var fn = chooseFolder ? G.choosePackFolder : G.findLocalPacks;
    if (typeof fn !== "function") return;
    scanStarted = true;
    scanBusy = true;
    el.scanPanel.hidden = false;
    el.scanTitle.textContent = "正在查找本机资源包…";
    scanMessage("只扫描应用目录、下载、桌面、文档等常见位置，并验证资源包签名。");
    showError("");
    fn.call(G).then(function (result) {
      scanBusy = false;
      if (result && result.canceled) {
        el.scanTitle.textContent = "已取消选择文件夹";
        return;
      }
      renderScanResult(result);
    }).catch(function (e) {
      scanBusy = false;
      el.scanTitle.textContent = "查找失败";
      scanMessage(String(e && e.message || e));
    });
  }

  function setBusy(busy) {
    [el.download, el.share, el.scan, el.import, el.rollback, el.save].forEach(function (b) { if (b) b.disabled = !!busy; });
  }

  function showSharePack(pack) {
    sharePack = pack;
    shareWatcher = null;
    el.shareStatus.textContent = "已发现资源包";
    el.shareNote.textContent = "文件：" + (pack.fileName || pack.path) + " · 签名有效。点「导入刚下载的资源包」即可安装。";
    el.shareImport.hidden = false;
    renderScanResult({ packs: [pack] });
  }

  function openShare() {
    if (!window.GTSP_SHARE) {
      showError("百度网盘获取功能未加载。");
      return;
    }
    showError("");
    el.sharePanel.hidden = false;
    el.shareStatus.textContent = "正在打开百度网盘…";
    el.shareImport.hidden = true;
    sharePack = null;
    if (shareWatcher) { shareWatcher.stop(); shareWatcher = null; }
    window.GTSP_SHARE.open().then(function (cfg) {
      shareConfig = cfg;
      if (cfg && cfg.openMode === "baidu-missing") {
        el.shareStatus.textContent = "需要安装百度网盘 App";
        el.shareNote.textContent = "链接和提取码已复制。安装百度网盘 App 后，在 App 中打开复制的链接；也可以从 QQ 群或电脑获取资源包，再点「从下载文件夹导入资源包」。";
        return;
      }
      if (cfg && cfg.openMode === "baidu-installed") {
        el.shareStatus.textContent = "已打开百度网盘";
        el.shareNote.textContent = "在百度网盘 App 中保存并下载 zip 后，回到本页点「从下载文件夹导入资源包」。";
        return;
      }
      el.shareStatus.textContent = "等待下载完成…";
      el.shareNote.textContent = "已打开百度网盘。登录并下载 zip 后，回到本页即可自动发现。";
      if (window.GTSP_SHARE.canWatch()) {
        shareWatcher = window.GTSP_SHARE.watch(function (pack) {
          showSharePack(pack);
        });
        if (!shareWatcher) {
          el.shareNote.textContent = "下载完成后点「自动查找本机资源包」，或直接点「导入本地资源包」。";
        }
      } else {
        el.shareNote.textContent = "Android 需要百度网盘 App；下载完成后点「从下载文件夹导入资源包」选择刚下载的 zip。";
      }
    }).catch(function (e) {
      el.shareStatus.textContent = "打开失败";
      showError(String(e && e.message || e));
    });
  }

  function loadShareConfig() {
    if (!window.GTSP_SHARE) return;
    window.GTSP_SHARE.load().then(function (cfg) {
      shareConfig = cfg;
      if (cfg && el.share) el.share.hidden = false;
    });
  }

  function render() {
    if (!state) return;
    var p = state.platform || "electron";
    el.platform.textContent = platformName(p);
    el.platformBadge.textContent = p.toUpperCase();
    el.app.textContent = state.appVersion || "—";
    el.foot.textContent = "v" + (state.appVersion || "—");
    el.pack.textContent = state.hasPack ? ("r" + (state.packVersion || "?")) : "未安装";
    el.data.textContent = state.dataVersion || "—";
    el.enter.hidden = !state.hasPack;

    var canScan = p === "electron" && scanSupported();
    el.scan.hidden = !canScan;
    if (!canScan) el.scanPanel.hidden = true;
    el.import.textContent = p === "android" ? "从下载文件夹导入资源包" : "导入本地资源包";
    if (canScan && !state.hasPack && !scanStarted) {
      scanStarted = true;
      setTimeout(function () { runScan(false); }, 350);
    }

    var busy = !!(state.busy || state.phase === "checking" || state.phase === "downloading" || state.phase === "verifying" || state.phase === "applying");
    setBusy(busy);
    el.enter.disabled = busy;
    el.rollback.disabled = busy || !state.canRollback;

    el.dot.className = "update-status-dot " + (busy ? "run" : (state.error ? "bad" : (state.hasPack ? "ok" : "")));
    if (state.error) el.status.textContent = "资源包操作失败";
    else if (busy) el.status.textContent = state.message || "正在处理资源包…";
    else if (state.phase === "done") el.status.textContent = "资源包已就绪";
    else el.status.textContent = state.hasPack ? "资源包已安装" : "尚未安装资源包";
    var parts = [];
    if (state.latestPackVersion && state.latestPackVersion !== state.packVersion) {
      parts.push("最新 r" + state.latestPackVersion + (state.latestDataVersion ? " · " + state.latestDataVersion : ""));
    }
    if (state.packUpdateAvailable) parts.push("有资源包更新");
    if (state.settings && state.settings.packIndexUrl) parts.push("已配置下载源");
    el.meta.textContent = parts.join(" · ");

    if (busy || (state.percent > 0 && state.percent < 100)) {
      el.wrap.hidden = false;
      el.bar.style.width = Math.max(0, Math.min(100, Number(state.percent) || 0)) + "%";
      el.progress.textContent = Math.round(Number(state.percent) || 0) + "%" + (state.message ? " · " + state.message : "");
    } else {
      el.wrap.hidden = true;
    }

    showError(state.error || "");
    if (state.phase === "done") showMessage(state.message || "资源包已安装，可以进入模拟器。");
    else showMessage("");

    el.download.textContent = state.packUpdateAvailable ? "下载资源包更新" : "检查并下载资源包";

    if (state.settings && !settingsLoaded) {
      settingsLoaded = true;
      el.packUrl.value = state.settings.packIndexUrl || "";
      el.appUrl.value = state.settings.androidManifestUrl || state.settings.appUpdateUrl || "";
      el.unsigned.checked = state.settings.allowUnsignedLocalPacks !== false;
    }

    if (state.phase === "done" && state.hasPack && !autoEntered) {
      autoEntered = true;
      setTimeout(function () { location.replace("/"); }, 900);
    }
  }

  function poll() {
    clearTimeout(timer);
    if (!G) return;
    timer = setTimeout(refresh, state && state.busy ? 700 : 2200);
  }

  function refresh() {
    if (!G) return;
    G.getState().then(function (s) {
      state = s || state;
      render();
      poll();
    }).catch(function (e) {
      showError("无法读取应用状态：" + String(e && e.message || e));
      el.dot.className = "update-status-dot bad";
      el.status.textContent = "原生桥接不可用";
      poll();
    });
  }

  function action(promise) {
    if (!promise) return;
    showError("");
    promise.then(function (s) {
      if (s) { state = s; render(); }
      poll();
    }).catch(function (e) {
      showError(String(e && e.message || e));
      render();
      poll();
    });
  }

  function confirmInstall(fn) {
    if (window.GTSP_NOTICE && typeof window.GTSP_NOTICE.show === "function") {
      window.GTSP_NOTICE.show(fn);
    } else {
      fn();
    }
  }

  if (!G) {
    showError("未检测到 GTSP 原生桥接。请通过 GTSP-Simulator 桌面应用或 Android APK 打开，而不是直接在浏览器中打开。");
    el.status.textContent = "原生桥接不可用";
    el.dot.className = "update-status-dot bad";
    return;
  }

  el.download.addEventListener("click", function () {
    var url = (state && state.settings && state.settings.packIndexUrl) || el.packUrl.value.trim();
    if (!url) {
      showError("还没有配置资源包索引 URL。请展开「更新源设置」填写，或使用「导入本地资源包」。");
      el.packUrl.focus();
      return;
    }
    confirmInstall(function () { action(G.downloadPack(url)); });
  });

  el.share.addEventListener("click", openShare);
  el.shareOpen.addEventListener("click", openShare);
  el.shareImport.addEventListener("click", function () {
    if (!sharePack) return;
    confirmInstall(function () { action(G.importPackFile(sharePack.path)); });
  });
  el.scan.addEventListener("click", function () { runScan(false); });
  el.scanFolder.addEventListener("click", function () { runScan(true); });
  el.import.addEventListener("click", function () {
    confirmInstall(function () { action(G.importPack()); });
  });
  el.rollback.addEventListener("click", function () {
    if (confirm("确定回退到上一个资源包版本？")) action(G.rollbackPack());
  });
  el.enter.addEventListener("click", function () { location.replace("/"); });
  el.logs.addEventListener("click", function () { G.openLogs().catch(function () {}); });

  el.save.addEventListener("click", function () {
    var patch = {
      packIndexUrl: el.packUrl.value.trim(),
      allowUnsignedLocalPacks: !!el.unsigned.checked
    };
    if ((state && state.platform) === "android") patch.androidManifestUrl = el.appUrl.value.trim();
    else patch.appUpdateUrl = el.appUrl.value.trim();
    action(G.setSettings(patch));
  });

  loadShareConfig();
  refresh();
})();
