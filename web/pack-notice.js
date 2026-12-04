/* Shared, prominent free-use notice shown before installing a resource pack. */
(function () {
  "use strict";
  if (window.GTSP_NOTICE) return;

  function show(onConfirm) {
    var old = document.getElementById("gtsp-notice-overlay");
    if (old) old.remove();

    var overlay = document.createElement("div");
    overlay.id = "gtsp-notice-overlay";
    overlay.innerHTML = '<div class="gtsp-notice-card" role="dialog" aria-modal="true" aria-labelledby="gtsp-notice-title">'
      + '<div class="gtsp-notice-kicker">GTSP // USAGE NOTICE</div>'
      + '<div class="gtsp-notice-title" id="gtsp-notice-title">完全免费</div>'
      + '<div class="gtsp-notice-warn">严禁转售、商用或用于其他用途</div>'
      + '<div class="gtsp-notice-body">'
      + '<p>仅用于提升《卫戍协议》游玩体验、帮助新玩家快速上手。</p>'
      + '<p>资源来源：PRTS Wiki（非官方）。游戏素材版权归原权利方所有，本项目与鹰角网络、PRTS 无隶属或认可关系。</p>'
      + '<p class="gtsp-notice-small">继续安装即表示你已了解：请勿转卖、付费分发或将资源包用于其他用途。</p>'
      + '</div>'
      + '<div class="gtsp-notice-actions">'
      + '<button class="btn gold" type="button" data-notice="confirm">我已知晓，继续安装</button>'
      + '<button class="btn" type="button" data-notice="cancel">取消</button>'
      + '</div></div>';
    document.body.appendChild(overlay);

    var settled = false;
    function close(ok) {
      if (settled) return;
      settled = true;
      document.removeEventListener("keydown", onKey);
      overlay.remove();
      if (ok && typeof onConfirm === "function") onConfirm();
    }
    function onKey(event) {
      if (event.key === "Escape") close(false);
    }
    overlay.querySelector('[data-notice="confirm"]').addEventListener("click", function () { close(true); });
    overlay.querySelector('[data-notice="cancel"]').addEventListener("click", function () { close(false); });
    overlay.addEventListener("click", function (event) {
      if (event.target === overlay) close(false);
    });
    document.addEventListener("keydown", onKey);
    setTimeout(function () {
      var button = overlay.querySelector('[data-notice="confirm"]');
      if (button) button.focus();
    }, 30);
  }

  window.GTSP_NOTICE = { show: show };
})();
