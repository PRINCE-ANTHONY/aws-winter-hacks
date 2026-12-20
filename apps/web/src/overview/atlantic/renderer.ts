import {
  clamp01,
  computeWishMeteor,
  daylightAlpha,
  ease,
  MAX_FRAME_DT_S,
  MIN_FRAME_DT_S,
  snowFade,
  starsOpacity,
  stepPhase,
  WISH_PAUSED_OFFSET_MS,
} from './motion';

const TAU = Math.PI * 2;

export interface AtlanticRendererState {
  phase: number;
  goal: number;
  paused: boolean;
  tMs: number;
  wishStartMs: number;
  width: number;
  height: number;
  snowClearedCount: number;
}

export interface AtlanticRenderer {
  resize(width: number, height: number): void;
  setTheme(isDay: boolean, immediate?: boolean): void;
  setPaused(isPaused: boolean): void;
  setHidden(isHidden: boolean): void;
  setBankAnchor(left: number, right: number): void;
  makeWish(): void;
  sweep(x: number, y: number): void;
  endSweep(): void;
  clearSnow(): void;
  dispose(): void;
  getState(): AtlanticRendererState;
}

interface Flake {
  x: number;
  y: number;
  z: number;
  seed: number;
  vx: number;
  vy: number;
}

interface Bank {
  x: number;
  y: number;
  n: number;
  max: number;
}

function makeCanvas() {
  return document.createElement('canvas');
}

/**
 * Self-contained Canvas 2D renderer ported faithfully from WinterWise-Dusk-and-Dawn.html.
 * Zero React state updates per frame, zero network calls, zero external media, zero leaks.
 */
