/* Desktop-only chrome: a compact custom title strip over Electron's overlay. */
(function () {
  "use strict";
  var bridge = window.GTSP;
  if (!bridge || bridge.platform !== "electron") return;

  document.documentElement.classList.add("electron-shell");

  function build() {
    if (document.getElementById("gtsp-titlebar")) return;
    var bar = document.createElement("div");
    bar.id = "gtsp-titlebar";
    bar.innerHTML = '<span class="tb-dot"></span>'
      + '<span class="tb-brand">GTSP</span>'
      + '<span class="tb-sep">//</span>'
      + '<span class="tb-title">STRONGHOLD PROTOCOL</span>'
      + '<span class="tb-tag">LOCAL TERMINAL</span>'
      + '<button class="tb-menu" id="gtsp-menu-btn" type="button" title="打开应用菜单">菜单</button>';
    document.body.insertBefore(bar, document.body.firstChild);

    var menu = document.getElementById("gtsp-menu-btn");
    if (menu) {
      menu.addEventListener("click", function () {
        if (typeof bridge.openMenu === "function") bridge.openMenu().catch(function () {});
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", build, { once: true });
  } else {
    build();
  }
})();
