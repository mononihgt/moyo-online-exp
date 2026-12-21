import type { ConditionVisual, MapDivider, MapSurface } from "../types";

const GRASS_DESIGN_SIZE = 700;
const RIVER_HALF_WIDTH = 29;
const CACHE_LIMIT = 12;

const grassCache = new Map<string, HTMLCanvasElement>();
const riverCache = new Map<string, HTMLCanvasElement>();
const darknessCache = new Map<string, boolean[]>();

function seededRandom(initial: number): () => number {
  let seed = initial;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

function cacheSet(
  cache: Map<string, HTMLCanvasElement>,
  key: string,
  canvas: HTMLCanvasElement,
): void {
  cache.set(key, canvas);
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function stroke(context: CanvasRenderingContext2D, color: string, width: number): void {
  context.strokeStyle = color;
  context.lineWidth = width;
  context.stroke();
}

function riverCenter(x: number): number {
  return 350 + 10 * Math.sin(x / 91) + 4 * Math.sin(x / 42 + 0.7);
}

function riverPath(
  context: CanvasRenderingContext2D,
  start: number,
  end: number,
  offset: (x: number) => number,
): void {
  context.beginPath();
  for (let x = start; x <= end; x += 2) {
    context.lineTo(x, riverCenter(x) + offset(x));
  }
}

function paintGrass(
  context: CanvasRenderingContext2D,
  seed: number,
): void {
  const rand = seededRandom(seed);
  const land = "#79b57a";
  const grass = "#326d3f";
  const tau = Math.PI * 2;
  context.fillStyle = land;
  context.fillRect(0, 0, GRASS_DESIGN_SIZE, GRASS_DESIGN_SIZE);
  for (let index = 0; index < 19000; index += 1) {
    context.fillStyle = index % 2 ? "#ffffff23" : "#1738320d";
    context.fillRect(
      rand() * GRASS_DESIGN_SIZE,
      rand() * GRASS_DESIGN_SIZE,
      rand() * 2 + 0.5,
      1,
    );
  }
  for (let index = 0; index < 1400; index += 1) {
    const x = rand() * GRASS_DESIGN_SIZE;
    const y = rand() * GRASS_DESIGN_SIZE;
    const radius = 0.6 + rand() * 1.4;
    context.fillStyle = index % 2 ? `${grass}40` : "#ffffdf50";
    context.beginPath();
    context.ellipse(x, y, radius * 1.25, radius, 0, 0, tau);
    context.fill();
  }
  for (let index = 0; index < 255; index += 1) {
    const x = rand() * GRASS_DESIGN_SIZE;
    const y = rand() * GRASS_DESIGN_SIZE;
    const scale = 0.55 + 0.63 * rand();
    const lean = rand() * 3 - 1.5;
    context.save();
    context.translate(x, y);
    context.scale(scale, scale);
    context.beginPath();
    context.ellipse(0, 1, 7, 2.4, 0, 0, tau);
    context.fillStyle = `${grass}47`;
    context.fill();
    for (const blade of [-1, 1, 0]) {
      const height = blade === 0 ? 8 : 5;
      const tip = lean + blade * 6;
      context.beginPath();
      context.moveTo(blade * 2 - 1, 1);
      context.quadraticCurveTo(blade * 3 - 2, -3, tip, -height);
      context.quadraticCurveTo(blade * 3 + 2, -3, blade * 2 + 1, 1);
      context.fillStyle = `${grass}b0`;
      context.fill();
      context.beginPath();
      context.moveTo(blade * 2, -1);
      context.lineTo(tip, -height);
      stroke(context, "#f4ffc88c", 1.1);
    }
    context.restore();
  }
}

export function grassLayer(
  width: number,
  height: number,
  pixelRatio: number,
  surface: MapSurface,
): HTMLCanvasElement {
  const pixelWidth = Math.max(1, Math.round(width * pixelRatio));
  const pixelHeight = Math.max(1, Math.round(height * pixelRatio));
  const seed = surface.seed ?? 37;
  const version = surface.version ?? 1;
  const key = `grass:${seed}:${version}:${pixelWidth}x${pixelHeight}`;
  const cached = grassCache.get(key);
  if (cached !== undefined) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const layerContext = canvas.getContext("2d");
  if (layerContext === null) throw new Error("无法创建地表画布");
  layerContext.setTransform(
    (pixelWidth / GRASS_DESIGN_SIZE),
    0,
    0,
    (pixelHeight / GRASS_DESIGN_SIZE),
    0,
    0,
  );
  paintGrass(layerContext, seed);
  cacheSet(grassCache, key, canvas);
  return canvas;
}

function paintRiverLayer(context: CanvasRenderingContext2D): void {
  const tau = Math.PI * 2;
  const rand = seededRandom(53);
  context.save();
  for (const sign of [-1, 1]) {
    riverPath(context, -6, 706, () => sign * (RIVER_HALF_WIDTH + 3));
    stroke(context, "#806f4540", 6);
    riverPath(context, -6, 706, () => sign * (RIVER_HALF_WIDTH + 1));
    stroke(context, "#fff4d8", 4);
  }
  for (let index = 58; index >= 0; index -= 1) {
    const half = index / 2;
    const t = index / 58;
    context.beginPath();
    for (let x = -4; x <= 704; x += 2) context.lineTo(x, riverCenter(x) - half);
    for (let x = 704; x >= -4; x -= 2) context.lineTo(x, riverCenter(x) + half);
    context.closePath();
    context.fillStyle = `rgb(${Math.round(41 + 70 * t * t)},${Math.round(142 + 61 * t * t)},${Math.round(216 + 28 * t * t)})`;
    context.fill();
  }
  for (let index = 0; index < 230; index += 1) {
    const x = rand() * GRASS_DESIGN_SIZE;
    const y =
      riverCenter(x) +
      (rand() < 0.5 ? 1 : -1) * (RIVER_HALF_WIDTH + 5 + rand() ** 3 * 12);
    if (Math.abs(y - 350) > 45) continue;
    context.fillStyle = ["#697d635e", "#fffdf2ba", "#8e795c55"][index % 3];
    context.beginPath();
    context.ellipse(
      x,
      y,
      rand() * 2.6 + 0.6,
      rand() * 1.5 + 0.4,
      rand(),
      0,
      tau,
    );
    context.fill();
  }
  context.restore();
}

function applyDesignTransform(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  direction: "horizontal" | "vertical",
): void {
  const scaleX = width / GRASS_DESIGN_SIZE;
  const scaleY = height / GRASS_DESIGN_SIZE;
  if (direction === "vertical") {
    // 设计坐标下河道沿 x 流动、y 为横向；纵向河流交换两轴。
    context.transform(0, scaleY, scaleX, 0, 0, 0);
  } else {
    context.transform(scaleX, 0, 0, scaleY, 0, 0);
  }
}

export function riverLayer(
  width: number,
  height: number,
  pixelRatio: number,
  direction: "horizontal" | "vertical",
): HTMLCanvasElement {
  const pixelWidth = Math.max(1, Math.round(width * pixelRatio));
  const pixelHeight = Math.max(1, Math.round(height * pixelRatio));
  const key = `river:${direction}:${pixelWidth}x${pixelHeight}`;
  const cached = riverCache.get(key);
  if (cached !== undefined) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const layerContext = canvas.getContext("2d");
  if (layerContext === null) throw new Error("无法创建河流画布");
  layerContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  applyDesignTransform(layerContext, width, height, direction);
  paintRiverLayer(layerContext);
  cacheSet(riverCache, key, canvas);
  return canvas;
}

export interface SurfaceDrawContext {
  width: number;
  height: number;
  pixelRatio: number;
  rows: number;
  cols: number;
  visuals: ConditionVisual[];
  surface: MapSurface;
  divider: MapDivider;
  dividerImage: HTMLImageElement | null;
  animationSeconds: number;
  getImage: (assetId: string) => { image: HTMLImageElement; loaded: boolean; failed: boolean };
  cellDarkness?: boolean[];
}

function drawCellBackgrounds(
  context: CanvasRenderingContext2D,
  draw: SurfaceDrawContext,
): void {
  const { width, height, rows, cols, visuals } = draw;
  const cellWidth = width / cols;
  const cellHeight = height / rows;
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const index = row * cols + col;
      const visual = visuals[index] ?? { color: null, backgroundAssetId: null };
      const x = col * cellWidth;
      const y = row * cellHeight;
      context.fillStyle = "#ffffff";
      context.fillRect(x, y, cellWidth, cellHeight);
      if (visual.color) {
        context.fillStyle = visual.color;
        context.fillRect(x, y, cellWidth, cellHeight);
      }
      if (visual.backgroundAssetId) {
        const entry = draw.getImage(visual.backgroundAssetId);
        if (entry.loaded && !entry.failed) {
          const image = entry.image;
          const naturalWidth = image.naturalWidth || image.width;
          const naturalHeight = image.naturalHeight || image.height;
          const scale = Math.max(cellWidth / naturalWidth, cellHeight / naturalHeight);
          const drawWidth = naturalWidth * scale;
          const drawHeight = naturalHeight * scale;
          context.save();
          context.beginPath();
          context.rect(x, y, cellWidth, cellHeight);
          context.clip();
          context.drawImage(
            image,
            x + (cellWidth - drawWidth) / 2,
            y + (cellHeight - drawHeight) / 2,
            drawWidth,
            drawHeight,
          );
          context.restore();
        }
      }
    }
  }
}

