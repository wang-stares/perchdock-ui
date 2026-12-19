/*
 * G2 连续圆角的几何场，移植自 softglass 的 shape 包（Apache-2.0 参考实现）。
 *
 * 与 shader 里的 `g2CornerSd` / `capsuleEndSd` 逐项同源：角部局部系下「直边 → 肩部贝塞尔 →
 * 缩放圆弧 → 肩部贝塞尔 → 直边」，剖面参数取自 G2Profile.RoundedRectangle / .Capsule。
 * 几何量一律是物理像素（已经乘过 devicePixelRatio）。
 */

export interface Pt { x: number; y: number }
export interface Cubic { p0: Pt; p1: Pt; p2: Pt; p3: Pt }

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)

/** 角部从直边过渡到圆弧的那一段三次贝塞尔；`arcCurvatureScale ≠ 1` 时走零起点曲率解。 */
export class G2Profile {
  constructor(
    readonly extendedFraction: number,
    readonly arcFraction: number,
    readonly bezierCurvatureScale: number,
    readonly arcCurvatureScale: number,
  ) {}

  baseBezier(): Cubic {
    const arcRadians = Math.PI * 0.5 * this.arcFraction
    const bezierRadians = (Math.PI * 0.5 - arcRadians) * 0.5
    const s = Math.sin(bezierRadians)
    const c = Math.cos(bezierRadians)

    if (this.bezierCurvatureScale === 1 && this.arcCurvatureScale === 1) {
      const halfTan = s / (1 + c)
      return {
        p0: { x: -this.extendedFraction, y: 0 },
        p1: { x: (1 - 1.5 / (1 + c)) * halfTan, y: 0 },
        p2: { x: halfTan, y: 0 },
        p3: { x: s, y: 1 - c },
      }
    }

    const radiusScale = 1 / this.arcCurvatureScale
    const arcCenter: Pt = {
      x: (1 / Math.SQRT2) * (1 - radiusScale),
      y: 1 - (1 / Math.SQRT2) * (1 - radiusScale),
    }
    const arcStart: Pt = { x: arcCenter.x + s * radiusScale, y: arcCenter.y - c * radiusScale }
    return zeroStartCurvatureBezier(
      { x: -this.extendedFraction, y: 0 },
      arcStart,
      { x: 1, y: 0 },
      { x: c, y: s },
      this.bezierCurvatureScale,
    )
  }
}

function zeroStartCurvatureBezier(start: Pt, end: Pt, startTangent: Pt, endTangent: Pt, endCurvature: number): Cubic {
  const a2 = 1.5 * endCurvature
  const b = startTangent.x * endTangent.y - startTangent.y * endTangent.x
  const dx = end.x - start.x
  const dy = end.y - start.y
  const c1 = -dy * startTangent.x + dx * startTangent.y
  const c2 = dy * endTangent.x - dx * endTangent.y
  const lambda0 = -c2 / b - (a2 * c1 * c1) / (b * b * b)
  const lambda3 = -c1 / b
  return {
    p0: start,
    p1: {
      x: start.x + Math.max(0, lambda0 * startTangent.x),
      y: start.y + Math.max(0, lambda0 * startTangent.y),
    },
    p2: {
      x: end.x - Math.max(0, lambda3 * endTangent.x),
      y: end.y - Math.max(0, lambda3 * endTangent.y),
    },
    p3: end,
  }
}

const ROUNDED = new G2Profile(0.5286651, 5 / 9, 1.0732051, 1.0732051)
const CAPSULE = new G2Profile(0.5286651 * 0.75, 0, 1, 1)

export interface CornerGeometry {
  extentH: number
  extentV: number
  a1: Pt
  a2: Pt
  aEnd: Pt
  b1: Pt
  b2: Pt
  bStart: Pt
  arcCenter: Pt
  arcRadius: number
}

/** 单个 G2 角在角部局部系下的精确几何；四角共用一份，shader 里按 `abs(p)` 折叠。 */
export function cornerGeometry(radiusPx: number, width: number, height: number): CornerGeometry {
  const maxRadius = Math.min(width, height) * 0.5
  const r = clamp(radiusPx, 0, maxRadius)
  const ext = ROUNDED.extendedFraction
  const ratioH = r > 0 ? clamp((width * 0.5 / r - 1) / ext, 0, 1) : 1
  const ratioV = r > 0 ? clamp((height * 0.5 / r - 1) / ext, 0, 1) : 1
  return buildCorner(r, ratioH, ratioV)
}

