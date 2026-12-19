/*
 * 桌面壁纸的七级模糊金字塔，移植自 softglass 的 SoftGlassBackdrop（Apache-2.0 参考实现）。
 *
 * 第 0 级长边压到 1024，之后逐级 1/2 降采样并追加三次盒式模糊（半径 1，该级 texel）。
 * 着色器在相邻两级之间按权重混合，所以模糊半径可以连续取值而不出现台阶。
 * 纯色材质没有壁纸可透，用 `flatBackdrop` 造一份单 texel 的采样源，折射与边光照常工作。
 */

const BASE_MAX_EDGE = 1024
const LEVEL_COUNT = 7
const LEVEL_BLUR_RADIUS = 1
/** 第 1 级的等效 σ（第 0 级 texel）。 */
const LEVEL1_SIGMA = 3

export interface BackdropLevel {
  width: number
  height: number
  /** RGBA，按行优先；Uint8Array 赋值是截断，与参考实现的整数除法一致。 */
  pixels: Uint8Array
}

export interface Backdrop {
  levels: BackdropLevel[]
  meanLuma: number
}

export interface LevelPair { a: number; b: number; t: number }

/** 把模糊半径（第 0 级 texel）映射为相邻两级与混合权重。 */
export function levelPair(backdrop: Backdrop, radiusInBaseTexels: number): LevelPair {
  const levelCount = backdrop.levels.length
  if (levelCount <= 1) return { a: 0, b: 0, t: 0 }
  const last = levelCount - 1
  const r = Math.max(radiusInBaseTexels, 0)
  if (r <= 1) return { a: 0, b: 0, t: 0 }
  if (r < LEVEL1_SIGMA) return { a: 0, b: 1, t: Math.min(Math.max(r / LEVEL1_SIGMA, 0), 1) }
  const lvl = Math.min(Math.max(1 + Math.log2(r / LEVEL1_SIGMA), 0), last)
  const a = Math.min(Math.max(Math.trunc(lvl), 0), last)
  if (a >= last) return { a: last, b: last, t: 0 }
  return { a, b: a + 1, t: Math.min(Math.max(lvl - a, 0), 1) }
}

/**
 * 屏幕坐标到第 0 级纹理 texel 的仿射 `texPx = screenPx * (kx, ky) + (mx, my)`。
 * 壁纸按 cover 铺满（Windows 默认的「填充」），与 softglass 的 wallpaperTexMap 同一口径。
 */
export function wallpaperTexMap(
  textureWidth: number,
  textureHeight: number,
  screenWidthPx: number,
  screenHeightPx: number,
): [number, number, number, number] {
  const w = Math.max(screenWidthPx, 1)
  const h = Math.max(screenHeightPx, 1)
  const tw = Math.max(textureWidth, 1)
  const th = Math.max(textureHeight, 1)

  const fitScale = Math.min(w / tw, h / th)
  const fitOffX = (w - tw * fitScale) / 2
  const fitOffY = (h - th * fitScale) / 2
  const cover = Math.max(w / tw, h / th)
  const minScale = fitScale > 0 ? cover / fitScale : 1
  const s = Math.max(1, minScale)

  const kx = 1 / (s * fitScale)
  const mx = ((-w / 2) / s - fitOffX + w / 2) / fitScale
  const my = ((-h / 2) / s - fitOffY + h / 2) / fitScale
  return [kx, kx, mx, my]
}

export function flatBackdrop(r: number, g: number, b: number): Backdrop {
  const pixels = new Uint8Array([r, g, b, 255])
  const level: BackdropLevel = { width: 1, height: 1, pixels }
  return { levels: [level, level, level, level, level, level, level], meanLuma: (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 }
}

/** 由壁纸位图构建金字塔；失败返回 null，调用方退回 CSS 玻璃。 */
export function buildBackdrop(bitmap: ImageBitmap): Backdrop | null {
  if (bitmap.width <= 0 || bitmap.height <= 0) return null
  const longest = Math.max(bitmap.width, bitmap.height)
  const f = longest > BASE_MAX_EDGE ? BASE_MAX_EDGE / longest : 1
  const width = Math.max(1, Math.round(bitmap.width * f))
  const height = Math.max(1, Math.round(bitmap.height * f))

  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'medium'
  ctx.drawImage(bitmap, 0, 0, width, height)
  const base = new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer as ArrayBuffer)

  const levels: BackdropLevel[] = [{ width, height, pixels: base }]
  let current: Uint8Array = base
  let w = width
  let h = height
  for (let i = 1; i < LEVEL_COUNT; i++) {
    const nextW = Math.max(Math.floor(w / 2), 1)
    const nextH = Math.max(Math.floor(h / 2), 1)
    if (nextW === w && nextH === h) {
      levels.push(levels[levels.length - 1])
      continue
    }
    current = downsample2x(current, w, h, nextW, nextH)
    w = nextW
    h = nextH
    boxBlurTriple(current, w, h, LEVEL_BLUR_RADIUS)
    levels.push({ width: w, height: h, pixels: current })
  }

  return { levels, meanLuma: meanLumaOf(levels[levels.length - 1]) }
}

