import {
  FIRE_DURATION_MS,
  FIRE_FADE_IN_MS,
  FIRE_FADE_OUT_MS,
} from "./presentation";

const TAU = Math.PI * 2;
const PI = Math.PI;
const sin = Math.sin;
const cos = Math.cos;

export function fireOpacity(ms: number): number {
  return Math.max(
    0,
    Math.min(1, ms / FIRE_FADE_IN_MS, (FIRE_DURATION_MS - ms) / FIRE_FADE_OUT_MS),
  );
}

// 周期噪声随热气向上移动。各格共用缓存帧，格子索引决定相位。
const fireFrames: (HTMLCanvasElement | undefined)[] = [];
const noiseTile = new Float32Array(256);
for (let index = 0; index < 256; index += 1) {
  const value = sin(index * 78.233 + 17) * 43758.5453;
  noiseTile[index] = value - Math.floor(value);
}

function fireNoise(x: number, y: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  let a = x - i;
  let b = y - j;
  a = a * a * (3 - 2 * a);
  b = b * b * (3 - 2 * b);
  const l = i & 15;
  const r = (i + 1) & 15;
  const top = (j & 15) * 16;
  const bottom = ((j + 1) & 15) * 16;
  return (
    (1 - b) * ((1 - a) * noiseTile[top + l] + a * noiseTile[top + r]) +
    b * ((1 - a) * noiseTile[bottom + l] + a * noiseTile[bottom + r])
  );
}

function fireFrame(frame: number): HTMLCanvasElement {
  const cached = fireFrames[frame];
  if (cached !== undefined) return cached;
  const sprite = document.createElement("canvas");
  sprite.width = 96;
  sprite.height = 96;
  const brush = sprite.getContext("2d");
  if (brush === null) throw new Error("无法创建火动画画布");
  const pixels = brush.createImageData(96, 96);
  const time = frame / 48;
  const phase = time * TAU;
  const height = 1.01 + 0.045 * sin(phase * 3);
  for (let y = 0; y < 96; y += 1) {
    for (let x = 0; x < 96; x += 1) {
      const h = (83 - y) / 79;
      const dx = (x - 48) / 29;
      const wind = fireNoise(4 + dx * 1.5, h * 3 - time * 16) - 0.5;
      const drift = dx + wind * (0.14 + 0.24 * h) + 0.075 * sin(6 * h - phase * 2);
      const flicker = fireNoise(7 + drift * 4, h * 5 - time * 16);
      const detail = fireNoise(6 + drift * 10, h * 11 - time * 32);
      const fine = fireNoise(2 + drift * 22, h * 22 - time * 48);
      const rough = (flicker - 0.5) * 0.42 + (detail - 0.5) * 0.27 + (fine - 0.5) * 0.16;
      // 下部圆润，中央火舌较高，左右两簇分别向外弯曲。
      const core = drift + h * h * (0.22 + 0.13 * sin(phase * 2)) - 0.16 * sin(h * 4);
      const main = 1.24 * (height - h) - Math.abs(core) * (1.26 + 0.37 * h);
      const left = 0.68 + 0.055 * sin(phase * 4) - h - 1.48 * Math.abs(drift + 0.5 + 0.42 * h);
      const right = 0.72 + 0.06 * cos(phase * 3) - h - 1.52 * Math.abs(drift - 0.44 - 0.5 * h);
      const base = 0.82 - Math.hypot(dx * 0.84, (h - 0.26) * 2.42);
      const heat = Math.max(main, left, right, base) + rough * (0.94 - 0.42 * h) + 0.07 * h;
      const edge = Math.max(
        0,
        Math.min(
          1,
          (1 - Math.hypot(dx * 0.96, Math.max(0, 0.3 - h) * 3.15) + rough * 0.24) * 8,
          (1.05 - h) * 12,
        ),
      );
      const smoke = Math.max(0, 0.6 - Math.abs(drift) * 0.7 + rough * 0.52 - h * 0.35);
      if (edge <= 0) continue;
      const offset = (y * 96 + x) * 4;
      const hot = Math.max(0, Math.min(1, heat * 5));
      const red = 135 + Math.min(120, heat * 285);
      pixels.data[offset] = 61 + (red - 61) * hot;
      pixels.data[offset + 1] = 48 + (Math.min(245, 30 + heat * 178) - 48) * hot;
      pixels.data[offset + 2] = 41 + (Math.max(12, (heat - 0.65) * 214) - 41) * hot;
      pixels.data[offset + 3] =
        255 * edge * Math.max(smoke * 0.63, Math.min(0.98, hot * (0.64 + heat * 0.52)));
    }
  }
  brush.putImageData(pixels, 0, 0);
  fireFrames[frame] = sprite;
  return sprite;
}