export function drawRiverStreams(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  direction: "horizontal" | "vertical",
  animationSeconds: number,
): void {
  const tau = Math.PI * 2;
  const sin = Math.sin;
  const cos = Math.cos;
  context.save();
  applyDesignTransform(context, width, height, direction);
  context.lineCap = "round";
  for (let index = 0; index < 86; index += 1) {
    const lane = sin(index * 71.2) * 0.85;
    const x =
      (index * 103.8 +
        animationSeconds *
          (25 + 17 * cos(index) + 30 * (1 - Math.abs(lane)))) %
        810 -
      100;
    const offset = (u: number) =>
      lane * RIVER_HALF_WIDTH + 2 * sin(u / 23 + index + animationSeconds);
    const length = 26 * (1 + 0.55 * cos(index * 5));
    riverPath(context, x, x + length, offset);
    context.globalAlpha = 0.38 + 0.19 * sin(index + animationSeconds * 1.6);
    stroke(context, index % 4 === 0 ? "#1470bb" : "#f3ffff", 1 + (index % 3) * 0.65);
    if (index % 3 === 0) {
      context.fillStyle = "white";
      context.beginPath();
      context.arc(x, riverCenter(x) + offset(x), 1.4, 0, tau);
      context.fill();
    }
  }
  context.restore();
}