function downsample2x(src: Uint8Array, width: number, height: number, outWidth: number, outHeight: number): Uint8Array {
  const fx = Math.max(Math.floor(width / outWidth), 1)
  const fy = Math.max(Math.floor(height / outHeight), 1)
  const count = fx * fy
  const out = new Uint8Array(outWidth * outHeight * 4)
  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      let sr = 0
      let sg = 0
      let sb = 0
      for (let dy = 0; dy < fy; dy++) {
        const sy = Math.min(y * fy + dy, height - 1)
        const row = sy * width
        for (let dx = 0; dx < fx; dx++) {
          const o = (row + Math.min(x * fx + dx, width - 1)) * 4
          sr += src[o]
          sg += src[o + 1]
          sb += src[o + 2]
        }
      }
      const d = (y * outWidth + x) * 4
      out[d] = sr / count
      out[d + 1] = sg / count
      out[d + 2] = sb / count
      out[d + 3] = 255
    }
  }
  return out
}

function boxBlurTriple(pixels: Uint8Array, width: number, height: number, radius: number): void {
  if (radius <= 0) return
  const scratch = new Uint8Array(pixels.length)
  for (let i = 0; i < 3; i++) {
    boxPass(pixels, scratch, width, height, radius, true)
    boxPass(scratch, pixels, width, height, radius, false)
  }
}

function boxPass(src: Uint8Array, dst: Uint8Array, width: number, height: number, radius: number, horizontal: boolean): void {
  const outer = horizontal ? height : width
  const inner = horizontal ? width : height
  const step = horizontal ? 1 : width
  const lineStart = horizontal ? width : 1
  const count = 2 * radius + 1
  const maxIdx = inner - 1

  for (let o = 0; o < outer; o++) {
    const base = o * lineStart
    let sr = 0
    let sg = 0
    let sb = 0
    for (let i = -radius; i <= radius; i++) {
      const c = (base + Math.min(Math.max(i, 0), maxIdx) * step) * 4
      sr += src[c]
      sg += src[c + 1]
      sb += src[c + 2]
    }
    for (let i = 0; i < inner; i++) {
      const d = (base + i * step) * 4
      dst[d] = sr / count
      dst[d + 1] = sg / count
      dst[d + 2] = sb / count
      dst[d + 3] = 255

      const outC = (base + Math.min(Math.max(i - radius, 0), maxIdx) * step) * 4
      const inC = (base + Math.min(Math.max(i + radius + 1, 0), maxIdx) * step) * 4
      sr += src[inC] - src[outC]
      sg += src[inC + 1] - src[outC + 1]
      sb += src[inC + 2] - src[outC + 2]
    }
  }
}

function meanLumaOf(level: BackdropLevel): number {
  const { pixels } = level
  if (pixels.length === 0) return 0.5
  let sum = 0
  for (let i = 0; i < pixels.length; i += 4) {
    sum += (0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]) / 255
  }
  return sum / (pixels.length / 4)
}

/** data URL → 位图。不走 fetch：Tauri 的 CSP 没把 `data:` 放进 connect-src。 */
export async function decodeDataUrl(dataUrl: string): Promise<ImageBitmap | null> {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) return null
  const meta = dataUrl.slice(0, comma)
  const mime = /^data:([^;]+)/.exec(meta)?.[1] ?? 'image/jpeg'
  const binary = atob(dataUrl.slice(comma + 1))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  const blob = new Blob([bytes], { type: mime })
  return createImageBitmap(blob, { colorSpaceConversion: 'none' })
}
