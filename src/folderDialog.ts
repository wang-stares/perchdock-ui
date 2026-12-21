/**
 * 打开系统原生文件夹选择框。
 * 桌面壳里走 Tauri dialog 插件（只开放了 dialog:allow-open 权限，没有读写文件权限）；
 * 浏览器预览或插件不可用时返回 supported=false，调用方退回路径输入框，而不是给一个点不动的按钮。
 */
export async function pickNativeFolder(title: string, defaultPath?: string): Promise<{ supported: boolean; path: string | null }> {
  const tauri = (typeof window !== 'undefined'
    && (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  if (!tauri) return { supported: false, path: null }

  try {
    const { open } = await import('@tauri-apps/plugin-dialog')
    const picked = await open({
      directory: true,
      multiple: false,
      title,
      defaultPath: defaultPath && defaultPath.length > 0 ? defaultPath : undefined,
    })
    return { supported: true, path: typeof picked === 'string' ? picked : null }
  } catch (e) {
    console.warn('原生文件夹选择框不可用，退回路径输入', e)
    return { supported: false, path: null }
  }
}
