// Makes a still portrait behave like a live video call: the head sways and turns, eyes blink,
// brows lift, and the jaw moves while the partner talks. MediaPipe Face Landmarker finds ~470 face
// points; the photo is then warped every frame with a WebGL triangle mesh built on those points.
// window.Face = { show(canvas, src) -> Promise<boolean>, stop(), setTalking(b), setListening(b), pulse() }
(() => {
  const MP = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
  const MODEL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
  const FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
  const EYES = [
    { upper: [246, 161, 160, 159, 158, 157, 173], lower: 145 },
    { upper: [466, 388, 387, 386, 385, 384, 398], lower: 374 },
  ];
  const BROWS = [70, 63, 105, 66, 107, 55, 65, 52, 53, 46, 300, 293, 334, 296, 336, 285, 295, 282, 283, 276];

  let detectorP = null;
  const detector = () => (detectorP ||= (async () => {
    const { FaceLandmarker, FilesetResolver } = await import(`${MP}/vision_bundle.mjs`);
    const fileset = await FilesetResolver.forVisionTasks(`${MP}/wasm`);
    return FaceLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath: MODEL }, runningMode: "IMAGE", numFaces: 1 });
  })().catch((e) => { detectorP = null; throw e; }));
  const delaunator = () => import("https://cdn.jsdelivr.net/npm/delaunator@5.0.1/+esm").then((m) => m.default);

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  // ---------- rig: points, triangles and per-point expression weights ----------
  async function buildRig(img) {
    const lm = (await detector()).detect(img).faceLandmarks?.[0];
    if (!lm) return null;
    const W = img.naturalWidth, H = img.naturalHeight;
    const face = lm.slice(0, 468).map((p) => [p.x * W, p.y * H, p.z * W]);
    const at = (i) => face[i];
    const dist = (a, b) => Math.hypot(at(a)[0] - at(b)[0], at(a)[1] - at(b)[1]);
    const faceW = dist(234, 454), faceH = dist(10, 152);
    const oval = FACE_OVAL.map(at);
    const cx = oval.reduce((s, p) => s + p[0], 0) / oval.length, cy = oval.reduce((s, p) => s + p[1], 0) / oval.length;

    const pts = face.map((p) => [p[0], p[1]]);
    const ring = []; // [index, follow amount]
    const seen = new Set(pts.map((p) => `${Math.round(p[0])},${Math.round(p[1])}`));
    const add = (x, y, follow) => {
      x = clamp(x, 0, W); y = clamp(y, 0, H);
      const key = `${Math.round(x)},${Math.round(y)}`;
      if (seen.has(key)) return;
      seen.add(key); ring.push([pts.length, follow]); pts.push([x, y]);
    };
    for (const [s, f] of [[1.3, 0.6], [1.75, 0.25]]) for (const p of oval) add(cx + (p[0] - cx) * s, cy + (p[1] - cy) * s, f);
    for (let i = 0; i <= 10; i++) { const u = i / 10; add(u * W, 0, 0); add(u * W, H, 0); add(0, u * H, 0); add(W, u * H, 0); }

    // Expression weights for the 468 face points.
    const mouthX = (at(61)[0] + at(291)[0]) / 2, lipTop = at(13)[1], lipBottom = at(14)[1], noseBottom = at(2)[1];
    const n = face.length;
    const jaw = new Float32Array(n), upLip = new Float32Array(n), blink = new Float32Array(n), brow = new Float32Array(n);
    const smileX = new Float32Array(n), smileY = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const [x, y] = face[i];
      const dx = (x - mouthX) / (faceW * 0.5);
      const across = clamp(1 - dx * dx * 0.9, 0, 1);
      jaw[i] = smooth(lipTop, lipTop + 0.6 * (lipBottom - lipTop) + 0.02 * faceH, y) * across;
      upLip[i] = y < lipTop ? smooth(noseBottom, lipTop, y) * across : 0;
    }
    for (const eye of EYES) {
      const xs = eye.upper.map((i) => face[i][0]);
      const mid = (Math.min(...xs) + Math.max(...xs)) / 2, half = (Math.max(...xs) - Math.min(...xs)) / 2;
      const lowY = face[eye.lower][1];
      for (const i of eye.upper) blink[i] = (lowY - face[i][1]) * clamp(1 - (Math.abs(face[i][0] - mid) / half) * 0.6, 0.3, 1) * 0.92;
    }
    for (const i of BROWS) brow[i] = 1;
    for (const [i, side, k] of [[61, -1, 1], [291, 1, 1], [76, -1, 0.5], [306, 1, 0.5]]) { smileX[i] = side * k; smileY[i] = k; }

    const tri = (await delaunator()).from(pts).triangles;
    return { W, H, face, pts, ring, tri, nose: at(1), faceW, faceH, center: [cx, cy], jaw, upLip, blink, brow, smileX, smileY };
  }

  // ---------- WebGL ----------
  const VS = `attribute vec2 a_pos; attribute vec2 a_uv; uniform vec2 u_center; uniform vec2 u_target; uniform vec2 u_view; uniform float u_s; varying vec2 v_uv;
    void main() { vec2 d = (a_pos - u_center) * u_s + u_target; vec2 c = d / u_view * 2.0 - 1.0; gl_Position = vec4(c.x, -c.y, 0.0, 1.0); v_uv = a_uv; }`;
  // Edges of the photo fade out so it blends into the blurred backdrop behind the canvas.
  const FS = `precision mediump float; uniform sampler2D u_tex; varying vec2 v_uv;
    void main() { vec4 c = texture2D(u_tex, v_uv); float e = min(min(v_uv.x, 1.0 - v_uv.x), min(v_uv.y, 1.0 - v_uv.y)); gl_FragColor = vec4(c.rgb, c.a * smoothstep(0.0, 0.12, e)); }`;
  let gl = null, prog = null, buf = {}, rig = null, canvas = null, raf = 0, token = 0;
  const cache = new Map();

  function initGL(cv) {
    if (gl && canvas === cv) return true;
    canvas = cv;
    gl = cv.getContext("webgl", { premultipliedAlpha: false, alpha: true, antialias: true });
    if (!gl) return false;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
    gl.useProgram(prog);
    buf = { pos: gl.createBuffer(), uv: gl.createBuffer(), idx: gl.createBuffer(), tex: gl.createTexture() };
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    return true;
  }

  function upload(img, r) {
    gl.bindTexture(gl.TEXTURE_2D, buf.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    const uv = new Float32Array(r.pts.length * 2);
    r.pts.forEach((p, i) => { uv[i * 2] = p[0] / r.W; uv[i * 2 + 1] = p[1] / r.H; });
    gl.bindBuffer(gl.ARRAY_BUFFER, buf.uv); gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf.idx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(r.tri), gl.STATIC_DRAW);
    r.out = new Float32Array(r.pts.length * 2);
  }

  // ---------- animation ----------
  const st = { talking: false, listening: false, m: 0, pulse: 0, brow: 0, smile: 0.25, blinkAt: -1, nextBlink: 1.5 };

  function frame(ms) {
    raf = requestAnimationFrame(frame);
    if (!rig || canvas.offsetParent === null) return;
    const t = ms / 1000, r = rig;

    const talkTarget = st.talking ? 0.2 + 0.55 * Math.abs(Math.sin(t * 10.7) * Math.sin(t * 6.1 + 1.3)) + st.pulse : 0;
    st.m += (talkTarget - st.m) * 0.35;
    st.pulse *= 0.86; st.brow *= 0.95;
    st.smile += ((st.listening ? 0.1 : st.talking ? -0.35 : -0.6) - st.smile) * 0.03;
    if (t > st.nextBlink) { st.blinkAt = t; st.nextBlink = t + 2 + Math.random() * 4 + (Math.random() < 0.15 ? -1.7 : 0); }
    const bp = (t - st.blinkAt) / 0.17, bl = bp >= 0 && bp <= 1 ? Math.sin(Math.PI * bp) : 0;

    const yaw = 0.07 * Math.sin(t * 0.37) + 0.03 * Math.sin(t * 0.93 + 1) + (st.talking ? 0.03 * Math.sin(t * 1.7) : 0);
    const pitch = 0.04 * Math.sin(t * 0.29 + 2) + (st.talking ? 0.035 * Math.sin(t * 2.4) : 0) + (st.listening ? 0.05 * Math.sin(t * 2.1) : 0);
    const roll = 0.03 * Math.sin(t * 0.23 + 0.5);
    const tx = 0.01 * r.faceW * Math.sin(t * 0.31), ty = 0.008 * r.faceH * Math.sin(t * 0.43 + 1);
    const [nx, ny, nz] = r.nose;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
    const pose = (x, y, z) => {
      const dx = x - nx, dy = y - ny, dz = z - nz;
      const x1 = dx * cy + dz * sy, z1 = -dx * sy + dz * cy;
      const y2 = dy * cp - z1 * sp;
      return [nx + x1 * cr - y2 * sr + tx, ny + x1 * sr + y2 * cr + ty];
    };

    const jawA = 0.045 * r.faceH * st.m, browA = 0.022 * r.faceH * st.brow;
    const smX = 0.012 * r.faceW * st.smile, smY = 0.01 * r.faceH * st.smile;
    const out = r.out;
    for (let i = 0; i < r.face.length; i++) {
      const [x0, y0, z0] = r.face[i];
      const x = x0 + r.smileX[i] * smX;
      const y = y0 + r.jaw[i] * jawA - r.upLip[i] * jawA * 0.25 + r.blink[i] * bl - r.brow[i] * browA - r.smileY[i] * smY;
      const p = pose(x, y, z0);
      out[i * 2] = p[0]; out[i * 2 + 1] = p[1];
    }
    for (const [i, follow] of r.ring) {
      const [x0, y0] = r.pts[i], p = pose(x0, y0, nz);
      out[i * 2] = x0 + (p[0] - x0) * follow; out[i * 2 + 1] = y0 + (p[1] - y0) * follow;
    }
    for (let i = r.face.length; i < r.pts.length; i++) if (!r.ring.some((e) => e[0] === i)) { out[i * 2] = r.pts[i][0]; out[i * 2 + 1] = r.pts[i][1]; }

    const dpr = window.devicePixelRatio || 1, cw = Math.round(canvas.clientWidth * dpr), ch = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    gl.viewport(0, 0, cw, ch);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    // Frame like a real call: the face is about half the screen wide, with eyes a little above the middle.
    const s = Math.min((cw * 0.4) / r.faceW, (ch * 0.28) / r.faceH) * (1 + 0.015 * Math.sin(t * 0.21));
    const shakeX = cw * (0.012 * Math.sin(t * 0.53) + 0.004 * Math.sin(t * 1.9)), shakeY = ch * (0.008 * Math.sin(t * 0.41 + 2) + 0.003 * Math.sin(t * 2.3));
    gl.uniform2f(gl.getUniformLocation(prog, "u_center"), r.center[0], r.center[1]);
    gl.uniform2f(gl.getUniformLocation(prog, "u_target"), cw / 2 + shakeX, ch * 0.4 + shakeY);
    gl.uniform2f(gl.getUniformLocation(prog, "u_view"), cw, ch);
    gl.uniform1f(gl.getUniformLocation(prog, "u_s"), s);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf.pos); gl.bufferData(gl.ARRAY_BUFFER, out, gl.DYNAMIC_DRAW);
    const aPos = gl.getAttribLocation(prog, "a_pos"); gl.enableVertexAttribArray(aPos); gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf.uv);
    const aUv = gl.getAttribLocation(prog, "a_uv"); gl.enableVertexAttribArray(aUv); gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf.idx);
    gl.drawElements(gl.TRIANGLES, r.tri.length, gl.UNSIGNED_SHORT, 0);
  }

  window.Face = {
    async show(cv, src) {
      const my = ++token;
      try {
        const img = new Image();
        img.src = src; await img.decode();
        const key = src.split("?")[0].slice(0, 200) + img.naturalWidth + "x" + img.naturalHeight;
        const r = cache.get(key) || (await buildRig(img));
        if (!r || my !== token || !initGL(cv)) return false;
        cache.set(key, r);
        upload(img, r); rig = r;
        if (!raf) raf = requestAnimationFrame(frame);
        return true;
      } catch (e) {
        console.warn("Face animation unavailable:", e);
        return false;
      }
    },
    stop() { token++; rig = null; cancelAnimationFrame(raf); raf = 0; },
    setTalking(b) { st.talking = b; },
    setListening(b) { st.listening = b; },
    pulse() { st.pulse = 0.35; if (Math.random() < 0.12) st.brow = 1; },
  };
})();
