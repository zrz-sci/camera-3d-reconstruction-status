/* Geometry and data helpers for the point-map viewer (plain JS, no libraries).
   Works in the browser (window.C3RViewerMath) and in node (module.exports) so the maths is unit-tested.
   Conventions: room frame in metres, z up; 4x4 matrices column-major (WebGL order); screen pixels with y down. */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) { module.exports = api; } else { root.C3RViewerMath = api; }
}(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function scale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function norm(a) { return Math.sqrt(dot(a, a)); }
  function normalize(a) { var n = norm(a); return n > 0 ? scale(a, 1 / n) : [0, 0, 0]; }

  function perspective(fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
  }

  function lookAt(eye, center, up) {
    var f = normalize(sub(center, eye));
    var s = normalize(cross(f, up));
    var u = cross(s, f);
    return [s[0], u[0], -f[0], 0, s[1], u[1], -f[1], 0, s[2], u[2], -f[2], 0,
      -dot(s, eye), -dot(u, eye), dot(f, eye), 1];
  }

  function mul(a, b) {
    var o = new Array(16);
    for (var c = 0; c < 4; c++) {
      for (var r = 0; r < 4; r++) {
        var v = 0;
        for (var k = 0; k < 4; k++) { v += a[k * 4 + r] * b[c * 4 + k]; }
        o[c * 4 + r] = v;
      }
    }
    return o;
  }

  function transform(m, p) {
    var x = p[0], y = p[1], z = p[2];
    return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13],
      m[2] * x + m[6] * y + m[10] * z + m[14], m[3] * x + m[7] * y + m[11] * z + m[15]];
  }

  /* Orbit camera: state = {target:[x,y,z], yaw, pitch, dist} (radians, metres); z is up. */
  var PITCH_LIMIT = 89 * Math.PI / 180;

  function orbitEye(st) {
    var cp = Math.cos(st.pitch);
    return add(st.target, scale([cp * Math.cos(st.yaw), cp * Math.sin(st.yaw), Math.sin(st.pitch)], st.dist));
  }

  function orbitRotate(st, dxPix, dyPix, radPerPix) {
    var p = st.pitch + dyPix * radPerPix;
    return { target: st.target.slice(), yaw: st.yaw - dxPix * radPerPix,
      pitch: Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, p)), dist: st.dist };
  }

  function orbitZoom(st, factor, minDist, maxDist) {
    return { target: st.target.slice(), yaw: st.yaw, pitch: st.pitch,
      dist: Math.max(minDist, Math.min(maxDist, st.dist * factor)) };
  }

  function cameraBasis(st) {
    var eye = orbitEye(st);
    var f = normalize(sub(st.target, eye));
    var r = normalize(cross(f, [0, 0, 1]));
    var u = cross(r, f);
    return { eye: eye, forward: f, right: r, up: u };
  }

  /* metres per screen pixel at the orbit-centre depth */
  function metresPerPixel(st, fovy, viewH) { return 2 * st.dist * Math.tan(fovy / 2) / viewH; }
  function pixelsPerMetre(st, fovy, viewH) { return 1 / metresPerPixel(st, fovy, viewH); }

  /* Drag the scene by (dx, dy) pixels: the point under the cursor at the orbit-centre depth follows the cursor. */
  function orbitPan(st, dxPix, dyPix, fovy, viewH) {
    var b = cameraBasis(st), k = metresPerPixel(st, fovy, viewH);
    var t = add(st.target, add(scale(b.right, -dxPix * k), scale(b.up, dyPix * k)));
    return { target: t, yaw: st.yaw, pitch: st.pitch, dist: st.dist };
  }

  function viewProjection(st, fovy, aspect, near, far) {
    var b = cameraBasis(st);
    return mul(perspective(fovy, aspect, near, far), lookAt(b.eye, st.target, [0, 0, 1]));
  }

  /* World point -> screen pixels (y down) + NDC depth; visible = inside the view frustum. */
  function project(mvp, p, W, H) {
    var c = transform(mvp, p);
    if (c[3] <= 1e-9) { return { x: NaN, y: NaN, depth: Infinity, visible: false }; }
    var nx = c[0] / c[3], ny = c[1] / c[3], nz = c[2] / c[3];
    return { x: (nx + 1) / 2 * W, y: (1 - ny) / 2 * H, depth: nz,
      visible: nx >= -1 && nx <= 1 && ny >= -1 && ny <= 1 && nz >= -1 && nz <= 1 };
  }

  /* Pick: among points (flat xyz array) accepted by include(i) and inside radiusPx of (sx, sy),
     return the index of the one nearest to the camera (smallest depth); -1 if none. */
  function pick(mvp, xyz, n, include, W, H, sx, sy, radiusPx) {
    var best = -1, bestDepth = Infinity, r2 = radiusPx * radiusPx;
    for (var i = 0; i < n; i++) {
      if (include && !include(i)) { continue; }
      var q = project(mvp, [xyz[3 * i], xyz[3 * i + 1], xyz[3 * i + 2]], W, H);
      if (!q.visible) { continue; }
      var dx = q.x - sx, dy = q.y - sy;
      if (dx * dx + dy * dy <= r2 && q.depth < bestDepth) { best = i; bestDepth = q.depth; }
    }
    return best;
  }

  /* Scale bar: the longest 'nice' length that fits in maxPx at the given pixels per metre. */
  var NICE = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20];
  function niceScaleLength(ppm, maxPx) {
    var best = NICE[0];
    for (var i = 0; i < NICE.length; i++) { if (NICE[i] * ppm <= maxPx) { best = NICE[i]; } }
    return best;
  }
  function formatLength(m) { return m < 1 ? Math.round(m * 100) + " cm" : m + " m"; }

  /* Decode the 'C3RV' v1 binary point file (see export_viewer_data.py). */
  function decodeC3RV(buf) {
    var dv = new DataView(buf);
    var magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
    if (magic !== "C3RV") { throw new Error("not a C3RV file"); }
    if (dv.getUint32(4, true) !== 1) { throw new Error("unsupported C3RV version"); }
    var n = dv.getUint32(8, true), o = 12;
    if (buf.byteLength !== 12 + 9 * n) { throw new Error("C3RV size mismatch"); }
    var xyz = new Float32Array(3 * n), sigma = new Float32Array(n), layer = new Uint8Array(n), i;
    for (i = 0; i < 3 * n; i++) { xyz[i] = dv.getInt16(o + 2 * i, true) / 1000; }
    o += 6 * n;
    for (i = 0; i < n; i++) { var s = dv.getUint16(o + 2 * i, true); sigma[i] = s === 65535 ? NaN : s / 1e4; }
    o += 2 * n;
    for (i = 0; i < n; i++) { layer[i] = dv.getUint8(o + i); }
    return { n: n, xyz: xyz, sigma: sigma, layer: layer };
  }

  /* Sigma colour: log scale between lo and hi (metres), 5-stop perceptual ramp (dark blue -> yellow). */
  var RAMP = [[0.267, 0.005, 0.329], [0.229, 0.322, 0.546], [0.128, 0.567, 0.551], [0.369, 0.789, 0.383], [0.993, 0.906, 0.144]];
  function sigmaT(s, lo, hi) { return Math.max(0, Math.min(1, (Math.log(s) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)))); }
  function rampColor(t) {
    var x = Math.max(0, Math.min(1, t)) * (RAMP.length - 1), i = Math.min(RAMP.length - 2, Math.floor(x)), f = x - i;
    return [0, 1, 2].map(function (k) { return RAMP[i][k] + (RAMP[i + 1][k] - RAMP[i][k]) * f; });
  }

  function inBox(p, lo, hi) {
    return p[0] >= lo[0] && p[0] <= hi[0] && p[1] >= lo[1] && p[1] <= hi[1] && p[2] >= lo[2] && p[2] <= hi[2];
  }

  /* Python '{:.4g}'.format(v) for the numbers shown (same formatting as the scoring tables). */
  function fmt4g(v) {
    if (v === null || v === undefined) { return "-"; }
    if (Array.isArray(v)) { return "(" + v.map(fmt4g).join(", ") + ")"; }
    if (typeof v !== "number") { return String(v); }
    if (v === 0) { return "0"; }
    var r = Number(v.toPrecision(4));                  /* round first: 9.9996 -> 10 bumps the exponent */
    var e = Math.floor(Math.log10(Math.abs(r)));
    if (e < -4 || e >= 4) {
      var m = (r / Math.pow(10, e)).toPrecision(4).replace(/\.?0+$/, "");
      return m + "e" + (e < 0 ? "-" : "+") + (Math.abs(e) < 10 ? "0" : "") + Math.abs(e);
    }
    var s = r.toFixed(Math.max(0, 3 - e));
    if (s.indexOf(".") >= 0) { s = s.replace(/0+$/, "").replace(/\.$/, ""); }
    return s;
  }

  function answerCell(claim) {
    if (claim.refused) { return "refused"; }
    return fmt4g(claim.value) + " +/- " + fmt4g(claim.sigma) + (claim.state ? " (" + claim.state + ")" : "");
  }
  function verdict(score) { return score.correct ? "correct" : "miss: " + score.reasons.join("; "); }
  /* Ground truth as stored in the scored record; null = not stored there (refused answerable questions). */
  function gtCell(q) {
    if (q.expected === "unanswerable") { return "-"; }
    if (q.score.gt === null || q.score.gt === undefined) { return null; }
    return fmt4g(q.score.gt) + (q.score.gt_state ? " (" + q.score.gt_state + ")" : "");
  }

  function isVec3(a) { return Array.isArray(a) && a.length === 3 && a.every(function (x) { return typeof x === "number"; }); }

  /* Geometry a recorded session used, read only from its tool calls and results (no new numbers):
     points, segments, boxes, path tubes, named-object boxes (from the anchors file the tools used). */
  function extractGeometry(q, anchors) {
    var g = { points: [], segments: [], boxes: [], tubes: [], anchors: [] };
    function anchor(name) {
      if (anchors && anchors[name]) {
        g.anchors.push(name);
        g.boxes.push({ min: anchors[name].min, max: anchors[name].max, kind: "anchor", label: name });
      }
    }
    (q.steps || []).forEach(function (st) {
      var a = st.call.args || {}, r = st.result || {}, ev = r.evidence || {};
      if (st.call.tool === "nearest_distance") {
        if (isVec3(a.a)) { g.points.push({ p: a.a, kind: "query", label: "query point" }); }
        if (typeof a.a === "string") { anchor(a.a); }
        if (typeof a.b === "string" && a.b !== "surface") { anchor(a.b); }
        if (isVec3(r.nearest_surface_point)) {
          g.points.push({ p: r.nearest_surface_point, kind: "result", label: "nearest surface point (tool result)" });
          if (isVec3(a.a)) { g.segments.push({ a: a.a, b: r.nearest_surface_point, kind: "result" }); }
        }
        if (Array.isArray(r.closest_points) && r.closest_points.length === 2 && isVec3(r.closest_points[0])) {
          g.points.push({ p: r.closest_points[0], kind: "result", label: "closest point on " + a.a + " (tool result)" });
          g.points.push({ p: r.closest_points[1], kind: "result", label: "closest point on " + a.b + " (tool result)" });
          g.segments.push({ a: r.closest_points[0], b: r.closest_points[1], kind: "result" });
        }
      } else if (st.call.tool === "free_space") {
        if (a.path && isVec3(a.path.start) && isVec3(a.path.end)) {
          g.points.push({ p: a.path.start, kind: "query", label: "path start" });
          g.points.push({ p: a.path.end, kind: "query", label: "path end" });
          g.segments.push({ a: a.path.start, b: a.path.end, kind: "query" });
          g.tubes.push({ a: a.path.start, b: a.path.end, r: a.path.clearance_m, kind: "query" });
        }
        if (a.box && isVec3(a.box.min)) { g.boxes.push({ min: a.box.min, max: a.box.max, kind: "query", label: "queried box" }); }
        if (isVec3(ev.closest_surface_point)) {
          g.points.push({ p: ev.closest_surface_point, kind: "result", label: "closest surface point (tool evidence)" });
        }
      } else if (st.call.tool === "volume") {
        if (a.region && isVec3(a.region.min)) { g.boxes.push({ min: a.region.min, max: a.region.max, kind: "query", label: "queried region" }); }
      } else if (st.call.tool === "pose_uncertainty") {
        if (isVec3(r.position_m)) { g.points.push({ p: r.position_m, kind: "result", label: "camera position (tool result)" }); }
      }
    });
    if (q.score && Array.isArray(q.score.gt) && isVec3(q.score.gt)) {
      g.points.push({ p: q.score.gt, kind: "truth", label: "camera position, ground truth (scored record)" });
    }
    return g;
  }

  /* Line-segment list (pairs of points) for a box wireframe and a tube of radius r around segment a-b. */
  function boxEdges(lo, hi) {
    var c = [];
    for (var i = 0; i < 8; i++) { c.push([i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]]); }
    var E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    return E.map(function (e) { return [c[e[0]], c[e[1]]]; });
  }
  function tubeEdges(a, b, r, rings, seg) {
    var d = sub(b, a), L = norm(d), ax = normalize(d);
    var ref = Math.abs(ax[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    var u = normalize(cross(ax, ref)), v = cross(ax, u), out = [], k, j;
    rings = Math.max(2, rings || Math.ceil(L / 0.15) + 1); seg = seg || 24;
    for (k = 0; k < rings; k++) {
      var c = add(a, scale(d, k / (rings - 1)));
      for (j = 0; j < seg; j++) {
        var t0 = 2 * Math.PI * j / seg, t1 = 2 * Math.PI * (j + 1) / seg;
        out.push([add(c, add(scale(u, r * Math.cos(t0)), scale(v, r * Math.sin(t0)))),
          add(c, add(scale(u, r * Math.cos(t1)), scale(v, r * Math.sin(t1))))]);
      }
    }
    for (j = 0; j < 4; j++) {
      var t = Math.PI * j / 2, o = add(scale(u, r * Math.cos(t)), scale(v, r * Math.sin(t)));
      out.push([add(a, o), add(b, o)]);
    }
    return out;
  }

  return { sub: sub, add: add, scale: scale, dot: dot, cross: cross, norm: norm, normalize: normalize,
    perspective: perspective, lookAt: lookAt, mul: mul, transform: transform,
    orbitEye: orbitEye, orbitRotate: orbitRotate, orbitZoom: orbitZoom, orbitPan: orbitPan, cameraBasis: cameraBasis,
    metresPerPixel: metresPerPixel, pixelsPerMetre: pixelsPerMetre, viewProjection: viewProjection,
    project: project, pick: pick, niceScaleLength: niceScaleLength, formatLength: formatLength,
    decodeC3RV: decodeC3RV, sigmaT: sigmaT, rampColor: rampColor, inBox: inBox, fmt4g: fmt4g,
    answerCell: answerCell, verdict: verdict, gtCell: gtCell, extractGeometry: extractGeometry, boxEdges: boxEdges, tubeEdges: tubeEdges,
    PITCH_LIMIT: PITCH_LIMIT };
}));