export function drawSurface(
  context: CanvasRenderingContext2D,
  draw: SurfaceDrawContext,
): void {
  const { width, height, pixelRatio, surface, divider } = draw;
  if (surface.type === "grass") {
    const layer = grassLayer(width, height, pixelRatio, surface);
    context.drawImage(layer, 0, 0, width, height);
  } else {
    drawCellBackgrounds(context, draw);
  }

  if (divider.type === "river") {
    const direction = divider.direction === "vertical" ? "vertical" : "horizontal";
    const layer = riverLayer(width, height, pixelRatio, direction);
    context.drawImage(layer, 0, 0, width, height);
    drawRiverStreams(context, width, height, direction, draw.animationSeconds);
  } else if (divider.type === "image" && draw.dividerImage !== null) {
    context.drawImage(draw.dividerImage, 0, 0, width, height);
  }
}

function sampleDarkness(
  width: number,
  height: number,
  rows: number,
  cols: number,
  surface: MapSurface,
  divider: MapDivider,
  dividerImage: HTMLImageElement | null,
): boolean[] {
  const probes = 4;
  const probeWidth = cols * probes;
  const probeHeight = rows * probes;
  const canvas = document.createElement("canvas");
  canvas.width = probeWidth;
  canvas.height = probeHeight;
  const probe = canvas.getContext("2d", { willReadFrequently: true });
  if (probe === null) return Array.from({ length: rows * cols }, () => true);
  if (surface.type === "grass") {
    const layer = grassLayer(width, height, probes / Math.max(width / cols, 1), surface);
    probe.drawImage(layer, 0, 0, probeWidth, probeHeight);
  } else {
    probe.fillStyle = "#ffffff";
    probe.fillRect(0, 0, probeWidth, probeHeight);
  }
  if (divider.type === "river") {
    const direction = divider.direction === "vertical" ? "vertical" : "horizontal";
    const layer = riverLayer(width, height, 1, direction);
    probe.save();
    probe.imageSmoothingEnabled = true;
    probe.drawImage(layer, 0, 0, probeWidth, probeHeight);
    probe.restore();
  } else if (divider.type === "image" && dividerImage !== null) {
    probe.drawImage(dividerImage, 0, 0, probeWidth, probeHeight);
  }
  const data = probe.getImageData(0, 0, probeWidth, probeHeight).data;
  const result: boolean[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      let total = 0;
      for (let y = 0; y < probes; y += 1) {
        for (let x = 0; x < probes; x += 1) {
          const px = col * probes + x;
          const py = row * probes + y;
          const offset = (py * probeWidth + px) * 4;
          total +=
            data[offset] * 0.299 + data[offset + 1] * 0.587 + data[offset + 2] * 0.114;
        }
      }
      result.push(total / (probes * probes) < 140);
    }
  }
  return result;
}

