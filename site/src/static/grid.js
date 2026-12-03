// The closing figure: five sessions find a lead and assemble into the Conveno mark, drawn in
// characters on a canvas. The page shows a plain list and the mark until this runs, and with
// reduced motion it draws the last frame straight away.
(() => {
  const cv = document.getElementById("grid");
  const fig = document.getElementById("gridfig");
  const replay = document.getElementById("replay");
  if (!cv || !fig || !replay) return;
  const root = document.documentElement;
  const g = cv.getContext("2d");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const FS = 12;
  const LH = 16;
  const END = 6.2;
  const FONT = (bold) => `${bold ? 700 : 500} ${FS}px "Martian Mono", ui-monospace, monospace`;
  let W;
  let H;
  let cw;
  let cols;
  let rows;
  let ox;
  let oy;
  let L;
  const C = {};
  let raf = 0;
  let t0 = 0;
  let tNow = END;
  let started = false;
  let ready = false;
  const STREAM = "send spawn lead wake init status claude codex opencode agy grok ";
  const NOISE = "░▒/\\|=+<>*~:";
  const rnd = (i) => {
    const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
  const ease = (x) => {
    const c = clamp(x, 0, 1);
    return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2;
  };
  const span = (t, a, b) => clamp((t - a) / (b - a), 0, 1);
  function colors() {
    const s = getComputedStyle(root);
    for (const k of ["ink", "quiet", "rule", "entry", "ground"])
      C[k] = s.getPropertyValue(`--${k}`).trim();
  }

  const SESS = [
    { name: "Claude Code boss", lead: true },
    { name: "Codex api-fix" },
    { name: "OpenCode login-page" },
    { name: "Antigravity web-1" },
    { name: "Grok docs" },
  ];
  const MAXN = Math.max(...SESS.map((s) => s.name.length));
  function setFont(bold) {
    g.font = FONT(bold);
    if ("fontStretch" in g) g.fontStretch = "semi-condensed";
  }
  function route(x1, y1, x2, y2, i) {
    const p = [];
    const mx = Math.round(x1 + (x2 - x1) * (0.35 + 0.1 * i));
    const goH = (a, b, y) => {
      const st = a < b ? 1 : -1;
      for (let x = a; x !== b; x += st) p.push([x, y, "─"]);
    };
    const goV = (a, b, x) => {
      const st = a < b ? 1 : -1;
      for (let y = a; y !== b; y += st) p.push([x, y, "│"]);
    };
    if (x2 > x1 + 4) {
      goH(x1, mx, y1);
      if (y1 !== y2) {
        p.push([mx, y1, y2 > y1 ? "┐" : "┘"]);
        goV(y1 + (y2 > y1 ? 1 : -1), y2, mx);
        p.push([mx, y2, y2 > y1 ? "└" : "┌"]);
      }
      goH(mx + 1, x2, y2);
    } else {
      const yy = y1 + (y2 > y1 ? 1 : -1);
      p.push([x1, y1, "┐"]);
      goV(yy, y2, x1);
      p.push([x1, y2, x2 < x1 ? "┘" : "└"]);
      goH(x1 + (x2 < x1 ? -1 : 1), x2, y2);
    }
    p.push([x2, y2, "›"]);
    return p;
  }
  function layout() {
    const r = cv.getBoundingClientRect();
    const dpr = Math.min(devicePixelRatio || 1, 2);
    W = r.width;
    H = r.height;
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    setFont(0);
    cw = g.measureText("M").width;
    cols = Math.floor(W / cw);
    rows = Math.floor(H / LH);
    ox = Math.round((W - cols * cw) / 2);
    oy = Math.round((H - rows * LH) / 2);
    const reserve = MAXN + 12;
    const narrow = cols < reserve + 44;
    const availC = narrow ? cols - 4 : cols - reserve - 4;
    const MH = Math.floor(
      Math.min(rows * (narrow ? 0.44 : 0.66), (((availC / 52) * cw) / LH) * 40),
    );
    const s = MH / 40;
    const cpu = (s * LH) / cw;
    const cx = narrow ? Math.round(cols * 0.5 - 4 * cpu) : Math.round(cols - 3 - 26 * cpu);
    const cy = narrow ? Math.round(rows * 0.28) : Math.round(rows * 0.47);
    const listX = narrow ? Math.max(1, Math.round((cols - MAXN - 8) / 2)) : 2;
    const listY = narrow ? Math.min(Math.round(cy + 20 * s + 3), rows - 12) : cy - 4;
    const starts = narrow
      ? [
          [0.04, 0.06],
          [0.4, 0.16],
          [0.1, 0.38],
          [0.02, 0.64],
          [0.36, 0.82],
        ]
      : [
          [0.03, 0.1],
          [0.46, 0.06],
          [0.3, 0.46],
          [0.06, 0.8],
          [0.58, 0.86],
        ];
    const nodes = SESS.map((n, i) => ({
      ...n,
      sx: Math.round(starts[i][0] * cols),
      sy: Math.round(starts[i][1] * rows),
      fx: listX,
      fy: listY + i * 2,
    }));
    for (const n of nodes) n.sx = Math.max(0, Math.min(n.sx, cols - n.name.length - 10));
    const body = [];
    const point = [];
    const words = STREAM.trim().split(" ");
    const wst = [];
    let o = 0;
    for (const w of words) {
      wst.push(o);
      o += w.length + 1;
    }
    for (let y = 0; y < rows; y++) {
      let k = wst[(y * 3) % wst.length];
      for (let x = 0; x < cols; x++) {
        const u = 34 + (x + 0.5 - cx) / cpu;
        const v = 32 + (y + 0.5 - cy) / s;
        const inC =
          (u >= 8 && u < 20 && v >= 12 && v < 52) ||
          (u >= 20 && u < 44 && ((v >= 12 && v < 20) || (v >= 44 && v < 52)));
        const inP = (u - 52) ** 2 + (v - 32) ** 2 <= 64;
        if (inC) {
          let d;
          if (u >= 20 && v < 20) d = 44 - u;
          else if (u < 20) d = 24 + (v - 12);
          else d = 64 + (u - 20);
          body.push({ x, y, d: d / 88, ch: STREAM[k++ % STREAM.length], j: rnd(x * 31 + y * 7) });
        } else if (inP) point.push({ x, y, r: Math.hypot((u - 52) / 8, (v - 32) / 8) });
      }
    }
    L = { narrow, nodes, body, point, spineX: Math.round(cx + (8 - 34) * cpu) };
    const lead = nodes[0];
    L.routes = nodes
      .slice(1)
      .map((n, i) =>
        route(lead.sx + lead.name.length + 2, lead.sy, n.sx - 2 < 0 ? n.sx : n.sx - 2, n.sy, i),
      );
  }
  let buf;
  let colr;
  let bold;
  let plate = [];
  function put(x, y, s, c, b) {
    for (let i = 0; i < s.length; i++) {
      const xx = x + i;
      if (xx < 0 || xx >= cols || y < 0 || y >= rows) continue;
      const k = y * cols + xx;
      buf[k] = s[i];
      colr[k] = c;
      bold[k] = b ? 1 : 0;
    }
  }
  const arriveAt = (nd, i) => (nd.lead ? 1.35 : 1.55 + (i - 1) * 0.22 + 1.25);
  function draw(t) {
    const n = cols * rows;
    buf = new Array(n).fill(" ");
    colr = new Uint8Array(n);
    bold = new Uint8Array(n);
    const pts = [];
    plate = [];
    const paper = span(t, 0, 0.6);
    for (let y = 1; y < rows; y += 2)
      for (let x = 2; x < cols; x += 4) if (rnd(x * 3 + y * 11) < paper) put(x, y, "·", 3);
    const resolve = span(t, 3.3, 5.2);
    const move = ease(span(t, 3.2, 4.4));
    L.routes.forEach((r, i) => {
      const a = 1.55 + i * 0.22;
      const drawn = Math.floor(span(t, a, a + 0.7) * r.length);
      for (let j = 0; j < drawn; j++) {
        const [x, y, c] = r[j];
        if (rnd(j * 13 + i * 101) < resolve * 1.6) continue;
        put(x, y, c, 2);
      }
      const pp = span(t, a + 0.55, a + 1.25);
      if (pp > 0 && pp < 1 && resolve < 0.2) {
        const [x, y] = r[Math.floor(pp * (r.length - 1))];
        put(x, y, "■", 1, 1);
      }
    });
    L.nodes.forEach((nd, i) => {
      const appear = span(t, 0.25 + i * 0.16, 0.65 + i * 0.16);
      if (appear <= 0) return;
      const x = Math.round(nd.sx + (nd.fx - nd.sx) * move);
      const y = Math.round(nd.sy + (nd.fy - nd.sy) * move);
      const working = t >= arriveAt(nd, i);
      const lit = nd.lead && t > 1.2;
      put(
        x,
        y,
        nd.lead ? (lit ? "●" : "○") : working ? "●" : "○",
        working || lit ? (nd.lead ? 4 : 1) : 2,
        0,
      );
      put(x + 2, y, nd.name.slice(0, Math.ceil(appear * nd.name.length)), 1, 1);
      let tail = "";
      if (appear >= 1) tail = lit ? " lead" : t < END - 1.2 ? (working ? " working" : " idle") : "";
      put(x + 2 + nd.name.length, y, tail, 2, 0);
      if (!L.narrow && move >= 1) {
        const from = x + 2 + nd.name.length + (nd.lead ? 6 : 1);
        const to = L.spineX - 2;
        const kk = Math.floor(span(t, 4.4 + i * 0.06, 5.0 + i * 0.06) * (to - from));
        for (let c = 0; c < kk; c++)
          put(from + c, y, c === kk - 1 && kk === to - from ? "┤" : "─", 3);
      }
    });
    for (const c of L.body) {
      const at = 3.5 + c.d * 1.25 + c.j * 0.25;
      if (t < at) continue;
      if (t - at < 0.14)
        put(c.x, c.y, NOISE[Math.floor(rnd(c.x + c.y * 7 + Math.floor(t * 30)) * NOISE.length)], 2);
      else {
        put(c.x, c.y, c.ch, 1, 1);
        plate.push(c);
      }
    }
    const pl = span(t, 4.95, 5.5);
    for (const p of L.point) if (p.r <= ease(pl) * 1.02) pts.push(p);
    const nWork = L.nodes.filter((nd, i) => t >= arriveAt(nd, i)).length;
    const msg =
      t < 1.2
        ? "waiting for a lead"
        : t < 3.3
          ? `lead: boss   ${nWork}/5 working`
          : "5 sessions, 1 lead";
    put(1, rows - 1, `› ${msg}`, 2);
    render(pts);
  }
  function render(pts) {
    g.clearRect(0, 0, W, H);
    const cell = (x, y) => {
      const x0 = Math.round(ox + x * cw);
      const x1 = Math.round(ox + (x + 1) * cw);
      g.fillRect(x0, oy + y * LH, x1 - x0, LH);
    };
    g.fillStyle = C.rule;
    g.globalAlpha = 0.5;
    for (const c of plate) cell(c.x, c.y);
    g.globalAlpha = 1;
    const map = { 1: C.ink, 2: C.quiet, 3: C.rule, 4: C.entry };
    for (const want of [3, 2, 1, 4])
      for (const b of [0, 1]) {
        g.fillStyle = map[want];
        setFont(b);
        for (let k = 0; k < buf.length; k++) {
          if (colr[k] !== want || bold[k] !== b || buf[k] === " ") continue;
          g.fillText(buf[k], ox + (k % cols) * cw, oy + Math.floor(k / cols) * LH + LH * 0.72);
        }
      }
    g.fillStyle = C.entry;
    for (const p of pts) cell(p.x, p.y);
  }
  function tick(now) {
    if (!t0) t0 = now;
    tNow = Math.min((now - t0) / 1000, END);
    draw(tNow);
    if (tNow < END) raf = requestAnimationFrame(tick);
  }
  function play() {
    cancelAnimationFrame(raf);
    t0 = 0;
    started = true;
    if (reduce.matches) {
      tNow = END;
      draw(END);
      return;
    }
    raf = requestAnimationFrame(tick);
  }
  replay.addEventListener("click", play);
  if (reduce.matches) replay.hidden = true;
  addEventListener("themechange", () => {
    if (!ready) return;
    colors();
    draw(tNow);
  });
  let rz;
  new ResizeObserver(() => {
    if (!ready) return;
    clearTimeout(rz);
    rz = setTimeout(() => {
      layout();
      draw(tNow);
    }, 60);
  }).observe(cv);
  Promise.all([document.fonts.load(FONT(0)), document.fonts.load(FONT(1))]).finally(() => {
    fig.classList.add("live");
    colors();
    layout();
    ready = true;
    tNow = reduce.matches ? END : 0;
    draw(tNow);
    new IntersectionObserver(
      (es) => {
        for (const e of es) if (e.isIntersecting && !started) play();
      },
      { threshold: 0.45 },
    ).observe(fig);
  });
})();
