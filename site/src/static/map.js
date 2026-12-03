// The live session map on the landing page. The page ships a drawn snapshot of the same map
// (src/partials/map-static.html), so with JavaScript off it still shows the free plan's
// settled state. With reduced motion this script draws that settled state and stops.
// The CSP forbids style attributes, so colours are classes and moves use the CSSOM.
(() => {
  const stage = document.getElementById("stage");
  const svg = document.getElementById("map");
  if (!stage || !svg) return;

  const NS = "http://www.w3.org/2000/svg";
  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, attrs = {}, parent) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  };
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const DESC =
    "A laptop runs five coding sessions. boss, in Claude Code, is the lead. It sends work to idle sessions, which wake up, and starts a helper in the background. With Pro, a desktop and a server join through a relay that only carries sealed messages.";

  const CLI = {
    claude: "Claude Code",
    codex: "Codex",
    opencode: "OpenCode",
    agy: "Antigravity",
    grok: "Grok",
  };
  // Ids in /brands.svg
  const LOGO = {
    claude: "claude",
    codex: "codex",
    opencode: "opencode",
    agy: "antigravity",
    grok: "grok",
  };
  const MACH = {
    laptop: { label: "laptop", repo: "~/acme-api", port: [420, 250], pdir: [1, 0] },
    desktop: { label: "desktop", repo: "~/acme-web", port: [0, 150], pdir: [-1, 0] },
    server: { label: "server", repo: "~/acme-api", port: [0, 170], pdir: [-1, 0] },
  };
  const SESS = {
    boss: { m: "laptop", cli: "claude", x: 14, y: 14, w: 168, h: 98, lead: true },
    "api-fix": { m: "laptop", cli: "codex", x: 226, y: 14, w: 180 },
    "login-page": { m: "laptop", cli: "opencode", x: 226, y: 84, w: 180 },
    docs: { m: "laptop", cli: "grok", x: 226, y: 154, w: 180 },
    tests: { m: "laptop", cli: "codex", x: 14, y: 200, w: 168, worker: true },
    web: { m: "desktop", cli: "claude", x: 20, y: 46 },
    "web-1": { m: "desktop", cli: "agy", x: 208, y: 46 },
    ci: { m: "server", cli: "codex", x: 20, y: 70 },
    bench: { m: "server", cli: "opencode", x: 208, y: 70 },
  };
  for (const k in SESS) {
    const s = SESS[k];
    s.w = s.w || 172;
    s.h = s.h || 60;
    s.name = k;
  }
  const full = (k) => `${CLI[SESS[k].cli]} ${k}`;
  const addr = (k) => (SESS[k].m === "laptop" ? k : `${SESS[k].m}:${k}`);

  const LAYOUT = {
    wide: {
      vb: { free: [1200, 500], pro: [1200, 500] },
      mach: {
        free: { laptop: [348, 76, 1.2], desktop: [760, 42, 1], server: [760, 276, 1] },
        pro: { laptop: [40, 128, 1], desktop: [760, 42, 1], server: [760, 276, 1] },
      },
      relay: [610, 284],
      readout: [505, 34],
      wires: {
        laptop: "M460 378C540 378 530 284 610 284",
        desktop: "M610 284C700 284 680 192 760 192",
        server: "M610 284C700 284 680 446 760 446",
      },
    },
    tall: {
      vb: { free: [440, 370], pro: [440, 1060] },
      mach: {
        free: { laptop: [26, 36, 0.92], desktop: [30, 560, 1], server: [30, 840, 1] },
        pro: { laptop: [26, 36, 0.92], desktop: [30, 560, 1], server: [30, 840, 1] },
      },
      relay: [220, 480],
      readout: [282, 446],
      wires: {
        laptop: "M412 266C452 330 220 360 220 434L220 480",
        desktop: "M220 480C60 480 12 520 12 640L12 690C12 705 20 710 30 710",
        server: "M220 480C60 480 12 520 12 640L12 960C12 1000 20 1010 30 1010",
      },
    },
  };

  svg.textContent = "";
  const title = el("title", { id: "mapTitle" }, svg);
  title.textContent = "Live map of Conveno sessions";
  const desc = el("desc", { id: "mapDesc" }, svg);
  desc.textContent = DESC;
  const gA = el("g", {}, svg);
  const gW = el("g", { class: "pro-only fade" }, svg);
  const gR = el("g", { class: "pro-only fade" }, svg);
  const gM = el("g", {}, svg);
  const gP = el("g", {}, svg);
  let layout = innerWidth < 720 ? "tall" : "wide";
  let mode = "free";

  const M = {};
  function drawMachine(key) {
    const m = MACH[key];
    const g = el(
      "g",
      { class: `machine${key === "laptop" ? "" : " pro-only fade"}`, id: `m-${key}` },
      gM,
    );
    const ol = el("g", { class: "outline" }, g);
    if (key === "laptop") {
      el("rect", { x: 0, y: 0, width: 420, height: 290, rx: 10, class: "f-body" }, ol);
      el("path", { d: "M-16 296H436L426 310H-6Z", class: "f-sunken" }, ol);
      el("path", { d: "M184 296V299H236V296", class: "q-s" }, ol);
    } else if (key === "desktop") {
      el("rect", { x: 0, y: 0, width: 400, height: 190, rx: 8, class: "f-body" }, ol);
      el("path", { d: "M188 190L185 224H215L212 190", class: "f-sunken" }, ol);
      el("path", { d: "M156 228H244" }, ol);
    } else {
      el("rect", { x: 0, y: 0, width: 400, height: 200, rx: 6, class: "f-body" }, ol);
      el("path", { d: "M0 40H400" }, ol);
      el("path", { d: "M20 14V27M27 14V27M34 14V27M41 14V27M48 14V27M55 14V27", class: "q-s" }, ol);
      el("circle", { cx: 362, cy: 20, r: 3, class: "f-ok" }, g);
      el("circle", { cx: 375, cy: 20, r: 3, class: "f-ok", opacity: 0.45 }, g);
    }
    const lab = el("text", { x: 0, y: -12, class: "mlabel" }, g);
    el("tspan", { class: "d" }, lab).textContent = m.label;
    el("tspan", { dx: 10 }, lab).textContent = m.repo;
    const [px, py] = m.port;
    el("circle", { cx: px, cy: py, r: 4, class: "f-ground ink-s", "stroke-width": 1.5 }, g);
    M[key] = { g, links: el("g", {}, g), cards: el("g", {}, g), pk: el("g", {}, g) };
  }
  Object.keys(MACH).forEach(drawMachine);

  // Local paths fan out from the lead so links never bunch at a card edge.
  const P = {};
  function localPath(id, m, d, cls = "link") {
    const p = el("path", { d, class: cls }, M[m].links);
    P[id] = { el: p, m };
    return p;
  }
  function anchor(s, from) {
    const cx = s.x + s.w / 2;
    const cy = s.y + s.h / 2;
    if (from[1] < s.y)
      return [
        [cx, s.y],
        [0, -1],
      ];
    if (from[1] > s.y + s.h)
      return [
        [cx, s.y + s.h],
        [0, 1],
      ];
    if (from[0] < s.x)
      return [
        [s.x, cy],
        [-1, 0],
      ];
    return [
      [s.x + s.w, cy],
      [1, 0],
    ];
  }
  const L = SESS.boss;
  const LX = L.x + L.w;
  const MX = (LX + 226) / 2;
  for (const [k, sy] of [
    ["api-fix", 36],
    ["login-page", 58],
    ["docs", 80],
  ]) {
    const s = SESS[k];
    const y = s.y + s.h / 2;
    localPath(`lead>${k}`, "laptop", `M${LX} ${sy}C${MX} ${sy} ${MX} ${y} ${s.x} ${y}`);
  }
  localPath("lead>tests", "laptop", `M98 ${L.y + L.h}V200`, "link spawnline");
  localPath(
    "lead>port",
    "laptop",
    `M${LX} 100C${MX - 6} 100 ${MX - 10} 250 ${MX + 18} 250L416 250`,
  );
  for (const k of ["web", "web-1", "ci", "bench"]) {
    const s = SESS[k];
    const m = MACH[s.m];
    const P0 = m.port;
    const d0 = [-m.pdir[0], -m.pdir[1]];
    const [A, ad] = anchor(s, P0);
    localPath(
      `port>${k}`,
      s.m,
      `M${P0[0]} ${P0[1]}C${P0[0] + d0[0] * 46} ${P0[1] + d0[1] * 46} ${A[0] + ad[0] * 40} ${A[1] + ad[1] * 40} ${A[0]} ${A[1]}`,
    );
  }

  // Session cards.
  const S = {};
  function glyph(g, st) {
    g.textContent = "";
    if (st === "lead") {
      el("path", { d: "M3 -5H-4V5H3", class: "f-none ink-s", "stroke-width": 1.6 }, g);
      el("circle", { cx: 6.5, cy: 0, r: 2.8, class: "f-entry" }, g);
    } else if (st === "busy" || st === "starting") el("circle", { r: 4.2, class: "f-ink" }, g);
    else if (st === "waiting") {
      el("circle", { r: 5, class: "f-none s-stamp", "stroke-width": 1.4 }, g);
      el("circle", { r: 2.2, class: "f-stamp" }, g);
    } else el("circle", { r: 4.2, class: "f-none q-s", "stroke-width": 1.5 }, g);
  }
  function drawCard(k) {
    const s = SESS[k];
    const g = el(
      "g",
      {
        class: `card${s.lead ? " lead" : ""}`,
        transform: `translate(${s.x} ${s.y})`,
        tabindex: 0,
        role: "img",
        "aria-label": `${full(k)}, on the ${s.m}`,
      },
      M[s.m].cards,
    );
    el("rect", { class: "bg", width: s.w, height: s.h, rx: 6 }, g);
    const gl = el("g", { transform: `translate(${s.lead ? 15 : 17} 21)` }, g);
    const rp = el("circle", { class: "ripple", cx: 17, cy: 21, r: 4 }, g);
    const lg = el(
      "svg",
      { class: "brand", "aria-hidden": "true", x: 30, y: 15, width: 12, height: 12 },
      g,
    );
    el("use", { href: `/brands.svg#${LOGO[s.cli]}` }, lg);
    const nm = el("text", { x: 47, y: 25, class: "nm" }, g);
    el("tspan", { class: "c" }, nm).textContent = `${CLI[s.cli]} `;
    el("tspan", { class: "n" }, nm).textContent = k;
    const act = el("text", { x: 12, y: s.lead ? 52 : 46, class: "act" }, g);
    let act2 = null;
    if (s.lead) {
      act2 = el("text", { x: 12, y: 69, class: "act" }, g);
      el("text", { x: 12, y: 87, class: "ltag" }, g).textContent = "lead";
    }
    const prog = el("rect", { class: "prog", x: 1, y: s.h - 3, height: 2, width: 0 }, g);
    S[k] = {
      ...s,
      g,
      gl,
      rp,
      nm,
      act,
      act2,
      prog,
      st: "idle",
      text: "",
      typed: "",
      typeT: 0,
      log: [],
      progT: null,
      progDur: 0,
    };
  }
  Object.keys(SESS).forEach(drawCard);
  // A long name is squeezed to fit its card instead of overflowing it.
  function fitNames() {
    for (const k in S) {
      const s = S[k];
      s.nm.removeAttribute("textLength");
      const max = s.w - 58;
      if (s.nm.getComputedTextLength() > max) {
        s.nm.setAttribute("textLength", max);
        s.nm.setAttribute("lengthAdjust", "spacingAndGlyphs");
      }
    }
  }

  let clock = 0;
  const fmt = (t) => `0:${String(Math.floor(t)).padStart(2, "0")}`;
  function setSt(k, st, text, logMsg) {
    const s = S[k];
    s.st = st;
    glyph(s.gl, st);
    if (text != null) {
      s.text = text;
      s.typeT = clock;
    }
    if (logMsg) s.log.unshift([fmt(clock), logMsg]);
    s.log.length = Math.min(s.log.length, 4);
    s.g.classList.toggle("hidden", st === "hidden");
    if (st === "busy" && !s.lead) {
      s.progT = clock;
      s.progDur = 6 + Math.random() * 4;
    } else if (st !== "busy") s.progT = null;
    if (tipFor === k) showTip(k);
  }
  function flash(k) {
    const g = S[k].g;
    g.classList.add("flash");
    setTimeout(() => g.classList.remove("flash"), 700);
  }
  function wake(k) {
    const s = S[k];
    s.rp.classList.remove("go");
    void s.rp.getBBox();
    s.rp.classList.add("go");
    flash(k);
  }

  // The relay and what it can see.
  let relayLines;
  let relayLog = [];
  function drawRelay() {
    gR.textContent = "";
    gW.textContent = "";
    const Ly = LAYOUT[layout];
    for (const k in Ly.wires) {
      const p = el("path", { d: Ly.wires[k], class: "wire" }, gW);
      P[`w-${k}`] = { el: p, m: null };
    }
    const [cx, cy] = Ly.relay;
    const box = el("g", { transform: `translate(${cx} ${cy})` }, gR);
    const o = el("g", { class: "outline" }, box);
    el("rect", { x: -38, y: -34, width: 76, height: 68, rx: 4, class: "f-ground" }, o);
    el(
      "rect",
      { x: -14, y: -10, width: 28, height: 20, rx: 2, class: "f-none q-s", "stroke-width": 1.5 },
      box,
    );
    el("path", { d: "M-7 0H-1", class: "q-s", "stroke-width": 1.5 }, box);
    el("circle", { cx: 6, cy: 0, r: 3, class: "f-quiet" }, box);
    const t = el("text", { x: 0, y: 56, "text-anchor": "middle", class: "mlabel" }, box);
    el("tspan", { class: "d" }, t).textContent = "relay";
    const [rx, ry] = Ly.readout;
    const rd = el("g", { transform: `translate(${rx} ${ry})` }, gR);
    el("text", { x: 0, y: 14, class: "relay-title" }, rd).textContent = "What the relay sees";
    relayLines = el("g", { transform: `translate(0 ${layout === "wide" ? 62 : 58})` }, rd);
    el("text", { x: 0, y: 32, class: "relay-note" }, rd).textContent =
      layout === "wide" ? "sealed envelopes, nothing inside" : "sealed, unreadable";
    renderRelay();
  }
  const hex = (n) => {
    let s = "";
    for (let i = 0; i < n; i++) s += "0123456789abcdef"[(Math.random() * 16) | 0];
    return s;
  };
  const cipher = (len) => {
    const parts = [];
    for (let i = 0; i < Math.ceil(len / 5); i++) parts.push(hex(4));
    return parts.join(" ").slice(0, len);
  };
  function pushRelay(from, to, bytes, animate = true) {
    relayLog.unshift({ from, to, bytes, hx: cipher(layout === "wide" ? 29 : 19), anim: animate });
    relayLog.length = Math.min(relayLog.length, 3);
    renderRelay();
  }
  function renderRelay() {
    if (!relayLines) return;
    relayLines.textContent = "";
    const wide = layout === "wide";
    relayLog.forEach((r, i) => {
      const g = el(
        "g",
        {
          transform: `translate(0 ${i * (wide ? 38 : 26)})`,
          class: i === 0 && r.anim ? "relay-entry" : "",
          opacity: 1 - i * 0.28,
        },
        relayLines,
      );
      const kb = `${(r.bytes / 1024).toFixed(1)} KB`;
      el("text", { class: "relay-line", y: 0 }, g).textContent = wide
        ? `${r.from} → ${r.to}  ${kb}`
        : `→ ${r.to} ${kb}`;
      if (wide) el("text", { class: "relay-hex", y: 16 }, g).textContent = r.hx;
      r.anim = false;
    });
  }

  // Notes beside the laptop, free plan and wide screens only. Laptop at x348 y76, scale 1.2.
  function drawAnnos() {
    gA.textContent = "";
    if (layout !== "wide") return;
    const free = el("g", { class: "free-only fade" }, gA);
    const tx = (x) => 348 + x * 1.2;
    const ty = (y) => 76 + y * 1.2;
    const note = (x, y, lines, side, tipX, tipY) => {
      const t = el("text", { x, y, class: "anno", "text-anchor": side }, free);
      lines.forEach((l, i) => {
        el("tspan", { x, dy: i ? 19 : 0 }, t).textContent = l;
      });
      const left = side === "end";
      const sx = left ? x + 8 : x - 8;
      const sy = y + 6;
      const dir = left ? 1 : -1;
      el(
        "path",
        {
          d: `M${sx} ${sy}C${sx + dir * 18} ${sy} ${tipX - dir * 16} ${tipY} ${tipX} ${tipY}`,
          class: "anno-arrow",
        },
        free,
      );
      el(
        "path",
        {
          d: `M${tipX - dir * 7} ${tipY - 5}L${tipX} ${tipY}L${tipX - dir * 7} ${tipY + 5}`,
          class: "anno-arrow",
        },
        free,
      );
    };
    note(300, ty(46), ["the lead", "hands out work"], "end", tx(14) - 6, ty(56));
    note(300, ty(218), ["helpers run", "in the background"], "end", tx(14) - 6, ty(230));
    note(904, ty(102), ["idle sessions", "wake up for work"], "start", tx(406) + 6, ty(114));
    note(904, ty(172), ["questions for you", "wait in amber"], "start", tx(406) + 6, ty(184));
  }

  function applyMode(animate) {
    const Ly = LAYOUT[layout];
    stage.classList.toggle("mode-free", mode === "free");
    stage.classList.toggle("mode-pro", mode === "pro");
    const [w, h] = Ly.vb[mode];
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    for (const k in M) {
      const [x, y, sc] = Ly.mach[mode][k];
      const g = M[k].g;
      if (!animate) g.style.transition = "none";
      g.style.transform = `translate(${x}px,${y}px) scale(${sc})`;
      if (!animate) {
        void g.getBoundingClientRect();
        g.style.transition = "";
      }
    }
    for (const b of document.querySelectorAll("[data-mode]"))
      b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
  }
  function build() {
    drawRelay();
    drawAnnos();
    applyMode(false);
  }

  // Messages in flight. Sealed once they leave a machine, opened on the one that receives.
  let packets = [];
  const CAP_BELOW = new Set(["lead>port", "lead>docs"]);
  const segsFor = (route) =>
    route.map(([id, rev]) => ({
      path: P[id].el,
      layer: P[id].m ? M[P[id].m].pk : gP,
      rev: !!rev,
      sealed: !P[id].m,
      id,
    }));
  function send(route, label, opts = {}) {
    const segs = segsFor(route);
    for (const sg of segs) {
      sg.len = sg.path.getTotalLength();
      sg.dur = Math.max(0.55, sg.len / (sg.sealed ? 210 : 150));
    }
    const g = el("g", { class: "pk" });
    const body = el("g", {}, g);
    const cap = el("g", { class: "pk-cap" }, g);
    const cr = el("rect", { height: 18, rx: 3, y: -12 }, cap);
    const ct = el("text", { "text-anchor": "middle", y: 1 }, cap);
    const pk = { segs, i: -1, t0: clock, label, g, body, cap, cr, ct, opts, shown: "", scr: null };
    packets.push(pk);
    enter(pk, 0);
    return pk;
  }
  function setBody(pk, sealed) {
    pk.body.textContent = "";
    pk.g.classList.toggle("sealed", sealed);
    if (sealed) {
      el(
        "rect",
        {
          x: -9,
          y: -7,
          width: 18,
          height: 14,
          rx: 1.5,
          class: "f-ground ink-s",
          "stroke-width": 1.5,
        },
        pk.body,
      );
      el("circle", { cx: 3.5, cy: 0, r: 2.4, class: "f-ink" }, pk.body);
    } else el("rect", { x: -9, y: -3, width: 18, height: 6, rx: 1, class: "f-ink" }, pk.body);
  }
  function enter(pk, i) {
    const prev = pk.segs[i - 1];
    const sg = pk.segs[i];
    pk.i = i;
    pk.segT0 = clock;
    sg.layer.appendChild(pk.g);
    pk.cap.setAttribute(
      "transform",
      `translate(${layout === "tall" && sg.sealed ? -44 : 0} ${CAP_BELOW.has(sg.id) ? 24 : -18})`,
    );
    if (!prev || prev.sealed !== sg.sealed) {
      setBody(pk, sg.sealed);
      pk.scr = { t0: clock, to: sg.sealed ? cipher(Math.min(pk.label.length, 20)) : pk.label };
      if (sg.sealed && pk.opts.onSeal) pk.opts.onSeal();
      if (!sg.sealed && prev && pk.opts.onOpen) pk.opts.onOpen();
    }
    if (prev?.sealed && sg.sealed && pk.opts.onRelay) pk.opts.onRelay();
    if (sg.path.classList.contains("link")) sg.path.classList.add("hot");
  }
  const CH = "abcdef0123456789";
  function stepPackets() {
    packets = packets.filter((pk) => {
      let sg = pk.segs[pk.i];
      let u = (clock - pk.segT0) / sg.dur;
      if (u >= 1) {
        if (sg.path.classList.contains("link")) sg.path.classList.remove("hot");
        if (pk.i + 1 < pk.segs.length) {
          enter(pk, pk.i + 1);
          sg = pk.segs[pk.i];
          u = 0;
        } else {
          pk.g.remove();
          pk.opts.onArrive?.();
          return false;
        }
      }
      const e = u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
      const ee = pk.segs.length > 1 ? (pk.i === 0 ? u * u * (3 - 2 * u) * 0.5 + u * 0.5 : u) : e;
      const pt = sg.path.getPointAtLength((sg.rev ? 1 - ee : ee) * sg.len);
      pk.g.setAttribute("transform", `translate(${pt.x.toFixed(1)} ${pt.y.toFixed(1)})`);
      if (pk.scr) {
        const k = Math.min(1, (clock - pk.scr.t0) / 0.45);
        const to = pk.scr.to;
        let s = "";
        for (let j = 0; j < to.length; j++)
          s += j < k * to.length ? to[j] : to[j] === " " ? " " : CH[(Math.random() * 16) | 0];
        if (s !== pk.shown) {
          pk.ct.textContent = s;
          pk.shown = s;
          const w = pk.ct.getComputedTextLength() + 14;
          pk.cr.setAttribute("width", w);
          pk.cr.setAttribute("x", -w / 2);
        }
        if (k >= 1) pk.scr = null;
      }
      return true;
    });
  }

  // Typing and progress bars on the cards.
  function stepCards() {
    for (const k in S) {
      const s = S[k];
      const n = Math.min(s.text.length, Math.floor((clock - s.typeT) * 38));
      const shown = s.text.slice(0, n);
      if (shown !== s.typed) {
        s.typed = shown;
        if (s.lead) {
          const [a, b = ""] = shown.split("\n");
          s.act.textContent = a;
          s.act2.textContent = b;
        } else s.act.textContent = shown;
      }
      const w = s.progT == null ? 0 : Math.min(1, (clock - s.progT) / s.progDur) * (s.w - 2);
      s.prog.setAttribute("width", w.toFixed(1));
    }
  }

  // Narration: one short line at a time.
  const narr = $("#narr");
  const say = (h) => {
    narr.innerHTML = h;
  };
  const b = (t) => `<b>${t}</b>`;

  let out = 0;
  const leadText = (l) => `${l}\ntasks out: ${out}`;
  function reset() {
    for (const p of packets) p.g.remove();
    packets = [];
    for (const p of document.querySelectorAll(".link.hot")) p.classList.remove("hot");
    out = 0;
    relayLog = [];
    pushRelay("server", "laptop", 2210, false);
    pushRelay("laptop", "desktop", 980, false);
    setSt("boss", "lead", leadText("planning the auth work"));
    setSt("api-fix", "idle", "idle");
    setSt("login-page", "idle", "idle");
    setSt("docs", "busy", "writing the auth guide");
    setSt("tests", "hidden", "");
    P["lead>tests"].el.classList.add("off");
    setSt("web", "idle", "idle");
    setSt("web-1", "busy", "redoing the nav");
    setSt("ci", "busy", "running CI");
    setSt("bench", "idle", "idle");
    for (const k in S) {
      S[k].log = [];
      S[k].typed = "\u0000";
      S[k].typeT = -99;
    }
    S.boss.log = [["0:00", "became the lead"]];
    S.docs.log = [["0:00", "working on the auth guide"]];
    S["web-1"].log = [["0:00", "working on the nav"]];
    S.ci.log = [["0:00", "running CI"]];
    say(`${b("boss")} is the lead. It splits up the auth work.`);
  }
  function task(to, label, after) {
    out++;
    setSt("boss", "lead", leadText(`→ ${to}`));
    S.boss.log.unshift([fmt(clock), `sent "${label}" to ${to}`]);
    send([[`lead>${to}`]], label, {
      onArrive: () => {
        wake(to);
        setSt(to, "busy", label, `task from boss: ${label}`);
        after?.();
      },
    });
  }
  function reply(from, label, after) {
    send([[`lead>${from}`, true]], label, {
      onArrive: () => {
        flash("boss");
        out = Math.max(0, out - 1);
        setSt("boss", "lead", leadText(`← ${label}`));
        S.boss.log.unshift([fmt(clock), `${from}: ${label}`]);
        after?.();
      },
    });
  }
  function remoteTask(to, label, bytes) {
    const dev = SESS[to].m;
    const a = addr(to);
    out++;
    setSt("boss", "lead", leadText(`→ ${a}`));
    S.boss.log.unshift([fmt(clock), `sent "${label}" to ${a}`]);
    say(`${b("boss")} sends work to the ${dev}. It's sealed before it leaves.`);
    send([["lead>port"], ["w-laptop"], [`w-${dev}`], [`port>${to}`]], label, {
      onRelay: () => {
        pushRelay("laptop", dev, bytes);
        say("The relay passes it on. It can't open it.");
      },
      onOpen: () => say(`Opened on the ${dev}. Only your machines hold the keys.`),
      onArrive: () => {
        wake(to);
        setSt(to, "busy", label, `task from boss: ${label}`);
        say(`${b(to)} was idle. It wakes up like a local one.`);
      },
    });
  }
  function remoteReply(from, label, bytes) {
    const dev = SESS[from].m;
    say(`The ${dev} reports back, sealed the whole way.`);
    send(
      [
        [`port>${from}`, true],
        [`w-${dev}`, true],
        ["w-laptop", true],
        ["lead>port", true],
      ],
      label,
      {
        onRelay: () => pushRelay(dev, "laptop", bytes),
        onArrive: () => {
          flash("boss");
          setSt("boss", "lead", leadText(`← ${label}`));
          S.boss.log.unshift([fmt(clock), `${addr(from)}: ${label}`]);
          setSt(from, "idle", "idle", `sent "${label}" to the lead`);
        },
      },
    );
  }
  function spawnWorker() {
    setSt("boss", "lead", leadText("starting a helper"));
    S.boss.log.unshift([fmt(clock), "started tests (Codex)"]);
    say(`${b("boss")} starts a helper called ${b("tests")}.`);
    P["lead>tests"].el.classList.remove("off");
    const s = S.tests;
    s.g.classList.remove("hidden");
    s.g.classList.add("spawning", "spawned");
    setSt("tests", "starting", "starting…", "started by boss");
    setTimeout(() => {
      s.g.classList.remove("spawning");
      out++;
      wake("tests");
      setSt("tests", "busy", "run the auth tests", "first task: run the auth tests");
      setSt("boss", "lead", leadText("waiting on work"));
    }, 900);
  }

  const SCRIPT = {
    free: {
      len: 17,
      ev: [
        [
          1.0,
          () => {
            say(`${b("boss")} sends a task to ${b("api-fix")}.`);
            task("api-fix", "rotate refresh tokens", () =>
              say(`${b("api-fix")} was idle. Now it's working.`),
            );
          },
        ],
        [
          3.2,
          () => {
            say(`The next task goes to ${b("login-page")}.`);
            task("login-page", "update the login form", () =>
              say(`${b("login-page")} wakes up too. Nobody typed a thing.`),
            );
          },
        ],
        [5.4, spawnWorker],
        [
          8.0,
          () => {
            setSt("docs", "waiting", "asks: keep cookie name?", "asked you: keep the cookie name?");
            say(`${b("docs")} has a question for you. It waits in amber.`);
          },
        ],
        [
          9.8,
          () => {
            say(`${b("api-fix")} reports back.`);
            reply("api-fix", "done, 3 files", () => {
              setSt("api-fix", "idle", "idle", 'sent "done, 3 files" to the lead');
              say(`${b("api-fix")} is done and goes idle.`);
            });
          },
        ],
        [
          12.0,
          () =>
            reply("tests", "14 passed", () => {
              setSt("tests", "idle", "idle, ready for more", 'sent "14 passed" to the lead');
              say(`${b("tests")}: 14 passed. It stays ready for more.`);
            }),
        ],
        [
          14.0,
          () => {
            setSt("login-page", "idle", "idle", "finished the login form");
            setSt("boss", "lead", leadText("reviewing the changes"));
            say("Everyone's caught up.");
          },
        ],
      ],
    },
    pro: {
      len: 20,
      ev: [
        [
          1.0,
          () => {
            say(`${b("boss")} sends a task to ${b("api-fix")} on the laptop.`);
            task("api-fix", "rotate refresh tokens", () =>
              say(`${b("api-fix")} was idle. Now it's working.`),
            );
          },
        ],
        [3.0, () => remoteTask("web", "build refresh UI", 1460)],
        [7.4, () => remoteReply("ci", "CI green on auth", 2210)],
        [10.6, () => remoteTask("bench", "bench token refresh", 1320)],
        [
          14.4,
          () => {
            say(`${b("api-fix")} reports back.`);
            reply("api-fix", "done, 3 files", () => {
              setSt("api-fix", "idle", "idle", 'sent "done, 3 files" to the lead');
              say("Three machines, one meeting. The relay only saw sealed envelopes.");
            });
          },
        ],
      ],
    },
  };

  let last = null;
  let playing = !reduce;
  let fired = 0;
  let visible = true;
  function restart() {
    clock = 0;
    fired = 0;
    reset();
  }
  function tick(now) {
    if (last == null) last = now;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (playing && visible) {
      clock += dt;
      const sc = SCRIPT[mode];
      while (fired < sc.ev.length && sc.ev[fired][0] <= clock) sc.ev[fired++][1]();
      if (clock >= sc.len) restart();
      stepPackets();
    }
    stepCards();
    requestAnimationFrame(tick);
  }

  // The settled state: shown with reduced motion, and the source of the no-JS snapshot.
  function staticState() {
    reset();
    clock = 30;
    setSt("api-fix", "busy", "rotate refresh tokens", "task from boss");
    setSt("login-page", "busy", "update the login form", "task from boss");
    P["lead>tests"].el.classList.remove("off");
    setSt("tests", "busy", "run the auth tests", "started by boss");
    setSt("docs", "waiting", "asks: keep cookie name?", "asked you a question");
    out = 3;
    setSt("boss", "lead", leadText("waiting on work"));
    if (mode === "pro") {
      setSt("web", "busy", "build refresh UI", "task from boss");
      setSt("bench", "busy", "bench token refresh", "task from boss");
    }
    for (const k in S) {
      S[k].typeT = -99;
      S[k].progT = null;
    }
    say(
      mode === "free"
        ? `${b("boss")} handed out work and started a helper. ${b("docs")} is waiting on you.`
        : `${b("boss")} reaches the desktop and the server through the relay.`,
    );
  }

  for (const btn of document.querySelectorAll("[data-mode]")) {
    btn.addEventListener("click", () => {
      if (mode === btn.dataset.mode) return;
      mode = btn.dataset.mode;
      hideTip();
      applyMode(true);
      if (reduce) staticState();
      else restart();
    });
  }
  const pauseBtn = $("#pause");
  const pauseGlyph = $("#pauseGlyph");
  pauseBtn.addEventListener("click", () => {
    playing = !playing;
    stage.classList.toggle("paused", !playing);
    pauseBtn.setAttribute("aria-label", playing ? "Pause the map" : "Play the map");
    pauseGlyph.setAttribute("d", playing ? "M3 2h3v10H3zM8 2h3v10H8z" : "M4 2l8 5-8 5z");
  });
  if (reduce) pauseBtn.hidden = true;
  new IntersectionObserver((es) => {
    for (const e of es) visible = e.isIntersecting;
  }).observe(stage);
  document.addEventListener("visibilitychange", () => {
    last = null;
  });

  // Tooltip, always kept inside the map area.
  const tip = $("#tip");
  let tipFor = null;
  const WORDS = {
    lead: "Lead. Hands out the work.",
    busy: "Working",
    idle: "Idle. Wakes up when work arrives.",
    waiting: "Waiting on you",
    starting: "Starting",
    hidden: "",
  };
  function showTip(k) {
    const s = S[k];
    tipFor = k;
    const gl = `<svg width="14" height="14" viewBox="-7 -7 14 14" aria-hidden="true">${s.gl.innerHTML}</svg>`;
    const log = s.log.length
      ? `<ol>${s.log
          .slice(0, 3)
          .map(([t, m]) => `<li><b>${t}</b> ${m}</li>`)
          .join("")}</ol>`
      : "";
    tip.innerHTML = `<p class="tip-h"><svg class="brand" viewBox="0 0 24 24" aria-hidden="true"><use href="/brands.svg#${LOGO[s.cli]}"/></svg><span>${CLI[s.cli]}</span> ${k}</p><p class="meta">On the ${s.m}${s.worker ? ", a helper in the background" : ""}</p>
<div class="st">${gl}${WORDS[s.st]}</div><div class="now">${s.text.replace("\n", "<br>")}</div>${log}`;
    const r = s.g.getBoundingClientRect();
    const sr = stage.getBoundingClientRect();
    const mr = svg.getBoundingClientRect();
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    const maxY = mr.bottom - sr.top - th - 8;
    const maxX = sr.width - tw - 8;
    let x = r.right - sr.left + 12;
    let y = r.top - sr.top;
    if (x > maxX) x = r.left - sr.left - tw - 12;
    if (x < 8) {
      x = Math.min(maxX, Math.max(8, r.left - sr.left));
      y = r.bottom - sr.top + 8;
      if (y > maxY) y = r.top - sr.top - th - 8;
    }
    tip.style.left = `${Math.max(8, Math.min(maxX, x))}px`;
    tip.style.top = `${Math.max(8, Math.min(maxY, y))}px`;
    tip.classList.add("on");
  }
  function hideTip() {
    tipFor = null;
    tip.classList.remove("on");
  }
  for (const k in S) {
    const g = S[k].g;
    g.addEventListener("mouseenter", () => showTip(k));
    g.addEventListener("mouseleave", hideTip);
    g.addEventListener("focus", () => showTip(k));
    g.addEventListener("blur", hideTip);
  }

  addEventListener("resize", () => {
    const nl = innerWidth < 720 ? "tall" : "wide";
    if (nl !== layout) {
      layout = nl;
      build();
      if (reduce) staticState();
      else restart();
    }
  });

  stage.classList.add("live");
  build();
  if (reduce) staticState();
  else restart();
  stepCards();
  requestAnimationFrame(tick);
  document.fonts.ready.then(fitNames);

  // Used by site/snapshot-map.mjs to draw the snapshot the page shows without JavaScript.
  stage.snapshot = () => {
    staticState();
    stepCards();
    fitNames();
  };
})();