export function battleFire(
  context: CanvasRenderingContext2D,
  cellIndex: number,
  ms: number,
): void {
  const t = ms / 1000;
  const alpha = fireOpacity(ms);
  context.save();
  context.beginPath();
  context.rect(-48, -48, 96, 96);
  context.clip();
  context.globalAlpha = alpha;
  const glow = context.createRadialGradient(0, 20, 2, 0, 20, 49);
  glow.addColorStop(0, "#ffbe3fbc");
  glow.addColorStop(0.6, "#ee692341");
  glow.addColorStop(1, "#ff742000");
  context.fillStyle = glow;
  context.fillRect(-48, -48, 96, 96);
  context.drawImage(fireFrame((Math.floor(t * 24) + cellIndex * 13) % 48), -48, -48);
  for (let k = 0; k < 14; k += 1) {
    const age = (t * 1.8 + k * 0.371 + cellIndex * 0.139) % 1;
    const x = sin(cellIndex + k * 4.1) * (19 + age * 14) + sin(age * 7 + k) * 4;
    const y = 25 - 70 * age;
    context.globalAlpha = alpha * sin(PI * age);
    context.beginPath();
    context.moveTo(x, y);
    context.lineTo(x + sin(k + age * 5), y + 1.5 + (k % 4));
    context.strokeStyle = k % 2 ? "#ffe58c" : "#e96516";
    context.lineWidth = 0.8 + (k % 3) * 0.45;
    context.stroke();
  }
  context.restore();
}

const ZERO_LOSS_RADIUS = 3;

// 同一回合使用同一尺度。按人数平方根缩放，使图标面积与耗损人数成正比。
// 无耗损的己方格使用更小的固定半径，仍保持小于任何正耗损的图标。
export function iconRadius(amount: number, peak: number): number {
  const unitRadius = 40 * Math.sqrt(1 / Math.max(16, peak));
  if (amount <= 0) return Math.min(ZERO_LOSS_RADIUS, unitRadius * 0.5);
  return 40 * Math.sqrt(amount / Math.max(16, peak));
}

// 麦粒的腹沟、胚端和种皮明暗由同一套局部坐标绘制。
function wheatKernel(context: CanvasRenderingContext2D, variant: number): void {
  const gold = context.createLinearGradient(-2, -8, 2, 8);
  const colors = ["#99672f", "#e5b665", "#f3d697", "#bb803c", "#dfac57", "#875526"];
  const stops = [0, 0.16, 0.36, 0.53, 0.68, 1];
  colors.forEach((color, index) => gold.addColorStop(stops[index], color));
  context.beginPath();
  context.moveTo(-15, 0);
  context.bezierCurveTo(-14, -6, -8, -8, 1, -7.5);
  context.bezierCurveTo(9, -7, 15, -5, 15, -1);
  context.bezierCurveTo(15, 5, 9, 7, 2, 7.5);
  context.bezierCurveTo(-6, 8, -14, 6, -15, 0);
  context.fillStyle = gold;
  context.fill();
  context.strokeStyle = "#6b471c99";
  context.lineWidth = 0.7;
  context.stroke();
  context.save();
  context.clip();
  for (let j = 0; j < 24; j += 1) {
    const x = sin(j * 37 + variant) * 14;
    const y = cos(j * 17 + variant) * 7;
    context.beginPath();
    context.moveTo(x, y);
    context.lineTo(x + 2 + (j % 5), y - 0.35);
    context.strokeStyle = j % 2 ? "#71451939" : "#fff5cd55";
    context.lineWidth = 0.42;
    context.stroke();
  }
  context.beginPath();
  context.moveTo(-14, 1);
  context.bezierCurveTo(-8, -2, 4, 1, 14, -1);
  context.bezierCurveTo(5, 1, -6, 0.2, -14, 1);
  context.fillStyle = "#673b1e";
  context.fill();
  context.beginPath();
  context.moveTo(-11, 0.8);
  context.quadraticCurveTo(-4, 0.1, 10, 0.3);
  context.strokeStyle = "#fff2bf99";
  context.lineWidth = 0.65;
  context.stroke();
  context.beginPath();
  context.ellipse(-11, -1.8, 3.8, 1.8, -0.5, 0, TAU);
  context.fillStyle = "#f5d59eaa";
  context.fill();
  context.restore();
}

// 固定错落的堆叠位置，避免随机朝向影响格子之间的大小比较。
// 每颗麦粒记录中心、倾角、大小和消散次序。底层先绘制，上层先消散。
const kernels: [number, number, number, number, number][] = [
  [-23, 8, -0.58, 0.95, 3],
  [21, 9, 0.22, 1.03, 2],
  [10, -5, 0.65, 0.88, 1],
  [-9, -9, -0.31, 1.06, 0],
  [-3, 8, 0.09, 1.02, 4],
];

function grainProgress(t: number, order: number): number {
  return Math.min(1, Math.max(0, (t * 1000 - 300 - order * 115) / 240));
}

function scatteredGrains(
  context: CanvasRenderingContext2D,
  t: number,
  opacity: number,
): void {
  for (const [x, y, angle, size, order] of kernels) {
    const u = grainProgress(t, order);
    if (u >= 1) continue;
    context.save();
    context.globalAlpha = opacity * (1 - u);
    context.translate(x, y - 10 * u);
    context.rotate(angle);
    context.scale(size, size);
    context.beginPath();
    context.ellipse(1, 2, 15, 7.6, 0, 0, TAU);
    context.fillStyle = "#50341447";
    context.fill();
    wheatKernel(context, order);
    context.restore();
  }
}

export function drawLossGrain(
  context: CanvasRenderingContext2D,
  amount: number,
  peak: number,
  t: number,
  opacity: number,
): void {
  const radius = iconRadius(amount, peak);
  context.save();
  context.globalAlpha = opacity;
  context.beginPath();
  context.rect(-48, -48, 96, 96);
  context.clip();
  context.scale(radius / 40, radius / 40);
  context.lineCap = "round";
  context.lineJoin = "round";
  scatteredGrains(context, t, opacity);
  context.restore();
}