export function compositeDarkness(
  width: number,
  height: number,
  rows: number,
  cols: number,
  visuals: ConditionVisual[],
  surface: MapSurface,
  divider: MapDivider,
  dividerImage: HTMLImageElement | null,
  imageVersion: number,
): boolean[] {
  if (surface.type !== "grass") {
    const result: boolean[] = [];
    for (let index = 0; index < rows * cols; index += 1) {
      const visual = visuals[index] ?? { color: null, backgroundAssetId: null };
      let dark = false;
      if (visual.color) {
        const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(visual.color.trim());
        if (match !== null) {
          let hex = match[1];
          if (hex.length === 3) {
            hex = hex
              .split("")
              .map((part) => part + part)
              .join("");
          }
          const r = Number.parseInt(hex.slice(0, 2), 16);
          const g = Number.parseInt(hex.slice(2, 4), 16);
          const b = Number.parseInt(hex.slice(4, 6), 16);
          dark = (r * 299 + g * 587 + b * 114) / 1000 < 140;
        } else {
          dark = true;
        }
      }
      if (visual.backgroundAssetId) {
        // 由调用方通过图片缓存补全，逐格图片的深色标记在渲染时单独读取。
        dark = true;
      }
      result.push(dark);
    }
    return result;
  }
  const key = [
    "dark",
    surface.seed ?? 37,
    surface.version ?? 1,
    divider.type,
    divider.direction ?? "",
    typeof divider.assetId === "string" ? divider.assetId : "",
    imageVersion,
    `${width.toFixed(1)}x${height.toFixed(1)}`,
    `${rows}x${cols}`,
  ].join(":");
  const cached = darknessCache.get(key);
  if (cached !== undefined) return cached;
  const computed = sampleDarkness(
    width,
    height,
    rows,
    cols,
    surface,
    divider,
    divider.type === "image" ? dividerImage : null,
  );
  darknessCache.set(key, computed);
  while (darknessCache.size > CACHE_LIMIT) {
    const oldest = darknessCache.keys().next().value;
    if (oldest === undefined) break;
    darknessCache.delete(oldest);
  }
  return computed;
}