export function createAtlanticRenderer(
  canvas: HTMLCanvasElement,
  options: {
    initialDay: boolean;
    initialPaused: boolean;
    onHint?: (msg: string) => void;
  },
): AtlanticRenderer {
  const layer = makeCanvas();
  const sunSky = makeCanvas();
  const veil = makeCanvas();
  const skyline = makeCanvas();
  const lightRidge = makeCanvas();
  const cape = makeCanvas();
  const secondCape = makeCanvas();

  let ctx: CanvasRenderingContext2D | null = null;
  let c: CanvasRenderingContext2D;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    ctx = null;
  }

  let W = 0;
  let H = 0;
  let Y = 0;
  let D = 1;
  let mobile = false;
  let mx = 0;
  let my = 0;
  let disc = 34;
  let rift = 0;
  let driftX = 0;
  let skyMix = options.initialDay ? 1 : 0;
  let beaconX = 0;
  let beaconY = 0;
  let scale = 1;
  let seed = 233;
  let day = options.initialDay;
  let phase = options.initialDay ? 1 : 0;
  let goal = phase;
  let speed = 0;
  let paused = options.initialPaused;
  let hidden = false;
  let disposed = false;
  let t = 0;
  let shoot = -10000;
  let last = 0;
  let frame = 0;
  let snowClearedCount = 0;
  let lastSweep: [number, number] | null = null;
  let bankAnchor: [number, number] | null = null;

  let points: Array<[number, number, number]> = [];
  let spots: Array<[number, number, number]> = [];
  let ridge: Array<[number, number]> = [];
  let flakes: Flake[] = [];
  let banks: Bank[] = [];
  let rollers: Array<[number, number, number, number, number]> = [];
  let sparkles: Array<[number, number, number, number, number]> = [];

  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const emitHint = (msg: string) => options.onHint?.(msg);

  function rect(x: number, y: number, w: number, h: number, col: string | CanvasGradient) {
    c.fillStyle = col;
    c.fillRect(x, y, w, h);
  }
  function dot(x: number, y: number, r: number, col: string | CanvasGradient) {
    c.fillStyle = col;
    c.beginPath();
    c.arc(x, y, r, 0, TAU);
    c.fill();
  }
  function line(a: number, b: number, x: number, y: number, col: string | CanvasGradient, width = 1) {
    c.beginPath();
    c.moveTo(a, b);
    c.lineTo(x, y);
    c.lineWidth = width;
    c.strokeStyle = col;
    c.stroke();
  }
  function poly(col: string | CanvasGradient, ...pts: Array<[number, number]>) {
    c.fillStyle = col;
    c.beginPath();
    for (const [x, y] of pts) c.lineTo(x, y);
    c.closePath();
    c.fill();
  }
  function oval(x: number, y: number, a: number, b: number, fill: string, angle = 0) {
    c.beginPath();
    c.ellipse(x, y, a, b, angle, 0, TAU);
    c.fillStyle = fill;
    c.fill();
  }
  function gradient(top: number, end: number, colors: string[]) {
    const g = c.createLinearGradient(0, top, 0, end);
    colors.forEach((col, i) => g.addColorStop(i / (colors.length - 1), col));
    return g;
  }
  function glow(x: number, y: number, r: number, col: string) {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, col);
    g.addColorStop(1, col.slice(0, 7) + '00');
    dot(x, y, r, g);
  }

  function prepareAurora() {
    veil.width = Math.max(1, Math.ceil(W * 1.12));
    veil.height = Math.max(1, Math.ceil(Y));
    const v = veil.getContext('2d');
    if (!v) return;
    const im = v.createImageData(veil.width, veil.height);
    const si = Math.sin;
    for (let x = 0; x < veil.width; x++) {
      const u = x / veil.width;
      const p = u * 10.8;
      const haze = 0.64 + 0.36 * si(44 * u + si(122 * u));
      const rays = 0.74 + 0.18 * rand() + 0.06 * si(x * 0.44) + 0.05 * si(x * 0.17);
      let bend = 0.385 + 0.108 * si(p + 1.29) + 0.044 * si(2.45 * p - 0.33) + 0.014 * si(p * 5 + 0.8);
      if (mobile) bend = bend * 0.61 + 0.28;
      const rise = 0.27 + 0.06 * si(p * 2.16) + 0.03 * si(4 * p);
      const strength = (0.56 + 0.42 * si(p - 1.4) ** 2) * (0.76 + 0.24 * haze) * rays;
      for (let y = 0; y < veil.height; y++) {
        const z = y / Y;
        const d = bend - z;
        const j = (y * veil.width + x) * 4;
        const a = Math.exp(-((d / (d > 0 ? rise : 0.039)) ** 2));
        const lower = Math.exp(-(((d - 0.022) / 0.041) ** 2));
        const echo = Math.exp(-(((d + 0.09 + 0.064 * si(p * 1.23)) / (d > -0.1 ? 0.14 : 0.036)) ** 2));
        const violet = Math.exp(-(((d - 0.17) / 0.14) ** 2));
        im.data[j] = (21 * a + 14 * lower + 56 * violet) * strength;
        im.data[j + 1] = (106 * a + 65 * lower + 43 * echo + 7 * violet) * strength;
        im.data[j + 2] = (78 * a + 31 * lower + 59 * echo + 66 * violet) * strength;
        im.data[j + 3] = 255 * Math.max(0, Math.min(1, y / 48, (veil.height - y) / 100));
      }
    }
    v.putImageData(im, 0, 0);
  }

  function aurora() {
    if (!veil.width || !veil.height) return;
    c.save();
    c.globalCompositeOperation = 'screen';
    c.globalAlpha = (0.78 + 0.06 * Math.sin(t / 5430)) * (1 - ease(phase / 0.49));
    const drift = Math.floor(W * 0.055 * (1 + Math.sin(t / 11600)));
    for (let x = 0; x < W; x += 5) {
      const offset = Math.sin((x / W) * 9 + t / 3900) * 8 + Math.sin((x / W) * 22 - t / 5400) * 3;
      c.drawImage(veil, x + drift, 0, 5, Y, x, Math.round(offset), 5, Y);
    }
    c.restore();
  }

  function newSnow() {
    flakes = [];
    banks = [];
    const n = Math.floor((W * H) / 1550);
    for (let i = 0; i < n; i++) {
      const z = rand() ** 1.7;
      flakes.push({ x: rand() * W, y: rand() * Math.max(10, H - 52), z, seed: rand() * TAU, vx: 0, vy: 0 });
    }
    const left = bankAnchor ? bankAnchor[0] + 16 : W * 0.055 + 16;
    const right = bankAnchor ? bankAnchor[1] - 16 : W * 0.945 - 16;
    for (let i = left; i < right; i += 2) {
      const thickness = 6 + 3 * Math.sin(i * 0.027) + 1.3 * Math.sin(i * 0.081) + rand() * 1.7;
      banks.push({ x: i, y: H - 51, n: thickness, max: thickness + 5 });
    }
    for (let i = 1; i < ridge.length - 2; i++) {
      const [a, b] = ridge[i];
      const [d, e] = ridge[i + 1];
      for (let x = a; x < d; x += 1.7) {
        const m = 2.2 + 1.65 * Math.sin(x * 0.1) + rand() * 1.25;
        banks.push({ x, y: b + ((e - b) * (x - a)) / (d - a), n: m, max: m + 1.5 });
      }
    }
  }

  function sweepAt(x: number, y: number) {
    const range = mobile ? 50 : 78;
    for (const f of flakes) {
      const dx = f.x - x;
      const dy = f.y - y;
      const q = Math.hypot(dx, dy);
      if (q < range) {
        const a = Math.atan2(dy, dx);
        const v = range - q + rand() * 14;
        f.x += Math.cos(a) * v;
        f.y += Math.sin(a) * v;
        f.vx = Math.cos(a) * v * 1.45;
        f.vy = Math.sin(a) * v * 0.8;
      }
    }
    for (const b of banks) {
      const q = Math.hypot(b.x - x, b.y - y);
      if (q < range) b.n *= Math.max(0, (q / range - 0.73) * 3.7);
    }
  }

  function snowfall(dt: number) {
    const fade = snowFade(phase);
    c.globalAlpha = fade;
    for (const b of banks) {
      if (dt) b.n = Math.min(b.max, b.n + dt * 0.46);
      if (b.n > 0.12) {
        rect(b.x, b.y - b.n, 2.4, b.n, '#e4f2ff');
        rect(b.x, b.y - b.n, 2.4, Math.min(b.n, 2), '#ffffff');
      }
    }
    for (const f of flakes) {
      const z = f.z;
      const ph = f.seed + t * 0.00068;
      if (dt) {
        f.x += dt * (7 + z * 10 + Math.sin(ph) * 16 + Math.cos(t / 3300) * 9 + f.vx);
        f.y += dt * (14 + z * 49 + 3 * Math.cos(ph) + f.vy);
        f.vx *= 0.88;
        f.vy *= 0.88;
        if (f.x > W + 6) f.x = -5;
        if (f.x < -6) f.x = W + 5;
        if (f.y > H - 53) {
          f.y = -4;
          f.x = rand() * W;
        }
      }
      c.globalAlpha = fade;
      const radius = 0.56 + z * 1.95;
      if (z > 0.82) dot(f.x, f.y, radius * 1.7, '#f3fbff40');
      c.globalAlpha = (0.58 + z * 0.41) * fade;
      dot(f.x, f.y, radius, '#ffffff');
      c.globalAlpha = 1;
    }
  }

  function stars() {
    for (let i = 0; i < (W * Y) / 347; i++) {
      const x = rand() * W;
      const y = rand() * Y * 0.91;
      const a = rand() ** 2.4;
      c.globalAlpha = (0.36 + rand() * 0.64) * (1 - (y / Y) ** 3);
      dot(x, y, 0.26 + a * 0.88, rand() > 0.87 ? '#ffebc9' : '#ecf7ff');
      if (a > 0.92) {
        glow(x, y, 5, '#bdeaff6e');
        points.push([x, y, rand() * 7]);
      }
    }
    c.globalAlpha = 1;
    for (let i = 0; i < W * 5; i++) {
      const x = rand() * W;
      const y = Y * 0.76 - (x * Y * 0.75) / W + (rand() + rand() + rand() - 1.5) * 142;
      dot(x, y, 0.14 + rand() * 0.51, '#c6eaff64');
    }
  }

  function mountains() {
    for (let j = 0; j < 3; j++) {
      let v = 0;
      const pts: Array<[number, number]> = [[0, Y]];
      const q = mobile ? 0.52 : 1;
      for (let x = 0; x < W + 4; x += 3) {
        v = v * 0.9 + rand() * 5 - 2.5;
        const a = Math.abs(x / W - 0.6);
        const h =
          Y -
          Math.max(0, a - 0.036) *
            q *
            (228 + 48 * Math.sin(x / 41 + j) + 30 * Math.sin(x / 15 + j * 3) + 14 * Math.sin(x / 7)) -
          (j === 0 ? 15 : 7) +
          v +
          j * (10 + a * 48);
        pts.push([x, h]);
      }
      const light = day ? ['#bdd4e5', '#91b2c9', '#5d879f'] : ['#496380', '#254562', '#112d46'];
      poly(light[j], ...pts, [W, Y]);
      if (j < 2) {
        for (let k = 1; k < pts.length - 1; k++) {
          const [x, y] = pts[k];
          const [nx, ny] = pts[k + 1];
          const a = Math.max(0, Y - y - 19) * 0.28;
          if (a < 2) continue;
          const len = a * (0.6 + 0.33 * Math.sin(x * 0.18) + rand() * 0.39);
          poly(
            day ? (ny > y ? '#f5faff' : '#d3e5ef') : ny > y ? '#90b5cb' : '#527a99',
            [x, y],
            [nx, ny],
            [nx - 4, ny + len],
            [x - 3, y + len * 0.63],
          );
        }
      }
    }
  }

  function tree(x: number, y: number, s: number, col: string) {
    line(x, y, x, y - s, col, s * 0.022);
    for (let k = 1; k < 20; k++) {
      const f = k / 21;
      const w = s * (0.013 + f * 0.164);
      const b = y - s + f * s;
      for (const dir of [-1, 1]) {
        const end = x + dir * w * (rand() * 0.47 + 0.74);
        const v = b + s * rand() * 0.04;
        poly(col, [x, b - s * 0.146], [end, v], [x, b - s * 0.01]);
        if (k % 2 === 1 && Math.sin(k * 8 + x * 17 + dir * 4) > -0.33) {
          const hue = day ? '#ecf6ffb3' : '#7197ae69';
          poly(hue, [x, b - s * 0.14], [end, v], [end * 0.6 + x * 0.4, v - s * 0.018], [x, b - s * 0.095]);
        }
      }
    }
  }

  function house(x: number, y: number, s: number) {
    c.save();
    c.translate(x, y);
    c.scale(s, s);
    const wall = day ? '#e3dbcb' : '#8494ad';
    const roof = day ? '#954d43' : '#242338';
    rect(-18, -15, 36, 15, wall);
    rect(-18, -15, 13, 15, day ? '#fef4dd' : '#c3b4aa');
    poly(wall, [-18, -15], [-12, -24], [-5, -15]);
    poly(roof, [-12, -25], [13, -25], [21, -14], [-5, -14]);
    line(-20, -14, -12, -25, roof, 2);
    poly(day ? '#ffffff' : '#c1d7eb', [-12, -26], [14, -26], [22, -15], [-5, -16]);
    rect(8, -29, 3, 8, roof);
    rect(-14, -9, 4, 9, roof);
    for (const a of [-1, 10]) {
      rect(a, -10, 5, 6, day ? '#365066' : '#ffda88');
      if (!day) glow(a + 2, -6, 10, '#ffbb5655');
    }
    c.restore();
  }

  function tower(x: number, y: number, s: number) {
    c.save();
    c.translate(x, y);
    c.scale(s, s);
    const dark = day ? '#364659' : '#101d35';
    const light = day ? '#fffdf3' : '#d4d9e0';
    poly(light, [-15, 0], [-8, -87], [8, -87], [15, 0]);
    poly(day ? '#bacbd2' : '#677890', [0, -87], [8, -87], [15, 0], [3, 0]);
    for (const k of [25, 60]) {
      const a = 15 - 0.08 * k;
      poly(day ? '#dd654b' : '#aa5152', [-a, -k], [a, -k], [a - 1, -k - 12], [1 - a, -k - 12]);
      poly('#562e3d77', [2, -k], [a, -k], [a - 1, -k - 12], [1, -k - 12]);
    }
    for (const k of [14, 49, 82]) rect(-5, -k, 4, k === 14 ? 14 : 7, dark);
    rect(-13, -90, 26, 4, dark);
    rect(-9, -104, 18, 14, day ? '#e7f9ff' : '#ffe9a2');
    for (const k of [-9, -3, 3, 9]) rect(k, -104, 1.5, 14, dark);
    poly(dark, [-14, -104], [0, -115], [14, -104]);
    line(-14, -104, 0, -115, '#ddeeff', 2);
    rect(-0.8, -123, 1.6, 11, dark);
    dot(0, -123, 1.6, dark);
    line(-14, -96, 14, -96, dark, 1);
    for (let a = -14; a <= 14; a += 4) line(a, -96, a, -90, dark);
    if (!day) glow(0, -97, 25, '#ffcc6933');
    c.restore();
  }

  function buildHeadland() {
    let s = Math.min(1.2, W / 1150);
    if (mobile) s = Math.min(0.74, W / 660);
    const X = W * (mobile ? 0.857 : 0.817);
    const B = Y - 54 * s;
    scale = s;
    beaconX = X;
    beaconY = B - 97 * s;
    const shore = day ? '#254e5d' : '#091c31';
    for (let i = 0; i < 39; i++) {
      const x = X + rand() * W * 0.26;
      tree(x, B + 4 * s, (18 + rand() * 83) * s * Math.min(1, (x - X) / 112), day ? '#336574' : '#112e43');
    }
    house(X - 44 * s, B + 5 * s, 0.91 * s);
    tower(X, B, s);
    house(X + 30 * s, B + 4 * s, 0.84 * s);
    const edge: Array<[number, number]> = [
      [W, Y + 46],
      [X - 128 * s, Y + 7 * s],
      [X - 114 * s, Y - 4 * s],
      [X - 92 * s, Y - 11 * s],
      [X - 87 * s, Y - 21 * s],
      [X - 69 * s, Y - 26 * s],
      [X - 61 * s, B + 12 * s],
      [X - 23 * s, B + 4 * s],
      [X - 16 * s, B - 1],
      [X + 20 * s, B],
      [X + 64 * s, B + 3],
      [W, B - 27],
    ];
    ridge = edge;
    poly(shore, ...edge);
    for (let i = 2; i < edge.length - 2; i++) {
      const [x, y] = edge[i];
      poly(day ? '#437578' : '#173148', [x, y], [x + 24 * s, y - 2], [x + 5 * s, y + 19 * s], [x - 13 * s, y + 24 * s]);
    }
    for (let i = 0; i < 34; i++) {
      const x = X + (rand() * 225 - 126) * s;
      const y = Y + rand() * 20 * s;
      poly(shore, [x - 10, y], [x - 4, y - rand() * 10], [x + 3, y - 5], [x + 10, y]);
      line(x - 12, y, x + 12, y, '#dff7ff60');
    }
    for (let i = 0; i < 18; i++) {
      const x = W - rand() * W * 0.09;
      tree(x, Y + 15, (45 + rand() * 125) * s, shore);
    }
    for (let i = 0; i < 24; i++) {
      const x = W - rand() * W * 0.13;
      tree(x, H - 5, (36 + rand() * 130) * s, day ? '#163e4f' : '#081828');
    }
  }

  function initSea() {
    rollers = [];
    sparkles = [];
    for (let i = 0; i < Math.round(W * 1.24); i++) {
      const d = rand() ** 1.45;
      rollers.push([W * rand(), (H - Y) * d, (4 + rand() * 21) * (0.46 + d), rand() * TAU, rand() * 0.45 + 0.55]);
    }
    for (let i = 0; i < (mobile ? 205 : 365); i++) {
      const d = rand() ** 1.23;
      const u = rand() + rand() - 1;
      sparkles.push([mx + u * ((mobile ? 34 : 48) + d * 98), d * (H - Y), rand() * TAU, rand() * 14 + 3, 1 - Math.abs(u)]);
    }
  }

  function sea(sec: number) {
    c.save();
    c.beginPath();
    c.rect(0, Y, W, H - Y);
    c.clip();
    for (let j = 0; j < 19; j++) {
      const dist = (j + 1) / 19;
      const y = Y + dist * dist * (H - Y) * 0.92;
      c.beginPath();
      for (let x = -8; x <= W + 10; x += 8) {
        const a = x * 0.032 + 3 * j - sec * 1.13;
        const v = Math.sin(a) + 0.42 * Math.sin(a * 2.2 + sec * 0.62) + 0.62 * Math.sin(x * 0.017 + j * 0.22 - sec * 0.97);
        c.lineTo(x, y + v * (0.32 + dist * 2.45));
      }
      c.lineWidth = 0.5 + 1.2 * dist;
      c.strokeStyle = skyMix > 0.5 ? '#deffff42' : '#a2e3f624';
      c.stroke();
      c.lineTo(W, H);
      c.lineTo(0, H);
      c.fillStyle = j % 2 ? '#1330560d' : '#a8ebf708';
      c.fill();
    }
    c.restore();
    const s = Math.sin;
    for (let i = 0; i < rollers.length; i++) {
      const [x, y, w, p, f] = rollers[i];
      const d = y / Math.max(1, H - Y);
      const ph = x * 0.034 + y * 0.23 - sec * 1.25;
      const swell = s(ph) + 0.58 * s(x * 0.021 - y * 0.167 - sec * 0.91);
      const v = 0.5 + 0.5 * s(ph + p - sec * f);
      const px = ((x + w + W + s(p + sec * f) * 6 + sec * (2 + 8 * d)) % (W + w)) - w;
      const py = Y + y + (0.55 + 1.4 * d) * swell;
      if (py <= Y) continue;
      c.globalAlpha = 0.045 + 0.19 * v;
      rect(px, py, w * (0.58 + 0.39 * v), 0.65 + 0.73 * d, i % 5 < 2 ? '#bcf4fa' : '#081f3d');
    }
    for (const [x, y, p, w, f] of sparkles) {
      const wave = s(y * 0.34 + sec * 1.47 + x * 0.04);
      const bright = 0.5 + 0.5 * s(p + 1.7 * sec + wave * 1.65);
      c.globalAlpha = (0.11 + 0.74 * bright ** 2) * f;
      rect(
        x + driftX + 7 * wave + 4 * s(sec * 0.55 + p),
        Y + 1 + y + wave * (0.6 + y * 0.009),
        w * (0.42 + bright),
        0.46 + bright * 1.3,
        skyMix > 0.5 ? '#fffdea' : '#ffecc2',
      );
    }
    c.globalAlpha = 1;
  }

  function lantern(sec: number) {
    const a = (sec * TAU) / 14.8 - 0.27;
    const side = -Math.cos(a);
    const depth = Math.sin(a);
    const near = (1 + depth) * 0.5;
    const x = beaconX;
    const y = beaconY;
    const len = Math.min(W * 0.32, 362) * (0.87 + 0.22 * near);
    const dx = side * len;
    const dy = depth * len * 0.257 + len * 0.01;
    const width = scale * (20 + near * 24 + Math.max(0, depth) * 25);
    c.save();
    c.translate(x, y);
    c.rotate(Math.atan2(dy, dx));
    const l = Math.hypot(dx, dy);
    const g = c.createLinearGradient(0, 0, l, 0);
    g.addColorStop(0, '#ffe8a5aa');
    g.addColorStop(0.34, '#ffe6a383');
    g.addColorStop(0.8, '#ffe7b638');
    g.addColorStop(1, '#ffdf8e00');
    c.globalCompositeOperation = 'screen';
    for (let j = 0; j < 6; j++) {
      const h = width * (0.58 + j * 0.16);
      c.globalAlpha = (1 - skyMix) * (0.032 + 0.045 * near);
      poly(g, [0, -3 * scale], [l, -h], [l, h], [0, 3 * scale]);
    }
    c.restore();
    c.save();
    c.globalAlpha = 1 - skyMix;
    const caustic = Math.max(0, depth) ** 8;
    glow(x, y, scale * (42 + 46 * caustic), '#ffbf525e');
    glow(x + side * 4 * scale, y, scale * (14 + 13 * caustic), '#ffe091d8');
    dot(x + side * 4 * scale, y, (2.4 + caustic * 1.6) * scale, '#fffcea');
    if (caustic > 0.02) {
      c.globalAlpha = caustic * 0.52 * (1 - skyMix);
      line(x - 34 * scale, y, x + 34 * scale, y, '#ffefcc', 1);
      for (let j = 0; j < 17; j++) {
        const xx = x + side * 110 + Math.sin(j * 3 + sec) * 9;
        rect(xx, Y + 23 + j * 2.6 + Math.sin(sec + j), 4 + 8 * Math.cos(j * 1.31 + sec) ** 2, 1, '#ffcd83');
      }
      c.globalAlpha = 1;
    }
    c.restore();
  }

  function owl(x: number, y: number, size: number, ph: number, direction: number, fly: number) {
    c.save();
    c.translate(x, y);
    c.scale(size * direction, size);
    const flap = Math.sin(ph) * fly;
    c.rotate(0.055 * flap);
    if (fly > 0.1) {
      for (const k of [-1, 1]) {
        c.save();
        c.scale(k, 1);
        const reach = 6 + 13 * fly;
        const tip = flap * 12 - 2;
        c.beginPath();
        c.moveTo(1, -1);
        c.bezierCurveTo(5, -6 + flap * 4, reach * 0.64, tip - 6, reach, tip);
        c.lineTo(reach - 4, tip + 0.3);
        c.lineTo(reach - 1, tip + 2);
        c.lineTo(reach - 6, tip + 1.7);
        c.lineTo(reach - 3, tip + 4);
        c.bezierCurveTo(reach * 0.37, tip + 3, 7, 5, 2, 3);
        c.closePath();
        c.fillStyle = '#122032';
        c.fill();
        c.beginPath();
        c.moveTo(3, -2);
        c.quadraticCurveTo(reach * 0.53, tip - 5, reach - 0.5, tip);
        c.lineTo(reach - 3, tip);
        c.quadraticCurveTo(8, tip - 1, 4, 1);
        c.fillStyle = '#8ea9bc';
        c.fill();
        c.restore();
      }
    }
    oval(0, 2, 4.2, 5.3, '#142236');
    oval(0.6, 2.5, 2.9, 3.8, '#c4c6b9');
    poly('#111c2f', [-4, -3], [-5, -8], [0, -5], [5, -8], [4, -2]);
    oval(0, -2, 5, 4.3, '#172537');
    for (const d of [-1, 1]) {
      dot(1.85 * d, -2, 2.15, '#dedbca');
      dot(1.85 * d, -2, 1.33, '#edb759');
      dot(1.85 * d + 0.32, -2, 0.75, '#132033');
    }
    poly('#93592b', [-0.9, -0.4], [0.9, -0.4], [0, 1.3]);
    c.restore();
  }

  function nightFlight(sec: number) {
    for (let i = 0; i < 2; i++) {
      const q = (sec / (i ? 23 : 19) + (i ? 0.69 : 0.126)) % 1;
      const back = q >= 0.5;
      const f = Math.min(1, (q % 0.5) / 0.38);
      const u = f * f * (3 - 2 * f);
      const v = back ? 1 - u : u;
      const air = Math.sin(f * Math.PI);
      const s = scale;
      const startX = beaconX + (i ? 12 : 0) * s;
      const startY = beaconY - (i ? 1 : 26) * s - (mobile ? 4 : 5);
      const forestX = W * (i ? 0.931 : 0.969);
      const forestY = Y - (i ? 81 : 69) * s;
      const phi = sec * (i ? 11.4 : 10.2) + i;
      const x = startX + (forestX - startX) * v + air * (back ? -0.022 : 0.012) * W;
      const y =
        startY +
        (forestY - startY) * v -
        air * ((back ? 46 : 70) + i * 21) * s +
        air * (Math.sin(phi) * 1.65 + Math.sin(sec * 2) * 3);
      owl(x, y, (mobile ? 0.63 : 0.83) * (i ? 0.79 : 1) * (1 + 0.26 * air), phi, back ? -1 : 1, Math.min(1, air * 4));
    }
  }

  function gull(x: number, y: number, k: number, ph: number, dir: number) {
    c.save();
    c.translate(x, y);
    c.scale(k * dir, k);
    c.rotate(Math.sin(ph * 0.32) * 0.12);
    const glide = 0.5 + 0.5 * Math.sin(ph * 0.29);
    const beat = Math.sin(ph) * Math.pow(glide, 1.5);
    const wing = (sign: number, near: boolean) => {
      c.save();
      c.scale(sign, 1);
      const tip = -3 + beat * 9 + (near ? 0 : -2.5);
      const elbow = -4 + beat * 4;
      c.beginPath();
      c.moveTo(-1, 0);
      c.bezierCurveTo(3, elbow - 1, 6, elbow - 1, 8, elbow);
      c.bezierCurveTo(10, elbow, 13, tip - 1, 16, tip);
      c.quadraticCurveTo(13, tip + 0.6, 10, elbow + 2);
      c.quadraticCurveTo(5, elbow + 1, 1, 2);
      c.closePath();
      c.fillStyle = near ? '#43617a' : '#6b8399';
      c.fill();
      c.beginPath();
      c.moveTo(2, -0.6);
      c.quadraticCurveTo(6, elbow - 1.4, 11, elbow + 0.3);
      c.quadraticCurveTo(6, elbow + 0.5, 2, 0.25);
      c.fillStyle = '#e5f3fe';
      c.fill();
      poly('#183247', [10, elbow], [16, tip], [12, tip + 1], [13, tip + 1.5], [10, elbow + 1.8]);
      c.restore();
    };
    wing(-1, false);
    poly('#516677', [-1, 1], [-6, 1], [-7, 3], [0, 2]);
    oval(0, 1, 4, 1.65, '#60778a', -0.18);
    oval(0.8, 0.45, 3.7, 1.2, '#fffdf6', -0.18);
    dot(3.8, -0.4, 1.28, '#ffffff');
    poly('#b6742b', [4.6, -0.6], [7, -0.25], [4.6, 0.1]);
    dot(4, -0.6, 0.28, '#14243d');
    wing(1, true);
    c.restore();
  }

  function dayFlock(sec: number) {
    const dl = daylightAlpha(phase);
    for (let i = 0; i < 13; i++) {
      const head = i < 7;
      const idx = head ? i : i - 7;
      const unit = mobile ? 0.56 : 1;
      const dir = head ? -1 : 1;
      const offset = Math.ceil(idx / 2) * (head ? 31 : 24) * unit;
      const progress = (sec / (head ? 43 : 52) + (head ? 0.43 : 0.66)) % 1;
      const x = (head ? 1.24 - 1.54 * progress : 1.54 * progress - 0.3) * W - dir * offset;
      const y = Y - (head ? 135 : 75) * unit - 13 + (idx % 2 ? 1 : -1) * (offset * 0.47) + 8 * Math.sin(sec * 0.61 + i * 0.64);
      const ph = sec * (3.7 + i * 0.09) + i * 2.4;
      c.globalAlpha = dl * (head ? 0.94 : 0.76) * Math.min(1, progress * 15, (1 - progress) * 15);
      gull(x, y, (head ? 0.95 : 0.64) * unit * (0.9 + 0.2 * Math.cos(i * 4)), ph, dir);
    }
    c.globalAlpha = 1;
  }

  function boat(sec: number, f: number, depth: number, s: number, second: boolean) {
    const x = W * ((mobile ? 0.84 : 0.835) - f * (mobile ? 0.71 : 0.76));
    const y = Y + depth;
    const bob = Math.sin(sec * 1.47 + f * 21);
    const rock = Math.sin(sec * 1.16 + f * 27);
    const ink = '#20384b';
    const teak = '#a25337';
    c.save();
    c.globalAlpha = daylightAlpha(phase) * Math.min(1, Math.max(0, f * 10), Math.max(0, (1 - f) * 7));
    c.translate(x, y + bob * 1.15);
    c.scale(s, s);
    const opacity = c.globalAlpha;
    for (let i = 0; i < 32; i++) {
      const z = (i / 32 + sec * 0.16) % 1;
      const xx = z * 76 + 14;
      const yy = z * (i % 2 ? 8 : -5) + Math.sin(i * 14 + sec) * 1.3;
      line(xx, yy, xx + 8, yy + 0.44, 'rgba(243,254,255,' + 0.6 * (1 - z) + ')', 0.85);
    }
    oval(0, 1, 28, 2.2, '#1e455c52');
    for (let j = 1; j <= 17; j++) {
      c.globalAlpha = opacity * (1 - j / 18) * 0.53;
      const ripple = Math.sin(j * 4.3 + sec * 2) * 4;
      rect(-14 + ripple, j * 1.45, 31 - j * 1.2, 1.06, j < 4 ? ink : second ? '#d9774a' : '#fff8d5');
    }
    c.globalAlpha = opacity;
    c.rotate(rock * 0.036);
    if (second) {
      rect(-13, -18, 24, 12, '#fff5df');
      poly('#a9c0cb', [6, -18], [12, -18], [13, -6], [6, -6]);
      rect(-15, -20, 29, 2.8, teak);
      rect(9, -27, 4, 8, ink);
      for (let i = 0; i < 3; i++) rect(-11 + i * 7, -15, 5, 5, ink);
      line(-3, -20, -3, -31, ink, 1);
      line(-10, -25, 4, -25, ink, 1);
      dot(-3, -31, 1, '#f4ad5a');
      line(19, -7, 20, -15, ink, 1);
      line(20, -15, 8, -26, ink, 0.8);
      poly('#c75940', [-3, -31], [9, -29], [-3, -27]);
    } else {
      line(1, -7, 1, -56, ink, 1.35);
      line(1, -54, -28, -8, '#435569', 0.54);
      line(1, -55, 24, -8, '#435569', 0.5);
      const wind = Math.sin(sec * 3) * 1.4;
      poly('#da6242', [1, -56], [16, -53 + wind], [1, -51]);
      const jib = c.createLinearGradient(-24, 0, 1, 0);
      jib.addColorStop(0, '#f6efe3');
      jib.addColorStop(0.65, '#fffdf3');
      jib.addColorStop(1, '#b3c7cf');
      c.beginPath();
      c.moveTo(-1, -49);
      c.lineTo(-24, -10);
      c.quadraticCurveTo(-10, -9, -2, -13);
      c.quadraticCurveTo(-5 + wind, -30, -1, -49);
      c.fillStyle = jib;
      c.fill();
      const sail = c.createLinearGradient(2, 0, 22, 0);
      sail.addColorStop(0, '#ddd7c9');
      sail.addColorStop(0.45, '#fff6df');
      sail.addColorStop(1, '#e2bc8f');
      c.beginPath();
      c.moveTo(3, -51);
      c.bezierCurveTo(13, -39, 18 + wind, -25, 21, -14);
      c.lineTo(3, -13);
      c.closePath();
      c.fillStyle = sail;
      c.fill();
      for (let j = 0; j < 3; j++) line(3, -23 - j * 8, 17 - j * 3.5, -24 - j * 8, '#c4bba9', 0.55);
      poly('#bc543b', [3, -18], [20, -19], [21, -15], [3, -14]);
      line(1, -13, 23, -14, ink, 1);
      rect(-7, -11, 18, 4, '#fbf1dc');
      for (let a = 0; a < 3; a++) rect(-5 + 5 * a, -10, 3, 2, ink);
    }
    c.beginPath();
    c.moveTo(-31, -9);
    c.quadraticCurveTo(-7, -5, 26, -8);
    c.lineTo(22, -2);
    c.quadraticCurveTo(11, 2, -21, 0);
    c.closePath();
    c.fillStyle = second ? '#a34230' : '#1b3549';
    c.fill();
    c.beginPath();
    c.moveTo(-30, -9);
    c.quadraticCurveTo(2, -5, 26, -8);
    c.strokeStyle = '#f9e7c4';
    c.lineWidth = 1.5;
    c.stroke();
    line(-22, -2, 21, -3, second ? ink : '#db7d4b', 0.9);
    for (let i = 0; i < 4; i++) dot(-14 + i * 6, -4.6, 0.72, '#e3ebec');
    line(-26, 0, 21, 1, '#d7ffffb5', 0.9);
    c.restore();
  }

  function seaLife(sec: number) {
    if (skyMix > 0) {
      dayFlock(sec);
      boat(sec, (sec / 60 + 0.247) % 1, mobile ? 27 : 57, mobile ? 0.58 : 0.98, false);
      boat(sec, (sec / 60 + 0.596) % 1, mobile ? 16 : 26, mobile ? 0.42 : 0.62, true);
    }
  }

  function drawMeteorTrail(dx: number, dy: number, tailLen: number, alpha: number) {
    if (tailLen <= 0.01) return;
    const g = c.createLinearGradient(dx, dy, dx + tailLen, dy - tailLen * 0.52);
    g.addColorStop(0, '#fffde8');
    g.addColorStop(1, '#9befeb00');
    c.globalAlpha = alpha * (1 - ease(phase / 0.35));
    line(dx, dy, dx + tailLen, dy - tailLen * 0.52, g, 1.45);
    glow(dx, dy, 8, '#99e6ffbd');
    dot(dx, dy, 1.8, '#ffffff');
    c.globalAlpha = 1;
  }

  function meteor(x: number, y: number, f: number, span: number) {
    if (f < 0 || f > 1) return;
    const dx = x - span * f;
    const dy = y + span * 0.52 * f;
    const tailLen = span * 0.46 * Math.sin(f * Math.PI);
    drawMeteorTrail(dx, dy, tailLen, Math.sin(f * Math.PI) ** 0.55);
  }

  function pair(dark: HTMLCanvasElement, light: HTMLCanvasElement, x = 0, y = 0) {
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    if (skyMix < 1) c.drawImage(dark, x, y);
    if (skyMix > 0) {
      c.globalAlpha = skyMix;
      c.drawImage(light, x, y);
    }
    c.globalAlpha = 1;
    c.scale(D, D);
  }

  function horizon() {
    const night = phase < 0.5;
    const progress = 1 - Math.cos(Math.PI * (night ? phase : 1 - phase));
    const y = my + (Y + disc + 3 - my) * progress;
    driftX = (night ? -1 : 1) * progress * Math.min(W * 0.084, 94);
    const x = mx + driftX;
    const dusk = Math.sin(phase * Math.PI) ** 3;
    if (dusk > 0.001) {
      c.globalAlpha = dusk;
      rect(0, 0, W, Y, gradient(0, Y, ['#50366400', '#8c53704d', '#ef906fba', '#ffcf91']));
      glow(mx, Y, Math.min(440, W * 0.53), '#ffd999ae');
      c.globalAlpha = 1;
    }
    c.save();
    c.beginPath();
    c.rect(0, 0, W, Y);
    c.clip();
    glow(x, y, 210, night ? '#61dce030' : '#fffbeecf');
    glow(x, y, disc * 3.7, night ? '#bbf2ff51' : '#fffffaff');
    glow(x, y, disc * 1.5, '#fffde590');
    if (!night) glow(x, y, disc * 2.2, '#ffbf539c');
    dot(x, y, disc, night ? '#fff7de' : '#fffef2');
    if (night) {
      for (const [a, b, s] of spots) dot(x + a * disc, y + b * disc, disc * s, '#8fa7b61e');
    }
    c.restore();
  }

  function paint(dt = 0) {
    if (!ctx || !W || !layer.width || disposed) return;
    c = ctx;
    skyMix = ease(phase);
    pair(layer, sunSky);
    const starAlpha = starsOpacity(phase);
    if (starAlpha > 0) {
      aurora();
      for (const [x, y, a] of points) {
        const v = (1 + Math.sin(t * 0.001 + a)) / 2;
        c.globalAlpha = v * 0.49 * starAlpha;
        line(x - 3, y, x + 3, y, '#ffffff', 0.9);
        line(x, y - 3, x, y + 3, '#ffffff', 0.9);
      }
      c.globalAlpha = 1;
      if (phase < 0.35) {
        meteor(W * 0.94, mobile ? my - 105 : 68, ((t + 620) % 4300) / 1650, Math.min(W * 0.28, 315));
        meteor(W * 0.59, mobile ? my - 105 : 78, ((t + 3460) % 5800) / 1580, Math.min(W * 0.21, 224));
        meteor(W * 0.81, mobile ? my - 163 : 28, ((t + 1930) % 7400) / 1250, Math.min(176, W * 0.23));
        const wish = computeWishMeteor(t, shoot, W, mobile, my);
        if (wish) drawMeteorTrail(wish.dx, wish.dy, wish.tailLen, wish.alpha);
      }
    }
    horizon();
    pair(skyline, lightRidge, 0, rift);
    const sec = t / 1000;
    sea(sec);
    if (phase > 0.5) seaLife(sec);
    pair(cape, secondCape, canvas.width - cape.width, canvas.height - cape.height);
    if (skyMix < 1) {
      lantern(sec);
      c.globalAlpha = 1 - ease((phase - 0.18) / 0.29);
      if (phase < 0.47) nightFlight(sec);
      c.globalAlpha = 1;
    }
    if (phase > 0.52) snowfall(dt);
  }

  function wake() {
    if (disposed || hidden || frame || typeof window.requestAnimationFrame !== 'function') return;
    frame = window.requestAnimationFrame(tick);
  }

  function tick(ms: number) {
    frame = 0;
    if (disposed || hidden) return;
    const rawDt = (ms - last) / 1000;
    const dt = Math.min(MAX_FRAME_DT_S, Math.max(0, last ? rawDt : 0.016));
    if (last && rawDt < MIN_FRAME_DT_S) {
      wake();
      return;
    }
    last = ms;
    if (!paused) t += dt * 1000;
    if (phase !== goal) {
      const next = stepPhase({ phase, goal, speed }, dt);
      phase = next.phase;
      goal = next.goal;
      speed = next.speed;
      if (phase === 1 && day) emitHint('Brush away snow or tap Clear snow');
    }
    paint(paused ? 0 : dt);
    if (!paused || phase !== goal) wake();
  }

  function buildStaticLayers() {
    if (!ctx || !W || !H || disposed) return;
    D = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(2600000 / Math.max(1, W * H)));
    mobile = W <= 680;
    Y = H - (mobile ? 143 : 177);
    mx = W * (mobile ? 0.764 : 0.62);
    my = mobile ? Y - 176 : Y * 0.507;
    disc = mobile ? 23 : Math.min(38, W * 0.03);
    const pw = Math.max(1, Math.floor(W * D));
    const ph = Math.max(1, Math.floor(H * D));
    for (const a of [canvas, layer, sunSky]) {
      a.width = pw;
      a.height = ph;
    }
    rift = Math.floor((Y - 205) * D);
    for (const a of [skyline, lightRidge]) {
      a.width = pw;
      a.height = Math.max(1, ph - rift);
    }
    for (const a of [cape, secondCape]) {
      a.width = Math.max(1, Math.ceil(pw * 0.61));
      a.height = Math.max(1, ph - Math.floor(Math.max(0, Y - 267) * D));
    }
    seed = 472;
    points = [];
    prepareAurora();
    spots = [];
    for (let i = 0; i < 230; i++) {
      const x = rand() * 1.6 - 0.8;
      const y = rand() * 1.6 - 0.8;
      if (x * x + y * y < 0.62) spots.push([x, y, rand() ** 3 * 0.17]);
    }
    const activeDay = day;
    for (const isDay of [false, true]) {
      day = isDay;
      const skyCtx = (day ? sunSky : layer).getContext('2d');
      if (skyCtx) {
        c = skyCtx;
        c.setTransform(D, 0, 0, D, 0, 0);
        rect(
          0,
          0,
          W,
          H,
          gradient(
            0,
            Y,
            day
              ? ['#8db9db', '#a3c7de', '#d2e4ee', '#fff4db']
              : ['#040f25', '#0a1b36', '#113452', '#285b76', '#e4a597'],
          ),
        );
        if (!day) stars();
        seed = 2472;
        for (let i = 0; i < 30; i++) {
          const x = rand() * W;
          const y = Y - 18 - rand() * (mobile ? 80 : 146);
          const a = rand() * 90;
          for (let j = 0; j < 5; j++) {
            c.beginPath();
            c.ellipse(x + rand() * a, y + j * 2, a * rand(), rand() * 3.3, 0, 0, 7);
            c.fillStyle = day ? '#ffffff60' : '#fee6db13';
            c.fill();
          }
        }
      }
      const ridgeCtx = (day ? lightRidge : skyline).getContext('2d');
      if (ridgeCtx) {
        c = ridgeCtx;
        c.setTransform(D, 0, 0, D, 0, -rift);
        mountains();
        rect(
          0,
          Y - 1,
          W,
          H - Y + 1,
          gradient(
            Y,
            H,
            day ? ['#77aec3', '#49839c', '#2f6180'] : ['#285674', '#183757', '#091528'],
          ),
        );
      }
      const capeCtx = (day ? secondCape : cape).getContext('2d');
      if (capeCtx) {
        c = capeCtx;
        c.setTransform(D, 0, 0, D, cape.width - pw, cape.height - ph);
        buildHeadland();
      }
    }
    day = activeDay;
    initSea();
    newSnow();
    paint(0);
  }

  return {
    resize(width: number, height: number) {
      const nw = Math.max(0, Math.round(width));
      const nh = Math.max(0, Math.round(height));
      if (!nw || !nh || (nw === W && nh === H)) return;
      W = nw;
      H = nh;
      buildStaticLayers();
      wake();
    },
    setTheme(isDay: boolean, immediate = false) {
      const nextGoal = isDay ? 1 : 0;
      if (isDay === day && goal === nextGoal && (!immediate || phase === nextGoal)) return;
      day = isDay;
      goal = nextGoal;
      lastSweep = null;
      emitHint('');
      if (immediate || paused) {
        phase = goal;
        speed = 0;
        paint(0);
        if (isDay) emitHint('Brush away snow or tap Clear snow');
      } else {
        last = performance.now();
        wake();
      }
    },
    setPaused(isPaused: boolean) {
      paused = isPaused;
      if (paused) {
        if (frame) {
          window.cancelAnimationFrame(frame);
          frame = 0;
        }
        phase = goal;
        speed = 0;
        paint(0);
      } else {
        last = performance.now();
        wake();
      }
    },
    setHidden(isHidden: boolean) {
      hidden = isHidden;
      if (hidden) {
        if (frame) {
          window.cancelAnimationFrame(frame);
          frame = 0;
        }
      } else {
        last = performance.now();
        if (!paused || phase !== goal) wake();
      }
    },
    setBankAnchor(left: number, right: number) {
      bankAnchor = [left, right];
    },
    makeWish() {
      // Uses simulation clock only; never changes theme, trips, storage, or network.
      shoot = paused ? t - WISH_PAUSED_OFFSET_MS : t;
      paint(0);
      if (!paused || phase !== goal) wake();
    },
    sweep(x: number, y: number) {
      if (!day) return;
      if (lastSweep) {
        const dx = x - lastSweep[0];
        const dy = y - lastSweep[1];
        const n = Math.min(30, Math.ceil(Math.hypot(dx, dy) / 20));
        for (let j = 1; j < n; j++) sweepAt(lastSweep[0] + (dx * j) / n, lastSweep[1] + (dy * j) / n);
      }
      sweepAt(x, y);
      lastSweep = [x, y];
      if (paused) paint(0);
    },
    endSweep() {
      lastSweep = null;
    },
    clearSnow() {
      snowClearedCount++;
      for (const f of flakes) {
        f.y = -12 - rand() * H;
        f.vx = 0;
        f.vy = 0;
      }
      for (const b of banks) b.n = 0;
      paint(0);
      emitHint(paused ? 'Snow cleared' : 'Cleared · fresh snow falling');
    },
    dispose() {
      disposed = true;
      if (frame) {
        window.cancelAnimationFrame(frame);
        frame = 0;
      }
    },
    getState() {
      return {
        phase: clamp01(phase),
        goal,
        paused,
        tMs: t,
        wishStartMs: shoot,
        width: W,
        height: H,
        snowClearedCount,
      };
    },
  };
}
