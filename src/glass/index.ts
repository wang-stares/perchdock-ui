import { GlassLayer } from './layer'

let layer: GlassLayer | null = null

/** 玻璃皮肤下启动着色器玻璃层；WebGL2 不可用或壁纸读不到时保持 `data-glass="css"`。 */
export function startGlass(): void {
  if (layer) return
  layer = new GlassLayer()
  void layer.start()
}

export function stopGlass(): void {
  layer?.dispose()
  layer = null
  delete document.documentElement.dataset.glass
}
