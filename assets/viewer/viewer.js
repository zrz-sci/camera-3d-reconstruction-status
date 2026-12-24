/* Interactive viewer of the recorded LLM + 3D sessions on our synthetic-room point map.
   Plain WebGL 1 + DOM, no libraries, no network requests other than the site's own data files.
   Runs only on pages that contain <div id="c3r-viewer">. Maths lives in viewer_math.js (unit-tested). */
(function () {
  "use strict";
  var M = window.C3RViewerMath;
  var SCRIPT_SRC = document.currentScript ? document.currentScript.src : "";
  var FOV = 50 * Math.PI / 180, NEAR = 0.05, FAR = 200;
  var LAYER = { FUSED: 0, SAMPLE: 1, FREE: 2, UNKNOWN: 3 };
  var LAYER_LABEL = ["fused point (version 1 tools measured to these)", "denoised surface sample (version 2 tools measured to these)",
    "free cell (observed empty space, 5 cm cell)", "unknown cell (never observed, 5 cm cell)"];
  var SIGMA_LABEL = ["honest per-point sigma", "surface-fit sigma of the sample (before the calibrated floor)"];
  var COL = {
    surface: [0.80, 0.49, 0.12, 1], free: [0.20, 0.62, 0.28, 0.22], unknown: [0.42, 0.42, 0.48, 0.13],
    hiPts: [0.86, 0.08, 0.55, 1], query: [0.10, 0.38, 0.95, 1], result: [0.86, 0.08, 0.55, 1], truth: [0.0, 0.58, 0.30, 1],
    anchor: [0.50, 0.20, 0.75, 1], grid: [0.62, 0.62, 0.68, 1]
  };
  var SIG_LO = 0.005, SIG_HI = 0.15;

  function el(tag, attrs, html) {
    var e = document.createElement(tag);
    if (attrs) { Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); }); }
    if (html !== undefined) { e.innerHTML = html; }
    return e;
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  function css(c) { return "rgb(" + Math.round(c[0] * 255) + "," + Math.round(c[1] * 255) + "," + Math.round(c[2] * 255) + ")"; }

  document.addEventListener("DOMContentLoaded", function () {
    var host = document.getElementById("c3r-viewer");
    if (!host || !M) { return; }
    var root = new URL("../../", SCRIPT_SRC || window.location.href);   /* assets/viewer/ -> site root */
    build(host, root);
  });

  function build(host, root) {
    host.innerHTML = "";
    var bar = el("div", { "class": "c3r-bar" });
    bar.innerHTML =
      '<label>Colour <select data-k="mode"><option value="evidence">by evidence status</option><option value="sigma">by per-point sigma</option></select></label>' +
      '<label>Surface <select data-k="layer"><option value="1">denoised samples (version 2 tools)</option><option value="0">fused points (version 1 tools)</option></select></label>' +
      '<label><input type="checkbox" data-k="free" checked> free space</label>' +
      '<label><input type="checkbox" data-k="unknown" checked> unknown space</label>' +
      '<label><input type="checkbox" data-k="grid" checked> 1 m floor grid</label>' +
      '<button type="button" data-k="reset">Reset view</button>';
    var wrap = el("div", { "class": "c3r-canvas-wrap" });
    var canvas = el("canvas", { "class": "c3r-canvas", "aria-label": "3D point map of the synthetic room; drag to orbit, right-drag or shift-drag to pan, wheel or pinch to zoom, click a point for its values" });
    var msg = el("div", { "class": "c3r-msg" }, "Loading the point map...");
    var scalebar = el("div", { "class": "c3r-scale" }, '<div class="c3r-scale-bar"></div><div class="c3r-scale-label"></div>');
    var legend = el("div", { "class": "c3r-legend" });
    var info = el("div", { "class": "c3r-info", "aria-live": "polite" });
    var help = el("div", { "class": "c3r-help" }, "Drag: orbit. Right-drag or Shift-drag: pan. Wheel or pinch: zoom. Click a point: its values.");
    [canvas, msg, scalebar, legend, info, help].forEach(function (c) { wrap.appendChild(c); });
    var panel = el("div", { "class": "c3r-panel" });
    panel.innerHTML =
      '<div class="c3r-qhead"><strong>Recorded questions</strong> ' +
      '<label><input type="radio" name="c3r-ver" value="v2" checked> version 2</label> ' +
      '<label><input type="radio" name="c3r-ver" value="v1"> version 1</label></div>' +
      '<div class="c3r-qlist" role="list"></div><div class="c3r-qdetail"><p>Choose a question to highlight what its tool used.</p></div>';
    host.appendChild(bar); host.appendChild(wrap); host.appendChild(panel);

    var S = { mode: "evidence", layer: 1, free: true, unknown: true, grid: true, ver: "v2", qid: null,
      cam: null, data: null, meta: null, sessions: {}, hi: [], overlay: null, dirty: true };
    var G = null;

    function setMsg(t) { msg.innerHTML = t; msg.style.display = t ? "block" : "none"; }

    var get = function (rel, type) {
      return fetch(new URL(rel, root).href).then(function (r) {
        if (!r.ok) { throw new Error(rel + ": HTTP " + r.status); }
        return type === "bin" ? r.arrayBuffer() : r.json();
      });
    };
    Promise.all([get("data/viewer_points.bin", "bin"), get("data/viewer_points.json"),
      get("data/demo_sessions_v2.json"), get("data/demo_sessions.json")]).then(function (res) {
      S.data = M.decodeC3RV(res[0]);
      S.meta = res[1];
      S.sessions = { v2: res[2], v1: res[3] };
      S.cam = homeView();
      renderList();
      G = initGL(canvas);
      if (!G) {
        setMsg("WebGL is not available in this browser, so the 3D view cannot be drawn. The question panel below still works, " +
          "and the static images further down show the same points.");
      } else {
        setMsg("");
        uploadPoints();
        recolour();
        requestDraw();
      }
      /* deep link: #q=V03 (version 2) or #q=Q05 (version 1) opens that question */
      var m = /^#q=([VQ]\d\d)$/.exec(window.location.hash || "");
      if (m) {
        S.ver = m[1][0] === "Q" ? "v1" : "v2";
        var radio = panel.querySelector('input[name="c3r-ver"][value="' + S.ver + '"]');
        if (radio) { radio.checked = true; }
        S.layer = S.ver === "v1" ? LAYER.FUSED : LAYER.SAMPLE;
        bar.querySelector('[data-k="layer"]').value = String(S.layer);
        if (S.sessions[S.ver].questions.some(function (q) { return q.id === m[1]; })) {
          S.qid = m[1]; renderList(); applyQuestion(true); if (G) { recolour(); }
        }
      }
    }).catch(function (e) {
      setMsg("Could not load the viewer data (" + esc(e.message) + "). Open the page through a web server, not as a local file; " +
        "the static images further down show the same points.");
    });

    /* ---------- camera ---------- */
    function homeView() {
      return { target: [6.2, 3.0, 1.2], yaw: Math.PI * 1.17, pitch: 0.42, dist: 9.5 };
    }

    /* ---------- WebGL ---------- */
    function initGL(cv) {
      var gl = null;
      try { gl = cv.getContext("webgl", { antialias: true }) || cv.getContext("experimental-webgl"); } catch (e) { gl = null; }
      if (!gl) { return null; }
      var vs = "attribute vec3 a_pos; attribute vec4 a_col; uniform mat4 u_vp; uniform float u_size; uniform float u_k;" +
        "uniform float u_min; varying vec4 v_col; void main(){ gl_Position = u_vp * vec4(a_pos, 1.0);" +
        "gl_PointSize = clamp(u_size * u_k / max(gl_Position.w, 1e-3), u_min, 18.0); v_col = a_col; }";
      var fsP = "precision mediump float; varying vec4 v_col; void main(){ vec2 d = gl_PointCoord - 0.5;" +
        "if (dot(d, d) > 0.25 || v_col.a < 0.01) discard; gl_FragColor = v_col; }";
      var fsL = "precision mediump float; varying vec4 v_col; void main(){ gl_FragColor = v_col; }";
      function prog(f) {
        var p = gl.createProgram();
        [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, f]].forEach(function (s) {
          var sh = gl.createShader(s[0]); gl.shaderSource(sh, s[1]); gl.compileShader(sh);
          if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { throw new Error(gl.getShaderInfoLog(sh)); }
          gl.attachShader(p, sh);
        });
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { throw new Error(gl.getProgramInfoLog(p)); }
        return { p: p, pos: gl.getAttribLocation(p, "a_pos"), col: gl.getAttribLocation(p, "a_col"),
          vp: gl.getUniformLocation(p, "u_vp"), size: gl.getUniformLocation(p, "u_size"),
          k: gl.getUniformLocation(p, "u_k"), min: gl.getUniformLocation(p, "u_min") };
      }
      try {
        return { gl: gl, pts: prog(fsP), lines: prog(fsL), posBuf: gl.createBuffer(), colBuf: gl.createBuffer(),
          idx: {}, hiBuf: gl.createBuffer(), hiN: 0, ovPos: gl.createBuffer(), ovCol: gl.createBuffer(), ovN: 0,
          mkPos: gl.createBuffer(), mkCol: gl.createBuffer(), mkN: 0, gridPos: gl.createBuffer(), gridCol: gl.createBuffer(), gridN: 0 };
      } catch (e) { return null; }
    }

    function uploadPoints() {
      var gl = G.gl, d = S.data;
      gl.bindBuffer(gl.ARRAY_BUFFER, G.posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, d.xyz, gl.STATIC_DRAW);
      var lists = [[], [], [], []];
      for (var i = 0; i < d.n; i++) { lists[d.layer[i]].push(i); }
      var IdxT = d.n <= 65535 ? Uint16Array : Uint32Array;
      if (IdxT === Uint32Array && !gl.getExtension("OES_element_index_uint")) { throw new Error("too many points"); }
      G.idxType = IdxT === Uint16Array ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
      G.IdxT = IdxT;
      lists.forEach(function (l, k) {
        var b = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new IdxT(l), gl.STATIC_DRAW);
        G.idx[k] = { buf: b, n: l.length };
      });
      /* floor grid (1 m, z = 0, over the room footprint 8 m x 6 m) and 1 m axes at the origin */
      var P = [], C = [], x, y;
      for (x = 0; x <= 8; x++) { P.push(x, 0, 0, x, 6, 0); C.push.apply(C, COL.grid.concat(COL.grid)); }
      for (y = 0; y <= 6; y++) { P.push(0, y, 0, 8, y, 0); C.push.apply(C, COL.grid.concat(COL.grid)); }
      [[1, 0, 0, [0.85, 0.1, 0.1, 1]], [0, 1, 0, [0.1, 0.65, 0.1, 1]], [0, 0, 1, [0.1, 0.25, 0.9, 1]]].forEach(function (a) {
        P.push(0, 0, 0.002, a[0], a[1], a[2] + 0.002); C.push.apply(C, a[3].concat(a[3]));
      });
      gl.bindBuffer(gl.ARRAY_BUFFER, G.gridPos); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(P), gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, G.gridCol); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(C), gl.STATIC_DRAW);
      G.gridN = P.length / 3;
    }

    function recolour() {
      var d = S.data, c = new Float32Array(4 * d.n);
      for (var i = 0; i < d.n; i++) {
        var L = d.layer[i], v;
        if (L === LAYER.FREE) { v = COL.free; } else if (L === LAYER.UNKNOWN) { v = COL.unknown; }
        else if (S.mode === "sigma") { v = M.rampColor(M.sigmaT(d.sigma[i], SIG_LO, SIG_HI)).concat([1]); }
        else { v = COL.surface; }
        c[4 * i] = v[0]; c[4 * i + 1] = v[1]; c[4 * i + 2] = v[2]; c[4 * i + 3] = v[3];
      }
      if (G) { var gl = G.gl; gl.bindBuffer(gl.ARRAY_BUFFER, G.colBuf); gl.bufferData(gl.ARRAY_BUFFER, c, gl.STATIC_DRAW); }
      renderLegend();
      requestDraw();
    }

    function layerVisible(L) {
      if (L === LAYER.FUSED || L === LAYER.SAMPLE) { return L === S.layer; }
      if (S.mode === "sigma") { return false; }
      return L === LAYER.FREE ? S.free : S.unknown;
    }

    function bindAttr(pr, posBuf, colBuf) {
      var gl = G.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf); gl.enableVertexAttribArray(pr.pos); gl.vertexAttribPointer(pr.pos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, colBuf); gl.enableVertexAttribArray(pr.col); gl.vertexAttribPointer(pr.col, 4, gl.FLOAT, false, 0, 0);
    }

    function requestDraw() {
      if (S.dirty === "queued") { return; }
      S.dirty = "queued";
      window.requestAnimationFrame(draw);
    }

    function draw() {
      S.dirty = false;
      updateScaleBar();
      if (!G) { return; }
      var gl = G.gl, dpr = window.devicePixelRatio || 1;
      var w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      gl.viewport(0, 0, w, h);
      gl.clearColor(0.975, 0.975, 0.98, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      var vp = new Float32Array(M.viewProjection(S.cam, FOV, w / h, NEAR, FAR));
      var k = h / (2 * Math.tan(FOV / 2));
      gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND);
      /* grid + axes */
      var L = G.lines;
      gl.useProgram(L.p); gl.uniformMatrix4fv(L.vp, false, vp); gl.uniform1f(L.size, 0); gl.uniform1f(L.k, k); gl.uniform1f(L.min, 1);
      if (S.grid) { bindAttr(L, G.gridPos, G.gridCol); gl.drawArrays(gl.LINES, 0, G.gridN); }
      /* surface layer (opaque) */
      var P = G.pts;
      gl.useProgram(P.p); gl.uniformMatrix4fv(P.vp, false, vp); gl.uniform1f(P.k, k);
      bindAttr(P, G.posBuf, G.colBuf);
      gl.uniform1f(P.min, 1.5 * dpr); gl.uniform1f(P.size, 0.022);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.idx[S.layer].buf);
      gl.drawElements(gl.POINTS, G.idx[S.layer].n, G.idxType, 0);
      /* highlighted points of the selected question */
      if (G.hiN > 0) {
        gl.disableVertexAttribArray(P.col); gl.vertexAttrib4fv(P.col, COL.hiPts);
        gl.uniform1f(P.size, 0.032); gl.uniform1f(P.min, 2.5 * dpr);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.hiBuf);
        gl.drawElements(gl.POINTS, G.hiN, G.idxType, 0);
        bindAttr(P, G.posBuf, G.colBuf);
      }
      /* free and unknown cells (translucent, no depth write) */
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      gl.uniform1f(P.size, 0.05); gl.uniform1f(P.min, 1.5 * dpr);
      [LAYER.UNKNOWN, LAYER.FREE].forEach(function (Lr) {
        if (!layerVisible(Lr)) { return; }
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.idx[Lr].buf);
        gl.drawElements(gl.POINTS, G.idx[Lr].n, G.idxType, 0);
      });
      /* overlays of the selected question: always on top */
      gl.disable(gl.DEPTH_TEST); gl.depthMask(true);
      if (G.ovN > 0) {
        gl.useProgram(L.p); gl.uniformMatrix4fv(L.vp, false, vp);
        bindAttr(L, G.ovPos, G.ovCol); gl.drawArrays(gl.LINES, 0, G.ovN);
      }
      if (G.mkN > 0) {
        gl.useProgram(P.p); gl.uniformMatrix4fv(P.vp, false, vp); gl.uniform1f(P.k, k);
        gl.uniform1f(P.size, 0.07); gl.uniform1f(P.min, 9 * dpr);
        bindAttr(P, G.mkPos, G.mkCol); gl.drawArrays(gl.POINTS, 0, G.mkN);
      }
      gl.disable(gl.BLEND);
    }

    function updateScaleBar() {
      if (!S.cam) { return; }
      var hpx = canvas.clientHeight || 1;
      var ppm = M.pixelsPerMetre(S.cam, FOV, hpx), L = M.niceScaleLength(ppm, 140);
      scalebar.querySelector(".c3r-scale-bar").style.width = Math.round(L * ppm) + "px";
      scalebar.querySelector(".c3r-scale-label").textContent = M.formatLength(L) + " (at the orbit centre)";
    }

    function renderLegend() {
      var h = "";
      if (S.mode === "evidence") {
        h += '<span><i style="background:' + css(COL.surface) + '"></i>observed surface</span>';
        if (S.free) { h += '<span><i style="background:' + css(COL.free) + '"></i>free (observed empty)</span>'; }
        if (S.unknown) { h += '<span><i style="background:' + css(COL.unknown) + '"></i>unknown (never observed)</span>'; }
      } else {
        var stops = [];
        for (var t = 0; t <= 1.0001; t += 0.25) { stops.push(css(M.rampColor(t)) + " " + Math.round(t * 100) + "%"); }
        h += '<div class="c3r-ramp" style="background:linear-gradient(to right,' + stops.join(",") + ')"></div>' +
          '<div class="c3r-ramp-lab"><span>5 mm</span><span>27 mm</span><span>150 mm</span></div>' +
          "<div>" + esc(SIGMA_LABEL[S.layer]) + " (log scale); free and unknown cells have no sigma and are hidden</div>";
      }
      if (S.qid) {
        h += '<span><i style="background:' + css(COL.query) + '"></i>query</span><span><i style="background:' + css(COL.result) +
          '"></i>tool result / points used</span><span><i style="background:' + css(COL.anchor) + '"></i>named-object box</span>';
      }
      legend.innerHTML = h;
    }

    /* ---------- interaction ---------- */
    var ptrs = {}, downAt = null, moved = 0, lastPinch = null;
    canvas.style.touchAction = "none";
    canvas.addEventListener("contextmenu", function (e) { e.preventDefault(); });
    canvas.addEventListener("pointerdown", function (e) {
      if (!S.cam) { return; }
      canvas.setPointerCapture(e.pointerId);
      ptrs[e.pointerId] = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey || e.ctrlKey };
      if (Object.keys(ptrs).length === 1) { downAt = { x: e.clientX, y: e.clientY }; moved = 0; } else { downAt = null; }
      lastPinch = null;
    });
    canvas.addEventListener("pointermove", function (e) {
      var p = ptrs[e.pointerId];
      if (!p) { return; }
      var dx = e.clientX - p.x, dy = e.clientY - p.y, ids = Object.keys(ptrs);
      moved += Math.abs(dx) + Math.abs(dy);
      if (ids.length === 1) {
        S.cam = p.pan ? M.orbitPan(S.cam, dx, dy, FOV, canvas.clientHeight || 1) : M.orbitRotate(S.cam, dx, dy, 0.006);
      } else if (ids.length === 2) {
        var a = ptrs[ids[0]], b = ptrs[ids[1]];
        var ax = a.x, ay = a.y, bx = b.x, by = b.y;
        if (e.pointerId === Number(ids[0])) { ax = e.clientX; ay = e.clientY; } else { bx = e.clientX; by = e.clientY; }
        var cur = { d: Math.hypot(ax - bx, ay - by), mx: (ax + bx) / 2, my: (ay + by) / 2 };
        if (lastPinch && lastPinch.d > 0 && cur.d > 0) {
          S.cam = M.orbitZoom(S.cam, lastPinch.d / cur.d, 0.3, 60);
          S.cam = M.orbitPan(S.cam, cur.mx - lastPinch.mx, cur.my - lastPinch.my, FOV, canvas.clientHeight || 1);
        }
        lastPinch = cur;
      }
      p.x = e.clientX; p.y = e.clientY;
      requestDraw();
    });
    function up(e) {
      if (!ptrs[e.pointerId]) { return; }
      var single = Object.keys(ptrs).length === 1;
      delete ptrs[e.pointerId];
      lastPinch = null;
      if (single && downAt && moved < 5 && e.type === "pointerup") { doPick(e); }
    }
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("wheel", function (e) {
      if (!S.cam) { return; }
      e.preventDefault();
      S.cam = M.orbitZoom(S.cam, Math.exp(e.deltaY * 0.0015), 0.3, 60);
      requestDraw();
    }, { passive: false });
    window.addEventListener("resize", requestDraw);

    function doPick(e) {
      if (!S.data) { return; }
      var r = canvas.getBoundingClientRect(), W = r.width, H = r.height;
      var vp = M.viewProjection(S.cam, FOV, W / H, NEAR, FAR), d = S.data;
      var i = M.pick(vp, d.xyz, d.n, function (j) { return layerVisible(d.layer[j]); }, W, H, e.clientX - r.left, e.clientY - r.top, 7);
      if (i < 0) { info.style.display = "none"; return; }
      var L = d.layer[i], s = d.sigma[i];
      info.innerHTML = "<strong>Picked point</strong><br>x, y, z = " + [0, 1, 2].map(function (k) { return d.xyz[3 * i + k].toFixed(3); }).join(", ") +
        " m<br>" + esc(LAYER_LABEL[L]) + (isNaN(s) ? "" : "<br>" + esc(SIGMA_LABEL[L]) + ": " + (s * 1000).toFixed(1) + " mm");
      info.style.display = "block";
    }

    bar.addEventListener("change", function (e) {
      var k = e.target.getAttribute("data-k");
      if (k === "mode") { S.mode = e.target.value; }
      if (k === "layer") { S.layer = Number(e.target.value); applyQuestion(); }
      if (k === "free" || k === "unknown" || k === "grid") { S[k] = e.target.checked; }
      if (S.data) { recolour(); }
    });
    bar.querySelector('[data-k="reset"]').addEventListener("click", function () { S.cam = homeView(); requestDraw(); });

    /* ---------- questions ---------- */
    panel.addEventListener("change", function (e) {
      if (e.target.name !== "c3r-ver") { return; }
      S.ver = e.target.value; S.qid = null;
      S.layer = S.ver === "v1" ? LAYER.FUSED : LAYER.SAMPLE;
      bar.querySelector('[data-k="layer"]').value = String(S.layer);
      renderList(); applyQuestion();
      panel.querySelector(".c3r-qdetail").innerHTML = "<p>Choose a question to highlight what its tool used. The surface layer was switched to " +
        (S.ver === "v1" ? "the fused points (what the version 1 tools measured to)." : "the denoised samples (what the version 2 tools measured to).") + "</p>";
      if (S.data) { recolour(); }
    });

    function renderList() {
      var list = panel.querySelector(".c3r-qlist"), d = S.sessions[S.ver];
      list.innerHTML = "";
      d.questions.forEach(function (q) {
        var v = M.verdict(q.score), b = el("button", { type: "button", role: "listitem", "data-q": q.id,
          "class": "c3r-q" + (v === "correct" ? " ok" : " miss") + (q.id === S.qid ? " sel" : "") });
        b.innerHTML = "<b>" + esc(q.id) + "</b> " + esc(q.question) + ' <span class="c3r-v">' + esc(v) + (q.score.refused ? " (refused)" : "") + "</span>";
        b.addEventListener("click", function () { S.qid = q.id; renderList(); applyQuestion(true); });
        list.appendChild(b);
      });
    }

    function current() {
      if (!S.qid) { return null; }
      return S.sessions[S.ver].questions.filter(function (q) { return q.id === S.qid; })[0] || null;
    }

    function applyQuestion(refocus) {
      var q = current(), g = q ? M.extractGeometry(q, S.meta ? S.meta.anchors : {}) : null;
      /* highlighted map points: shown points of the surface layer inside the named-object boxes and queried regions
         (an anchor is defined as the map points inside its box) */
      var hi = [];
      if (g && S.data) {
        var d = S.data;
        var boxes = g.boxes.filter(function (b) { return b.kind === "anchor" || b.label === "queried region"; });
        for (var i = 0; i < d.n && boxes.length; i++) {
          if (d.layer[i] !== S.layer) { continue; }
          var p = [d.xyz[3 * i], d.xyz[3 * i + 1], d.xyz[3 * i + 2]];
          for (var j = 0; j < boxes.length; j++) { if (M.inBox(p, boxes[j].min, boxes[j].max)) { hi.push(i); break; } }
        }
      }
      S.hi = hi;
      if (G) {
        var gl = G.gl;
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.hiBuf); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new G.IdxT(hi), gl.DYNAMIC_DRAW);
        G.hiN = hi.length;
        var LP = [], LC = [], KP = [], KC = [];
        function seg(a, b, c) { LP.push(a[0], a[1], a[2], b[0], b[1], b[2]); LC.push.apply(LC, c.concat(c)); }
        if (g) {
          g.boxes.forEach(function (b) { M.boxEdges(b.min, b.max).forEach(function (e) { seg(e[0], e[1], b.kind === "anchor" ? COL.anchor : COL.query); }); });
          g.tubes.forEach(function (t) { M.tubeEdges(t.a, t.b, t.r).forEach(function (e) { seg(e[0], e[1], [0.35, 0.6, 1.0, 0.75]); }); });
          g.segments.forEach(function (s) { seg(s.a, s.b, s.kind === "result" ? COL.result : COL.query); });
          g.points.forEach(function (p) { KP.push(p.p[0], p.p[1], p.p[2]); KC.push.apply(KC, COL[p.kind] || COL.query); });
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, G.ovPos); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(LP), gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, G.ovCol); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(LC), gl.DYNAMIC_DRAW);
        G.ovN = LP.length / 3;
        gl.bindBuffer(gl.ARRAY_BUFFER, G.mkPos); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(KP), gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, G.mkCol); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(KC), gl.DYNAMIC_DRAW);
        G.mkN = KP.length / 3;
      }
      if (q && refocus && g) { focusOn(g); }
      if (q) { renderDetail(q, g, hi.length); }
      renderLegend();
      requestDraw();
    }

    function focusOn(g) {
      var pts = [];
      g.points.forEach(function (p) { pts.push(p.p); });
      g.boxes.forEach(function (b) { if (b.kind !== "anchor" || g.boxes.length <= 3) { pts.push(b.min, b.max); } });
      g.tubes.forEach(function (t) { pts.push(t.a, t.b); });
      if (!pts.length) { return; }
      var lo = pts[0].slice(), hi = pts[0].slice();
      pts.forEach(function (p) { for (var k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); } });
      var ext = M.norm(M.sub(hi, lo));
      S.cam = { target: M.scale(M.add(lo, hi), 0.5), yaw: S.cam.yaw, pitch: S.cam.pitch, dist: Math.max(2.5, Math.min(14, 1.8 * ext + 1.5)) };
    }

    function renderDetail(q, g, nHi) {
      var gt = M.gtCell(q), out = [];
      out.push("<h4>" + esc(q.id) + ": " + esc(q.question) + "</h4>");
      out.push('<table class="c3r-dt"><tbody>');
      function row(k, v) { out.push("<tr><th>" + esc(k) + "</th><td>" + v + "</td></tr>"); }
      row("Expected", esc(q.expected));
      q.steps.forEach(function (st, i) {
        row("Tool call" + (q.steps.length > 1 ? " " + (i + 1) : ""), "<code>" + esc(st.call.tool + "(" + JSON.stringify(st.call.args) + ")") + "</code>");
        row("Tool status", esc(st.result.status) + (st.result.reason ? ": " + esc(st.result.reason) : ""));
      });
      row("Answer (value +/- 1 sigma)", esc(M.answerCell(q.final_answer.claim)));
      row("Ground truth", gt === null ? "not stored in the scored record for a refused question (the version " + (S.ver === "v2" ? "2" : "1") +
        ' scoring table on the <a href="../recorded-demo' + (S.ver === "v2" ? "-v2" : "") + '/">recorded demo page</a> lists it)' : esc(gt));
      row("Error / sigma", esc(M.fmt4g(q.score.z === undefined ? null : q.score.z)));
      row("Verdict", '<span class="c3r-badge ' + (q.score.correct ? "ok" : "miss") + '">' + esc(M.verdict(q.score)) + "</span>");
      out.push("</tbody></table>");
      var hl = [];
      g.points.forEach(function (p) { hl.push('<i style="background:' + css(COL[p.kind] || COL.query) + '"></i>' + esc(p.label)); });
      g.tubes.forEach(function () { hl.push('<i style="background:rgb(89,153,255)"></i>requested clearance around the path (tube)'); });
      g.boxes.forEach(function (b) { hl.push('<i style="background:' + css(b.kind === "anchor" ? COL.anchor : COL.query) + '"></i>' + esc(b.label) + " box"); });
      if (nHi) {
        hl.push('<i style="background:' + css(COL.hiPts) + '"></i>' + nHi + " of the shown " + (S.layer === 1 ? "samples" : "fused points") +
          " lie inside these boxes (the viewer shows a subsample; the tool used every map " + (S.layer === 1 ? "sample" : "point") + " in the box)");
      }
      out.push('<div class="c3r-hl"><strong>Highlighted in the view</strong>' + (hl.length ? "<ul><li>" + hl.join("</li><li>") + "</li></ul>" : "<p>Nothing: the tool returned no geometry for this question.</p>") + "</div>");
      out.push("<details><summary>Answer text of the model (verbatim)</summary><p>" + esc(q.final_answer.text) + "</p></details>");
      out.push("<details><summary>Tool results (verbatim JSON)</summary><pre>" + esc(JSON.stringify(q.steps.map(function (s) { return s.result; }), null, 1)) + "</pre></details>");
      panel.querySelector(".c3r-qdetail").innerHTML = out.join("");
    }
  }
}());
