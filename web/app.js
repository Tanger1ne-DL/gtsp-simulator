/* 卫戍协议·规程 本地资料库 — 零依赖前端 */
(() => {
  "use strict";

  const DATA = window.AK_DATA;
  if (!DATA) {
    document.body.innerHTML = '<div style="padding:40px;color:#e05454">资源包数据未加载，请打开 setup.html 安装或导入资源包。</div>';
    return;
  }

  // ---------- imported self-select operators（保存在 localStorage，数据更新后仍保留） ----------
  const CUSTOM_KEY = "sp_custom_ops_v1";
  const CUSTOM_ART = Object.create(null);
  let CUSTOM_OPS = [];
  try {
    const raw = localStorage.getItem(CUSTOM_KEY);
    if (raw) CUSTOM_OPS = JSON.parse(raw);
  } catch { CUSTOM_OPS = []; }
  if (!Array.isArray(CUSTOM_OPS)) CUSTOM_OPS = [];
  const customBondIdByName = new Map(DATA.bonds.map(b => [b.name, b.id]));
  const customBondNameById = new Map(DATA.bonds.map(b => [b.id, b.name]));
  let customMigrated = false;
  for (const entry of CUSTOM_OPS) {
    const op = entry && entry.op;
    if (!op || !op.charId || !op.id) continue;
    if (DATA.operators.some(o => o.name === op.name || o.charId === op.charId || o.id === op.id)) continue;
    // 优先按盟约名称恢复：赛季若更换内部 id，已导入干员的盟约仍能保留。
    const bonds = (Array.isArray(op.bonds) ? op.bonds : []).filter(id => DATA.bonds.some(b => b.id === id));
    if (Array.isArray(entry.bondNames)) {
      for (const name of entry.bondNames) {
        const id = customBondIdByName.get(name);
        if (id && !bonds.includes(id)) bonds.push(id);
      }
    }
    if (!Array.isArray(entry.bondNames)) {
      entry.bondNames = bonds.map(id => customBondNameById.get(id)).filter(Boolean);
      customMigrated = true;
    }
    op.bonds = bonds;
    op.bondsElite = op.bonds.slice();
    op.external = true;
    op.traits = [];
    op.traitsElite = [];
    DATA.operators.push(op);
    CUSTOM_ART[op.charId] = (entry.art && typeof entry.art === "object") ? entry.art : {};
  }
  if (customMigrated) {
    try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(CUSTOM_OPS)); } catch {}
  }
  if (DATA.meta && DATA.meta.counts) {
    DATA.meta.counts.operators = DATA.operators.length;
    DATA.meta.counts.externalOperators = DATA.operators.filter(o => o.external).length;
  }

  // ---------- maps & helpers ----------
  const ASSET_MAP = window.AK_ASSETS || {};
  const asset = (p) => ASSET_MAP[p] || p;
  const bondById = Object.fromEntries(DATA.bonds.map(b => [b.id, b]));
  const bondByName = new Map(DATA.bonds.map(b => [b.name, b]));
  const EGIR_BOND = bondByName.get("阿戈尔") || null;
  const EGIR_BOND_ID = EGIR_BOND ? EGIR_BOND.id : "";
  const MANI_BOND_ID = (bondByName.get("调和") || bondById["maniShip"] || {}).id || "";
  const SOLO_BOND_ID = (bondByName.get("独行") || bondById["soloShip"] || {}).id || "";
  const SUNT_BOND_ID = (bondByName.get("绝技") || bondById["suntShip"] || {}).id || "";
  const opById = Object.fromEntries(DATA.operators.map(o => [o.id, o]));
  const strategyById = Object.fromEntries(DATA.strategies.map(s => [s.id, s]));
  const equipById = Object.fromEntries(DATA.equipment.map(e => [e.id, e]));
  const modeById = Object.fromEntries(DATA.modes.map(m => [m.id, m]));
  const opByCharId = {};
  const SUBPROF_NAME_BY_ID = new Map();
  for (const o of DATA.operators) {
    if (!opByCharId[o.charId]) opByCharId[o.charId] = o;
    if (o.subProfessionId && o.subProfessionName) SUBPROF_NAME_BY_ID.set(o.subProfessionId, o.subProfessionName);
  }
  const enemyByName = new Map();
  for (const c of DATA.enemies.categories) for (const e of c.enemies) if (!enemyByName.has(e.name)) enemyByName.set(e.name, { id: e.id, kind: "enemy" });
  for (const b of DATA.enemies.bosses) if (!enemyByName.has(b.name)) enemyByName.set(b.name, { id: b.id, kind: "boss" });

  const PROF_COLORS = {
    "先锋": "#6aa4d8", "近卫": "#e06a6a", "狙击": "#d9b36c", "术师": "#b085e0",
    "医疗": "#6fcf97", "重装": "#d9a06a", "特种": "#d97ac0", "辅助": "#63cfd0", "装置": "#8a96a3",
  };
  const PROF_ORDER = ["先锋", "近卫", "狙击", "术师", "医疗", "重装", "特种", "辅助"];
  const TYPE_NAME = { SEASON: "核心盟约", REGULAR: "附加盟约" };
  const STRATEGY_TYPE = { GENERAL: "泛用策略", BONDRELEVANT: "盟约策略" };
  const DAMAGE_NAME = { PHYSIC: "物理", MAGIC: "法术", NO_DAMAGE: "无伤害", TRUE: "真实" };
  // 整备区也生效的盟约按名称解析，避免赛季更换内部 id 后失效。
  const BENCH_BOND_NAMES = new Set(["远见", "奇迹", "投资人"]);
  const BENCH_BONDS = new Set(DATA.bonds.filter(b => BENCH_BOND_NAMES.has(b.name)).map(b => b.id));

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // CSP 不允许内联事件；图片回退统一由捕获阶段处理。
  document.addEventListener("load", (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.dataset.hideFallback) return;
    const fallback = img.parentElement && img.parentElement.querySelector(".art-fallback");
    if (fallback) fallback.style.display = "none";
  }, true);
  document.addEventListener("error", (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (img.dataset.fallback) {
      const next = img.dataset.fallback;
      delete img.dataset.fallback;
      img.src = next;
      return;
    }
    if (img.dataset.removeOnError !== undefined) img.remove();
  }, true);
  const nl2br = (s) => esc(s).replace(/\n/g, "<br>");
  const num = (n) => (n == null || Number.isNaN(Number(n))) ? "—" : Number(n).toLocaleString("zh-CN");
  const pct = (v, spec) => {
    if (v == null) return "";
    if (spec && spec.endsWith("%")) {
      const d = spec.includes(".") ? spec.split(".")[1].slice(0, -1).length : 0;
      return (v * 100).toFixed(d) + "%";
    }
    const d = spec && spec.includes(".") ? spec.split(".")[1].length : 0;
    return Number(v).toFixed(d);
  };
  const renderTemplate = (item, layers) => {
    if (!item.descTemplate) return "";
    return item.descTemplate.replace(/\{(\d+):([^}]*)\}/g, (m, i, spec) => {
      const p = (item.params || [])[+i];
      if (!p || p.base == null) return "";
      return pct(p.base + (p.per || 0) * (layers || 0), spec);
    });
  };
  const profColor = (name) => PROF_COLORS[name] || "#8a96a3";
  const profChar = (name) => (name || "?").slice(0, 1);
  const bondColor = (b) => b.type === "SEASON" ? "#ff2f92" : "#39e6ff";
  const uidBase = (uid) => String(uid).split("#")[0];
  const uidOp = (uid) => opById[uidBase(uid)];
  const boardCap = () => (sim.hrDoc ? 9 : 8);
  const benchCap = () => DATA.constants.maxDeckChessCnt || 10;
  const totalCap = () => boardCap() + benchCap();
  const benchCount = () => Math.max(0, sim.deck.length - sim.board.length);
  function newUid(opId) {
    let uid = opId;
    let n = 1;
    while (sim.deck.includes(uid)) { n++; uid = opId + "#" + n; }
    return uid;
  }
  const opBonds = (op, uid) => {
    const base = (uid && sim.elite.includes(uid) && op.bondsElite && op.bondsElite.length) ? op.bondsElite : op.bonds;
    const m = uid && sim.morph && sim.morph[uid];
    return m && !base.includes(m) ? [...base, m] : base;
  };
  const isBanned = (id) => (sim.banned || []).includes(id);
  function isOpBanned(op) {
    const bonds = op.bonds || [];
    const core = bonds.filter(id => bondById[id] && bondById[id].type === "SEASON");
    // 多核心干员：核心没有全部被 ban 就仍可用。
    // 无核心干员：所有盟约都被 ban 时才不可用。
    if (core.length) return core.every(id => isBanned(id));
    return bonds.length > 0 && bonds.every(id => isBanned(id));
  }
  const bondName = (id) => (bondById[id] && bondById[id].name) || id;
  const ROMAN = ["0", "Ⅰ", "Ⅱ", "Ⅲ", "Ⅳ", "Ⅴ", "Ⅵ"];
  const tierLabel = (n) => (ROMAN[n] || n || "?") + " 阶";
  // 游戏内商店等级标签底色（activity_table V3_1 shopLevelDisplayDataDict）。
  // 保留原色相，按模拟器 UI 做高饱和 / 高明度处理：[高光色, 主色]。
  const TIER_TAG_COLORS = {
    1: ["#9aa7b1", "#6f7c86"],
    2: ["#c4d86a", "#8fa63c"],
    3: ["#6fc6e8", "#2f8fbf"],
    4: ["#c39bf0", "#8b5fc9"],
    5: ["#f0c96a", "#c58f2e"],
    6: ["#f28a52", "#c54e1f"],
  };
  // 星级：阿拉伯数字 + 自绘五角星，避免 ★ 重复后被省略号截断。
  const rarityBadge = (n) => {
    const v = Math.min(6, Number(n) || 0);
    return v ? `<span class="rarity-badge"><b>${v}</b><i class="rarity-star" aria-hidden="true"></i></span>` : "";
  };

  // ---------- local artwork ----------
  const customArt = (charId, kind) => (CUSTOM_ART[charId] && CUSTOM_ART[charId][kind]) || "";
  const ART = {
    bond: (id) => asset(`assets/bonds/${id}.png`),
    equipment: (id) => asset(`assets/equipment/${id}.png`),
    operator: (charId) => customArt(charId, "avatar") || customArt(charId, "full") || customArt(charId, "art") || asset(`assets/operators/${charId}.png`),
    operatorFull: (charId) => customArt(charId, "full") || customArt(charId, "art") || customArt(charId, "avatar") || asset(`assets/operators_full/${charId}.png`),
    operatorArt: (charId) => customArt(charId, "art") || customArt(charId, "full") || customArt(charId, "avatar") || asset(`assets/operator_art/${charId}.webp`),
    skill: (id) => asset(`assets/skills/${id}.webp`),
    subProfession: (id) => asset(`assets/subprofessions/${id}.webp`),
    strategy: (id) => asset(`assets/strategies/${id}.png`),
    enemy: (id) => asset(`assets/enemies/${id}.png`),
    boss: (id) => asset(`assets/bosses/${id}.png`),
  };
  function artBox(src, fallback, cls = "", alt = "") {
    return `<span class="art ${cls}"><span class="art-fallback">${esc(fallback)}</span><img src="${esc(src)}" alt="${esc(alt)}" data-hide-fallback="1" data-remove-on-error="1"></span>`;
  }
  function memberArt(m) {
    return artBox(ART.operator(m.charId), profChar(m.profession), "art-avatar" + (m.external ? " ext-avatar" : ""), m.name);
  }
  const bondExternalOps = (b) => DATA.operators.filter(o => o.external && (o.bonds || []).includes(b.id));
  const memberCmp = (a, c) => {
    const ae = a.external ? 1 : 0;
    const ce = c.external ? 1 : 0;
    if (ae !== ce) return ae - ce;
    const at = a.op && Number.isFinite(Number(a.op.cost)) ? Number(a.op.cost) : 99;
    const ct = c.op && Number.isFinite(Number(c.op.cost)) ? Number(c.op.cost) : 99;
    if (at !== ct) return at - ct;
    return String(a.name).localeCompare(String(c.name), "zh");
  };
  function bondMemberData(b) {
    const seen = new Set();
    const official = (b.members || []).map(m => {
      const op = opByCharId[m.charId] || null;
      seen.add(m.charId);
      return {
        charId: m.charId,
        name: op ? op.name : m.name,
        profession: op ? op.profession : m.profession,
        rarity: op ? op.rarity : m.rarity,
        op,
        external: !!(op && op.external),
      };
    }).sort(memberCmp);
    const extra = bondExternalOps(b)
      .filter(o => !seen.has(o.charId))
      .map(o => ({ charId: o.charId, name: o.name, profession: o.profession, rarity: o.rarity, op: o, external: true }))
      .sort(memberCmp);
    return { official, extra, all: official.concat(extra) };
  }
  const bondCountText = (b) => {
    const fixed = (b.members || []).length;
    const extra = bondExternalOps(b).filter(o => !(b.members || []).some(m => m.charId === o.charId)).length;
    return extra ? `${fixed}+（${extra}）` : String(fixed);
  };
  function memberCardHtml(m, bondId, pickable) {
    const op = m.op || opByCharId[m.charId] || null;
    const bondIds = op ? [...new Set([...(op.bonds || []), ...(op.bondsElite || [])])] : (bondId ? [bondId] : []);
    const bondChips = bondIds.map(id => `<span class="member-bond">${artBox(ART.bond(id), bondName(id).slice(0, 1), "art-bond", bondName(id))}<span>${esc(bondName(id))}</span></span>`).join("");
    const rarity = Number(m.rarity) || 0;
    const subName = op && op.subProfessionName;
    const subIcon = op && op.subProfessionId ? ART.subProfession(op.subProfessionId) : "";
    const subBadge = subName
      ? `<span class="bond-subprof">${subIcon ? `<img src="${esc(subIcon)}" alt="" data-remove-on-error="1">` : ""}<span>${esc(subName)}</span></span>`
      : "";
    const isExt = !!(op && op.external);
    const tierNum = op && !isExt ? (ROMAN[op.cost] || String(op.cost || "?")) : "?";
    const pal = op && !isExt ? (TIER_TAG_COLORS[op.cost] || TIER_TAG_COLORS[1]) : null;
    const tierStyle = pal ? ` style="--tier-hi:${pal[0]};--tier:${pal[1]}"` : "";
    return `<button class="bond-member${pickable ? "" : " self-card"}" data-action="open-op-detail" data-char="${esc(m.charId)}"${bondId ? ` data-bond="${esc(bondId)}"` : ""} title="查看 ${esc(m.name)} 的特质与技能">
        <span class="bond-tier${isExt ? " ext" : ""}"${tierStyle}><b>${esc(isExt ? "自选" : tierNum)}</b>${isExt ? "" : "<i>阶</i>"}</span>
        ${pickable ? `<span class="bond-pick" data-action="toggle-bond-pick" data-char="${esc(m.charId)}" role="checkbox" aria-checked="false" tabindex="0" title="选中 ${esc(m.name)}">✓</span>` : ""}
        <span class="bond-member-art"><img src="${esc(ART.operatorFull(m.charId))}" alt="${esc(m.name)}" data-fallback="${esc(ART.operator(m.charId))}" data-remove-on-error="1"></span>
        <span class="bond-member-body">
          <span class="bond-member-name"><b>${esc(m.name)}</b></span>
          <span class="bond-member-meta">${esc(m.profession || "")}${subBadge ? ` · ${subBadge}` : ""}${rarity ? ` · ${rarityBadge(rarity)}` : ""}</span>
          <span class="member-bonds">${bondChips}</span>
        </span>
      </button>`;
  }

  let toastTimer = 0;
  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
  }

  // ---------- persisted simulator state ----------
  const SIM_KEY = "sp_sim_v1";
  const DEFAULT_SIM = () => ({
    deck: [], board: [], elite: [], strategy: "", mode: "mode_multi_normal",
    layers: {}, showAllBonds: false, banned: [], morph: {}, acts: {}, devour: {}, manual: {}, hrDoc: false,
  });
  function normalizeSimState(s) {
    const rawDeck = Array.isArray(s.deck) ? s.deck : [];
    const deck = [];
    for (const raw of rawDeck) {
      if (typeof raw !== "string") continue;
      const base = uidBase(raw);
      if (!opById[base]) continue;
      let uid = raw;
      if (!uid.includes("#")) {
        let n = 1;
        uid = base;
        while (deck.includes(uid)) { n++; uid = base + "#" + n; }
      } else if (deck.includes(uid)) {
        continue;
      }
      deck.push(uid);
    }
    const resolve = (arr) => {
      const out = [];
      for (const raw of (Array.isArray(arr) ? arr : [])) {
        const uid = deck.includes(raw) ? raw : deck.find(u => uidBase(u) === uidBase(raw));
        if (uid && !out.includes(uid)) out.push(uid);
      }
      return out;
    };
    const hrDoc = !!s.hrDoc;
    const bcap = hrDoc ? 9 : 8;
    const board = resolve(s.board).slice(0, bcap);
    const boardSet = new Set(board);
    const bench = deck.filter(u => !boardSet.has(u)).slice(0, benchCap());
    const ordered = [...deck.filter(u => boardSet.has(u)), ...bench];
    const elite = resolve(s.elite).filter(uid => ordered.includes(uid));
    const banned = (Array.isArray(s.banned) ? s.banned : []).filter(id => bondById[id]);
    const morph = {};
    for (const [raw, bondId] of Object.entries(s.morph || {})) {
      const uid = ordered.includes(raw) ? raw : ordered.find(u => uidBase(u) === uidBase(raw));
      if (uid && bondById[bondId] && !banned.includes(bondId)) morph[uid] = bondId;
    }
    const acts = {};
    for (const [raw, targetRaw] of Object.entries(s.acts || {})) {
      const uid = ordered.includes(raw) ? raw : ordered.find(u => uidBase(u) === uidBase(raw));
      const target = ordered.includes(targetRaw) ? targetRaw : ordered.find(u => uidBase(u) === uidBase(targetRaw));
      if (uid && target && uid !== target) acts[uid] = target;
    }
    const devour = {};
    for (const [raw, targetRaw] of Object.entries(s.devour || {})) {
      const uid = ordered.includes(raw) ? raw : ordered.find(u => uidBase(u) === uidBase(raw));
      const target = ordered.includes(targetRaw) ? targetRaw : ordered.find(u => uidBase(u) === uidBase(targetRaw));
      if (uid && target && uid !== target) devour[uid] = target;
    }
    const manual = {};
    for (const [raw, value] of Object.entries(s.manual || {})) {
      const uid = ordered.includes(raw) ? raw : ordered.find(u => uidBase(u) === uidBase(raw));
      const n = Number(value);
      if (uid && Number.isFinite(n)) manual[uid] = Math.max(0, Math.min(999, Math.round(n)));
    }
    return Object.assign(DEFAULT_SIM(), s, {
      deck: ordered, board, elite, banned, morph, acts, devour, manual, hrDoc,
      layers: s.layers || {},
    });
  }
  function loadSim() {
    try {
      const raw = localStorage.getItem(SIM_KEY);
      if (!raw) return DEFAULT_SIM();
      return normalizeSimState(JSON.parse(raw));
    } catch { return DEFAULT_SIM(); }
  }
  function saveSim() {
    try { localStorage.setItem(SIM_KEY, JSON.stringify(sim)); } catch {}
  }
  let sim = loadSim();

  // ---------- view state ----------
  const vs = {
    tab: "bonds",
    search: "",
    bondFilter: "all",
    strategyFilter: "all",
    equipTier: "all",
    enemyView: "notes",
    enemyType: (DATA.enemies.categories[0] || {}).type || "",
    bossGroup: "multi",
    showHidden: true,
    enemyShowAll: false,
  };

  // 模拟器内更新面板状态：base 为空表示走同源 8765 API；为 8766 表示独立更新端口。
  const APP_UPDATE = {
    base: undefined,
    status: null,
    open: false,
    loaded: false,
    error: "",
    actionError: "",
    starting: false,
    fetching: false,
    timer: 0,
    draftName: "",
    draftCov: null,
  };
  const NATIVE_UPDATE = { open: false, timer: 0, state: null, autoReloaded: false, busySeen: false };

  // ---------- header / tabs ----------
  function renderChrome() {
    const m = DATA.meta;
    const enemyTotal = DATA.enemies.categories.reduce((n, c) => n + c.enemies.length, 0);
    const versionLabel = m.versionLabel || "规程 上半版本";
    document.title = `小燕子的卫戍协议模拟器 · ${versionLabel}`;
    $("#meta-line").innerHTML = '<span class="sub-free">完全免费 · 严禁转售、商用或用于其他用途</span>'
      + '<span class="sub-note">仅用于提升《卫戍协议》游玩体验 · 帮助新玩家快速上手 · 数据来源：PRTS Wiki（非官方）</span>';
    const footerVersion = $("#footer-version");
    if (footerVersion) footerVersion.textContent = `非官方玩家工具 · 数据版本 ${m.version} · 游戏内容版权归鹰角网络所有`;
    $("#top-meta").innerHTML = `盟约 <b>${m.counts.bonds}</b> · 策略 <b>${m.counts.strategies}</b> · 装备 <b>${m.counts.equipment}</b><br>干员 <b>${m.counts.operators}</b> · 敌人 <b>${enemyTotal}</b> · 领袖 <b>${m.counts.bosses}</b>`;
    $("#cnt-bonds").textContent = m.counts.bonds;
    $("#cnt-strategies").textContent = m.counts.strategies;
    $("#cnt-enemies").textContent = enemyTotal;
    $("#cnt-equipment").textContent = m.counts.equipment;
    $$("#tabs .tab").forEach(t => t.classList.toggle("active", t.dataset.tab === vs.tab));
    syncUpdateEntry();
  }

  // ---------- search ----------
  function hit(q, ...fields) {
    if (!q) return true;
    q = q.trim().toLowerCase();
    if (!q) return true;
    return fields.some(f => String(f == null ? "" : f).toLowerCase().includes(q));
  }

  // ---------- views ----------
  function syncSimPanelHeights() {
    const layout = $(".sim-layout");
    if (!layout) return;
    const deck = $(".deck-panel", layout);
    const bonds = $(".bonds-panel", layout);
    if (!deck || !bonds) return;
    if (window.innerWidth <= 900) {
      bonds.style.height = "";
      return;
    }
    const h = Math.round(deck.getBoundingClientRect().height);
    if (h > 0) bonds.style.height = h + "px";
  }
  function renderView() {
    const view = $("#view");
    if (vs.tab === "bonds") view.innerHTML = renderBonds();
    else if (vs.tab === "strategies") view.innerHTML = renderStrategies();
    else if (vs.tab === "enemies") view.innerHTML = renderEnemies();
    else if (vs.tab === "equipment") view.innerHTML = renderEquipment();
    else view.innerHTML = renderSim();
    view.scrollTop = 0;
    if (vs.tab === "sim") {
      requestAnimationFrame(syncSimPanelHeights);
      setTimeout(syncSimPanelHeights, 120);
    }
  }

  // ===== bonds =====
  function renderBonds() {
    const q = vs.search;
    const list = DATA.bonds.filter(b => {
      if (!hit(q, b.name, b.desc, b.formula, ...(b.members || []).map(x => x.name), ...bondExternalOps(b).map(o => o.name))) return false;
      if (vs.bondFilter !== "all" && b.type !== vs.bondFilter) return false;
      return true;
    });
    const core = list.filter(b => b.type === "SEASON");
    const regular = list.filter(b => b.type !== "SEASON");
    const extOps = DATA.operators
      .filter(o => o.external && hit(q, o.name, ...(o.bonds || []).map(bondName)))
      .sort((a, c) => a.name.localeCompare(c.name, "zh"));
    const card = (b) => {
      const c = bondColor(b);
      const th = b.thresholds && b.thresholds.length ? b.thresholds.join(" / ") : b.activeCount;
      const data = bondMemberData(b);
      const total = data.all.length;
      const memberAvatars = data.all.slice(0, 7).map(memberArt).join("");
      const more = total > 7 ? `<span class="avatar-more">+${total - 7}</span>` : "";
      return `<article class="card bond-card" style="--accent:${c}" data-action="open-bond" data-id="${esc(b.id)}">
        <div class="card-head">
          ${artBox(ART.bond(b.id), b.name.slice(0, 1), "art-bond", b.name)}
          <div>
            <h3>${esc(b.name)}</h3>
            <div class="sub">${TYPE_NAME[b.type] || b.type} · ${total ? bondCountText(b) + " 名干员" : "特殊激活"}</div>
          </div>
          <span class="pill">${esc(th)} 人</span>
        </div>
        <p class="clamp-3">${nl2br(b.desc)}</p>
        <div class="meta-row">
          ${(b.thresholds || []).map((t, i) => `<span class="tag ${i ? "gold" : ""}">${i ? "强化" : "激活"} ${t} 人</span>`).join("")}
          ${b.type === "SEASON" ? '<span class="tag red">核心</span>' : '<span class="tag blue">附加</span>'}
          ${(sim.banned || []).includes(b.id) ? '<span class="tag red">BAN</span>' : ""}
        </div>
        ${memberAvatars ? `<div class="avatar-row">${memberAvatars}${more}</div>` : ""}
      </article>`;
    };
    return `<div class="note-bar">盟约效果会随「层数」成长。点开任意盟约可拖动层数滑块查看精确数值；点击所属干员可查看半身像、盟约、特质、天赋与技能。</div>
      <div class="toolbar">
        <div class="chips">
          <button class="chip ${vs.bondFilter === "all" ? "active" : ""}" data-action="bond-filter" data-value="all">全部 ${DATA.bonds.length}</button>
          <button class="chip ${vs.bondFilter === "SEASON" ? "active" : ""}" data-action="bond-filter" data-value="SEASON">核心盟约 ${DATA.bonds.filter(b => b.type === "SEASON").length}</button>
          <button class="chip ${vs.bondFilter === "REGULAR" ? "active" : ""}" data-action="bond-filter" data-value="REGULAR">附加盟约 ${DATA.bonds.filter(b => b.type !== "SEASON").length}</button>
        </div>
        <div class="count-note">显示 ${list.length} 个盟约${extOps.length ? ` · 自选 ${extOps.length} 名` : ""}</div>
        <button class="btn sm import-entry" data-action="open-import-op">＋ 导入自选干员</button>
      </div>
      ${core.length ? `<div class="section-title"><b>核心盟约</b><span>SEASON</span></div><div class="grid bond-grid">${core.map(card).join("")}</div>` : ""}
      ${regular.length ? `<div class="section-title"><b>附加盟约</b><span>REGULAR</span></div><div class="grid bond-grid">${regular.map(card).join("")}</div>` : ""}
      ${extOps.length ? `<div class="section-title"><b>自选干员</b><span>SELF-SELECT · ${extOps.length} 名 · 点击查看详情</span></div><div class="member-grid self-grid">${extOps.map(o => memberCardHtml({ charId: o.charId, name: o.name, profession: o.profession, rarity: o.rarity, op: o, external: true }, null, false)).join("")}</div>` : ""}
      ${!list.length && !extOps.length ? `<div class="empty"><b>没有匹配的盟约</b>换个关键词试试</div>` : ""}`;
  }

  let bondPick = null;
  function openBond(id) {
    const b = bondById[id];
    if (!b) return;
    const data = bondMemberData(b);
    // 阶数优先（Ⅰ → Ⅵ），自选配置没有阶数、排在六阶之后；同阶/同组按拼音。
    bondPick = { bondId: b.id, set: new Set(), ops: data.all.map(x => x.op).filter(Boolean) };
    const layers = sim.layers[id] || 0;
    const memberCards = data.official.map(m => memberCardHtml(m, b.id, true)).join("")
      + (data.extra.length ? `<div class="member-group-label">自选配置 · ${data.extra.length} 名</div>` + data.extra.map(m => memberCardHtml(m, b.id, true)).join("") : "");
    const members = data.all.length ? memberCards : "";
    const thresholds = (b.thresholds || []).map((t, i) => `<span class="tag ${i ? "gold" : ""}">${i ? "强化" : "激活"} ${t} 人</span>`).join("");
    openModal(`
      <div class="modal-head">
        ${artBox(ART.bond(b.id), b.name.slice(0, 1), "art-bond art-modal", b.name)}
        <div>
          <h2>${esc(b.name)}</h2>
          <div class="sub">${TYPE_NAME[b.type] || b.type} · ${data.all.length ? bondCountText(b) + " 名所属干员" : "由精锐状态激活"} · 效果 ${esc(b.effectName || "")}</div>
        </div>
        <button class="modal-close" data-action="close-modal">×</button>
      </div>
      <div class="modal-body">
        <div class="meta-row" style="margin:0 0 12px">${thresholds}</div>
        <div class="formula" data-formula-desc>${esc(b.params && b.params.length ? (renderTemplate(b, layers) || b.formula || b.desc) : (b.formula || b.desc))}</div>
        ${b.params && b.params.length ? `
        <div class="layer-box">
          <div class="layer-row">
            <span class="small muted">层数</span>
            <input type="range" min="0" max="999" step="1" value="${layers}" data-input="bond-layer" data-id="${esc(b.id)}">
            <input class="layer-val" type="number" min="0" max="999" step="1" value="${layers}" data-input="bond-layer-num" data-id="${esc(b.id)}" aria-label="层数">
          </div>
        </div>` : ""}
        <div class="section-title" style="margin-top:6px"><b>所属干员</b><span>${bondCountText(b)} 名 · 点卡片看详情 · 勾选可批量加入</span></div>
        <div class="bond-pick-bar">
          <button class="btn sm" data-action="bond-pick-all">全选</button>
          <button class="btn sm" data-action="bond-pick-none">清空选择</button>
          <span class="small muted">已选 <b class="bond-pick-count" data-role="bond-pick-count">0</b> 名</span>
          <button class="btn gold sm" data-action="add-bond-picked" data-id="${esc(b.id)}" disabled>加入选中的干员</button>
        </div>
        <div class="member-grid">${members || '<span class="muted small">该盟约没有固定的所属干员，满足精锐状态条件即可激活。</span>'}</div>
        <div class="modal-actions">
          <button class="btn gold" data-action="use-bond-deck" data-id="${esc(b.id)}">把成员加入卡组（按等阶）</button>
          <button class="btn" data-action="close-modal">关闭</button>
        </div>
        ${b.params && b.params.length ? '<div class="small muted" style="margin-top:8px">提示：滑块数值按游戏内公式计算，未考虑技能/天赋造成的额外层数变化。</div>' : ""}
      </div>`);
  }

  function refreshBondPickUI() {
    const picked = bondPick ? bondPick.set : new Set();
    modal().querySelectorAll(".bond-member").forEach(card => {
      const on = picked.has(card.dataset.char);
      card.classList.toggle("picked", on);
      const box = card.querySelector(".bond-pick");
      if (box) box.setAttribute("aria-checked", on ? "true" : "false");
    });
    document.querySelectorAll('[data-role="bond-pick-count"]').forEach(el => { el.textContent = String(picked.size); });
    const btn = document.querySelector('[data-action="add-bond-picked"]');
    if (btn) {
      btn.disabled = picked.size === 0;
      btn.textContent = picked.size ? `加入选中的 ${picked.size} 名干员` : "加入选中的干员";
    }
  }
  function toggleBondPick(charId) {
    if (!bondPick || !charId) return;
    if (bondPick.set.has(charId)) bondPick.set.delete(charId);
    else bondPick.set.add(charId);
    refreshBondPickUI();
  }
  function setBondPickAll(on) {
    if (!bondPick) return;
    const b = bondById[bondPick.bondId];
    if (!b) return;
    bondPick.set.clear();
    if (on) (bondPick.ops || []).forEach(op => bondPick.set.add(op.charId));
    refreshBondPickUI();
  }
  function addBondPicked() {
    if (!bondPick) return;
    const b = bondById[bondPick.bondId];
    if (!b || !bondPick.set.size) return;
    const picked = new Set(bondPick.set);
    const ops = (bondPick.ops || []).filter(op => picked.has(op.charId));
    let added = 0;
    for (const op of ops) {
      if (sim.deck.length >= totalCap()) break;
      if (sim.deck.some(uid => uidBase(uid) === op.id)) continue;
      if (insertOperator(op.id)) added++;
    }
    saveSim(); closeModal(); bondPick = null;
    toast(added ? `已按阶数加入 ${added} 名 ${b.name} 干员` : "选中的干员已在卡组中或卡组已满");
    vs.tab = "sim"; renderChrome(); renderView();
  }

  // ---------- import self-select operators from PRTS ----------
  const PRTS_CHAR_TABLE_URL = "https://torappu.prts.wiki/gamedata/latest/excel/character_table.json";
  const PRTS_PATCH_TABLE_URL = "https://torappu.prts.wiki/gamedata/latest/excel/char_patch_table.json";
  const PRTS_SKILL_TABLE_URL = "https://torappu.prts.wiki/gamedata/latest/excel/skill_table.json";
  const PRTS_PROFESSIONS = {
    PIONEER: "先锋", WARRIOR: "近卫", SNIPER: "狙击", SUPPORT: "辅助",
    CASTER: "术师", SPECIAL: "特种", MEDIC: "医疗", TANK: "重装", TRAP: "装置",
  };
  // 用盟约名称而非内部 id 推断国籍盟约，赛季更换 id 时仍可命中。
  const NATION_BOND_NAMES = {
    yan: "炎", ursus: "乌萨斯", victoria: "维多利亚",
    siracusa: "叙拉古", kjerag: "谢拉格", leithanien: "莱塔尼亚",
    sargon: "萨尔贡", iberia: "伊比利亚", aegir: "阿戈尔",
    kazimierz: "卡西米尔",
  };
  let importState = null;
  let prtsTableCache = null;
  let prtsSkillTableCache = null;
  const prtsImageCache = new Map();

  function openImportOperator() {
    importState = {
      name: "", bonds: new Set(), matches: [], avatars: {}, selected: null,
      loading: false, busy: false, status: "", error: "", portrait: "", portraitLoading: false,
    };
    renderImportModal();
  }

  function importCandidateView(c) {
    const profession = PRTS_PROFESSIONS[c.profession] || c.profession || "未知";
    const rarity = Number((String(c.rarity || "").match(/\d+/) || [0])[0]) || 0;
    return { ...c, _profession: profession, _rarity: rarity, _subName: SUBPROF_NAME_BY_ID.get(c.subProfessionId) || "" };
  }

  function renderImportBondGrid() {
    return DATA.bonds.map(b => {
      const on = importState.bonds.has(b.id);
      return `<button type="button" class="import-bond ${on ? "on" : ""} ${b.type === "SEASON" ? "core" : ""}" data-action="import-toggle-bond" data-id="${esc(b.id)}" title="${esc(b.name)}">
        ${artBox(ART.bond(b.id), b.name.slice(0, 1), "art-bond", b.name)}<span>${esc(b.name)}</span>
      </button>`;
    }).join("");
  }

  function renderImportModal() {
    if (!importState) return;
    const st = importState;
    const statusHtml = st.error
      ? `<div class="msg">${esc(st.error)}</div>`
      : st.status ? `<div class="import-status">${esc(st.status)}</div>` : "";
    const head = `<div class="modal-head">
      <div><h2>导入自选干员</h2><div class="sub">PRTS 检索 · 下载立绘 · 加入模拟器</div></div>
      <button class="modal-close" data-action="close-modal">×</button>
    </div>`;

    if (st.selected) {
      const c = st.selected;
      const exists = DATA.operators.some(o => o.name === c.name);
      const bonds = [...st.bonds].filter(id => bondById[id]).map(id => `<span class="member-bond">${artBox(ART.bond(id), bondName(id).slice(0, 1), "art-bond", bondName(id))}<span>${esc(bondName(id))}</span></span>`).join("");
      const portrait = st.portrait
        ? `<img src="${esc(st.portrait)}" alt="${esc(c.name)}" data-remove-on-error="1">`
        : `<span class="import-portrait-fallback">${esc(c.name.slice(0, 1))}</span>`;
      openModal(`${head}
      <div class="modal-body">
        <div class="import-confirm">
          <div class="import-portrait">${portrait}</div>
          <div class="import-confirm-body">
            <div class="section-title"><b>${esc(c.name)}</b><span>${esc(c._profession)} · ${c._rarity ? "★".repeat(Math.min(6, c._rarity)) : "星级未知"}</span></div>
            <div class="small muted" style="margin-bottom:10px">${esc(c.displayNumber || c.charId)} · ${esc(c.charId)}${c._subName ? ` · ${esc(c._subName)}` : ""}</div>
            <div class="import-selected-bonds">${bonds || '<span class="small muted">尚未选择盟约，请返回检索页选择。</span>'}</div>
            <p class="import-confirm-note">确认后会从 PRTS 下载头像、半身像、精二立绘和技能资料，并作为自选配置加入模拟器。导入数据保存在本机，后续更新不会清空。</p>
            ${exists ? '<div class="msg">该干员已经在干员库中，不能重复导入。</div>' : ""}
            ${statusHtml}
            <div class="modal-actions">
              <button class="btn gold" data-action="import-confirm" ${exists || st.busy || st.bonds.size === 0 ? "disabled" : ""}>${st.busy ? "正在导入…" : "确认导入"}</button>
              <button class="btn" data-action="import-back">← 返回检索结果</button>
              <button class="btn" data-action="close-modal">取消</button>
            </div>
          </div>
        </div>
      </div>`, "import-op-modal");
      return;
    }

    const matches = st.matches.map(c => {
      const exists = DATA.operators.some(o => o.name === c.name);
      const avatar = st.avatars[c.charId];
      return `<button type="button" class="picker-item activate-item import-candidate ${exists ? "exists" : ""}" data-action="import-select" data-charid="${esc(c.charId)}">
        <span class="import-candidate-avatar" style="--c:${profColor(c._profession)}"><span class="import-avatar-fallback">${esc(profChar(c._profession))}</span>${avatar ? `<img src="${esc(avatar)}" alt="" data-remove-on-error="1">` : ""}</span>
        <span class="activate-body"><b>${esc(c.name)}</b><span>${esc(c._profession)} · ${c._rarity}★ · ${esc(c.displayNumber || c.charId)}${exists ? " · 已在库中" : ""}</span></span>
      </button>`;
    }).join("");

    openModal(`${head}
    <div class="modal-body">
      <div class="import-name-row">
        <input id="import-op-name" type="text" maxlength="40" placeholder="输入干员名称，例如：星熊" value="${esc(st.name)}">
        <button class="btn gold" data-action="import-search" ${st.loading ? "disabled" : ""}>${st.loading ? "检索中…" : "检索 PRTS"}</button>
      </div>
      <div class="import-bond-head"><b>对应盟约</b><span>可多选，至少选择一个</span></div>
      <div class="import-bonds">${renderImportBondGrid()}</div>
      ${statusHtml}
      ${matches ? `<div class="section-title" style="margin-top:12px"><b>检索结果</b><span>${st.matches.length} 名 · 点击确认身份</span></div><div class="picker-list activate-list">${matches}</div>` : ""}
      <div class="modal-actions">
        <button class="btn" data-action="close-modal">取消</button>
      </div>
    </div>`, "import-op-modal");

    const input = $("#import-op-name");
    if (input) {
      input.addEventListener("input", e => { if (importState) importState.name = e.target.value; });
      input.addEventListener("keydown", e => {
        if (e.key === "Enter") { e.preventDefault(); searchImportCandidates(); }
      });
    }
  }

  function toggleImportBond(id) {
    if (!importState || !bondById[id]) return;
    const input = $("#import-op-name");
    if (input) importState.name = input.value;
    if (importState.bonds.has(id)) importState.bonds.delete(id);
    else importState.bonds.add(id);
    renderImportModal();
  }

  async function prtsFetchJson(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 90000);
    try {
      const r = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } finally { clearTimeout(timer); }
  }

  async function loadPrtsTable() {
    if (prtsTableCache) return prtsTableCache;
    const [ct, pt] = await Promise.allSettled([prtsFetchJson(PRTS_CHAR_TABLE_URL), prtsFetchJson(PRTS_PATCH_TABLE_URL)]);
    if (ct.status !== "fulfilled") throw new Error("干员表下载失败，请检查网络后重试");
    const map = new Map();
    for (const [id, c] of Object.entries(ct.value || {})) {
      if (c && c.name) map.set(id, { ...c, charId: id });
    }
    if (pt.status === "fulfilled") {
      for (const [id, c] of Object.entries((pt.value && pt.value.patchChars) || {})) {
        if (c && c.name && !map.has(id)) map.set(id, { ...c, charId: id });
      }
    }
    prtsTableCache = map;
    return map;
  }

  async function loadPrtsSkillTable() {
    if (prtsSkillTableCache) return prtsSkillTableCache;
    prtsSkillTableCache = await prtsFetchJson(PRTS_SKILL_TABLE_URL);
    return prtsSkillTableCache;
  }

  function prtsNumber(value, spec) {
    const n = Number(value);
    if (!Number.isFinite(n)) return String(value == null ? "" : value);
    const percent = String(spec).includes("%");
    const decimals = (String(spec).split(".")[1] || "").replace(/[^0]/g, "").length;
    const scaled = percent ? n * 100 : n;
    const text = decimals ? scaled.toFixed(decimals) : String(Math.round(scaled));
    return text + (percent ? "%" : "");
  }

  // PRTS descriptions contain {key:0%} placeholders and <@ba.xxx> tags.
  function formatPrtsText(text, blackboard) {
    if (!text) return "";
    const values = new Map();
    for (const item of blackboard || []) {
      if (item && item.key != null) values.set(String(item.key), item);
    }
    let out = String(text).replace(/\\n/g, "\n");
    out = out.replace(/<[@$]ba\.[^>]+>/g, "").replace(/<\/>/g, "");
    out = out.replace(/\{([A-Za-z0-9_@.]+):([^}]+)\}/g, (whole, key, spec) => {
      const item = values.get(key);
      if (!item) return whole;
      if (item.valueStr != null && String(item.valueStr) !== "") return String(item.valueStr);
      return prtsNumber(item.value, spec);
    });
    out = out.replace(/\{([A-Za-z0-9_@.]+)\}/g, (whole, key) => {
      const item = values.get(key);
      if (!item) return whole;
      if (item.valueStr != null && String(item.valueStr) !== "") return String(item.valueStr);
      return prtsNumber(item.value, "0");
    });
    return out;
  }

  function buildPrtsSkills(character, skillTable) {
    const out = [];
    for (const ref of (character && character.skills) || []) {
      const id = ref && ref.skillId;
      const entry = id && skillTable ? skillTable[id] : null;
      if (!entry) continue;
      const levels = Array.isArray(entry.levels) ? entry.levels : [];
      const level = levels.length ? levels[levels.length - 1] : {};
      const sp = level.spData || {};
      out.push({
        id,
        name: level.name || entry.skillName || id,
        type: level.skillType || entry.skillType || "SKILL",
        sp: sp.spCost != null ? sp.spCost : 0,
        initSp: sp.initSp != null ? sp.initSp : 0,
        duration: level.duration > 0 ? level.duration : 0,
        desc: formatPrtsText(level.description, level.blackboard),
      });
    }
    return out;
  }

  function buildPrtsTalents(character) {
    const phaseRank = { PHASE_0: 0, PHASE_1: 1, PHASE_2: 2, PHASE_3: 3 };
    const out = [];
    for (const slot of (character && character.talents) || []) {
      let best = null;
      let bestScore = -1;
      for (const candidate of (slot && slot.candidates) || []) {
        if (!candidate || candidate.isHideTalent) continue;
        const phase = candidate.unlockCondition && candidate.unlockCondition.phase;
        const score = (phaseRank[phase] != null ? phaseRank[phase] : 0) * 1000
          + (Number(candidate.requiredPotentialRank) || 0);
        if (score > bestScore) {
          bestScore = score;
          best = candidate;
        }
      }
      if (best) {
        out.push({
          name: best.name || "天赋",
          desc: formatPrtsText(best.description, best.blackboard),
        });
      }
    }
    return out;
  }

  async function searchImportCandidates() {
    if (!importState || importState.loading) return;
    const input = $("#import-op-name");
    if (input) importState.name = input.value;
    const name = importState.name.trim();
    if (!name) {
      importState.error = "请先输入干员名称。";
      importState.status = "";
      renderImportModal();
      return;
    }
    importState.loading = true;
    importState.error = "";
    importState.status = "正在从 PRTS 拉取干员列表（首次约 8–10 MB）…";
    importState.matches = [];
    importState.avatars = {};
    importState.selected = null;
    const token = importState;
    renderImportModal();
    try {
      const table = await loadPrtsTable();
      const q = name.replace(/\s+/g, "").toLowerCase();
      const exact = [], partial = [];
      for (const c of table.values()) {
        const nm = String(c.name || "");
        if (!nm) continue;
        const norm = nm.replace(/\s+/g, "").toLowerCase();
        if (norm === q) exact.push(importCandidateView(c));
        else if (nm.includes(name) || norm.includes(q)) partial.push(importCandidateView(c));
      }
      const seen = new Set();
      const matches = [];
      for (const item of [...exact, ...partial]) {
        if (seen.has(item.charId)) continue;
        seen.add(item.charId);
        matches.push(item);
        if (matches.length >= 40) break;
      }
      importState.matches = matches;
      importState.status = matches.length ? `找到 ${matches.length} 个匹配；点击确认身份。` : "没有找到匹配干员，检查名称或试试完整名字。";
      if (matches.length) hydrateImportAvatars(matches, token);
    } catch (e) {
      importState.error = "PRTS 拉取失败：" + String((e && e.message) || e);
      importState.status = "";
    } finally {
      importState.loading = false;
      renderImportModal();
    }
  }

  async function prtsImageUrl(filename, width) {
    const key = filename + "|" + width;
    if (prtsImageCache.has(key)) return prtsImageCache.get(key);
    const qs = new URLSearchParams({
      action: "query", titles: "File:" + filename, prop: "imageinfo",
      iiprop: "url", iiurlwidth: String(width), format: "json", origin: "*",
    });
    const r = await fetch("https://prts.wiki/api.php?" + qs.toString(), { cache: "no-store" });
    if (!r.ok) throw new Error("PRTS API HTTP " + r.status);
    const j = await r.json();
    const pages = j.query && j.query.pages ? Object.values(j.query.pages) : [];
    const info = pages.length && pages[0].imageinfo ? pages[0].imageinfo[0] : null;
    const url = (info && (info.thumburl || info.url)) || "";
    prtsImageCache.set(key, url);
    return url;
  }

  async function prtsAvatarUrls(names) {
    const out = {};
    const unique = [...new Set(names.filter(Boolean))];
    for (let i = 0; i < unique.length; i += 20) {
      const batch = unique.slice(i, i + 20);
      const wanted = batch.map(name => ({ name, from: "File:头像_" + name + ".png" }));
      const qs = new URLSearchParams({
        action: "query", titles: wanted.map(w => w.from).join("|"),
        prop: "imageinfo", iiprop: "url", iiurlwidth: "96", format: "json", origin: "*",
      });
      let j;
      try {
        const r = await fetch("https://prts.wiki/api.php?" + qs.toString(), { cache: "no-store" });
        if (!r.ok) continue;
        j = await r.json();
      } catch { continue; }
      const pages = j.query && j.query.pages ? Object.values(j.query.pages) : [];
      const byTitle = new Map(pages.map(p => [String(p.title || ""), p]));
      const normalized = new Map(((j.query && j.query.normalized) || []).map(x => [String(x.from || ""), String(x.to || "")]));
      for (const w of wanted) {
        const to = normalized.get(w.from) || w.from;
        let page = byTitle.get(to);
        if (!page) page = pages.find(p => String(p.title || "").includes("头像") && String(p.title || "").includes(w.name));
        const info = page && page.imageinfo && page.imageinfo[0];
        const url = (info && (info.thumburl || info.url)) || "";
        if (url) {
          out[w.name] = url;
          prtsImageCache.set("头像_" + w.name + ".png|96", url);
        }
      }
    }
    return out;
  }

  async function hydrateImportAvatars(matches, token) {
    try {
      const urls = await prtsAvatarUrls(matches.map(m => m.name));
      if (importState !== token) return;
      for (const c of matches) {
        if (urls[c.name]) importState.avatars[c.charId] = urls[c.name];
      }
      if (!importState.selected) renderImportModal();
    } catch {}
  }

  async function importPortraitUrl(name, width) {
    for (const file of [`半身像_${name}_1.png`, `头像_${name}.png`]) {
      try {
        const url = await prtsImageUrl(file, width);
        if (url) return url;
      } catch {}
    }
    return "";
  }

  async function selectImportCandidate(charId) {
    if (!importState) return;
    const c = importState.matches.find(x => x.charId === charId);
    if (!c) return;
    importState.selected = c;
    importState.error = "";
    importState.portrait = "";
    importState.portraitLoading = true;
    if (!importState.bonds.size) {
      const suggestedName = NATION_BOND_NAMES[c.nationId] || "协防干员";
      const suggested = (bondByName.get(suggestedName) || bondByName.get("协防干员") || {}).id || "";
      if (suggested && bondById[suggested]) importState.bonds.add(suggested);
    }
    renderImportModal();
    try {
      const url = await importPortraitUrl(c.name, 720);
      if (importState && importState.selected === c) {
        importState.portrait = url;
        importState.portraitLoading = false;
        renderImportModal();
      }
    } catch {
      if (importState && importState.selected === c) {
        importState.portraitLoading = false;
        renderImportModal();
      }
    }
  }

  async function fetchImageAsDataUrl(url, maxSide, quality) {
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const blob = await r.blob();
    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error("image decode failed"));
        im.src = objectUrl;
      });
      const w0 = img.naturalWidth || img.width;
      const h0 = img.naturalHeight || img.height;
      const scale = Math.min(1, maxSide / Math.max(w0, h0));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(w0 * scale));
      canvas.height = Math.max(1, Math.round(h0 * scale));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/webp", quality);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  async function confirmImportOperator() {
    if (!importState || !importState.selected || importState.busy) return;
    const c = importState.selected;
    if (DATA.operators.some(o => o.name === c.name)) {
      importState.error = "该干员已经在干员库中，不能重复导入。";
      renderImportModal();
      return;
    }
    const bonds = [...importState.bonds].filter(id => bondById[id]);
    if (!bonds.length) {
      importState.error = "请至少选择一个盟约。";
      renderImportModal();
      return;
    }
    importState.busy = true;
    importState.error = "";
    renderImportModal();
    try {
      const skillTablePromise = loadPrtsSkillTable().catch(() => null);
      const art = { avatar: "", full: "", art: "" };
      const jobs = [
        ["avatar", `头像_${c.name}.png`, 256, 144, 0.84, "头像"],
        ["full", `半身像_${c.name}_1.png`, 720, 620, 0.84, "半身像"],
        ["art", `立绘_${c.name}_2.png`, 1024, 860, 0.86, "精二立绘"],
      ];
      for (const [kind, file, width, maxSide, quality, label] of jobs) {
        importState.status = `正在下载${label}…`;
        renderImportModal();
        try {
          const url = await prtsImageUrl(file, width);
          if (url) art[kind] = await fetchImageAsDataUrl(url, maxSide, quality);
        } catch {}
      }
      if (!art.avatar && !art.full && !art.art) throw new Error("立绘下载失败，请检查网络后重试");

      importState.status = "正在整理技能与天赋资料…";
      renderImportModal();
      const skillTable = await skillTablePromise;

      const op = {
        id: "ext_" + c.charId,
        eliteId: "ext_" + c.charId,
        charId: c.charId,
        name: c.name,
        profession: c._profession || "未知",
        professionKey: c.profession || "",
        rarity: c._rarity || 0,
        cost: 0,
        chessType: "EXTERNAL",
        isHidden: false,
        equipSlots: 0,
        bonds,
        bondsElite: bonds.slice(),
        traits: [],
        traitsElite: [],
        desc: "自选配置干员，无特质",
        descElite: "自选配置干员，无特质",
        shopSort: 999,
        external: true,
        bio: formatPrtsText(c.description, []),
        classTrait: "",
        subProfessionId: c.subProfessionId || "",
        subProfessionName: c._subName || SUBPROF_NAME_BY_ID.get(c.subProfessionId) || "",
        talents: buildPrtsTalents(c),
        skills: skillTable ? buildPrtsSkills(c, skillTable) : [],
      };
      DATA.operators.push(op);
      opById[op.id] = op;
      opByCharId[op.charId] = op;
      CUSTOM_ART[op.charId] = art;
      CUSTOM_OPS.push({ op, art, bondNames: bonds.map(bondName), importedAt: new Date().toISOString(), source: "prts" });
      try {
        localStorage.setItem(CUSTOM_KEY, JSON.stringify(CUSTOM_OPS));
      } catch (e) {
        CUSTOM_OPS.pop();
        DATA.operators.pop();
        delete opById[op.id];
        delete opByCharId[op.charId];
        delete CUSTOM_ART[op.charId];
        throw new Error("本地存储空间不足，立绘无法保存；请清理浏览器存储或减少导入数量。");
      }
      DATA.meta.counts.operators = DATA.operators.length;
      DATA.meta.counts.externalOperators = DATA.operators.filter(o => o.external).length;
      closeModal();
      renderChrome();
      renderView();
      toast(`已导入 ${op.name}（${bonds.map(bondName).join(" / ")}）`);
    } catch (e) {
      importState.busy = false;
      importState.status = "";
      importState.error = String((e && e.message) || e);
      renderImportModal();
    }
  }

  async function refreshCustomOperatorDetails(charId) {
    const op = opByCharId[charId];
    if (!op || !op.external) return;
    toast(`正在从 PRTS 补全 ${op.name} 的技能与天赋…`);
    try {
      const [table, skillTable] = await Promise.all([loadPrtsTable(), loadPrtsSkillTable()]);
      const c = table.get(charId);
      if (!c) throw new Error("PRTS 干员表中找不到该干员");
      op.talents = buildPrtsTalents(c);
      op.skills = buildPrtsSkills(c, skillTable);
      if (c.description) op.bio = formatPrtsText(c.description, []);
      if (!op.subProfessionName) {
        op.subProfessionName = SUBPROF_NAME_BY_ID.get(c.subProfessionId) || "";
      }
      const entry = CUSTOM_OPS.find(e => e && e.op && e.op.charId === charId);
      if (entry) {
        entry.op = op;
        entry.detailsUpdatedAt = new Date().toISOString();
        try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(CUSTOM_OPS)); } catch {}
      }
      openOperatorDetail(charId);
      toast(`已补全 ${op.name} 的技能与天赋`);
    } catch (e) {
      toast("补全失败：" + String((e && e.message) || e));
    }
  }

  // ---------- in-simulator update ----------
  function updateSucceeded(st) {
    return !!st && (st.exitCode === 0 || st.exitCode === "0");
  }

  function syncUpdateEntry() {
    const btn = $("#update-entry");
    if (!btn) return;
    const nativeBusy = !!(NATIVE_UPDATE.state && (NATIVE_UPDATE.state.busy || ["checking", "downloading", "verifying", "applying"].includes(NATIVE_UPDATE.state.phase)));
    const running = nativeBusy || !!(APP_UPDATE.status && APP_UPDATE.status.running);
    btn.classList.toggle("running", running);
    const label = $(".update-label", btn);
    if (label) label.textContent = running ? "更新中" : "更新";
    btn.title = running ? "更新正在运行，点击查看进度" : "检查并更新模拟器数据";
  }

  function updateApiPath(kind) {
    if (APP_UPDATE.base) {
      return kind === "status" ? "/api/status" : kind === "start" ? "/api/start" : "/api/stop";
    }
    return kind === "status" ? "/api/update/status" : kind === "start" ? "/api/update/start" : "/api/update/stop";
  }

  function updateUrl(kind) {
    return (APP_UPDATE.base || "") + updateApiPath(kind);
  }

  async function updateFetch(url, options = {}, timeout = 10000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      return await fetch(url, { ...options, cache: "no-store", signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function pingUpdateApi(url) {
    try {
      const r = await updateFetch(url, { method: "GET" }, 2500);
      if (!r.ok) return false;
      const data = await r.json();
      return !!data && data.ok !== false;
    } catch { return false; }
  }

  async function resolveUpdateApi(force = false) {
    if (!force && APP_UPDATE.base !== undefined) return APP_UPDATE.base;
    if (location.protocol === "file:") {
      APP_UPDATE.base = (await pingUpdateApi("http://127.0.0.1:8766/api/status")) ? "http://127.0.0.1:8766" : null;
      return APP_UPDATE.base;
    }
    if (await pingUpdateApi("/api/update/status")) {
      APP_UPDATE.base = "";
      return APP_UPDATE.base;
    }
    if (location.protocol === "http:" && await pingUpdateApi("http://127.0.0.1:8766/api/status")) {
      APP_UPDATE.base = "http://127.0.0.1:8766";
      return APP_UPDATE.base;
    }
    APP_UPDATE.base = null;
    return null;
  }

  function updateTime(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    if (isNaN(d.getTime())) return "";
    const p = n => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function updateUnavailableText() {
    if (location.protocol === "file:") {
      return "当前是直接打开的单文件 / APK 版本，无法在页面内启动本地更新。请在电脑上使用「启动.bat」打开模拟器后再点击「更新」，或双击「启动更新.bat」使用独立更新页。";
    }
    return "本地更新服务未响应。请确认模拟器是通过「启动.bat」启动的，并保持运行服务的命令行窗口打开。";
  }

  function renderUpdateModal() {
    const m = DATA.meta;
    const st = APP_UPDATE.status;
    const current = (st && st.current && st.current.version) ? st.current : m;
    const defaultName = (st && st.versionName) || m.versionLabel || "";
    const draftName = APP_UPDATE.draftName || defaultName;
    const cov = APP_UPDATE.draftCov == null ? (st && st.updateCovenants === false ? false : true) : !!APP_UPDATE.draftCov;
    openModal(`
      <div class="modal-head">
        <div><h2>版本更新</h2><div class="sub">LOCAL UPDATE CHANNEL · 数据 / 图片 / 单文件 / APK</div></div>
        <button class="modal-close" data-action="close-modal">×</button>
      </div>
      <div class="modal-body update-body">
        <div class="update-current">
          <div><span>当前数据版本</span><b>${esc(current.version || "—")}</b></div>
          <div><span>版本名称</span><b>${esc(current.versionLabel || "—")}</b></div>
          <div><span>构建时间</span><b>${esc(current.builtAt || "—")}</b></div>
        </div>
        <div class="update-form">
          <label class="update-label" for="update-version-name">更新后的新版本名称</label>
          <input id="update-version-name" type="text" maxlength="60" autocomplete="off" placeholder="例如：规程 上半版本 · 调整1.0.1" value="${esc(draftName)}">
          <label class="update-check" for="update-cov">
            <input id="update-cov" type="checkbox" ${cov ? "checked" : ""}>
            <span>更新自选干员的盟约<small>开启：从「自选配置盟约记录.md」重新生成名单与盟约；关闭：沿用当前名单与盟约。已从 PRTS 导入的干员不受影响。</small></span>
          </label>
          <div class="update-actions">
            <button class="btn gold" id="update-start" type="button" data-action="update-start">开始更新</button>
            <button class="btn red" id="update-stop" type="button" data-action="update-stop" hidden>停止更新</button>
            <button class="btn" id="update-refresh" type="button" data-action="update-refresh">刷新状态</button>
            <button class="btn" id="update-reload" type="button" data-action="update-reload" hidden>刷新模拟器</button>
            <button class="btn" type="button" data-action="close-modal">关闭</button>
          </div>
        </div>
        <div id="update-msg" class="update-msg" hidden></div>
        <div class="update-statusline">
          <span id="update-status-dot" class="update-status-dot"></span>
          <b id="update-status-text">正在连接更新服务…</b>
          <span id="update-status-meta"></span>
        </div>
        <pre id="update-log">正在读取更新日志…</pre>
        <div class="update-hint">更新期间请保持本地服务窗口打开；完成后点击「刷新模拟器」载入新数据。独立更新页：<a href="http://127.0.0.1:8766/" target="_blank" rel="noopener">127.0.0.1:8766</a></div>
      </div>`, "update-modal");

    APP_UPDATE.open = true;
    const nameEl = $("#update-version-name");
    if (nameEl) nameEl.addEventListener("input", () => { APP_UPDATE.draftName = nameEl.value; });
    const covEl = $("#update-cov");
    if (covEl) covEl.addEventListener("change", () => { APP_UPDATE.draftCov = covEl.checked; });
    updateApplyStatus();
  }

  function updateApplyStatus() {
    syncUpdateEntry();
    const startBtn = $("#update-start");
    if (!startBtn) return;
    const st = APP_UPDATE.status;
    const running = !!(st && st.running);
    const ok = updateSucceeded(st);
    const currentMeta = st && st.current;
    const stale = !!(ok && !running && currentMeta && (
      currentMeta.version !== DATA.meta.version ||
      currentMeta.versionLabel !== DATA.meta.versionLabel ||
      currentMeta.builtAt !== DATA.meta.builtAt
    ));
    const dot = $("#update-status-dot");
    const text = $("#update-status-text");
    const meta = $("#update-status-meta");
    const log = $("#update-log");
    const stopBtn = $("#update-stop");
    const reloadBtn = $("#update-reload");
    const msg = $("#update-msg");
    const nameEl = $("#update-version-name");
    const covEl = $("#update-cov");

    let message = APP_UPDATE.actionError || APP_UPDATE.error;
    if (!message && st && st.available === false) message = "找不到更新脚本 _tools\\更新模拟器.bat，无法启动更新。";
    if (msg) {
      msg.hidden = !message;
      msg.textContent = message || "";
      msg.classList.toggle("bad", !!(APP_UPDATE.error || APP_UPDATE.actionError || (st && st.available === false)));
    }

    if (nameEl) nameEl.disabled = running || APP_UPDATE.starting;
    if (covEl) covEl.disabled = running || APP_UPDATE.starting;
    startBtn.disabled = running || APP_UPDATE.starting || !st || st.available === false || !!APP_UPDATE.error;
    startBtn.textContent = APP_UPDATE.starting ? "正在启动…" : "开始更新";
    if (stopBtn) stopBtn.hidden = !running;
    if (reloadBtn) reloadBtn.hidden = !stale;

    if (!dot || !text || !meta) return;
    if (APP_UPDATE.error) {
      dot.className = "update-status-dot bad";
      text.textContent = "更新服务未连接";
      meta.textContent = APP_UPDATE.error;
      if (log) log.textContent = "无法连接本地更新服务。\n" + updateUnavailableText();
      return;
    }
    if (!st) {
      dot.className = "update-status-dot";
      text.textContent = "正在连接更新服务…";
      meta.textContent = location.protocol === "file:" ? "检测 127.0.0.1:8766" : "检测本地更新接口";
      return;
    }
    dot.className = "update-status-dot " + (running ? "run" : (ok ? "ok" : (st.exitCode == null ? "" : "bad")));
    if (running) text.textContent = "正在更新…";
    else if (st.startedAt) text.textContent = ok ? (stale ? "更新完成" : "上次更新完成") : "更新结束（退出码 " + st.exitCode + "）";
    else text.textContent = "更新服务已连接";
    const parts = [];
    if (st.versionName) parts.push("目标：" + st.versionName);
    if (st.updateCovenants != null) parts.push("自选盟约：" + (st.updateCovenants ? "更新" : "保留"));
    if (st.startedAt) parts.push("开始：" + updateTime(st.startedAt));
    if (st.finishedAt) parts.push("结束：" + updateTime(st.finishedAt));
    if (st.pid) parts.push("PID " + st.pid);
    meta.textContent = parts.join(" · ");
    if (log) {
      const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 42;
      const next = st.log || "暂无日志";
      if (log.textContent !== next) log.textContent = next;
      if (nearBottom) log.scrollTop = log.scrollHeight;
    }
    if (!running && ok && stale && !APP_UPDATE.actionError && msg) {
      msg.hidden = false;
      msg.textContent = "更新完成。点击「刷新模拟器」载入新数据。";
      msg.classList.remove("bad");
    }
  }

  function scheduleUpdatePoll(delay = 1500) {
    clearTimeout(APP_UPDATE.timer);
    if (!APP_UPDATE.status || !APP_UPDATE.status.running) return;
    APP_UPDATE.timer = setTimeout(() => refreshUpdateStatus(), delay);
  }

  async function refreshUpdateStatus(opts = {}) {
    if (APP_UPDATE.fetching) return;
    APP_UPDATE.fetching = true;
    try {
      if (APP_UPDATE.base === undefined || (APP_UPDATE.base === null && opts.retry)) {
        const base = await resolveUpdateApi(!!opts.retry);
        if (base === null) throw new Error("无法连接本机更新服务");
      }
      const r = await updateFetch(updateUrl("status"), { method: "GET" }, 8000);
      if (!r.ok) throw new Error("HTTP " + r.status);
      let data = null;
      try { data = await r.json(); } catch { throw new Error("更新服务返回了非 JSON 响应"); }
      if (!data || data.ok === false) throw new Error((data && data.error) || "更新状态读取失败");
      const prev = APP_UPDATE.status;
      APP_UPDATE.status = data;
      APP_UPDATE.loaded = true;
      APP_UPDATE.error = "";
      APP_UPDATE.actionError = "";
      if (prev && prev.running && !data.running) {
        if (updateSucceeded(data)) toast("更新完成，刷新模拟器后生效");
        else toast("更新结束，退出码 " + data.exitCode);
      }
      updateApplyStatus();
      scheduleUpdatePoll();
    } catch (e) {
      const message = String((e && e.message) || e);
      if (APP_UPDATE.status && APP_UPDATE.status.running) {
        APP_UPDATE.actionError = "状态刷新失败，正在重试：" + message;
      } else if (!opts.silent || APP_UPDATE.open) {
        APP_UPDATE.error = message;
      }
      updateApplyStatus();
      if (APP_UPDATE.status && APP_UPDATE.status.running) scheduleUpdatePoll(2500);
    } finally {
      APP_UPDATE.fetching = false;
    }
  }

  // ---------- native resource-pack / app update panel ----------
  function nativePlatformName(p) {
    return p === "android" ? "Android" : "Windows / Electron";
  }

  function nativeShowError(message) {
    const box = $("#gtsp-error");
    if (!box) return;
    box.hidden = !message;
    box.textContent = message || "";
  }

  function nativeApplyState() {
    const st = NATIVE_UPDATE.state;
    if (!st) return;
    const packEl = $("#gtsp-pack-version");
    if (!packEl) return;
    const busy = !!(st.busy || ["checking", "downloading", "verifying", "applying"].includes(st.phase));
    if (busy) NATIVE_UPDATE.busySeen = true;
    const p = st.platform || "electron";
    const packLabel = st.hasPack ? `r${st.packVersion || "?"}` : "未安装";
    const appUpdate = st.appUpdate || {};
    $("#gtsp-pack-version").textContent = packLabel;
    const platformEl = $("#gtsp-platform");
    if (platformEl) platformEl.textContent = nativePlatformName(p);
    $("#gtsp-data-version").textContent = st.dataVersion || "—";
    $("#gtsp-app-version").textContent = st.appVersion || "—";
    $("#gtsp-pack-badge").textContent = st.packUpdateAvailable ? "有更新" : (st.hasPack ? "已安装" : "未安装");
    $("#gtsp-app-title").textContent = p === "android" ? "APK 更新" : "模拟器更新";
    $("#gtsp-app-badge").textContent = nativePlatformName(p);
    $("#gtsp-app-latest").textContent = appUpdate.available ? (appUpdate.version || "可用") : "—";
    $("#gtsp-app-status").textContent = appUpdate.canInstall ? "已下载，可安装" : appUpdate.downloaded ? "已下载" : appUpdate.available ? "有新版本" : "未检查";
    $("#gtsp-app-notes").textContent = appUpdate.notes || "";

    const packMsg = [];
    if (st.latestPackVersion && st.latestPackVersion !== st.packVersion) packMsg.push(`最新资源包 r${st.latestPackVersion}${st.latestDataVersion ? " · " + st.latestDataVersion : ""}`);
    if (st.packUpdateAvailable) packMsg.push("可更新");
    if (st.message) packMsg.push(st.message);
    $("#gtsp-pack-msg").textContent = packMsg.join(" · ");

    const progress = $("#gtsp-progress");
    if (progress) {
      const show = busy || (Number(st.percent) > 0 && Number(st.percent) < 100);
      progress.hidden = !show;
      const bar = $("#gtsp-progress-bar");
      if (bar) bar.style.width = Math.max(0, Math.min(100, Number(st.percent) || 0)) + "%";
      const label = $("#gtsp-progress-text");
      if (label) label.textContent = Math.round(Number(st.percent) || 0) + "%" + (st.message ? " · " + st.message : "");
    }

    ["gtsp-check-pack", "gtsp-download-pack", "gtsp-import-pack", "gtsp-rollback-pack", "gtsp-check-app", "gtsp-download-app", "gtsp-install-app", "gtsp-save-settings"].forEach(action => {
      const b = $(`[data-action="${action}"]`);
      if (b) b.disabled = busy;
    });
    const rollback = $('[data-action="gtsp-rollback-pack"]');
    if (rollback) rollback.disabled = busy || !st.canRollback;
    const downloadPack = $('[data-action="gtsp-download-pack"]');
    if (downloadPack) downloadPack.textContent = st.packUpdateAvailable ? "下载并安装更新" : "下载并安装";
    const install = $('[data-action="gtsp-install-app"]');
    if (install) install.disabled = busy || !appUpdate.canInstall;
    const downloadApp = $('[data-action="gtsp-download-app"]');
    if (downloadApp) downloadApp.hidden = !appUpdate.available || appUpdate.canInstall;
    if (install) install.hidden = !appUpdate.canInstall;
    nativeShowError(st.error || "");

    const settings = st.settings || {};
    const packUrl = $("#gtsp-pack-url");
    if (packUrl && document.activeElement !== packUrl) packUrl.value = settings.packIndexUrl || "";
    const appUrl = $("#gtsp-app-url");
    if (appUrl && document.activeElement !== appUrl) appUrl.value = (p === "android" ? settings.androidManifestUrl : settings.appUpdateUrl) || "";
    const unsigned = $("#gtsp-allow-unsigned");
    if (unsigned) unsigned.checked = settings.allowUnsignedLocalPacks !== false;
    const appLabel = $("#gtsp-app-url-label");
    if (appLabel) appLabel.firstChild.nodeValue = p === "android" ? "APK 更新清单 URL" : "应用更新 feed URL";

    if (st.phase === "done" && st.hasPack && NATIVE_UPDATE.busySeen && !NATIVE_UPDATE.autoReloaded) {
      NATIVE_UPDATE.autoReloaded = true;
      setTimeout(() => location.reload(), 900);
    }
    syncUpdateEntry();
  }

  function nativePoll(delay) {
    clearTimeout(NATIVE_UPDATE.timer);
    if (!NATIVE_UPDATE.open || !window.GTSP) return;
    NATIVE_UPDATE.timer = setTimeout(() => refreshNativeUpdate(), delay || (NATIVE_UPDATE.state && NATIVE_UPDATE.state.busy ? 700 : 2200));
  }

  async function refreshNativeUpdate() {
    if (!window.GTSP) return;
    try {
      const st = await window.GTSP.getState();
      if (st) NATIVE_UPDATE.state = st;
      nativeApplyState();
      nativePoll();
    } catch (e) {
      nativeShowError("读取更新状态失败：" + String((e && e.message) || e));
      nativePoll(2500);
    }
  }

  function openNativeUpdatePanel() {
    const st = NATIVE_UPDATE.state || {};
    const p = st.platform || (window.GTSP && window.GTSP.platform) || "electron";
    NATIVE_UPDATE.open = true;
    NATIVE_UPDATE.autoReloaded = false;
    NATIVE_UPDATE.busySeen = false;
    const settings = st.settings || {};
    openModal(`
      <div class="modal-head">
        <div><h2>资源包与更新</h2><div class="sub">NATIVE UPDATE CHANNEL · CODE PACK / RESOURCE PACK / APP</div></div>
        <button class="modal-close" data-action="close-modal">×</button>
      </div>
      <div class="modal-body">
        <div class="gtsp-section">
          <div class="gtsp-section-head"><b>资源包</b><span id="gtsp-pack-badge">读取中</span></div>
          <div class="gtsp-kv">
            <div><span>资源包版本</span><b id="gtsp-pack-version">—</b></div>
            <div><span>数据版本</span><b id="gtsp-data-version">—</b></div>
            <div><span>运行平台</span><b id="gtsp-platform">${esc(nativePlatformName(p))}</b></div>
          </div>
          <div class="gtsp-hint" id="gtsp-pack-msg"></div>
          <div class="gtsp-actions">
            <button class="btn gold" data-action="gtsp-check-pack">检查资源包</button>
            <button class="btn" data-action="gtsp-download-pack">下载并安装</button>
            <button class="btn" data-action="gtsp-share-pack">从百度网盘获取</button>
            <button class="btn" data-action="gtsp-import-pack">导入本地 zip</button>
            <button class="btn" data-action="gtsp-rollback-pack">回滚</button>
            <button class="btn" data-action="gtsp-open-logs">打开日志</button>
          </div>
          <div class="gtsp-progress" id="gtsp-progress" hidden>
            <div class="progress-track"><i id="gtsp-progress-bar"></i></div>
            <span id="gtsp-progress-text">0%</span>
          </div>
          <div class="update-msg bad" id="gtsp-error" hidden></div>
        </div>

        <div class="gtsp-section">
          <div class="gtsp-section-head"><b id="gtsp-app-title">模拟器更新</b><span id="gtsp-app-badge"></span></div>
          <div class="gtsp-kv">
            <div><span>当前版本</span><b id="gtsp-app-version">—</b></div>
            <div><span>最新版本</span><b id="gtsp-app-latest">—</b></div>
            <div><span>状态</span><b id="gtsp-app-status">—</b></div>
          </div>
          <div class="gtsp-hint" id="gtsp-app-notes"></div>
          <div class="gtsp-actions">
            <button class="btn" data-action="gtsp-check-app">检查更新</button>
            <button class="btn gold" data-action="gtsp-download-app">下载更新</button>
            <button class="btn gold" data-action="gtsp-install-app" hidden>安装并重启</button>
          </div>
          <div class="gtsp-hint">${p === "android" ? "APK 更新会调起系统安装确认；请允许本应用安装未知应用。" : "安装版支持自动下载更新；便携版会提示下载新版。"}</div>
        </div>

        <details class="gtsp-settings">
          <summary>更新源设置</summary>
          <label>资源包索引 URL<input id="gtsp-pack-url" type="url" autocomplete="off" placeholder="https://…/Manifests/index.json" value="${esc(settings.packIndexUrl || "")}"></label>
          <label id="gtsp-app-url-label">应用更新 feed URL<input id="gtsp-app-url" type="url" autocomplete="off" placeholder="https://…" value="${esc((p === "android" ? settings.androidManifestUrl : settings.appUpdateUrl) || "")}"></label>
          <label class="setup-check"><input id="gtsp-allow-unsigned" type="checkbox" ${settings.allowUnsignedLocalPacks !== false ? "checked" : ""}><span>允许导入未签名资源包<small>仅用于你信任的本地 zip；正式更新请使用签名资源包。</small></span></label>
          <button class="btn" data-action="gtsp-save-settings">保存设置</button>
        </details>
        <div class="gtsp-hint">资源包更新不会清除卡组、导入干员或 BAN 状态；应用更新后本地存储仍会保留。</div>
      </div>`, "gtsp-update-modal");
    nativeApplyState();
    refreshNativeUpdate();
  }

  function nativeAction(promise) {
    if (!promise) return;
    promise.then(st => {
      if (st) NATIVE_UPDATE.state = st;
      nativeApplyState();
      nativePoll(700);
    }).catch(e => {
      nativeShowError(String((e && e.message) || e));
      nativePoll(2500);
    });
  }

  function confirmPackInstall(fn) {
    if (window.GTSP_NOTICE && typeof window.GTSP_NOTICE.show === "function") {
      window.GTSP_NOTICE.show(fn);
    } else {
      fn();
    }
  }

  function openPackShare() {
    if (!window.GTSP_SHARE) {
      nativeShowError("百度网盘获取功能未加载。");
      return;
    }
    const msg = $("#gtsp-pack-msg");
    if (msg) msg.textContent = "正在打开百度网盘…";
    window.GTSP_SHARE.open().then((cfg) => {
      if (cfg && cfg.openMode === "baidu-missing") {
        if (msg) msg.textContent = "需要安装百度网盘 App；链接和提取码已复制。安装后可在 App 中打开。";
        return;
      }
      if (cfg && cfg.openMode === "baidu-installed") {
        if (msg) msg.textContent = "已打开百度网盘 App。下载 zip 后，回到本窗口点「导入本地 zip」。";
        return;
      }
      if (msg) msg.textContent = "已打开百度网盘。登录并下载 zip 后，回到本窗口即可自动发现。";
      if (window.GTSP_SHARE.canWatch()) {
        window.GTSP_SHARE.watch((pack) => {
          if (msg) msg.textContent = "发现资源包：" + (pack.fileName || pack.path) + "，正在准备导入…";
          confirmPackInstall(() => nativeAction(window.GTSP.importPackFile(pack.path)));
        });
      } else if (msg) {
        msg.textContent = "下载完成后，点「导入本地 zip」，选择下载文件夹里的资源包。";
      }
    }).catch((e) => nativeShowError(String((e && e.message) || e)));
  }

  function openUpdatePanel() {
    if (window.GTSP && window.GTSP.available) return openNativeUpdatePanel();
    APP_UPDATE.open = true;
    APP_UPDATE.actionError = "";
    renderUpdateModal();
    refreshUpdateStatus({ retry: true });
  }

  async function startUpdateFromApp() {
    if (APP_UPDATE.starting) return;
    const nameEl = $("#update-version-name");
    const covEl = $("#update-cov");
    const name = (nameEl ? nameEl.value : "").replace(/[\r\n]/g, " ").trim();
    const cov = covEl ? !!covEl.checked : true;
    APP_UPDATE.draftName = name;
    APP_UPDATE.draftCov = cov;
    APP_UPDATE.actionError = "";
    if (!name) {
      APP_UPDATE.actionError = "请先填写更新后的新版本名称。";
      updateApplyStatus();
      return;
    }
    if (APP_UPDATE.base === undefined || APP_UPDATE.base === null) {
      await resolveUpdateApi(true);
      if (APP_UPDATE.base === null) {
        APP_UPDATE.error = location.protocol === "file:"
          ? "无法连接本机更新服务（127.0.0.1:8766）。"
          : "无法连接本机更新服务。";
        updateApplyStatus();
        return;
      }
    }
    APP_UPDATE.starting = true;
    APP_UPDATE.error = "";
    updateApplyStatus();
    try {
      const r = await updateFetch(updateUrl("start"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionName: name, updateCovenants: cov }),
      }, 20000);
      let data = null;
      try { data = await r.json(); } catch {}
      if (!r.ok || !data || !data.ok) throw new Error((data && data.error) || ("HTTP " + r.status));
      APP_UPDATE.status = data.state || data;
      APP_UPDATE.loaded = true;
      APP_UPDATE.starting = false;
      APP_UPDATE.actionError = "";
      APP_UPDATE.draftName = name;
      APP_UPDATE.draftCov = cov;
      renderUpdateModal();
      scheduleUpdatePoll(700);
    } catch (e) {
      APP_UPDATE.starting = false;
      APP_UPDATE.actionError = "启动更新失败：" + String((e && e.message) || e);
      updateApplyStatus();
    }
  }

  async function stopUpdateFromApp() {
    if (!APP_UPDATE.status || !APP_UPDATE.status.running) return;
    if (!confirm("确定停止当前更新？已经写入的文件不会自动回滚。")) return;
    APP_UPDATE.actionError = "";
    try {
      const r = await updateFetch(updateUrl("stop"), { method: "POST" }, 10000);
      let data = null;
      try { data = await r.json(); } catch {}
      if (!r.ok || !data || !data.ok) throw new Error((data && data.error) || ("HTTP " + r.status));
      await refreshUpdateStatus();
    } catch (e) {
      APP_UPDATE.actionError = "停止更新失败：" + String((e && e.message) || e);
      updateApplyStatus();
    }
  }

  function traitPhase(desc) {
    const m = (desc || "").match(/<([^<>]+)>/);
    return m ? m[1] : "常驻";
  }
  function traitDetailBlock(label, list) {
    if (!list || !list.length) return "";
    return `<div class="detail-section">
      <div class="section-title"><b>${esc(label)}</b><span>${list.length} 条</span></div>
      ${list.map(t => `<div class="detail-trait">
        <div class="detail-trait-head"><b>${esc(traitPhase(t.desc))}</b><span>${esc(t.type || "")}</span></div>
        <div class="detail-desc">${nl2br((t.desc || "").replace(/^<[^<>]+>/, "").trim())}</div>
      </div>`).join("")}
    </div>`;
  }
  function openOperatorDetail(charId, returnBondId) {
    const op = opByCharId[charId];
    const member = op ? null : DATA.bonds.flatMap(b => b.members || []).find(m => m.charId === charId);
    if (!op && !member) return;
    const name = op ? op.name : member.name;
    const profession = op ? op.profession : (member.profession || "");
    const rarity = op ? op.rarity : (member.rarity || 0);
    const bonds = op ? [...new Set([...(op.bonds || []), ...(op.bondsElite || [])])] : [];
    const bondChips = bonds.map(id => `<span class="detail-bond">${artBox(ART.bond(id), bondName(id).slice(0, 1), "art-bond", bondName(id))}${esc(bondName(id))}</span>`).join("");
    const normalTraits = op ? (op.traits || []) : [];
    const eliteTraits = op ? (op.traitsElite || []) : [];
    const sameTraits = !eliteTraits.length || JSON.stringify(normalTraits) === JSON.stringify(eliteTraits);
    const traitHtml = sameTraits
      ? traitDetailBlock("卫戍协议特质", normalTraits)
      : traitDetailBlock("基础特质", normalTraits) + traitDetailBlock("精锐特质", eliteTraits);
    const talents = op ? (op.talents || []) : [];
    const talentHtml = talents.length ? `<div class="detail-section">
      <div class="section-title"><b>天赋</b><span>${talents.length} 个</span></div>
      ${talents.map(t => `<div class="detail-talent"><b>${esc(t.name)}</b><div class="detail-desc">${nl2br(t.desc || "")}</div></div>`).join("")}
    </div>` : "";
    const skills = op ? (op.skills || []) : [];
    const skillHtml = `<div class="detail-section">
      <div class="section-title"><b>技能</b><span>${skills.length} 个</span></div>
      ${skills.length ? skills.map(s => {
        const type = s.type === "MANUAL" ? "手动触发" : s.type === "AUTO" ? "自动回复" : (s.type || "技能");
        const icon = s.id ? ART.skill(s.id) : "";
        return `<div class="detail-skill">
          <div class="detail-skill-head">
            <span class="detail-skill-icon"><span>${esc((s.name || "?").slice(0, 1))}</span>${icon ? `<img src="${esc(icon)}" alt="" data-remove-on-error="1">` : ""}</span>
            <b>${esc(s.name)}</b>
            <span class="tag ${s.type === "MANUAL" ? "gold" : "blue"}">${esc(type)}</span>
            <span class="detail-skill-meta">消耗 ${s.sp != null ? s.sp : "—"} · 持续 ${s.duration ? s.duration + "s" : "—"}</span>
          </div>
          <div class="detail-desc">${nl2br(s.desc || "")}</div>
        </div>`;
      }).join("") : '<div class="detail-empty">该干员暂无收录的技能资料</div>'}
    </div>`;
    const bio = op ? (op.bio || "") : "";
    const subId = op ? (op.subProfessionId || "") : "";
    const subName = op ? (op.subProfessionName || "") : "";
    const subIcon = subId ? ART.subProfession(subId) : "";
    const subBadge = subName
      ? `<span class="subprof-badge">${subIcon ? `<img src="${esc(subIcon)}" alt="" data-remove-on-error="1">` : ""}${esc(subName)}</span>`
      : "";
    const artSrc = ART.operatorArt(charId);
    const artFallback = ART.operatorFull(charId);
    modalReturn = returnBondId && bondById[returnBondId]
      ? { type: "bond", id: returnBondId, scroll: modal().scrollTop, picked: bondPick ? [...bondPick.set] : [] }
      : null;
    openModal(`<div class="modal-head">
      <div><h2>${esc(name)}</h2><div class="sub">${esc(profession)} ${subBadge}${rarity ? ` · ${rarityBadge(rarity)}` : ""}${op ? ` · ${op.external ? "自选配置" : tierLabel(op.cost)}` : ""}</div></div>
      <button class="modal-close" data-action="close-modal">×</button>
    </div>
    <div class="modal-body op-detail-body">
      <div class="op-detail-layout">
        <aside class="op-detail-left">
          <img src="${esc(artSrc)}" alt="${esc(name)} E2" data-fallback="${esc(artFallback)}" data-remove-on-error="1">
        </aside>
        <section class="op-detail-right">
          <div class="detail-prof-row">
            <span class="detail-prof-main">${esc(profession || "未知职业")}</span>
            ${subBadge}
          </div>
          <div class="detail-bonds">${bondChips || '<span class="detail-empty">无盟约</span>'}</div>
          ${bio ? `<div class="detail-bio">${nl2br(bio)}</div>` : ""}
          ${op && op.classTrait ? `<div class="detail-desc">${nl2br(op.classTrait)}</div>` : ""}
          ${traitHtml}
          ${talentHtml}
          ${skillHtml}
          <div class="modal-actions">
            ${op && op.external ? `<button class="btn" data-action="refresh-custom-op" data-char="${esc(charId)}">从 PRTS 刷新技能 / 天赋</button>` : ""}
            <button class="btn" data-action="close-modal">关闭</button>
          </div>
        </section>
      </div>
    </div>`, "op-detail-modal");
  }

  // ===== strategies =====
  function renderStrategies() {
    const q = vs.search;
    const list = DATA.strategies.filter(s => {
      if (vs.strategyFilter !== "all" && s.type !== vs.strategyFilter) return false;
      return hit(q, s.name, s.desc, s.formula, s.effectName);
    });
    const card = (s) => `<article class="card strategy-card" style="--accent:${s.type === "GENERAL" ? "#ffe24a" : "#5dffa8"}" data-action="open-strategy" data-id="${esc(s.id)}">
      <div class="card-head">
        ${artBox(ART.strategy(s.id), s.name.slice(0, 1), "art-strategy", s.name)}
        <div><h3>${esc(s.name)}</h3><div class="sub">${STRATEGY_TYPE[s.type] || s.type}</div></div>
        <span class="pill ${s.type === "GENERAL" ? "" : "green"}">生命 ${s.hp ?? "—"}</span>
      </div>
      <p class="clamp-3">${nl2br(s.desc)}</p>
      <div class="meta-row"><span class="tag ${s.type === "GENERAL" ? "gold" : "green"}">${STRATEGY_TYPE[s.type] || s.type}</span>${s.skill && s.skill.type ? `<span class="tag red">${esc(s.skill.type)}</span>` : ""}</div>
    </article>`;
    return `<div class="note-bar">策略决定初始目标生命，并提供全局加成。点开可查看完整说明，或直接设为阵容模拟的策略。</div>
      <div class="toolbar">
        <div class="chips">
          <button class="chip ${vs.strategyFilter === "all" ? "active" : ""}" data-action="strategy-filter" data-value="all">全部 ${DATA.strategies.length}</button>
          <button class="chip gold ${vs.strategyFilter === "GENERAL" ? "active" : ""}" data-action="strategy-filter" data-value="GENERAL">泛用策略 ${DATA.strategies.filter(s => s.type === "GENERAL").length}</button>
          <button class="chip ${vs.strategyFilter === "BONDRELEVANT" ? "active" : ""}" data-action="strategy-filter" data-value="BONDRELEVANT">盟约策略 ${DATA.strategies.filter(s => s.type === "BONDRELEVANT").length}</button>
        </div>
        <div class="count-note">显示 ${list.length} 个策略</div>
      </div>
      <div class="grid strategy-grid">${list.map(card).join("")}</div>
      ${!list.length ? '<div class="empty"><b>没有匹配的策略</b>换个关键词试试</div>' : ""}`;
  }

  function openStrategy(id) {
    const s = strategyById[id];
    if (!s) return;
    const skill = s.skill && (s.skill.desc || s.skill.type) ? `<div class="section-title"><b>技能信息</b></div>
      <div class="formula">${esc(s.skill.desc || "")}${s.skill.cost != null ? `<br><span class="small muted">消耗 ${s.skill.cost}${s.skill.type && s.skill.type.includes("SP") ? " SP" : ""}</span>` : ""}</div>` : "";
    openModal(`
      <div class="modal-head">
        ${artBox(ART.strategy(s.id), s.name.slice(0, 1), "art-strategy art-modal", s.name)}
        <div><h2>${esc(s.name)}</h2><div class="sub">${STRATEGY_TYPE[s.type] || s.type} · 初始目标生命 ${s.hp ?? "—"}</div></div>
        <button class="modal-close" data-action="close-modal">×</button>
      </div>
      <div class="modal-body">
        <div class="desc-block">${nl2br(s.desc)}</div>
        ${skill}
        <div class="modal-actions">
          <button class="btn gold" data-action="use-strategy" data-id="${esc(s.id)}">设为模拟策略</button>
          <button class="btn" data-action="close-modal">关闭</button>
        </div>
      </div>`);
  }

  // ===== enemies =====
  function renderEnemies() {
    const tabs = `<div class="toolbar"><div class="chips">
      <button class="chip ${vs.enemyView === "notes" ? "active" : ""}" data-action="enemy-view" data-value="notes">本季调整</button>
      <button class="chip ${vs.enemyView === "boss" ? "active" : ""}" data-action="enemy-view" data-value="boss">领袖生命值</button>
      <button class="chip ${vs.enemyView === "types" ? "active" : ""}" data-action="enemy-view" data-value="types">特训敌人</button>
    </div><div class="count-note">${DATA.enemies.categories.length} 类特训敌人 · ${DATA.enemies.categories.reduce((n, c) => n + c.enemies.length, 0)} 个条目</div></div>`;
    if (vs.enemyView === "notes") return tabs + renderEnemyNotes();
    if (vs.enemyView === "boss") return tabs + renderBosses();
    return tabs + renderEnemyTypes();
  }

  function noteArt(text) {
    const found = Array.from(enemyByName.keys())
      .filter(name => text.includes(name))
      .sort((a, b) => b.length - a.length)[0];
    if (!found) return "";
    const ref = enemyByName.get(found);
    return artBox(ref.kind === "boss" ? ART.boss(ref.id) : ART.enemy(ref.id), found.slice(0, 1), "art-avatar", found);
  }

  function renderEnemyNotes() {
    const q = vs.search;
    const notes = DATA.enemies.notes.filter(n => hit(q, n.text, n.group));
    const groups = {};
    for (const n of notes) (groups[n.group] = groups[n.group] || []).push(n);
    return Object.entries(groups).map(([g, items]) => `<div class="note-group">${esc(g)}</div><div class="note-list">
      ${items.map(n => `<div class="note-item">${noteArt(n.text)}<span class="dot">▸</span><span>${esc(n.text)}</span></div>`).join("")}
    </div>`).join("") + (notes.length ? "" : '<div class="empty"><b>没有匹配的条目</b></div>') +
      `<div class="note-bar" style="margin-top:18px">以上为《卫戍协议·规程》对敌方数值/机制的调整，来源：PRTS Wiki「敌方资料」。领袖生命值请切换到上方表格查看。</div>`;
  }

  function renderBosses() {
    const multi = DATA.modes.filter(m => m.modeType === "MULTI");
    const single = DATA.modes.filter(m => m.modeType === "SINGLE");
    const modes = vs.bossGroup === "multi" ? multi : single;
    const bosses = DATA.enemies.bosses;
    const head = modes.map(m => `<th>${esc(m.name)}${m.code ? `<div class="small muted">${esc(m.code)}</div>` : ""}</th>`).join("");
    const rows = bosses.map(b => `<tr><td><span class="boss-name">${artBox(ART.boss(b.id), b.name.slice(0, 1), "art-avatar", b.name)}<b>${esc(b.name)}</b></span></td>${modes.map(m => {
      const vals = b.blood[m.id] || [];
      if (!vals.length) return "<td>—</td>";
      const std = vals[0] != null ? `<span class="std-hp mono">${num(vals[0])}</span>` : "";
      const hid = vals[1] != null && vs.showHidden ? `<span class="hidden-hp mono">${num(vals[1])}</span>` : "";
      return `<td>${std}${hid}</td>`;
    }).join("")}</tr>`).join("");
    return `<div class="boss-tools">
        <div class="chips">
          <button class="chip ${vs.bossGroup === "multi" ? "active" : ""}" data-action="boss-group" data-value="multi">联机模拟</button>
          <button class="chip ${vs.bossGroup === "single" ? "active" : ""}" data-action="boss-group" data-value="single">单人模拟</button>
        </div>
        <label class="small muted" style="display:flex;align-items:center;gap:6px"><input type="checkbox" ${vs.showHidden ? "checked" : ""} data-change="toggle-hidden"> 显示隐秘核心数值</label>
        <span class="count-note">${bosses.length} 名领袖 · 数值来自游戏数据</span>
      </div>
      <div class="table-wrap"><table><thead><tr><th>敌人</th>${head}</tr></thead><tbody>${rows}</tbody></table></div>
      <div class="note-bar" style="margin-top:12px">单元格第一行为标准数值，红色小字为隐秘核心数值。单人模式包含「极速模拟」与「规程等级 1～20」。</div>`;
  }

  function renderEnemyTypes() {
    const q = vs.search;
    const cats = DATA.enemies.categories;
    const active = cats.find(c => c.type === vs.enemyType) || cats[0];
    const list = (active ? active.enemies : []).filter(e => hit(q, e.name, e.description, (e.abilities || []).join(" "), (e.attachments || []).join(" ")));
    return `<div class="toolbar"><div class="chips">${cats.map(c => `<button class="chip ${c.type === (active && active.type) ? "active" : ""}" data-action="enemy-type" data-value="${esc(c.type)}">${esc(c.name)} ${c.enemies.length}</button>`).join("")}</div>
      <div class="count-note">${active ? esc(active.description) : ""}</div></div>
      <div class="grid enemy-grid">${list.map(e => `<article class="card enemy-card" style="--accent:${e.isSpecial ? "#ff5468" : "#20323d"}">
        <div class="card-head">
          ${artBox(ART.enemy(e.id), e.name.slice(0, 1), "art-enemy", e.name)}
          <div><h3>${esc(e.name)}</h3><div class="sub">${e.isSpecial ? "特训敌人" : "随行敌人"}${e.isInFirstHalf === true ? " · 前半场" : e.isInFirstHalf === false ? " · 后半场" : ""}</div></div>
          ${e.isSpecial ? '<span class="pill red">SPECIAL</span>' : ""}
        </div>
        ${e.description ? `<p class="desc clamp-3">${nl2br(e.description)}</p>` : ""}
        <div class="abilities">${(e.abilities || []).map(a => `<span class="tag">${esc(a)}</span>`).join("")}
          ${(e.damageType || []).map(d => `<span class="tag blue">${DAMAGE_NAME[d] || d}</span>`).join("")}</div>
        ${(e.attachments && e.attachments.length) ? `<div class="meta-row"><span class="small muted">关联：</span>${e.attachments.map(a => `<span class="tag">${esc(a)}</span>`).join("")}</div>` : ""}
      </article>`).join("")}</div>
      ${!list.length ? '<div class="empty"><b>没有匹配的敌人</b></div>' : ""}`;
  }

  // ===== equipment =====
  function renderEquipment() {
    const tiers = ["all", 1, 2, 3, 4, 5, 6];
    const list = DATA.equipment.filter(e => {
      if (vs.equipTier !== "all" && String(e.tier) !== String(vs.equipTier)) return false;
      const fx = (e.variants || []).map(v => v.effect).join(" ");
      return hit(vs.search, e.name, e.bondName, fx, e.flavor, e.fusion ? e.fusion.resultName : "");
    });
    const card = (e) => {
      const base = e.variants[0], adv = e.variants[1];
      return `<article class="card equip-card" style="--accent:#ffe24a" data-action="open-equip" data-id="${esc(e.id)}">
        <div class="card-head">
          ${artBox(ART.equipment(e.id), e.tierLabel || "Ⅰ", "art-equipment", e.name)}
          <div><h3>${esc(e.name)}</h3><div class="sub">${e.tierLabel} 阶装备 · 售价 ${e.cost ?? "—"}${e.bondName ? " · " + esc(e.bondName) : ""}</div></div>
          ${e.bondName ? `<span class="pill">${esc(e.bondName)}</span>` : ""}
        </div>
        <div class="small"><span class="muted">基础：</span>${esc(base ? base.effect : "—")}</div>
        ${adv ? `<div class="small" style="margin-top:3px"><span class="muted">进阶：</span>${esc(adv.effect)}</div>` : ""}
        ${e.fusion ? `<div class="meta-row"><span class="tag gold">可融合 → ${esc(e.fusion.resultName)}</span></div>` : ""}
      </article>`;
    };
    return `<div class="note-bar">装备效果对整备区干员生效，属性加成仅在战斗中生效。同名装备效果可叠加。</div>
      <div class="toolbar">
        <div class="chips">${tiers.map(t => `<button class="chip gold ${String(vs.equipTier) === String(t) ? "active" : ""}" data-action="equip-tier" data-value="${t}">${t === "all" ? "全部" : "ⅠⅡⅢⅣⅤⅥ"[t - 1] + " 阶"}</button>`).join("")}</div>
        <div class="count-note">显示 ${list.length} 件装备</div>
      </div>
      <div class="grid equip-grid">${list.map(card).join("")}</div>
      ${!list.length ? '<div class="empty"><b>没有匹配的装备</b></div>' : ""}`;
  }

  function openEquip(id) {
    const e = equipById[id];
    if (!e) return;
    openModal(`
      <div class="modal-head">
        ${artBox(ART.equipment(e.id), e.tierLabel || "Ⅰ", "art-equipment art-modal", e.name)}
        <div><h2>${esc(e.name)}</h2><div class="sub">${e.tierLabel} 阶装备 · 售价 ${e.cost ?? "—"}${e.bondName ? " · 所属 " + esc(e.bondName) : ""}</div></div>
        <button class="modal-close" data-action="close-modal">×</button>
      </div>
      <div class="modal-body">
        ${(e.variants || []).map((v, i) => `<div class="formula" style="margin-bottom:8px"><b>${i ? "进阶" : "基础"}</b> · 售价 ${v.cost ?? "—"}<br>${esc(v.effect || "—")}</div>`).join("")}
        ${e.fusion ? `<div class="meta-row"><span class="tag gold">融合：${esc(e.fusion.withName)} → ${esc(e.fusion.resultName)}</span></div>` : ""}
        ${e.flavor ? `<div class="section-title"><b>装备描述</b></div><div class="desc-block muted">${nl2br(e.flavor)}</div>` : ""}
        <div class="modal-actions">
          <button class="btn" data-action="close-modal">关闭</button>
        </div>
      </div>`);
  }

  function openMorph(uid) {
    const op = uidOp(uid);
    if (!op) return;
    const current = sim.morph && sim.morph[uid];
    const banned = new Set(sim.banned || []);
    const chip = (b) => `<button class="morph-bond ${current === b.id ? "active" : ""} ${banned.has(b.id) ? "banned" : ""}" data-action="set-morph" data-op="${esc(uid)}" data-bond="${esc(b.id)}" ${banned.has(b.id) ? "disabled" : ""}>
      ${artBox(ART.bond(b.id), b.name.slice(0, 1), "art-bond", b.name)}<span>${esc(b.name)}</span>
    </button>`;
    openModal(`
      <div class="modal-head">
        ${artBox(ART.equipment("chess_item_6_03_e_a"), "变", "art-equipment art-modal", "变形同构体")}
        <div><h2>变形同构体</h2><div class="sub">${esc(op.name)} · 选择额外获得的盟约</div></div>
        <button class="modal-close" data-action="close-modal">×</button>
      </div>
      <div class="modal-body">
        <div class="note-bar">变形同构体让携带者额外获得一个盟约。被 ban 的盟约不可选择；已选择的盟约会参与阵容盟约计数。</div>
        <div class="morph-groups">
          <div class="morph-group"><span class="morph-group-label">核心盟约</span><div class="morph-grid">${DATA.bonds.filter(b => b.type === "SEASON").map(chip).join("")}</div></div>
          <div class="morph-group"><span class="morph-group-label">附加盟约</span><div class="morph-grid">${DATA.bonds.filter(b => b.type !== "SEASON").map(chip).join("")}</div></div>
        </div>
        <div class="modal-actions">
          <button class="btn red" data-action="clear-morph" data-op="${esc(uid)}">取消变形</button>
          <button class="btn" data-action="close-modal">关闭</button>
        </div>
      </div>`);
  }

  // ===== simulator =====
  function deckInstances() {
    return sim.deck.map(uid => { const op = uidOp(uid); return op ? { uid, op } : null; }).filter(Boolean);
  }
  function deckOps() { return deckInstances().map(i => i.op); }
  function boardInstances() { return deckInstances().filter(i => sim.board.includes(i.uid)); }
  function boardOps() { return boardInstances().map(i => i.op); }
  function hasMani() { return !!MANI_BOND_ID && boardInstances().some(i => opBonds(i.op, i.uid).includes(MANI_BOND_ID)); }

  function bondCount(b) {
    const board = boardInstances();
    const all = deckInstances();
    if (b.id === SUNT_BOND_ID) {
      return new Set(board.filter(i => sim.elite.includes(i.uid)).map(i => i.op.charId)).size;
    }
    if (b.id === SOLO_BOND_ID) {
      return new Set(board.filter(i => opBonds(i.op, i.uid).includes(SOLO_BOND_ID)).map(i => i.op.charId)).size;
    }
    const pool = BENCH_BONDS.has(b.id) ? all : board;
    let n = new Set(pool.filter(i => opBonds(i.op, i.uid).includes(b.id)).map(i => i.op.charId)).size;
    if (b.type === "SEASON" && b.id !== MANI_BOND_ID && hasMani()) n += 1;
    return n;
  }
  function bondState(b, count) {
    if (b.id === SOLO_BOND_ID) return count === 1 ? "active" : count > 1 ? "invalid" : "inactive";
    const th = b.thresholds || [];
    if (!th.length) return count > 0 ? "active" : "inactive";
    if (count < th[0]) return "inactive";
    return th.filter(t => count >= t).length >= 2 ? "high" : "active";
  }
  function nextThreshold(b, count) {
    return (b.thresholds || []).find(t => t > count);
  }

  // ---------- layer stacking ----------
  const PHASE_ORDER = ["获得时", "休整期结束", "战斗中", "进入休整期", "战斗开始", "开启技能时", "战斗结束", "休整期开始", "刷新时", "售出时", "其他"];
  const PHASE_LABEL = {
    "休整期结束时": "休整期结束",
    "进入休整期时": "进入休整期",
    "战斗开始时": "战斗开始",
    "战斗结束时": "战斗结束",
    "休整期开始时": "休整期开始",
  };
  const STACK_BOND_RE = /【([^】]+)】/g;

  function traitTargetMode(desc) {
    if (/本干员的特质与其相同/.test(desc)) return "copy";
    if (/获得特质/.test(desc) && /身前一格/.test(desc)) return "grant";
    if (/被召唤/.test(desc)) return "summon";
    if (/身后一格/.test(desc)) return "behind";
    if (/身前一格/.test(desc)) return "front";
    return "";
  }

  function opTargetMode(op, uid) {
    const traits = sim.elite.includes(uid) ? (op.traitsElite || op.traits) : op.traits;
    for (const t of traits || []) {
      const mode = traitTargetMode(t.desc || "");
      if (mode) return mode;
    }
    return "";
  }

  function opTargetAffectsStack(op, uid) {
    const traits = sim.elite.includes(uid) ? (op.traitsElite || op.traits) : op.traits;
    for (const t of traits || []) {
      const desc = t.desc || "";
      if (!traitTargetMode(desc)) continue;
      if (/本干员的特质与其相同|获得特质|被召唤/.test(desc)) return true;
      const parsed = parseStackTrait(t, op);
      if (parsed && (parsed.selfBonds || parsed.targetOnly || parsed.gain != null)) return true;
    }
    return false;
  }

  function parseStackTrait(t, op) {
    const desc = t.desc || "";
    if (!/(?:层数|临时层数)\s*\+\s*|转化\s*\d+\s*层|获得等同于.*层数|叠加等同于.*?至多.*?层|叠加等同于.*?售出价格.*?层/.test(desc)) return null;
    const pm = desc.match(/<([^<>]+)>/);
    let phase = pm ? pm[1] : "其他";
    phase = PHASE_LABEL[phase] || phase;
    const bonds = [];
    for (const m of desc.matchAll(STACK_BOND_RE)) {
      if (bondByName.has(m[1]) && !bonds.includes(m[1])) bonds.push(m[1]);
    }
    const gains = [...desc.matchAll(/(?:层数|临时层数)\s*\+\s*(\d+)/g)].map(m => +m[1]);
    const transferMatch = desc.match(/转化\s*(\d+)\s*层/);
    const capMatch = desc.match(/每(?:回合|场战斗)至多(?:叠加)?\s*(\d+)\s*层/);
    const gain = gains.length ? Math.max(...gains) : null;
    const dynamic = /获得等同于.*层数/.test(desc);
    const scaled = /叠加等同于/.test(desc);
    const sellScale = /叠加等同.*售出价格/.test(desc);
    const sellMul = sellScale && /2倍/.test(desc) ? 2 : 1;
    const rowScale = /同一行每有/.test(desc);
    if (gain == null && !transferMatch && !dynamic && !capMatch && !sellScale) return null;
    return {
      op,
      phase,
      type: t.type,
      bonds,
      gain,
      cap: capMatch ? +capMatch[1] : null,
      transfer: transferMatch ? +transferMatch[1] : null,
      dynamic,
      scaled,
      sellScale,
      sellMul,
      rowScale,
      once: phase === "获得时",
      conversion: !!transferMatch,
      bench: /整备区每|使整备区/.test(desc),
      benchScale: /整备区每(?:有)?(?:一|1)?名干员/.test(desc),
      boardScale: /每有一名存活的我方干员/.test(desc),
      tierScale: /场上每有一名不同阶的【维多利亚】干员/.test(desc),
      positional: /同一行每有|身前一格|身后一格/.test(desc),
      equipScale: /携带装备的干员/.test(desc),
      maxBond: /层数最多的盟约/.test(desc),
      coreAll: /已激活的核心盟约/.test(desc),
      regularAll: /已激活的附加盟约/.test(desc),
      selfBonds: /自身.*已激活的盟约/.test(desc) && !/获得特质/.test(desc),
      granted: /获得特质/.test(desc),
      summoned: /被召唤|召唤/.test(desc),
      targetMode: traitTargetMode(desc),
      targetOnly: !/自身/.test(desc) && /使(?:身前一格|身后一格)干员已激活的盟约/.test(desc),
      firstRefresh: /本回合首次主动刷新/.test(desc),
      temp: /临时层数/.test(desc),
      desc: desc.replace(/^<[^<>]+>/, "").trim(),
    };
  }

  function victoriaTierCount() {
    const vic = bondByName.get("维多利亚");
    if (!vic) return 0;
    return new Set(
      boardInstances()
        .filter(i => opBonds(i.op, i.uid).includes(vic.id))
        .map(i => i.op.cost || 0)
    ).size;
  }

  function activeCoreBondNames() {
    return DATA.bonds
      .filter(b => b.type === "SEASON" && (bondState(b, bondCount(b)) === "active" || bondState(b, bondCount(b)) === "high"))
      .map(b => b.name);
  }
  function activeRegularBondNames() {
    return DATA.bonds
      .filter(b => b.type !== "SEASON" && (bondState(b, bondCount(b)) === "active" || bondState(b, bondCount(b)) === "high"))
      .map(b => b.name);
  }

  function activeOwnBondNames(op, uid) {
    return [...new Set(opBonds(op, uid))]
      .map(id => bondById[id])
      .filter(Boolean)
      .filter(b => {
        const state = bondState(b, bondCount(b));
        return state === "active" || state === "high";
      })
      .map(b => b.name);
  }

  function activationTarget(uid) {
    const targetUid = sim.acts && sim.acts[uid];
    if (!targetUid || targetUid === uid || !sim.deck.includes(targetUid)) return null;
    const op = uidOp(targetUid);
    return op ? { uid: targetUid, op } : null;
  }

  function egirBondActive() {
    const b = EGIR_BOND;
    if (!b) return false;
    const state = bondState(b, bondCount(b));
    return state === "active" || state === "high";
  }
  function devourCapable(op, uid) {
    if (!op || !uid || !sim.deck.includes(uid) || !sim.board.includes(uid)) return false;
    if (!EGIR_BOND_ID || !egirBondActive()) return false;
    if (!opBonds(op, uid).includes(EGIR_BOND_ID)) return false;
    const natural = (op.bonds || []).includes(EGIR_BOND_ID) || (sim.elite.includes(uid) && (op.bondsElite || []).includes(EGIR_BOND_ID));
    if (natural) return true;
    // 通过变形获得的阿戈尔：要求自身本来就拥有特质（自选配置没有特质）。
    return ((op.traits || []).length + (op.traitsElite || []).length) > 0;
  }
  function devourTarget(uid, boardOnly = true) {
    const targetUid = sim.devour && sim.devour[uid];
    if (!targetUid || targetUid === uid || !sim.deck.includes(targetUid)) return null;
    if (boardOnly && !sim.board.includes(targetUid)) return null;
    const op = uidOp(targetUid);
    return op ? { uid: targetUid, op } : null;
  }
  function devourCandidates(uid) {
    // 不同阿戈尔可以选同一名吞噬目标；作为其他干员吞噬来源的干员也可以被选中。
    return boardInstances().filter(i => i.uid !== uid);
  }

  function manualNumber(uid) {
    const value = sim.manual && sim.manual[uid];
    if (value == null) return null;
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.min(999, Math.round(n))) : null;
  }

  function manualInfoFor(op, uid) {
    const traits = sim.elite.includes(uid) ? (op.traitsElite || op.traits) : op.traits;
    const row = (traits || []).find(t => /同一行每有/.test(t.desc || ""));
    if (row) {
      const max = Math.max(1, boardCap());
      const raw = manualNumber(uid);
      return { kind: "row", label: "同一行干员数", unit: "人", min: 0, max, value: raw == null ? 0 : Math.min(max, raw) };
    }
    const sell = (traits || []).find(t => /叠加等同.*售出价格/.test(t.desc || ""));
    if (sell) {
      const parsed = parseStackTrait(sell, op);
      const cap = parsed && parsed.cap != null ? parsed.cap : null;
      const mul = parsed && parsed.sellMul ? parsed.sellMul : 1;
      const raw = manualNumber(uid);
      const targetPrice = /身前一格/.test(sell.desc || "");
      return {
        kind: "price",
        label: targetPrice ? "目标当前售价" : "队伍总售价",
        unit: "价",
        min: 0,
        max: 999,
        value: raw == null ? 0 : Math.min(999, raw),
        mul,
        cap,
      };
    }
    return null;
  }

  function summonBondIds(op, uid) {
    const traits = sim.elite.includes(uid) ? (op.traitsElite || op.traits) : op.traits;
    const ids = new Set();
    for (const t of traits || []) {
      if (!/被召唤/.test(t.desc || "")) continue;
      for (const m of (t.desc || "").matchAll(STACK_BOND_RE)) {
        const b = bondByName.get(m[1]);
        if (b) ids.add(b.id);
      }
    }
    return [...ids];
  }

  function activationCandidates(uid, mode) {
    const others = deckInstances().filter(i => i.uid !== uid);
    if (mode === "summon") {
      const wanted = summonBondIds(uidOp(uid), uid);
      const bench = others.filter(i => !sim.board.includes(i.uid));
      return wanted.length
        ? bench.filter(i => opBonds(i.op, i.uid).some(id => wanted.includes(id)))
        : bench;
    }
    let pool = others.filter(i => sim.board.includes(i.uid));
    if (mode === "copy") {
      pool = pool.filter(i => {
        const traits = sim.elite.includes(i.uid) ? (i.op.traitsElite || i.op.traits) : i.op.traits;
        return (traits || []).some(t => /<休整期结束时>/.test(t.desc || ""));
      });
    }
    return pool;
  }

  const ACT_LABEL = { front: "前方一格", behind: "身后一格", copy: "复制前方特质", grant: "授予前方特质", summon: "被召唤目标", devour: "阿戈尔吞噬" };
  function openActivatePicker(uid) {
    const source = uidOp(uid);
    if (!source) return;
    const mode = opTargetMode(source, uid);
    const manual = manualInfoFor(source, uid);
    const canDevour = devourCapable(source, uid);
    if (!mode && !manual && !canDevour) { toast("该干员没有可操作的叠层特质"); return; }
    const current = activationTarget(uid);
    const currentDevour = canDevour ? devourTarget(uid) : null;
    const candidates = mode ? activationCandidates(uid, mode) : [];
    const devCandidates = canDevour ? devourCandidates(uid) : [];
    const affectsStack = mode ? opTargetAffectsStack(source, uid) : true;
    let hint = "";
    if (manual) {
      if (manual.kind === "row") {
        hint = `输入同一行实际干员数（0–${manual.max}）；每名干员触发一次。`;
      } else if (manual.label === "目标当前售价") {
        hint = `输入前方目标干员当前的售出价格${manual.mul > 1 ? "；精锐特质再 ×2" : ""}，加到自身与目标的已激活盟约。先选目标才会生效。`;
      } else {
        hint = `输入场上所有干员的售出价格合计${manual.mul > 1 ? "；精锐特质再 ×2" : ""}${manual.cap != null ? `，最后受每回合上限 ${manual.cap} 层限制` : ""}。`;
      }
      if (mode && manual.kind !== "price") hint += " 选择前方目标可把目标盟约一起计入。";
    } else if (mode) {
      hint = !affectsStack
        ? "该特质是局内效果，不直接改变叠层估算；选择目标只会记录面向。"
        : mode === "copy"
          ? "选择一名场上的「休整期结束时」特质干员，塞雷娅会复制其特质。"
          : mode === "grant"
            ? "选择一名场上的前方干员，把华法琳的叠层特质授予它。"
            : mode === "summon"
              ? "选择一名整备区目标；被召唤后，它和自身的激活盟约都会计入叠层。"
              : "选择前方/后方的相邻干员；自身与目标的激活盟约都会计入叠层。";
    }
    if (canDevour) {
      const devHint = "阿戈尔盟约已激活：选择一名场上的吞噬目标，战斗开始时按目标阶数叠加【阿戈尔】层数；吞噬目标与特质目标分开保存。不同阿戈尔可以选同一名目标，正在吞噬其他干员的干员也可以被选为吞噬目标。";
      hint = hint ? hint + " " + devHint : devHint;
    }
    const manualField = manual ? `<div class="manual-field">
      <label for="act-manual">${esc(manual.label)}</label>
      <input id="act-manual" type="number" min="${manual.min}" max="${manual.max}" step="1" value="${manual.value}">
      <span class="manual-unit">${esc(manual.unit)}</span>
    </div>` : "";
    const traitItems = candidates.map(i => {
      const bonds = opBonds(i.op, i.uid).map(id => bondName(id)).join(" / ");
      return `<button class="picker-item activate-item ${current && current.uid === i.uid ? "active" : ""}" data-action="pick-activate" data-id="${esc(uid)}" data-target="${esc(i.uid)}">
        ${artBox(ART.operator(i.op.charId), i.op.name.slice(0, 1), "art-avatar", i.op.name)}
        <span class="activate-body"><b>${esc(i.op.name)}</b><span>${esc(bonds || "无盟约")}</span></span>
      </button>`;
    }).join("");
    const devourItems = devCandidates.map(i => {
      const bonds = opBonds(i.op, i.uid).map(id => bondName(id)).join(" / ");
      const gain = Number(i.op.cost) || 0;
      const meta = `${i.op.external ? "自选（阶数未知）" : tierLabel(i.op.cost)} · +${gain} 层${bonds ? " · " + bonds : ""}`;
      return `<button class="picker-item activate-item devour-item ${currentDevour && currentDevour.uid === i.uid ? "active" : ""}" data-action="pick-devour" data-id="${esc(uid)}" data-target="${esc(i.uid)}">
        ${artBox(ART.operator(i.op.charId), i.op.name.slice(0, 1), "art-avatar", i.op.name)}
        <span class="activate-body"><b>${esc(i.op.name)}</b><span>${esc(meta)}</span></span>
      </button>`;
    }).join("");
    const traitSection = mode
      ? `<div class="section-title" style="margin-top:8px"><b>${esc(ACT_LABEL[mode] || mode)}</b><span>特质目标 · 点击选择</span></div>
        ${traitItems ? `<div class="picker-list activate-list">${traitItems}</div>` : '<div class="stack-empty">当前没有可选目标。相邻目标需要先上场；召唤目标需要整备区有对应盟约干员。</div>'}`
      : "";
    const devourSection = canDevour
      ? `<div class="section-title" style="margin-top:12px"><b>阿戈尔吞噬</b><span>按目标阶数叠加【阿戈尔】层数</span></div>
        ${devourItems ? `<div class="picker-list activate-list">${devourItems}</div>` : '<div class="stack-empty">场上没有可选吞噬目标；需要至少一名其他已上场干员。</div>'}`
      : "";
    const subParts = [];
    if (mode) subParts.push(`特质目标：${ACT_LABEL[mode] || mode}`);
    if (canDevour) subParts.push("吞噬目标");
    const subText = subParts.length ? `${subParts.join(" · ")} · 点击选择` : "手动数值 · 输入后保存";
    const canClear = current || currentDevour || manualNumber(uid) != null;
    openModal(`<div class="modal-head">
      <div><h2>激活 · ${esc(source.name)}</h2><div class="sub">${esc(subText)}</div></div>
      <button class="modal-close" data-action="close-modal">×</button>
    </div>
    <div class="modal-body">
      <div class="desc-block">${esc(hint)}</div>
      ${manualField}
      ${traitSection}
      ${devourSection}
      <div class="modal-actions">
        ${manual ? `<button class="btn" data-action="save-manual" data-id="${esc(uid)}">保存数值</button>` : ""}
        ${canClear ? `<button class="btn red" data-action="clear-activate" data-id="${esc(uid)}">清除</button>` : ""}
        <button class="btn" data-action="close-modal">关闭</button>
      </div>
    </div>`);
  }
  function readManualInput() {
    const input = $("#act-manual");
    if (!input) return null;
    const n = Number(input.value);
    return Number.isFinite(n) ? Math.max(0, Math.min(999, Math.round(n))) : 0;
  }
  function saveManual(uid, close = true) {
    let value = readManualInput();
    if (value == null) return null;
    const info = manualInfoFor(uidOp(uid), uid);
    if (info) value = Math.max(info.min, Math.min(info.max, value));
    if (!sim.manual) sim.manual = {};
    sim.manual[uid] = value;
    saveSim();
    if (close) { closeModal(); renderView(); }
    return value;
  }
  function setActivation(uid, targetUid) {
    if (!sim.deck.includes(uid) || !sim.deck.includes(targetUid) || uid === targetUid) return;
    if (!sim.acts) sim.acts = {};
    sim.acts[uid] = targetUid;
    saveManual(uid, false);
    saveSim(); closeModal(); renderView();
    const val = manualNumber(uid);
    const info = manualInfoFor(uidOp(uid), uid);
    toast(`已激活 ${uidOp(uid)?.name || ""} → ${uidOp(targetUid)?.name || ""}${val != null && info ? ` · ${val}${info.unit}` : ""}`);
  }
  function setDevour(uid, targetUid) {
    const op = uidOp(uid);
    if (!op || !sim.deck.includes(uid) || !sim.deck.includes(targetUid) || uid === targetUid) return;
    if (!devourCapable(op, uid)) { toast("阿戈尔盟约未激活，或该干员无法吞噬"); return; }
    if (!sim.board.includes(targetUid)) { toast("吞噬目标需要先上场"); return; }
    if (!sim.devour) sim.devour = {};
    sim.devour[uid] = targetUid;
    saveSim(); closeModal(); renderView();
    const targetOp = uidOp(targetUid);
    toast(`已设置 ${op.name} 吞噬 ${targetOp?.name || ""} · +${Number(targetOp?.cost) || 0} 层【阿戈尔】`);
  }
  function saveManualValue(uid) {
    const value = saveManual(uid, false);
    if (value == null) return;
    closeModal(); renderView();
    const info = manualInfoFor(uidOp(uid), uid);
    toast(`已保存 ${uidOp(uid)?.name || ""}：${value}${info ? info.unit : ""}`);
  }
  function clearActivation(uid) {
    if (sim.acts) delete sim.acts[uid];
    if (sim.devour) delete sim.devour[uid];
    if (sim.manual) delete sim.manual[uid];
    saveSim(); closeModal(); renderView();
    toast("已清除激活 / 吞噬 / 数值");
  }

  function computeStack() {
    const items = [];
    const benchN = benchCount();
    for (const inst of deckInstances()) {
      const op = inst.op;
      const traits = sim.elite.includes(inst.uid) ? (op.traitsElite || op.traits) : op.traits;
      const seenTraits = new Set();
      for (const t of traits || []) {
        const item = parseStackTrait(t, op);
        if (!item || item.once) continue;
        // 同一干员的数据里偶尔会有两条效果完全相同的旧 / 新特质，避免重复计数。
        const key = [item.gain, item.cap, item.transfer, item.bonds.join("|"), item.desc.replace(/<[^<>]+>/g, "").trim()].join("::");
        if (seenTraits.has(key)) continue;
        seenTraits.add(key);
        item.uid = inst.uid;
        item.benchN = item.benchScale ? benchN : 0;
        items.push(item);
      }
    }
    // 激活目标带来的复制 / 授予特质。
    const specialSeen = new Set();
    for (const inst of deckInstances()) {
      const mode = opTargetMode(inst.op, inst.uid);
      const target = activationTarget(inst.uid);
      if (!target) continue;
      const sourceTraits = sim.elite.includes(inst.uid) ? (inst.op.traitsElite || inst.op.traits) : inst.op.traits;
      if (mode === "copy" && sim.board.includes(inst.uid) && sim.board.includes(target.uid)) {
        const targetTraits = sim.elite.includes(target.uid) ? (target.op.traitsElite || target.op.traits) : target.op.traits;
        for (const t of targetTraits || []) {
          if (!/<休整期结束时>/.test(t.desc || "")) continue;
          const copied = parseStackTrait(t, inst.op);
          if (!copied || copied.once || copied.granted || copied.targetMode === "copy") continue;
          const key = ["copy", inst.uid, target.uid, copied.gain, copied.cap, copied.bonds.join("|"), copied.desc].join("::");
          if (specialSeen.has(key)) continue;
          specialSeen.add(key);
          copied.uid = inst.uid;
          copied.copiedFrom = target.op.name;
          copied.desc = `复制自 ${target.op.name}：${copied.desc}`;
          copied.benchN = copied.benchScale ? benchN : 0;
          items.push(copied);
        }
      }
      if (mode === "grant" && sim.board.includes(inst.uid) && sim.board.includes(target.uid)) {
        for (const t of sourceTraits || []) {
          if (!/获得特质/.test(t.desc || "")) continue;
          const quote = (t.desc || "").match(/[“"]([^”"]+)[”"]/);
          if (!quote) continue;
          const granted = parseStackTrait({ desc: quote[1], type: "GRANT" }, target.op);
          if (!granted || granted.once) continue;
          const key = ["grant", inst.uid, target.uid, granted.gain, granted.cap, granted.desc].join("::");
          if (specialSeen.has(key)) continue;
          specialSeen.add(key);
          granted.uid = target.uid;
          granted.op = target.op;
          granted.selfBonds = true;
          granted.granted = false;
          granted.grantedBy = inst.op.name;
          granted.desc = `${inst.op.name} 授予：${granted.desc}`;
          granted.benchN = granted.benchScale ? benchN : 0;
          items.push(granted);
        }
      }
    }
    // 阿戈尔盟约：战斗开始时吞噬身前一格，按被吞噬者阶数叠加【阿戈尔】层数。
    if (egirBondActive()) {
      for (const inst of boardInstances()) {
        if (!devourCapable(inst.op, inst.uid)) continue;
        const target = devourTarget(inst.uid, true);
        const gain = target ? Math.max(0, Number(target.op.cost) || 0) : 0;
        items.push({
          op: inst.op,
          uid: inst.uid,
          phase: "战斗开始",
          type: "BOND",
          bonds: ["阿戈尔"],
          gain,
          desc: target
            ? `吞噬 ${target.op.name}（${target.op.external ? "自选，阶数未知" : tierLabel(target.op.cost)}），叠加 ${gain} 层【阿戈尔】`
            : "战斗开始时吞噬身前一格干员，按被吞噬者阶数叠加【阿戈尔】层数；当前未选择吞噬目标。",
          devour: true,
          targetWanted: true,
        });
      }
    }
    const phaseMap = new Map();
    const perBond = new Map();
    const boardN = boardInstances().length;
    const vicTiers = victoriaTierCount();
    const coreNames = activeCoreBondNames();
    const regularNames = activeRegularBondNames();
    const maxBondPool = DATA.bonds.filter(b => {
      const state = bondState(b, bondCount(b));
      return state === "active" || state === "high";
    });
    const layerOf = (b) => Number((sim.layers && sim.layers[b.id]) || 0);
    const maxLayer = maxBondPool.length ? Math.max(...maxBondPool.map(layerOf)) : 0;
    const topBond = maxBondPool.find(b => layerOf(b) === maxLayer) || null;
    let roundTotal = 0;
    for (const it of items) {
      if (it.devour) {
        const target = devourTarget(it.uid, true);
        it.targetUid = target ? target.uid : "";
        it.targetName = target ? target.op.name : "";
        it.gain = target ? Math.max(0, Number(target.op.cost) || 0) : 0;
        it.amount = it.gain;
        it.bondNames = ["阿戈尔"];
        it.computable = true;
        it.blocked = false;
        it.blockReason = "";
        it.targetWanted = true;
        it.desc = target
          ? `吞噬 ${target.op.name}（${target.op.external ? "自选，阶数未知" : tierLabel(target.op.cost)}），叠加 ${it.gain} 层【阿戈尔】`
          : "战斗开始时吞噬身前一格干员，按被吞噬者阶数叠加【阿戈尔】层数；当前未选择吞噬目标。";
        roundTotal += it.amount;
        perBond.set("阿戈尔", (perBond.get("阿戈尔") || 0) + it.amount);
        if (!phaseMap.has(it.phase)) phaseMap.set(it.phase, { phase: it.phase, items: [], total: 0 });
        const devPhase = phaseMap.get(it.phase);
        devPhase.items.push(it);
        devPhase.total += it.amount;
        continue;
      }
      // 可静态推算的叠层直接累加：固定 +N、场下/场上人数、维多利亚不同阶数。
      // 有「每回合至多 N 层」的直接按上限 N 计算；无上限的按推算值计入。
      // 自身盟约类特质会检索该干员当前激活的全部盟约（含激活的转职盟约）。
      // 获得时的一次性层数、转化、需要站位/装备或动态取最大盟约的不计入。
      const sourceOnBoard = sim.board.includes(it.uid);
      const wantsTarget = it.targetMode === "front" || it.targetMode === "behind" || it.targetMode === "summon" || it.targetOnly;
      let target = wantsTarget ? activationTarget(it.uid) : null;
      if (target) {
        if (it.targetMode === "summon") {
          if (!sourceOnBoard) target = null;
        } else if (!sourceOnBoard || !sim.board.includes(target.uid)) {
          target = null;
        }
      }
      const hasValue = it.gain != null || it.cap != null || it.rowScale || it.sellScale;
      const computable = hasValue && !it.conversion && !it.dynamic && !it.granted && (!it.positional || it.selfBonds || it.targetOnly || it.rowScale);
      const manualVal = manualNumber(it.uid);
      let raw = computable && it.gain != null ? it.gain : 0;
      if (computable && it.benchScale) raw *= benchN;
      if (computable && it.boardScale) raw *= boardN;
      if (computable && it.equipScale) raw *= boardN;
      if (computable && it.tierScale) raw *= vicTiers;
      if (computable && it.rowScale) raw = (it.gain || 0) * Math.min(boardCap(), manualVal ?? 0);
      let bondNames = it.bonds;
      if (it.selfBonds) bondNames = activeOwnBondNames(it.op, it.uid);
      if (it.targetOnly) bondNames = [];
      if (it.maxBond) bondNames = topBond ? [topBond.name] : [];
      if (target) {
        const targetBonds = activeOwnBondNames(target.op, target.uid);
        bondNames = [...new Set([...bondNames, ...targetBonds])];
      }
      if (!bondNames.length && it.coreAll) bondNames = coreNames;
      if (!bondNames.length && it.regularAll) bondNames = regularNames;
      if ((it.coreAll || it.regularAll) && !bondNames.length) raw = 0;
      let amount = computable ? (it.cap != null ? it.cap : raw) : 0;
      if (computable && it.sellScale) {
        let layers = (manualVal ?? 0) * (it.sellMul || 1);
        if (it.cap != null) layers = Math.min(it.cap, layers);
        amount = layers;
      }
      if (it.sellScale && it.targetMode && !target) amount = 0;
      if ((it.selfBonds || it.targetOnly || it.coreAll || it.maxBond) && !bondNames.length) amount = 0;
      it.targetUid = target ? target.uid : "";
      it.targetName = target ? target.op.name : "";
      it.targetWanted = wantsTarget;
      it.maxBondName = it.maxBond ? (topBond ? topBond.name : "") : "";
      it.manualUsed = it.rowScale ? Math.min(boardCap(), manualVal ?? 0) : (it.sellScale ? (manualVal ?? 0) : null);
      it.sellLayers = it.sellScale ? amount : null;
      it.manualSet = manualVal != null;
      it.rawGain = raw;
      it.amount = amount;
      it.computable = computable;
      it.blocked = !computable;
      it.blockReason = it.conversion ? "转化" : it.granted ? "授予" : (it.positional && !it.selfBonds) ? "站位" : (!computable ? "动态" : "");
      it.bondNames = bondNames;
      const bondCount = bondNames.length || 1;
      if (computable) roundTotal += amount * bondCount;
      if (computable) {
        for (const bn of (bondNames.length ? bondNames : ["自身盟约"])) {
          perBond.set(bn, (perBond.get(bn) || 0) + amount);
        }
      }
      if (!phaseMap.has(it.phase)) phaseMap.set(it.phase, { phase: it.phase, items: [], total: 0 });
      const g = phaseMap.get(it.phase);
      g.items.push(it);
      g.total += computable ? amount * bondCount : 0;
    }
    const phases = Array.from(phaseMap.values()).sort((a, b) => {
      const ia = PHASE_ORDER.indexOf(a.phase), ib = PHASE_ORDER.indexOf(b.phase);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    return { items, phases, perBond, roundTotal, boardN, vicTiers };
  }

  function bondChipInner(name) {
    const b = bondByName.get(name);
    return `${b ? artBox(ART.bond(b.id), name.slice(0, 1), "art-bond", name) : ""}${esc(name)}`;
  }

  function renderStackPanel(stack) {
    if (!stack.items.length) {
      return `<section class="panel stack-panel">
        <div class="panel-head"><h2>层数叠加</h2><span class="small muted">按触发阶段</span></div>
        <div class="panel-body"><div class="stack-empty">当前卡组没有可叠加层数的特质</div></div>
      </section>`;
    }
    const bondChips = Array.from(stack.perBond.entries())
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([name, n]) => `<span class="stack-bond">${bondChipInner(name)}<b>+${n}</b></span>`).join("");
    const phaseHtml = stack.phases.map(g => `<div class="stack-phase">
      <div class="stack-phase-head"><span>${esc(g.phase)}</span><b>+${g.total}</b></div>
      ${g.items.map(it => {
        const gainText = it.conversion ? `转化 ${it.transfer}`
          : it.computable ? `+${it.amount}`
          : it.blockReason === "授予" ? "授予"
          : it.blockReason === "站位" ? "需站位"
          : it.blockReason === "装备" ? "装备"
          : "动态";
        const morphIds = [sim.morph && sim.morph[it.uid], it.targetUid && sim.morph && sim.morph[it.targetUid]].filter(Boolean);
        const morphIncluded = morphIds.some(id => bondById[id] && it.bondNames.includes(bondById[id].name));
        const tags = [
          it.selfBonds
            ? `<span class="stack-tag">${it.bondNames.length ? (it.targetUid ? `自身+目标×${it.bondNames.length}` : `自身盟约×${it.bondNames.length}`) : "无激活盟约"}</span>`
            : it.targetOnly
              ? `<span class="stack-tag">${it.targetUid ? `目标盟约×${it.bondNames.length}` : "未选目标"}</span>`
              : "",
          it.targetUid ? `<span class="stack-tag">目标 ${esc(it.targetName)}</span>` : (it.targetWanted && !it.targetOnly ? '<span class="stack-tag">未选目标</span>' : ""),
          it.devour ? '<span class="stack-tag">吞噬</span>' : "",
          it.copiedFrom ? `<span class="stack-tag">复制自 ${esc(it.copiedFrom)}</span>` : "",
          it.grantedBy ? `<span class="stack-tag">${esc(it.grantedBy)}授予</span>` : "",
          morphIncluded ? '<span class="stack-tag">含转职</span>' : "",
          it.selfBonds && it.positional && !it.targetUid ? '<span class="stack-tag">相邻未计</span>' : "",
          it.selfBonds && it.summoned && !it.targetUid ? '<span class="stack-tag">召唤未计</span>' : "",
          it.granted ? '<span class="stack-tag">授予相邻</span>' : "",
          it.benchScale ? `<span class="stack-tag bench">场下×${it.benchN}</span>` : (it.bench ? '<span class="stack-tag bench">整备区</span>' : ""),
          it.boardScale ? `<span class="stack-tag bench">场上×${stack.boardN}</span>` : "",
          it.tierScale ? `<span class="stack-tag bench">维多利亚×${stack.vicTiers}阶</span>` : "",
          it.conversion ? '<span class="stack-tag convert">转化</span>' : "",
          it.positional && !it.selfBonds && !it.targetOnly && !it.rowScale && !it.granted ? '<span class="stack-tag">需站位</span>' : "",
          it.equipScale ? `<span class="stack-tag bench">装备×${stack.boardN}（上限）</span>` : "",
          it.rowScale ? `<span class="stack-tag bench">同行×${it.manualUsed}人</span>` : "",
          it.sellScale ? `<span class="stack-tag">${it.targetMode ? "目标售价" : "队伍总价"} ${it.manualUsed}${it.sellMul > 1 ? `×${it.sellMul}` : ""} → ${it.sellLayers}层</span>` : (it.scaled ? '<span class="stack-tag">售出价</span>' : ""),
          it.maxBond ? `<span class="stack-tag">最高：${esc(it.maxBondName || "无激活盟约")}</span>` : "",
          it.coreAll ? '<span class="stack-tag">核心盟约</span>' : (it.regularAll ? '<span class="stack-tag">附加盟约</span>' : ""),
          it.firstRefresh ? '<span class="stack-tag">首次刷新</span>' : "",
          it.temp ? '<span class="stack-tag">临时</span>' : "",
          it.devour ? '<span class="stack-tag">按目标阶数</span>' : (it.cap != null ? `<span class="stack-tag">上限 ${it.cap}</span>` : (it.computable ? '<span class="stack-tag">无上限</span>' : "")),
        ].join("");
        return `<div class="stack-item">
          ${artBox(ART.operator(it.op.charId), it.op.name.slice(0, 1), "art-avatar", it.op.name)}
          <div class="stack-body">
            <div class="stack-title">${esc(it.op.name)} ${it.bondNames.map(bn => `<span class="stack-bond">${bondChipInner(bn)}</span>`).join("")} ${tags}</div>
            <div class="stack-text">${esc(it.desc)}</div>
          </div>
          <div class="stack-gain">${gainText}</div>
        </div>`;
      }).join("")}
    </div>`).join("");
    return `<section class="panel stack-panel">
      <div class="panel-head"><h2>层数叠加</h2><span class="small muted">按触发阶段</span></div>
      <div class="panel-body">
        <div class="stack-summary">
          <div class="stack-stat"><span>本回合可叠加层数（估算）</span><b>${stack.roundTotal}<small> 层</small></b></div>
          <div class="stack-stat"><span>列出的叠层特质</span><b>${stack.items.length}<small> 条</small></b></div>
        </div>
        ${bondChips ? `<div class="stack-bonds"><span class="small muted">每回合估算</span>${bondChips}</div>` : ""}
        ${phaseHtml}
        <div class="stack-note">本回合总计统计可静态推算的叠层：有「每回合至多 N 层」的直接按上限 N 计入，无上限的按 +N 直接累加；获得时的一次性层数不计入。「自身盟约×N」会检索该干员当前激活的全部盟约，包含已激活的转职盟约。自身＋相邻/召唤类在未选目标时只计自身并标注未计部分，选了目标后会计入目标的激活盟约；塞雷娅复制、华法琳授予按目标特质结算。携带装备的干员数量按上场人数上限估算；「层数最多的盟约」按当前层数最高的盟约计算。罗比菈塔在「激活」里输入同行人数；棘刺输入队伍总售价；旅骨输入前方目标当前售价，必须先选目标。阿戈尔盟约激活时，阿戈尔或转职阿戈尔干员可在「激活」里单独选择吞噬目标，按目标阶数计入【阿戈尔】层数；未选目标时该条按 0 层显示。精锐的 ×2 会自动再乘；棘刺最后受每回合上限限制。转化类仍不计入。被 ban 的盟约仍然可以激活和叠层。</div>
      </div>
    </section>`;
  }

  function renderBanPanel() {
    const banned = new Set(sim.banned || []);
    const chip = (b) => `<button class="ban-chip ${banned.has(b.id) ? "banned" : ""}" data-action="toggle-ban" data-id="${esc(b.id)}" title="${banned.has(b.id) ? "解除 ban" : "ban 这个盟约"}">
      ${artBox(ART.bond(b.id), b.name.slice(0, 1), "art-bond", b.name)}<span>${esc(b.name)}</span>
    </button>`;
    const groups = [
      { label: "核心", type: "SEASON" },
      { label: "附加", type: "REGULAR" },
    ];
    const list = DATA.bonds.filter(b => banned.has(b.id));
    return `<section class="panel ban-panel">
      <div class="panel-head"><h2>BAN 位</h2><span class="small muted">点击盟约切换</span><span class="ban-count">${banned.size}</span></div>
      <div class="panel-body">
        <div class="ban-groups">${groups.map(g => `<div class="ban-group"><span class="ban-group-label">${g.label}</span><div class="ban-grid">${DATA.bonds.filter(b => b.type === g.type).map(chip).join("")}</div></div>`).join("")}</div>
        <div class="ban-list-title">被 ban 的盟约</div>
        <div class="ban-list">${list.length ? list.map(b => `<span class="ban-tag">${artBox(ART.bond(b.id), b.name.slice(0, 1), "art-bond", b.name)}${esc(b.name)}</span>`).join("") : '<span class="muted small">暂无</span>'}</div>
        <div class="ban-rule">规则：核心盟约全部被 ban 的干员不可用；多核心干员只要还有核心未被 ban 就仍可用；只禁附加盟约时，只要还有其他未被禁用的盟约就仍可用。被 ban 的盟约仍然可以激活和叠层，被 ban 只影响干员可用性判定。</div>
      </div>
    </section>`;
  }

  function renderSim() {
    const deck = deckInstances();
    const onBoard = sim.board.length;
    const onBench = benchCount();
    const bcap = boardCap();
    const mode = modeById[sim.mode];
    const modeBondSet = mode && mode.activeBonds && mode.activeBonds.length ? new Set(mode.activeBonds) : null;
    const bannedSet = new Set(sim.banned || []);
    const activeBonds = DATA.bonds.map(b => {
      const count = bondCount(b);
      const modeOpen = !modeBondSet || modeBondSet.has(b.id);
      const banned = bannedSet.has(b.id);
      return { b, count, modeOpen, banned, state: modeOpen ? bondState(b, count) : "unavailable" };
    });
    const activeCount = activeBonds.filter(x => x.state === "active" || x.state === "high").length;
    const openBondCount = DATA.bonds.filter(b => !modeBondSet || modeBondSet.has(b.id)).length;
    const strat = sim.strategy ? strategyById[sim.strategy] : null;
    const stack = computeStack();
    const tierSum = deck.reduce((n, i) => n + (i.op.cost || 0), 0);

    const opCard = (inst) => {
      const uid = inst.uid;
      const o = inst.op;
      const on = sim.board.includes(uid);
      const elite = sim.elite.includes(uid);
      const opBanned = isOpBanned(o);
      const isExt = !!o.external;
      const tierText = isExt ? "自选" : tierLabel(o.cost);
      const actMode = opTargetMode(o, uid);
      const actTarget = activationTarget(uid);
      const manual = manualInfoFor(o, uid);
      const canDevour = devourCapable(o, uid);
      const devTarget = canDevour ? devourTarget(uid) : null;
      const hasControl = !!actMode || !!manual || canDevour;
      const manualVal = manual ? manual.value : null;
      const manualExplicit = manualNumber(uid) != null;
      const showManual = !actTarget && !devTarget && manual && (manualVal > 0 || manualExplicit);
      const devBadge = devTarget ? '<span class="act-devour">噬</span>' : "";
      const actContent = actTarget
        ? `<img class="act-avatar" src="${esc(ART.operator(actTarget.op.charId))}" alt="${esc(actTarget.op.name)}">${devTarget ? devBadge : (manual && (manualVal > 0 || manualExplicit) ? `<span class="act-badge">${manualVal}</span>` : "")}`
        : devTarget
          ? `<img class="act-avatar" src="${esc(ART.operator(devTarget.op.charId))}" alt="${esc(devTarget.op.name)}">${devBadge}`
          : showManual ? `${manualVal}${manual.unit}` : "激活";
      const manualTitle = manual
        ? manual.kind === "price"
          ? `${manual.label}：${manualVal}${manual.unit}${manual.mul > 1 ? ` ×${manual.mul}` : ""}${manual.cap != null ? `，上限 ${manual.cap} 层` : ""}`
          : `${manual.label}：${manualVal}${manual.unit}`
        : "";
      const devTitle = canDevour
        ? devTarget ? `吞噬 ${devTarget.op.name}（${devTarget.op.external ? "自选" : tierLabel(devTarget.op.cost)}）` : "未选择吞噬目标"
        : "";
      const titleParts = [];
      if (actTarget) titleParts.push(`激活目标：${actTarget.op.name}`);
      else if (actMode) titleParts.push(`特质目标：${ACT_LABEL[actMode] || actMode}`);
      if (devTarget) titleParts.push(devTitle);
      else if (canDevour) titleParts.push("未选择吞噬目标");
      if (manual) titleParts.push(manualTitle);
      const hasAnyPick = !!(actTarget || devTarget || manualNumber(uid) != null);
      const actTitle = titleParts.length
        ? `${titleParts.join(" · ")}（点击${hasAnyPick ? "更换" : "选择"}）`
        : "选择特质激活目标";
      const baseBonds = o.bonds || [];
      const morphBond = sim.morph && sim.morph[uid];
      const bondChip = (id, extra = "", compact = false, title = "", label = "") => {
        const b = bondById[id];
        if (!b) return "";
        return `<span class="deck-bond ${b.type === "SEASON" ? "core" : ""} ${bannedSet.has(id) ? "banned" : ""} ${extra} ${compact ? "compact" : ""}" title="${esc(title || b.name)}">${artBox(ART.bond(id), b.name.slice(0, 1), "art-bond", b.name)}<span class="deck-bond-name">${esc(label || b.name)}</span></span>`;
      };
      const bondIds = [...baseBonds, ...(morphBond ? [morphBond] : [])];
      const headBonds = bondIds.slice(0, 2).map(id => bondChip(id, morphBond === id ? "morph" : "")).join("");
      const restBonds = bondIds.slice(2);
      const tailBond = restBonds.length
        ? bondChip(restBonds[0], restBonds[0] === morphBond ? "morph" : "", true,
            restBonds.map(id => bondName(id)).join(" / "),
            restBonds.length > 1 ? `+${restBonds.length}` : "")
        : "";
      const bonds = (headBonds + tailBond) || '<span class="deck-nobond">无盟约</span>';
      return `<article class="deck-card ${on ? "on-board" : "off-board"} ${elite ? "elite" : ""} ${opBanned ? "op-banned" : ""} ${isExt ? "external" : ""}" data-uid="${esc(uid)}" data-op-id="${esc(o.id)}">
        <div class="deck-portrait">
          <img src="${ART.operatorFull(o.charId)}" alt="${esc(o.name)}" data-fallback="${esc(ART.operator(o.charId))}" data-remove-on-error="1">
          <span class="deck-tier ${isExt ? "ext" : ""}">${esc(tierText)}</span>
          <span class="deck-state">${opBanned ? "BAN" : on ? "在场" : "场下"}</span>
          <span class="drag-handle" data-drag="${esc(uid)}" title="拖动排序 / 切换场上场下" role="button" aria-label="拖动排序 / 切换场上场下">⠿</span>
          <button class="deck-morph ${morphBond ? "on" : ""}" data-action="open-morph" data-id="${esc(uid)}" title="变形同构体：额外获得一个盟约">${morphBond ? "变形 ✓" : "变形"}</button>
        </div>
        <div class="deck-body">
          <div class="deck-name-row"><span class="deck-name">${esc(o.name)}</span>${isExt ? '<span class="deck-ext-tag">自选</span>' : ""}<button class="mini-btn danger" data-action="remove-op" data-id="${esc(uid)}" title="移除">×</button></div>
          <div class="deck-bonds ${bondIds.length >= 2 ? "many" : ""}">${bonds}</div>
          <div class="deck-actions">
            ${hasControl
              ? `<button class="mini-btn activate ${actTarget ? "on" : ""}" data-action="open-activate" data-id="${esc(uid)}" title="${actTitle}">${actContent}</button>`
              : '<button class="mini-btn" disabled title="该干员没有可选择目标的特质">激活</button>'}
            <button class="mini-btn elite ${elite ? "on" : ""}" data-action="toggle-elite" data-id="${esc(uid)}">${elite ? "精锐 ✓" : "精锐"}</button>
            <button class="mini-btn" data-action="duplicate-op" data-id="${esc(uid)}" title="再抓一张同名非精锐">再抓</button>
          </div>
        </div>
      </article>`;
    };
    const boardCards = deck.filter(i => sim.board.includes(i.uid)).map(opCard);
    const benchCards = deck.filter(i => !sim.board.includes(i.uid)).map(opCard);

    const shownBonds = activeBonds
      .filter(x => sim.showAllBonds || x.count > 0 || x.state === "active" || x.state === "high" || x.banned)
      .sort((a, b) => {
        const rank = (x) => {
          const active = x.state === "high" || x.state === "active";
          if (active && x.b.type === "SEASON") return x.state === "high" ? 0 : 1;
          if (active) return x.state === "high" ? 2 : 3;
          if (x.banned) return 4;
          if (x.count > 0) return 5;
          return 6;
        };
        return rank(a) - rank(b) || (a.b.id > b.b.id ? 1 : -1);
      });

    const bondRows = shownBonds.map(({ b, count, state, modeOpen, banned }) => {
      const layers = sim.layers[b.id] || 0;
      const th = b.thresholds || [];
      const next = nextThreshold(b, count);
      const progress = th.length ? Math.min(100, count / Math.max(...th) * 100) : 0;
      const stateLabel = state === "unavailable" ? "本模式未开放" : state === "high" ? "强化" : state === "active" ? "已激活" : state === "invalid" ? "失效" : "未激活";
      const hint = state === "inactive" && next ? `再上 ${next - count} 名` : "";
      const reached = state === "high" ? Math.max(...th.filter(t => count >= t)) : (th[0] || "—");
      return `<div class="bond-row ${state === "active" || state === "high" ? "active" : ""} ${state === "high" ? "high" : ""} ${banned ? "banned" : ""} ${!modeOpen ? "unavailable" : ""}" data-bond-row="${esc(b.id)}">
        ${artBox(ART.bond(b.id), b.name.slice(0, 1), "art-bond", b.name)}
        <div class="bond-main">
          <div class="bond-row-head">
            <span class="name">${esc(b.name)}</span>
            <span class="type">${TYPE_NAME[b.type] || b.type}</span>
            ${banned ? '<span class="pill red">BAN</span>' : ""}
            <span class="count">${modeOpen ? `<b>${count}</b> / ${reached}` : `<b>${count}</b>`} ${stateLabel}</span>
          </div>
          <div class="progress"><i style="width:${modeOpen ? progress : 0}%"></i></div>
          <div class="bond-fx" data-fx>${esc(state === "inactive" && hint ? `${b.desc}\n（${hint}）` : renderTemplate(b, layers) || b.desc)}</div>
          ${modeOpen && (state === "active" || state === "high") && b.params && b.params.length ? `<div class="bond-layer">
            <span class="small muted">层数</span>
            <input type="range" min="0" max="999" step="1" value="${layers}" data-input="sim-layer" data-id="${esc(b.id)}">
            <input type="number" min="0" max="999" step="1" value="${layers}" data-input="sim-layer-num" data-id="${esc(b.id)}" aria-label="层数">
          </div>` : ""}
          ${banned ? '<div class="bond-special">该盟约被 BAN，但仍可激活和叠层</div>' : ""}
          ${!modeOpen ? '<div class="bond-special">该盟约在当前模拟模式中不可用</div>' : ""}
          ${b.id === MANI_BOND_ID ? '<div class="bond-special">调和：使场上核心盟约的激活人数 +1</div>' : ""}
          ${b.id === SOLO_BOND_ID ? '<div class="bond-special">独行：场上恰好 1 名时生效，2 名及以上失效</div>' : ""}
          ${b.id === SUNT_BOND_ID ? '<div class="bond-special">绝技：按场上精锐干员数量计算</div>' : ""}
        </div>
      </div>`;
    }).join("");

    return `${renderBanPanel()}
      <div class="sim-toolbar">
        <div class="field"><label>模拟模式</label><button class="select-button mode-select" data-action="open-mode-picker">
          <span class="select-main"><b>${mode ? esc(mode.name) : "选择模式"}</b><span>${mode ? esc(mode.code || "") : ""}</span></span>
          <span class="select-chevron">▾</span>
        </button></div>
        <div class="field"><label>策略报告</label><button class="select-button strategy-select" data-action="open-strategy-picker">
          ${strat ? artBox(ART.strategy(strat.id), strat.name.slice(0, 1), "art-strategy", strat.name) : '<span class="select-none">?</span>'}
          <span class="select-main"><b>${strat ? esc(strat.name) : "不选择策略"}</b><span>${strat ? `生命 ${strat.hp}` : "点击图标选择"}</span></span>
          <span class="select-chevron">▾</span>
        </button></div>
        <div class="field"><label>部署上限</label><button class="hr-doc-toggle ${sim.hrDoc ? "on" : ""}" data-action="toggle-hr-doc" title="人事部文档：最大可部署人数变为 9">${artBox(ART.equipment("chess_item_6_02_e_a"), "档", "art-equipment", "人事部文档")}<b>${sim.hrDoc ? "9" : "8"}</b></button></div>
        <div class="sim-actions">
          <button class="btn" data-action="share-sim">复制分享码</button>
          <button class="btn" data-action="import-sim">导入分享码</button>
          <button class="btn red" data-action="clear-sim">清空</button>
        </div>
      </div>
      ${mode ? `<div class="note-bar">当前模式：<b>${esc(mode.name)}</b>（${esc(mode.code || "")}）· ${esc(mode.desc || "")} · 开放 ${openBondCount} / ${DATA.bonds.length} 个盟约 · 已 ban ${bannedSet.size} 个</div>` : ""}
      <div class="sim-stats">
        <div class="stat"><span>卡组</span><b>${deck.length}<small> / ${totalCap()}</small></b></div>
        <div class="stat"><span>场上</span><b>${onBoard}<small> / ${bcap}</small></b></div>
        <div class="stat"><span>场下</span><b>${onBench}<small> / ${benchCap()}</small></b></div>
        <div class="stat"><span>已激活盟约</span><b>${activeCount}<small> / ${openBondCount}</small></b></div>
        <div class="stat"><span>阶数合计</span><b>${tierSum}<small> 阶</small></b></div>
        <div class="stat"><span>本回合层数</span><b>${stack.roundTotal}<small> 层</small></b></div>
        <div class="stat"><span>初始生命</span><b>${strat ? strat.hp : "—"}<small>${strat ? " 策略" : ""}</small></b></div>
      </div>
      ${strat ? `<div class="strategy-box">
        ${artBox(ART.strategy(strat.id), strat.name.slice(0, 1), "art-strategy", strat.name)}
        <div class="sbody">
          <div class="head"><b>${esc(strat.name)}</b><span class="pill">${STRATEGY_TYPE[strat.type] || strat.type}</span><span class="small muted right">生命 ${strat.hp}</span></div>
          <p>${nl2br(strat.desc)}</p>
        </div>
      </div>` : ""}
      <div class="sim-layout">
        <section class="panel deck-panel">
          <div class="panel-head"><h2>卡组 · 场上 / 场下</h2><span class="small muted">金色＝精锐 · 虚线＝场下</span><button class="btn sm" data-action="open-op-picker">＋ 干员</button></div>
          <div class="panel-body">
            <div class="deck-zone-head"><span>场上</span><b>${onBoard} / ${bcap}</b><span class="small muted">计入盟约人数</span></div>
            <div class="deck-grid" data-zone="board">${boardCards.join("") || '<div class="deck-empty">还没有上场干员，把场下卡片拖到这里</div>'}</div>
            <div class="deck-zone-head"><span>场下</span><b>${onBench} / ${benchCap()}</b><span class="small muted">部分特质会利用场下人数</span></div>
            <div class="deck-grid" data-zone="bench">${benchCards.join("") || '<div class="deck-empty">场下为空，可把场上卡片拖到这里</div>'}</div>
            <div class="small muted" style="margin-top:9px">竖版卡组；拖动左下角 ⠿ 可在场上、场下之间切换并排序。带「自选」标记的是自选配置干员（无特质）。有前 / 后方或复制类特质的干员可用「激活」选择目标；按钮显示目标小头像，没有这类特质时按钮为灰色。被 ban 的盟约仍然可以叠层。</div>
          </div>
        </section>
        <section class="panel bonds-panel">
          <div class="panel-head"><h2>盟约状态</h2><span class="small muted">${activeCount} 个已激活</span>
            <button class="btn sm" data-action="show-all-bonds">${sim.showAllBonds ? "只看相关" : "显示全部 26 个"}</button>
          </div>
          <div class="panel-body"><div class="bond-list">${bondRows || '<div class="empty"><b>卡组还是空的</b>先添加干员，盟约人数会实时计算</div>'}</div>
            <div class="small muted" style="margin-top:10px">计数规则：默认只统计场上干员；远见 / 奇迹 / 投资人可计入整备区；调和为核心盟约 +1；绝技统计精锐干员。</div>
          </div>
        </section>
      </div>
      <div class="sim-lower">
        ${renderStackPanel(stack)}
      </div>`;
  }

  // ---------- modal ----------
  const modal = () => $("#modal");
  let modalReturn = null;
  function openModal(html, cls = "") {
    const m = modal();
    const card = $(".modal-card", m);
    card.className = "modal-card" + (cls ? " " + cls : "");
    card.innerHTML = html;
    m.scrollTop = 0;
    m.classList.add("open");
    m.setAttribute("aria-hidden", "false");
  }
  function closeModal() {
    if (modal().querySelector(".update-modal")) APP_UPDATE.open = false;
    if (modal().querySelector(".gtsp-update-modal")) {
      NATIVE_UPDATE.open = false;
      clearTimeout(NATIVE_UPDATE.timer);
      NATIVE_UPDATE.timer = 0;
    }
    const ret = modalReturn;
    modalReturn = null;
    // 从盟约成员打开干员详情时，关闭详情应回到原来的盟约，而不是退出到列表。
    if (ret && ret.type === "bond" && bondById[ret.id]) {
      openBond(ret.id);
      if (ret.picked && bondPick) {
        ret.picked.forEach(charId => bondPick.set.add(charId));
        refreshBondPickUI();
      }
      modal().scrollTop = ret.scroll || 0;
      return;
    }
    const m = modal();
    m.classList.remove("open");
    m.setAttribute("aria-hidden", "true");
  }
  function openClearConfirm() {
    openModal(`<div class="modal-head">
      <div><h2>清空卡组</h2><div class="sub">会清除卡组、场上 / 场下、BAN、变形和策略</div></div>
      <button class="modal-close" data-action="close-modal">×</button>
    </div>
    <div class="modal-body">
      <div class="desc-block">确定清空当前卡组和策略？此操作不可撤销。</div>
      <div class="modal-actions">
        <button class="btn" data-action="close-modal">取消</button>
        <button class="btn red" data-action="confirm-clear-sim">确认清空</button>
      </div>
    </div>`);
  }

  // ---------- mode / strategy pickers ----------
  function modeTier(m) {
    const d = Number(m.difficulty) || 1;
    if (m.modeType === "MULTI") return Math.max(1, Math.min(4, d));
    if (d >= 15) return 4;
    if (d >= 9) return 3;
    if (d >= 5) return 2;
    return 1;
  }
  function openModePicker() {
    const current = sim.mode;
    const block = (m) => {
      const tier = modeTier(m);
      const diffLabel = m.modeType === "SINGLE" ? `规程 ${m.difficulty}` : m.modeType === "MULTI" ? `难度 ${m.difficulty}` : "教学";
      return `<button class="mode-block tier-${tier} ${m.id === current ? "active" : ""}" data-action="pick-mode" data-id="${esc(m.id)}" title="${esc(m.desc || m.name)}">
        <span class="mode-top"><span class="mode-code">${esc(m.code || "")}</span><span class="mode-diff">${esc(diffLabel)}</span></span>
        <b>${esc(m.name)}</b>
        <span class="mode-desc">${esc(m.desc || "")}</span>
      </button>`;
    };
    const solo = DATA.modes.filter(m => m.modeType !== "MULTI").sort((a, b) => (a.sort || 0) - (b.sort || 0));
    const multi = DATA.modes.filter(m => m.modeType === "MULTI").sort((a, b) => (a.sort || 0) - (b.sort || 0));
    openModal(`
      <div class="modal-head"><div><h2>选择模拟模式</h2><div class="sub">独立模拟与联机模拟分列两侧 · 难度越高颜色越醒目</div></div><button class="modal-close" data-action="close-modal">×</button></div>
      <div class="modal-body">
        <div class="mode-columns">
          <div class="mode-column">
            <div class="mode-column-head"><span>独立模拟</span><b>${solo.length}</b></div>
            <div class="mode-grid">${solo.map(block).join("")}</div>
          </div>
          <div class="mode-column">
            <div class="mode-column-head"><span>联机模拟</span><b>${multi.length}</b></div>
            <div class="mode-grid multi-grid">${multi.map(block).join("")}</div>
          </div>
        </div>
      </div>`);
  }
  function openStrategyPicker() {
    const current = sim.strategy;
    const opt = (s) => `<button class="strategy-option ${s.id === current ? "active" : ""}" data-action="pick-strategy" data-id="${esc(s.id)}" title="${esc(s.desc || s.name)}">
      ${artBox(ART.strategy(s.id), s.name.slice(0, 1), "art-strategy", s.name)}
      <span class="strategy-option-body"><b>${esc(s.name)}</b><span>${STRATEGY_TYPE[s.type] || s.type} · 生命 ${s.hp}</span></span>
    </button>`;
    openModal(`
      <div class="modal-head"><div><h2>选择策略报告</h2><div class="sub">点击图标选择本次模拟使用的策略 · 已选 ${current ? esc(strategyById[current]?.name || "") : "无"}</div></div><button class="modal-close" data-action="close-modal">×</button></div>
      <div class="modal-body">
        <div class="strategy-picker-grid">
          <button class="strategy-option none ${current ? "" : "active"}" data-action="pick-strategy" data-id=""><span class="strategy-none">×</span><span class="strategy-option-body"><b>不选择策略</b><span>使用默认生命值</span></span></button>
          ${DATA.strategies.map(opt).join("")}
        </div>
      </div>`);
  }

  // ---------- operator picker: covenant first ----------
  let pickerState = { step: "bond", bondId: null, q: "" };
  function openOpPicker() {
    pickerState = { step: "bond", bondId: null, q: "" };
    renderOpPicker();
  }
  function renderOpPicker() {
    if (pickerState.step === "bond") return renderBondPicker();
    return renderBondOperators();
  }
  function renderBondPicker() {
    const banned = new Set(sim.banned || []);
    const group = (label, type) => `<div class="bond-picker-group">
      <div class="bond-picker-label">${label}</div>
      <div class="bond-options">${DATA.bonds.filter(b => (type === "SEASON" ? b.type === "SEASON" : b.type !== "SEASON")).map(b => `<button class="bond-option ${banned.has(b.id) ? "banned" : ""}" data-action="picker-bond" data-id="${esc(b.id)}">
        ${artBox(ART.bond(b.id), b.name.slice(0, 1), "art-bond", b.name)}
        <span class="bond-option-name">${esc(b.name)}</span>
        <span class="bond-option-count">${bondCountText(b)} 人</span>
        ${banned.has(b.id) ? '<span class="bond-option-ban">BAN</span>' : ""}
      </button>`).join("")}</div>
    </div>`;
    openModal(`
      <div class="modal-head"><div><h2>添加干员 · 选择盟约</h2><div class="sub">先选盟约，再选该盟约的干员 · 卡组 ${sim.deck.length}/${totalCap()} · 场上 ${sim.board.length}/${boardCap()} · 场下 ${benchCount()}/${benchCap()}</div></div><button class="modal-close" data-action="close-modal">×</button></div>
      <div class="modal-body">
        <div class="note-bar">被 ban 的盟约图标会泛红，点击后仍可查看干员；被 ban 规则判为不可用的干员会标红，但仍可加入卡组。带「自选」标记的是自选配置干员，没有特质。</div>
        ${group("核心盟约", "SEASON")}
        ${group("附加盟约", "REGULAR")}
      </div>`);
  }
  function renderBondOperators() {
    const b = bondById[pickerState.bondId];
    const banned = new Set(sim.banned || []);
    if (!b) {
      pickerState = { step: "bond", bondId: null, q: "" };
      return renderBondPicker();
    }
    const bondBanned = banned.has(b.id);
    const memberIds = new Set((b.members || []).map(m => m.charId));
    const list = DATA.operators
      .filter(o => (memberIds.has(o.charId) || (o.bonds || []).includes(b.id)) && hit(pickerState.q, o.name, ...(o.bonds || []).map(bondName)))
      .sort((a, c) => (a.external ? 1 : 0) - (c.external ? 1 : 0) || (a.cost || 0) - (c.cost || 0) || a.name.localeCompare(c.name, "zh"));
    openModal(`
      <div class="modal-head">
        ${artBox(ART.bond(b.id), b.name.slice(0, 1), "art-bond", b.name)}
        <div><h2>${esc(b.name)} · 选择干员</h2><div class="sub">${TYPE_NAME[b.type] || b.type} · ${bondCountText(b)} 名所属干员（含自选） · 卡组 ${sim.deck.length}/${totalCap()} · 场上 ${sim.board.length}/${boardCap()} · 场下 ${benchCount()}/${benchCap()}</div></div>
        ${bondBanned ? '<span class="pill red">BAN</span>' : ""}
        <button class="modal-close" data-action="close-modal">×</button>
      </div>
      <div class="modal-body">
        ${bondBanned ? '<div class="note-bar" style="border-left-color:var(--red);color:#ffb6be">该盟约已被 ban。按 ban 规则：核心盟约全部被 ban 的干员不可用；多核心干员只要还有核心未被 ban 就仍可用；只禁附加盟约时，只要还有其他未被禁用的盟约就仍可用。被规则判为不可用的干员会标红，但仍可加入卡组作推演。</div>' : '<div class="note-bar">选择该盟约的干员加入卡组；同名干员可以重复添加，重复干员不额外增加盟约人数，但可以分别叠层。</div>'}
        <div class="picker-tools">
          <button class="btn sm" data-action="picker-back">← 返回盟约选择</button>
          <input id="op-search" style="flex:1;min-width:180px;background:var(--bg2);border:1px solid var(--line2);border-radius:2px;padding:8px 10px;font-size:14px" placeholder="在该盟约内搜索干员名" value="${esc(pickerState.q)}">
        </div>
        <div class="picker-list">${list.map(o => {
          const opBanned = isOpBanned(o);
          const selected = sim.deck.filter(uid => uidBase(uid) === o.id).length;
          const metaText = o.external
            ? `自选配置 · ${(o.bonds || []).map(bondName).join(" / ")}`
            : `${tierLabel(o.cost)} · ${(o.bonds || []).map(bondName).join(" / ")}`;
          return `<div class="picker-item ${opBanned ? "op-banned" : ""} ${o.external ? "external" : ""} ${sim.deck.length >= totalCap() ? "disabled" : ""}" data-action="add-op" data-id="${esc(o.id)}">
            ${artBox(ART.operator(o.charId), profChar(o.profession), "art-avatar", o.name)}
            <div><b>${esc(o.name)}${o.external ? ' <span class="picker-ext">自选</span>' : ""}${selected ? ` <span class="picker-count">已选 ${selected}</span>` : ""}${opBanned ? ' <span class="picker-ban">BAN</span>' : ""}</b><span>${esc(metaText)}</span></div>
          </div>`;
        }).join("") || '<div class="empty"><b>该盟约暂无可添加的干员</b></div>'}</div>
      </div>`);
    const inp = $("#op-search");
    if (inp) {
      inp.addEventListener("input", () => { pickerState.q = inp.value; renderOpPicker(); });
      setTimeout(() => { inp.focus(); inp.selectionStart = inp.value.length; }, 30);
    }
  }

  // ---------- state mutations ----------
  function insertOperator(opId) {
    const op = opById[opId];
    if (!op) return false;
    if (sim.deck.length >= totalCap()) {
      toast(`卡组已满（场上 ${boardCap()} + 场下 ${benchCap()}）`);
      return false;
    }
    const uid = newUid(opId);
    if (sim.board.length < boardCap()) {
      sim.board.push(uid);
      sim.deck.splice(sim.board.length - 1, 0, uid);
    } else {
      sim.deck.push(uid);
    }
    return true;
  }
  function addOperator(opId) {
    if (!insertOperator(opId)) return;
    saveSim();
    closeModal();
    toast(`已加入 ${opById[opId].name}`);
    vs.tab = "sim";
    renderChrome(); renderView();
  }
  function addByCharId(charId) {
    const op = opByCharId[charId];
    if (!op) { toast("该干员不在本模式干员池中"); return; }
    addOperator(op.id);
  }
  function duplicateOperator(uid) {
    const op = uidOp(uid);
    if (!op) return;
    if (sim.deck.length >= totalCap()) { toast("没有更多的空位"); return; }
    let onBoard = sim.board.includes(uid);
    if (onBoard && sim.board.length >= boardCap()) onBoard = false;
    if (!onBoard && benchCount() >= benchCap()) onBoard = true;
    if (onBoard && sim.board.length >= boardCap()) { toast("没有更多的空位"); return; }
    if (!onBoard && benchCount() >= benchCap()) { toast("没有更多的空位"); return; }
    const nu = newUid(op.id);
    if (onBoard) {
      sim.board.push(nu);
      sim.deck.splice(sim.board.length - 1, 0, nu);
    } else {
      sim.deck.push(nu);
    }
    saveSim(); renderView();
    toast(`已再抓 ${op.name}（非精锐）`);
  }
  function setBoard(uid, on) {
    if (!sim.deck.includes(uid)) return false;
    const currently = sim.board.includes(uid);
    if (on === currently) return true;
    if (on && sim.board.length >= boardCap()) {
      toast(`场上已满（${boardCap()} 人）`);
      return false;
    }
    if (!on && benchCount() >= benchCap()) {
      toast(`场下已满（${benchCap()} 人）`);
      return false;
    }
    sim.deck = sim.deck.filter(x => x !== uid);
    if (on) {
      sim.board.push(uid);
      sim.deck.splice(sim.board.length - 1, 0, uid);
    } else {
      sim.board = sim.board.filter(x => x !== uid);
      sim.deck.push(uid);
    }
    saveSim();
    renderView();
    return true;
  }
  function toggleBoard(uid) {
    setBoard(uid, !sim.board.includes(uid));
  }
  function setHrDoc(on) {
    if (!on && sim.board.length > 8) {
      if (benchCount() >= benchCap()) {
        toast(`场下已满（${benchCap()} 人），无法关闭人事部文档`);
        return false;
      }
      const uid = sim.board[sim.board.length - 1];
      sim.board.pop();
      sim.deck = sim.deck.filter(x => x !== uid);
      sim.deck.push(uid);
    }
    sim.hrDoc = !!on;
    saveSim();
    renderView();
    return true;
  }
  function toggleElite(uid) {
    const op = uidOp(uid);
    if (!op || !op.eliteId) { toast("该干员没有精锐形态"); return; }
    const i = sim.elite.indexOf(uid);
    if (i >= 0) sim.elite.splice(i, 1); else sim.elite.push(uid);
    saveSim(); renderView();
  }
  function removeOperator(uid) {
    sim.deck = sim.deck.filter(x => x !== uid);
    sim.board = sim.board.filter(x => x !== uid);
    sim.elite = sim.elite.filter(x => x !== uid);
    if (sim.morph) delete sim.morph[uid];
    if (sim.acts) {
      delete sim.acts[uid];
      for (const [key, target] of Object.entries(sim.acts)) if (target === uid) delete sim.acts[key];
    }
    if (sim.manual) delete sim.manual[uid];
    saveSim(); renderView();
  }
  function toggleBan(id) {
    if (!bondById[id]) return;
    if (!sim.banned) sim.banned = [];
    const i = sim.banned.indexOf(id);
    if (i >= 0) sim.banned.splice(i, 1);
    else {
      sim.banned.push(id);
      for (const [opId, bondId] of Object.entries(sim.morph || {})) {
        if (bondId === id) delete sim.morph[opId];
      }
    }
    saveSim(); renderView();
  }
  function setMorph(uid, bondId) {
    if (!uidOp(uid) || !bondById[bondId]) return;
    if (isBanned(bondId)) { toast("该盟约已被 ban，无法变形"); return; }
    if (!sim.morph) sim.morph = {};
    sim.morph[uid] = bondId;
    saveSim(); closeModal(); renderView();
    toast(`已变形为 ${bondById[bondId].name}`);
  }
  function clearMorph(uid) {
    if (sim.morph) delete sim.morph[uid];
    saveSim(); closeModal(); renderView();
  }
  function useBondDeck(id) {
    const b = bondById[id];
    if (!b) return;
    const ops = bondMemberData(b).all.map(x => x.op).filter(Boolean);
    let added = 0;
    for (const op of ops) {
      if (sim.deck.length >= totalCap()) break;
      if (sim.deck.some(uid => uidBase(uid) === op.id)) continue;
      if (insertOperator(op.id)) added++;
    }
    saveSim(); closeModal();
    toast(added ? `已加入 ${added} 名 ${b.name} 干员` : "卡组已满或成员已在卡组中");
    vs.tab = "sim"; renderChrome(); renderView();
  }

  // ---------- share ----------
  const SHARE_PREFIX = "小燕子的阵容分享码：";
  function b64enc(str) { return btoa(unescape(encodeURIComponent(str))); }
  function b64dec(str) { return decodeURIComponent(escape(atob(str))); }
  function b64urlEncode(bytes) {
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function b64urlDecode(str) {
    str = str.replace(/-/g, "+").replace(/_/g, "/");
    while (str.length % 4) str += "=";
    return Uint8Array.from(atob(str), c => c.charCodeAt(0));
  }
  async function deflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function inflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  function compactState() {
    const deck = sim.deck;
    const pos = new Map(deck.map((uid, i) => [uid, i]));
    const mask = (list) => (list || []).reduce((m, uid) => {
      const i = pos.get(uid);
      return i == null ? m : (m | (1 << i));
    }, 0);
    const layers = {};
    for (const [id, v] of Object.entries(sim.layers || {})) {
      const n = Number(v);
      if (bondById[id] && Number.isFinite(n) && n) layers[id] = n;
    }
    const morph = {}, acts = {}, devour = {}, manual = {};
    for (const [uid, bid] of Object.entries(sim.morph || {})) {
      if (pos.has(uid) && bondById[bid]) morph[uid] = bid;
    }
    for (const [uid, target] of Object.entries(sim.acts || {})) {
      if (pos.has(uid) && pos.has(target)) acts[uid] = target;
    }
    for (const [uid, target] of Object.entries(sim.devour || {})) {
      if (pos.has(uid) && pos.has(target)) devour[uid] = target;
    }
    for (const [uid, v] of Object.entries(sim.manual || {})) {
      const n = Number(v);
      if (pos.has(uid) && Number.isFinite(n)) manual[uid] = n;
    }
    return {
      d: deck, b: mask(sim.board), e: mask(sim.elite),
      s: sim.strategy || "", m: sim.mode || "",
      l: layers, x: sim.banned || [], g: morph, a: acts, w: devour, n: manual, h: sim.hrDoc ? 1 : 0,
    };
  }
  function expandCompact(o) {
    const deck = (Array.isArray(o.d) ? o.d : []).filter(uid => typeof uid === "string");
    const fromMask = (m) => deck.filter((_, i) => (Number(m) || 0) & (1 << i));
    return {
      deck,
      board: fromMask(o.b),
      elite: fromMask(o.e),
      strategy: typeof o.s === "string" ? o.s : "",
      mode: typeof o.m === "string" ? o.m : "",
      layers: o.l && typeof o.l === "object" ? o.l : {},
      banned: Array.isArray(o.x) ? o.x : [],
      morph: o.g && typeof o.g === "object" ? o.g : {},
      acts: o.a && typeof o.a === "object" ? o.a : {},
      devour: o.w && typeof o.w === "object" ? o.w : {},
      manual: o.n && typeof o.n === "object" ? o.n : {},
      hrDoc: !!o.h,
    };
  }
  async function shareSim() {
    try {
      const json = JSON.stringify(compactState());
      let code;
      try {
        code = "XY3z" + b64urlEncode(await deflateRaw(new TextEncoder().encode(json)));
      } catch {
        code = "XY3r" + b64urlEncode(new TextEncoder().encode(json));
      }
      const text = SHARE_PREFIX + code;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => toast(`分享码已复制（${text.length} 字符）`), () => prompt("复制以下分享码：", text));
      } else prompt("复制以下分享码：", text);
    } catch { toast("生成分享码失败"); }
  }
  async function importSim() {
    let text = prompt("粘贴小燕子的阵容分享码：");
    if (!text) return;
    text = String(text).trim();
    const m = text.match(/分享码\s*[：:]\s*([\s\S]+)/);
    if (m) text = m[1];
    text = text.replace(/\s+/g, "");
    try {
      let state;
      if (text.startsWith("XY3")) {
        const kind = text[3];
        let bytes = b64urlDecode(text.slice(4));
        if (kind === "z") bytes = await inflateRaw(bytes);
        else if (kind !== "r") throw new Error("unknown codec");
        state = expandCompact(JSON.parse(new TextDecoder().decode(bytes)));
      } else {
        state = JSON.parse(b64dec(text));
      }
      const normalized = normalizeSimState(state);
      normalized.strategy = strategyById[state.strategy] ? state.strategy : "";
      normalized.mode = modeById[state.mode] ? state.mode : "mode_multi_normal";
      normalized.layers = state.layers || {};
      sim = normalized;
      saveSim(); renderView(); toast("分享码已导入");
    } catch { toast("分享码无效"); }
  }

  // ---------- events ----------
  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-action]");
    if (el) {
      const a = el.dataset.action;
      if (a === "close-modal") return closeModal();
      if (a === "open-update") return openUpdatePanel();
      if (a === "gtsp-check-pack") return nativeAction(window.GTSP.checkPack());
      if (a === "gtsp-download-pack") {
        const st = NATIVE_UPDATE.state || {};
        const url = (st.settings && st.settings.packIndexUrl) || (($("#gtsp-pack-url") || {}).value || "").trim();
        if (!url) {
          nativeShowError("还没有配置资源包索引 URL。请展开「更新源设置」填写，或使用「导入本地 zip」。");
          return;
        }
        return confirmPackInstall(() => nativeAction(window.GTSP.downloadPack(url)));
      }
      if (a === "gtsp-share-pack") return openPackShare();
      if (a === "gtsp-import-pack") {
        return confirmPackInstall(() => nativeAction(window.GTSP.importPack()));
      }
      if (a === "gtsp-rollback-pack") {
        if (confirm("确定回退到上一个资源包版本？")) return nativeAction(window.GTSP.rollbackPack());
        return;
      }
      if (a === "gtsp-open-logs") { window.GTSP.openLogs().catch(() => {}); return; }
      if (a === "gtsp-check-app") return nativeAction(window.GTSP.checkAppUpdate());
      if (a === "gtsp-download-app") {
        const st = NATIVE_UPDATE.state || {};
        const au = st.appUpdate || {};
        if ((st.platform || "electron") === "electron" && au.manualUrl) {
          window.GTSP.openExternal(au.manualUrl).catch(e => nativeShowError(String((e && e.message) || e)));
          return;
        }
        return nativeAction(window.GTSP.downloadAppUpdate());
      }
      if (a === "gtsp-install-app") return nativeAction(window.GTSP.installAppUpdate());
      if (a === "gtsp-save-settings") {
        const st = NATIVE_UPDATE.state || {};
        const p = st.platform || window.GTSP.platform || "electron";
        const patch = {
          packIndexUrl: (($("#gtsp-pack-url") || {}).value || "").trim(),
          allowUnsignedLocalPacks: !!($("#gtsp-allow-unsigned") || {}).checked
        };
        const appUrl = (($("#gtsp-app-url") || {}).value || "").trim();
        if (p === "android") patch.androidManifestUrl = appUrl;
        else patch.appUpdateUrl = appUrl;
        return nativeAction(window.GTSP.setSettings(patch));
      }
      if (a === "update-start") return startUpdateFromApp();
      if (a === "update-stop") return stopUpdateFromApp();
      if (a === "update-refresh") return refreshUpdateStatus({ retry: true });
      if (a === "update-reload") return location.reload();
      if (a === "open-bond") return openBond(el.dataset.id);
      if (a === "open-op-detail") return openOperatorDetail(el.dataset.char, el.dataset.bond);
      if (a === "open-import-op") return openImportOperator();
      if (a === "refresh-custom-op") return refreshCustomOperatorDetails(el.dataset.char);
      if (a === "import-toggle-bond") return toggleImportBond(el.dataset.id);
      if (a === "import-search") return searchImportCandidates();
      if (a === "import-select") return selectImportCandidate(el.dataset.charid);
      if (a === "import-back") {
        if (importState) { importState.selected = null; importState.error = ""; importState.status = ""; renderImportModal(); }
        return;
      }
      if (a === "import-confirm") return confirmImportOperator();
      if (a === "open-strategy") return openStrategy(el.dataset.id);
      if (a === "open-equip") return openEquip(el.dataset.id);
      if (a === "bond-filter") { vs.bondFilter = el.dataset.value; return renderView(); }
      if (a === "strategy-filter") { vs.strategyFilter = el.dataset.value; return renderView(); }
      if (a === "equip-tier") { vs.equipTier = el.dataset.value; return renderView(); }
      if (a === "enemy-view") { vs.enemyView = el.dataset.value; return renderView(); }
      if (a === "enemy-type") { vs.enemyType = el.dataset.value; return renderView(); }
      if (a === "boss-group") { vs.bossGroup = el.dataset.value; return renderView(); }
      if (a === "add-op-char") return addByCharId(el.dataset.char);
      if (a === "add-op") return addOperator(el.dataset.id);
      if (a === "open-op-picker") return openOpPicker();
      if (a === "open-mode-picker") return openModePicker();
      if (a === "pick-mode") { sim.mode = el.dataset.id; saveSim(); closeModal(); return renderView(); }
      if (a === "open-strategy-picker") return openStrategyPicker();
      if (a === "pick-strategy") { sim.strategy = el.dataset.id || ""; saveSim(); closeModal(); return renderView(); }
      if (a === "picker-bond") {
        pickerState = { step: "ops", bondId: el.dataset.id, q: "" };
        return renderOpPicker();
      }
      if (a === "picker-back") { pickerState = { step: "bond", bondId: null, q: "" }; return renderOpPicker(); }
      if (a === "open-morph") return openMorph(el.dataset.id);
      if (a === "set-morph") return setMorph(el.dataset.op, el.dataset.bond);
      if (a === "clear-morph") return clearMorph(el.dataset.op);
      if (a === "open-activate") return openActivatePicker(el.dataset.id);
      if (a === "pick-activate") return setActivation(el.dataset.id, el.dataset.target);
      if (a === "pick-devour") return setDevour(el.dataset.id, el.dataset.target);
      if (a === "save-manual") return saveManualValue(el.dataset.id);
      if (a === "clear-activate") return clearActivation(el.dataset.id);
      if (a === "toggle-ban") return toggleBan(el.dataset.id);
      if (a === "toggle-hr-doc") return setHrDoc(!sim.hrDoc);
      if (a === "remove-op") return removeOperator(el.dataset.id);
      if (a === "duplicate-op") return duplicateOperator(el.dataset.id);
      if (a === "toggle-board") return toggleBoard(el.dataset.id);
      if (a === "toggle-elite") return toggleElite(el.dataset.id);
      if (a === "use-strategy") {
        sim.strategy = el.dataset.id; saveSim(); closeModal();
        toast("已设为模拟策略"); vs.tab = "sim"; renderChrome(); return renderView();
      }
      if (a === "use-bond-deck") return useBondDeck(el.dataset.id);
      if (a === "toggle-bond-pick") { e.stopPropagation(); return toggleBondPick(el.dataset.char); }
      if (a === "bond-pick-all") return setBondPickAll(true);
      if (a === "bond-pick-none") return setBondPickAll(false);
      if (a === "add-bond-picked") return addBondPicked();
      if (a === "show-all-bonds") { sim.showAllBonds = !sim.showAllBonds; saveSim(); return renderView(); }
      if (a === "clear-sim") return openClearConfirm();
      if (a === "confirm-clear-sim") {
        closeModal();
        sim = DEFAULT_SIM();
        saveSim();
        renderView();
        toast("已清空卡组和策略");
        return;
      }
      if (a === "share-sim") return shareSim();
      if (a === "import-sim") return importSim();
    }
    if (e.target === modal()) closeModal();
  });

  document.addEventListener("change", (e) => {
    const el = e.target.closest("[data-change]");
    if (!el) return;
    const what = el.dataset.change;
    if (what === "sim-mode") { sim.mode = el.value; saveSim(); renderView(); }
    else if (what === "sim-strategy") { sim.strategy = el.value; saveSim(); renderView(); }
    else if (what === "sim-hr-doc") { if (!setHrDoc(el.checked)) renderView(); }
    else if (what === "toggle-hidden") { vs.showHidden = el.checked; renderView(); }
  });

  document.addEventListener("input", (e) => {
    const el = e.target.closest("[data-input]");
    if (!el) return;
    const id = el.dataset.id;
    const clampLayer = (v) => Math.max(0, Math.min(999, Math.round(Number(v) || 0)));
    if (el.dataset.input === "bond-layer") {
      const b = bondById[id];
      if (!b) return;
      const val = clampLayer(el.value);
      sim.layers[id] = val; saveSim();
      const box = el.closest(".layer-box");
      if (box) {
        const num = $('[data-input="bond-layer-num"]', box); if (num) num.value = val;
      }
      const card = el.closest(".modal-card");
      const d = card && $("[data-formula-desc]", card);
      if (d) d.textContent = renderTemplate(b, val) || b.formula || b.desc;
    } else if (el.dataset.input === "bond-layer-num") {
      if (el.value.trim() === "") return;
      const b = bondById[id];
      if (!b) return;
      const val = clampLayer(el.value);
      sim.layers[id] = val; saveSim();
      const box = el.closest(".layer-box");
      if (box) {
        const range = $('[data-input="bond-layer"]', box); if (range) range.value = val;
      }
      const card = el.closest(".modal-card");
      const d = card && $("[data-formula-desc]", card);
      if (d) d.textContent = renderTemplate(b, val) || b.formula || b.desc;
    } else if (el.dataset.input === "sim-layer") {
      const b = bondById[id];
      if (!b) return;
      const val = clampLayer(el.value);
      sim.layers[id] = val; saveSim();
      const row = el.closest(".bond-row");
      if (row) {
        const num = $('[data-input="sim-layer-num"]', row); if (num) num.value = val;
        const fx = $("[data-fx]", row); if (fx) fx.textContent = renderTemplate(b, val);
      }
    } else if (el.dataset.input === "sim-layer-num") {
      if (el.value.trim() === "") return;
      const b = bondById[id];
      if (!b) return;
      const val = clampLayer(el.value);
      sim.layers[id] = val; saveSim();
      const row = el.closest(".bond-row");
      if (row) {
        const range = $('[data-input="sim-layer"]', row); if (range) range.value = val;
        const fx = $("[data-fx]", row); if (fx) fx.textContent = renderTemplate(b, val);
      }
    }
  });

  document.addEventListener("change", (e) => {
    const el = e.target.closest('[data-input="bond-layer-num"], [data-input="sim-layer-num"]');
    if (!el) return;
    const v = Math.max(0, Math.min(999, Math.round(Number(el.value) || 0)));
    el.value = v;
    const id = el.dataset.id;
    const b = bondById[id];
    if (!b) return;
    sim.layers[id] = v; saveSim();
    const box = el.closest(".layer-box") || el.closest(".bond-row");
    if (!box) return;
    const range = $('[data-input="bond-layer"], [data-input="sim-layer"]', box); if (range) range.value = v;
    const fx = $("[data-fx]", box); if (fx) fx.textContent = renderTemplate(b, v);
    const card = el.closest(".modal-card");
    const fd = card && $("[data-formula-desc]", card);
    if (fd) fd.textContent = renderTemplate(b, v) || b.formula || b.desc;
  });

  // tabs
  $("#tabs").addEventListener("click", (e) => {
    const t = e.target.closest("[data-tab]");
    if (!t) return;
    vs.tab = t.dataset.tab;
    if (location.hash !== "#" + vs.tab) history.replaceState(null, "", "#" + vs.tab);
    renderChrome(); renderView();
  });

  // global search
  const searchInput = $("#global-search");
  searchInput.addEventListener("input", () => {
    vs.search = searchInput.value;
    if (vs.tab === "sim") return;
    renderView();
  });

  // keep the covenant panel bottom aligned with the deck panel
  window.addEventListener("resize", () => {
    if (vs.tab === "sim") requestAnimationFrame(syncSimPanelHeights);
  });

  // keyboard
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && document.activeElement !== searchInput && !["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName)) {
      e.preventDefault(); searchInput.focus(); searchInput.select();
    }
    if (e.key === "Escape") closeModal();
    if ((e.key === " " || e.key === "Enter") && e.target.matches('[data-action="toggle-bond-pick"]')) {
      e.preventDefault();
      toggleBondPick(e.target.dataset.char);
    }
  });

  // ---------- deck drag sorting / board-bench switching (mouse + touch) ----------
  let deckDrag = null;
  document.addEventListener("pointerdown", (e) => {
    const handle = e.target.closest("[data-drag]");
    if (!handle) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const card = handle.closest(".deck-card[data-uid]");
    if (!card) return;
    e.preventDefault();
    const zone = card.closest(".deck-grid")?.dataset.zone || "bench";
    deckDrag = { uid: handle.dataset.drag, card, pointerId: e.pointerId, moved: false, zone, warned: false };
    card.classList.add("dragging");
    document.body.classList.add("dragging-deck");
    try { handle.setPointerCapture(e.pointerId); } catch {}
  }, { passive: false });

  document.addEventListener("pointermove", (e) => {
    if (!deckDrag || e.pointerId !== deckDrag.pointerId) return;
    e.preventDefault();
    const pointIn = (r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    const grids = Array.from(document.querySelectorAll(".deck-grid[data-zone]"));
    const cards = Array.from(document.querySelectorAll(".deck-grid .deck-card[data-uid]")).filter(c => c !== deckDrag.card);
    const targetCard = cards.find(c => pointIn(c.getBoundingClientRect()));
    const targetGrid = targetCard ? targetCard.closest(".deck-grid") : grids.find(g => pointIn(g.getBoundingClientRect()));
    if (!targetGrid) return;
    const targetZone = targetGrid.dataset.zone;
    if (targetZone !== deckDrag.zone) {
      if (targetZone === "board" && sim.board.length >= boardCap() && !sim.board.includes(deckDrag.uid)) {
        if (!deckDrag.warned) { toast(`场上已满（${boardCap()} 人）`); deckDrag.warned = true; }
        return;
      }
      if (targetZone === "bench" && benchCount() >= benchCap() && sim.board.includes(deckDrag.uid)) {
        if (!deckDrag.warned) { toast(`场下已满（${benchCap()} 人）`); deckDrag.warned = true; }
        return;
      }
      if (targetCard) targetCard.parentNode.insertBefore(deckDrag.card, targetCard);
      else targetGrid.appendChild(deckDrag.card);
      deckDrag.zone = targetZone;
      deckDrag.moved = true;
      return;
    }
    if (!targetCard) return;
    const r = targetCard.getBoundingClientRect();
    const after = e.clientX > r.left + r.width / 2;
    deckDrag.card.parentNode.insertBefore(deckDrag.card, after ? targetCard.nextSibling : targetCard);
    deckDrag.moved = true;
  }, { passive: false });

  function endDeckDrag(e) {
    if (!deckDrag || (e && e.pointerId !== deckDrag.pointerId)) return;
    const card = deckDrag.card;
    card.classList.remove("dragging");
    document.body.classList.remove("dragging-deck");
    if (deckDrag.moved) {
      const boardUids = Array.from(document.querySelectorAll('.deck-grid[data-zone="board"] .deck-card[data-uid]')).map(c => c.dataset.uid);
      const benchUids = Array.from(document.querySelectorAll('.deck-grid[data-zone="bench"] .deck-card[data-uid]')).map(c => c.dataset.uid);
      const all = [...boardUids, ...benchUids];
      if (all.length === sim.deck.length && new Set(all).size === all.length &&
          boardUids.length <= boardCap() && benchUids.length <= benchCap()) {
        sim.board = boardUids;
        sim.deck = all;
        saveSim();
        renderView();
        toast("卡组顺序 / 上下场已保存");
      } else {
        renderView();
      }
    }
    deckDrag = null;
  }
  document.addEventListener("pointerup", endDeckDrag);
  document.addEventListener("pointercancel", endDeckDrag);

  // ---------- init ----------
  const hashTab = location.hash.replace("#", "");
  if (["bonds", "strategies", "enemies", "equipment", "sim"].includes(hashTab)) vs.tab = hashTab;
  const qp = new URLSearchParams(location.search);
  if (["bonds", "strategies", "enemies", "equipment", "sim"].includes(qp.get("tab"))) vs.tab = qp.get("tab");
  if (["notes", "boss", "types"].includes(qp.get("enemy"))) vs.enemyView = qp.get("enemy");
  if (["multi", "single"].includes(qp.get("boss"))) vs.bossGroup = qp.get("boss");
  renderChrome();
  renderView();
  // 通过本地服务打开且没有原生桥接时，静默同步旧版更新状态。
  if (location.protocol !== "file:" && !window.GTSP) {
    resolveUpdateApi().then(base => {
      if (base !== null) refreshUpdateStatus({ silent: true });
    });
  }
})();