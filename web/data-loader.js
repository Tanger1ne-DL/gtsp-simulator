/* GTSP code build: load pack data as JSON, then start the app. */
(function () {
  "use strict";
  var cover = document.getElementById("boot-cover");
  function fail(message) {
    if (cover) {
      cover.classList.add("bad");
      var p = cover.querySelector("p");
      if (p) p.textContent = message;
    }
    var retry = document.createElement("button");
    retry.className = "btn sm";
    retry.textContent = "打开资源包管理";
    retry.style.marginTop = "14px";
    retry.onclick = function () { location.replace("/setup.html"); };
    if (cover) cover.appendChild(retry);
  }
  function boot() {
    fetch("/data.json", { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }).then(function (data) {
      if (!data || !data.meta) throw new Error("资源包数据格式无效");
      window.AK_DATA = data;
      var script = document.createElement("script");
      script.src = "/app.js";
      script.onload = function () {
        if (cover) cover.remove();
      };
      script.onerror = function () { fail("app.js 加载失败，请检查安装文件。"); };
      document.body.appendChild(script);
    }).catch(function (err) {
      if (cover) {
        var p = cover.querySelector("p");
        if (p) p.textContent = "未检测到有效资源包，正在打开安装向导…";
      }
      setTimeout(function () {
        location.replace("/setup.html?reason=" + encodeURIComponent(String(err && err.message || err)));
      }, 450);
    });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