function buildCorner(r: number, ratioH: number, ratioV: number): CornerGeometry {
  const ratio = Math.min(ratioH, ratioV)
  const extFrac = lerp(CAPSULE.extendedFraction, ROUNDED.extendedFraction, ratio)
  const extH = r * (1 + extFrac * ratioH)
  const extV = r * (1 + extFrac * ratioV)
  const arcFrac = lerp(CAPSULE.arcFraction, ROUNDED.arcFraction, ratio)
  const arcKScale = 1 + (ROUNDED.arcCurvatureScale - 1) * ratio

  // 肩部收在圆弧自身曲率上，与参考实现同一不变式
  const bezH = new G2Profile(extFrac * ratioH, arcFrac, arcKScale, arcKScale).baseBezier()
  const bezV = new G2Profile(extFrac * ratioV, arcFrac, arcKScale, arcKScale).baseBezier()

  // 局部系 (u 向右、v 向下) → 角部系 (a = r(1-u), b = r·v)
  const h = (p: Pt): Pt => ({ x: r - p.x * r, y: p.y * r })
  const v = (p: Pt): Pt => ({ x: p.y * r, y: r - p.x * r })

  const radiusScale = 1 / arcKScale
  const arcR = r * radiusScale
  const arcCx = r - (r * (1 - radiusScale)) / Math.SQRT2
  const arcCorner: Pt = { x: arcCx, y: arcCx }
  const startAngle = -Math.PI * 0.5 + Math.PI * 0.25 * (1 - arcFrac)
  const sweep = Math.PI * 0.5 * arcFrac
  const arcPoint = (angle: number): Pt => {
    const a = Math.PI - angle
    return { x: arcCorner.x + arcR * Math.cos(a), y: arcCorner.y + arcR * Math.sin(a) }
  }

  return {
    extentH: extH,
    extentV: extV,
    a1: h(bezH.p1),
    a2: h(bezH.p2),
    aEnd: arcPoint(startAngle),
    b1: v(bezV.p2),
    b2: v(bezV.p1),
    bStart: arcPoint(startAngle + sweep),
    arcCenter: arcCorner,
    arcRadius: arcR,
  }
}

export interface CapsuleGeometry {
  radius: number
  edgeX: number
  c1: Pt
  c2: Pt
  arcStart: Pt
  vertical: boolean
}

/** 胶囊端头几何；长轴取较长边，`vertical` 为真时 shader 里交换 x / y。 */
export function capsuleGeometry(width: number, height: number): CapsuleGeometry {
  const halfW = width * 0.5
  const halfH = height * 0.5
  const vertical = halfH > halfW
  const halfLong = vertical ? halfH : halfW
  const r = vertical ? halfW : halfH
  const ratio = r > 0 ? clamp((halfLong / r - 1) / CAPSULE.extendedFraction, 0, 1) : 0
  const extFrac = CAPSULE.extendedFraction * ratio
  const bez = new G2Profile(extFrac, CAPSULE.arcFraction, CAPSULE.bezierCurvatureScale, 1).baseBezier()
  // 剖面系 (X 沿边、Y 自边向内) → 端心折叠系 (x 指向内部, y = 1 - Y)
  const map = (p: Pt): Pt => ({ x: -p.x * r, y: (1 - p.y) * r })
  return { radius: r, edgeX: extFrac * r, c1: map(bez.p1), c2: map(bez.p2), arcStart: map(bez.p3), vertical }
}

/** 半径吃掉短边一半时形状走胶囊拓扑，端头不是四个角。 */
export const isCapsule = (radiusPx: number, width: number, height: number): boolean =>
  radiusPx > 0 && radiusPx * 2 >= Math.min(width, height) - 0.01

/** 最近使用的小缓存：同一面板连续绘制时尺寸稳定，命中时零分配。 */
export class FieldCache {
  private readonly max = 16
  private keys: string[] = []
  private values: CornerGeometry[] = []
  private capKeys: string[] = []
  private capValues: CapsuleGeometry[] = []

  corner(radiusPx: number, width: number, height: number): CornerGeometry {
    const key = `${radiusPx}|${width}|${height}`
    const hit = this.keys.indexOf(key)
    if (hit >= 0) return this.values[hit]
    const value = cornerGeometry(radiusPx, width, height)
    if (this.keys.length >= this.max) { this.keys.shift(); this.values.shift() }
    this.keys.push(key); this.values.push(value)
    return value
  }

  capsule(width: number, height: number): CapsuleGeometry {
    const key = `${width}|${height}`
    const hit = this.capKeys.indexOf(key)
    if (hit >= 0) return this.capValues[hit]
    const value = capsuleGeometry(width, height)
    if (this.capKeys.length >= this.max) { this.capKeys.shift(); this.capValues.shift() }
    this.capKeys.push(key); this.capValues.push(value)
    return value
  }
}
