import { useEffect, useRef, useState, type Ref } from 'react'
import { Check, Copy, Download, ExternalLink, FolderOpen, Megaphone, Pause, RefreshCw, X } from 'lucide-react'
import { api, installUpdate } from '../api'
import type { UpdateCheck, UpdateDownload } from '../types'

export function formatBytes(bytes: number) {
  if (!bytes || bytes <= 0) return '—'
  const mb = bytes / 1048576
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`
}

/** 客户端下不动时的兜底：交给系统浏览器打开给定地址。 */
function openExternalUrl(url: string) {
  if (!url) return
  void import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('open_url', { url }))
    .catch(() => { window.open(url, '_blank', 'noreferrer') })
}

/** 公告正文来自 Release 的 Markdown；这里只做去符号的轻排版，不拼 HTML，避免注入。 */
export type NoteLine = { kind: 'sub' | 'item' | 'text'; text: string }

export function noteLines(notes: string): NoteLine[] {
  const lines: NoteLine[] = []
  for (const raw of notes.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('### ')) { lines.push({ kind: 'sub', text: line.slice(4) }); continue }
    if (line.startsWith('## ')) { lines.push({ kind: 'sub', text: line.slice(3) }); continue }
    if (line.startsWith('# ')) continue
    if (line.startsWith('- ')) {
      lines.push({ kind: 'item', text: line.slice(2).replace(/\*\*(.+?)\*\*/g, '$1').replace(/`/g, '') })
      continue
    }
    lines.push({ kind: 'text', text: line.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`/g, '') })
  }
  return lines
}

export function formatReleaseDate(value: string) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** Tauri 的 invoke 失败时常常 reject 一个字符串，而不是 Error；直接判断 instanceof 会把真实原因吞成兜底文案。 */
function readableError(error: unknown, fallback: string) {
  if (typeof error === 'string' && error.trim()) return error
  if (error instanceof Error && error.message.trim()) return error.message
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message
  }
  return fallback
}

/**
 * 安装包下载与安装的共享状态：横幅和设置页共用同一套轮询，避免两处同时下载。
 * 3.9.0 起「安装」不再是打开安装向导，而是交给桌面壳退出并覆盖安装。
 */
export function useUpdateDownload(onMessage?: (text: string) => void) {
  const [download, setDownload] = useState<UpdateDownload | null>(null)
  const [busy, setBusy] = useState(false)
  const [installing, setInstalling] = useState(false)
  /** 安装前复核被拒时的原因。被拒后不再显示“重启并升级”，只留手动安装入口，避免红字和主按钮同时出现。 */
  const [blocked, setBlocked] = useState<string | null>(null)
  /** 被拒的原因是「绿色包装不了安装包」：这时增量（原地替换）还有机会，界面上给「重试增量升级」而不是只留手动安装。 */
  const [portableBlocked, setPortableBlocked] = useState(false)
  /** 安装这一步本身失败（UAC 被拒、安装器没起来、脚本报错）：给三条出路，而不是只弹一个 toast。 */
  const [installError, setInstallError] = useState('')

  // 换了一个版本，或者下载包的状态/类型/校验值变了，上一次的拒绝理由就过期了。
  // 单看 version 不够：增量包被校验成整包、未校验整包重新下好，版本号都没变，但按钮该恢复。
  useEffect(() => {
    setBlocked(null)
    setPortableBlocked(false)
    setInstallError('')
  }, [download?.version, download?.state, download?.kind, download?.verified, download?.expectedSha])

  useEffect(() => {
    let alive = true
    void api.updateDownload().then(state => {
      if (alive) setDownload(state)
    }).catch(() => { /* sidecar 还没起来时保持空状态 */ })
    return () => { alive = false }
  }, [])

  // 自动下载可能由启动流程在别处触发，所以只要面板还在就持续对齐状态，而不是等本地点了下载才开始轮询。
  useEffect(() => {
    if (installing) return
    const timer = window.setInterval(() => {
      void api.updateDownload().then(setDownload).catch(() => { /* 轮询失败就等下一次 */ })
    }, 1200)
    return () => window.clearInterval(timer)
  }, [installing])

  async function start(forceFull = false) {
    setBusy(true)
    try {
      setDownload(await api.startUpdateDownload(forceFull))
    } catch (e) {
      onMessage?.(readableError(e, '安装包下载失败'))
    } finally { setBusy(false) }
  }

  async function pause() {
    try { setDownload(await api.pauseUpdateDownload()) } catch { /* 暂停失败保持原状态 */ }
  }

  /** 先问服务端能不能装，再交给桌面壳退出并安装；绿色版或校验缺失会被这里拦住。
   *  增量 ready 时直接用服务端已经写好的计划启动 helper，不再重复准备；
   *  增量失败或状态不可用时自动开始下载完整安装包，普通用户不需要自己找文件。 */
  async function install(preferDelta: boolean) {
    setBusy(true)
    setBlocked(null)
    setPortableBlocked(false)
    setInstallError('')
    const current = download
    try {
      // 旧服务端没有 kind 字段，用文件名兜底判断；不能只看体积，小安装包会被误认成增量。
      const deltaReady = current?.state === 'ready' && (
        current.kind === 'delta' || (!current.kind && /\.json\.gz$/i.test(current.fileName ?? ''))
      )

      if (deltaReady && current) {
        let planPath = current.planPath
        // 兼容旧服务端：只有没有 planPath 时才需要再准备一次。
        if (!planPath && preferDelta) {
          const delta = await api.prepareUpdateDelta().catch(() => null)
          if (delta?.ok) planPath = delta.planPath
        }
        if (planPath) {
          setInstalling(true)
          try {
            await api.applyUpdateDelta(planPath, current.version)
            return
          } catch (deltaError) {
            setInstalling(false)
            const prep = await api.updateInstallPrep().catch(() => null)
            if (prep?.kind === 'portable') {
              setPortableBlocked(true)
              setBlocked(portableMessage(prep.error, readableError(deltaError, '增量升级没有启动'), current.version || prep.version))
              return
            }
            onMessage?.(`${readableError(deltaError, '增量升级没有启动')}，正在改用完整安装包…`)
          }
        }

        // 没有可执行计划，或增量没启动：直接换完整安装包。
        // 这里必须走 forceFull，否则服务端会把增量 ready 又原样返回，用户会卡在一个装不了的包上。
        setBlocked(null)
        setDownload(await api.startUpdateDownload(true))
        return
      }

      const prep = await api.updateInstallPrep()
      if (!prep.canInstall) {
        // 条件不满足时不再抛给全局提示：直接把主按钮换成可执行的下一步，
        // 否则会出现“不能同版本覆盖”的红色提示和亮着的“重启并升级”并存的矛盾界面。
        if (prep.kind === 'portable') {
          // 绿色包：运行安装包会把它变成安装版，所以整包一定被拒；增量是原地替换，对它可用。
          const delta = await api.prepareUpdateDelta().catch(() => null)
          if (delta?.ok) {
            setInstalling(true)
            try {
              await api.applyUpdateDelta(delta.planPath, delta.version)
              return
            } catch (deltaError) {
              setInstalling(false)
              setPortableBlocked(true)
              setBlocked(portableMessage(prep.error, readableError(deltaError, '增量升级没有启动'), download?.version ?? prep.version))
              return
            }
          }
          setPortableBlocked(true)
          setBlocked(portableMessage(prep.error, delta?.error, download?.version ?? prep.version))
          return
        }
        setBlocked(prep.error || '当前无法应用内升级，请重新下载完整安装包')
        return
      }
      setInstalling(true)
      await installUpdate(prep.installerPath, prep.expectedSha, prep.version)
    } catch (e) {
      setInstalling(false)
      const message = readableError(e, '无法启动升级')
      // 失败要留在界面上：这三条出路（重试 / 打开文件夹 / 退出时自动装）比一个会消失的 toast 更有用。
      setInstallError(message)
      onMessage?.(message)
    } finally { setBusy(false) }
  }

  async function reveal() {
    try {
      await api.revealUpdate()
    } catch (e) {
      onMessage?.(readableError(e, '无法打开下载目录'))
    }
  }

  // 速度与剩余时间：按两次状态采样的差值估算，避免为它再加一个接口。
  const sample = useRef<{ bytes: number; at: number }>({ bytes: 0, at: 0 })
  const [speed, setSpeed] = useState(0)
  useEffect(() => {
    if (!download || download.state !== 'downloading') { setSpeed(0); sample.current = { bytes: 0, at: 0 }; return }
    const now = Date.now()
    const prev = sample.current
    if (prev.at === 0) { sample.current = { bytes: download.receivedBytes, at: now }; return }
    const elapsed = now - prev.at
    if (elapsed < 900) return
    const delta = download.receivedBytes - prev.bytes
    // 瞬时速度会抖，用 0.6/0.4 的指数平滑；没有新字节就按 0 收敛，避免“停了还显示 20MB/s”。
    const inst = delta > 0 ? delta * 1000 / elapsed : 0
    setSpeed((last) => (inst === 0 ? (last > 0 ? last * 0.4 : 0) : last === 0 ? inst : last * 0.6 + inst * 0.4))
    sample.current = { bytes: download.receivedBytes, at: now }
  }, [download])

  const percent = download && download.totalBytes > 0
    ? Math.min(100, Math.round(download.receivedBytes * 100 / download.totalBytes))
    : 0

  // 剩余时间只在半分钟内显示：还有好几分钟时给秒数只会让人觉得更慢。
  const remainingBytes = download ? download.totalBytes - download.receivedBytes : 0
  const etaSeconds = speed > 0 && remainingBytes > 0 ? Math.max(1, Math.round(remainingBytes / speed)) : 0
  const etaLabel = etaSeconds > 0 && etaSeconds <= 30 ? ` · 剩余 ${etaSeconds} 秒` : ''

  return { download, busy, installing, blocked, portableBlocked, installError, start, pause, install, reveal, percent, speed, etaLabel }
}

/** 绿色包两条路都没走通时：说清两条路各自为什么不行，以及现在该怎么办。 */
function portableMessage(prepError: string, deltaError: string | undefined, version: string) {
  return (prepError || '当前是绿色包（免安装版），不能用安装包覆盖升级。')
    + (deltaError ? ` 增量升级也没能用上：${deltaError}` : ' 增量升级也没能用上。')
    + ` 请下载绿色包 PerchDock-${version}-win64.zip，退出应用后解压覆盖到程序所在目录；`
    + '或运行已下好的安装包，改用安装版（之后可以应用内升级）。'
}

/** 升级前的一次确认：窗口会被关掉，正在跑的模型下载会中断（升级后可续传）。 */
function InstallConfirm({ busy, onConfirm, onCancel }: {
  busy: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <div className="update-confirm">
      <div className="update-confirm-text">
        {busy
          ? '正在准备升级，通常几秒内会弹系统权限确认。超过半分钟没动静就是卡住了，可以改用「打开文件夹」手动安装。'
          : '升级会关闭当前窗口，并中断正在进行的模型下载（升级后可断点续传）。安装过程会弹一次系统权限确认。'}
      </div>
      <div className="update-confirm-actions">
        <button type="button" className="btn primary sm" disabled={busy} onClick={onConfirm}>
          <Check aria-hidden />确认重启
        </button>
        <button type="button" className="btn ghost sm" onClick={onCancel}>再等等</button>
      </div>
    </div>
  )
}

/** 启动时检测到新版本后的轻提示：进度、暂停/继续、重启升级都在横幅里完成，细节进设置页。
 *  ref 与 inert 给外层的浮层编排用（入场 / 退场动画挂在根上，退场期间不可点）。 */
export function UpdateBanner({ ref, inert = false, announce = true, check, onDismiss, onOpenSettings, onOpenReleaseNotes, onMessage, onSnooze, onEnableQuitInstall, autoInstallOnQuit = true, forced = false }: {
  ref?: Ref<HTMLDivElement>
  inert?: boolean
  announce?: boolean
  check: UpdateCheck
  onDismiss: () => void
  onOpenSettings: () => void
  onOpenReleaseNotes?: () => void
  onMessage?: (text: string) => void
  onSnooze?: (hours: number) => void
  onEnableQuitInstall?: () => void
  autoInstallOnQuit?: boolean
  forced?: boolean
}) {
  const { download, busy, installing, blocked, portableBlocked, installError, start, pause, install, reveal, percent, speed, etaLabel } = useUpdateDownload(onMessage)
  const [confirming, setConfirming] = useState(false)
  const ready = download?.state === 'ready'
  const deltaReady = ready && !!download && (
    download.kind === 'delta' ||
    (!download.kind && !!check.asset && download.totalBytes > 0 && download.totalBytes < check.asset.size)
  )
  const installerReady = ready && !deltaReady
  const downloading = download?.state === 'downloading' || download?.state === 'verifying'
  const pauseable = download?.state === 'downloading'
  const paused = download?.state === 'paused'
  // 增量没起来会立刻转去下完整包；下载状态一离开 ready，确认框必须收起，
  // 否则“确认重启”会悬在新一轮下载上面，用户再点只会得到“安装包还没下载完成”。
  useEffect(() => {
    if (download?.state !== 'ready' || blocked || installError) setConfirming(false)
  }, [download?.state, blocked, installError])
  // 源与序号：换源时界面要跟着变，用户才知道“它在换一条路，不是卡死”。
  const sourceLabel = download?.sourceHost
    ? `${download.sourceHost}${download.sourceCount && download.sourceCount > 1 ? `（第 ${download.sourceIndex}/${download.sourceCount} 个源）` : ''}`
    : ''
  const connecting = download?.state === 'downloading' && download?.stage === 'connect'

  async function copyDownloadLink() {
    const url = check.asset?.url
    if (!url) {
      onMessage?.('没有可复制的安装包直链，请用「在 GitHub 查看」')
      return
    }
    try {
      await navigator.clipboard.writeText(url)
      onMessage?.('下载直链已复制')
    } catch {
      onMessage?.('复制失败，请用「用浏览器下载」')
    }
  }

  if (installing) {
    return (
      <div className="update-banner" role={announce ? 'status' : undefined} aria-live={announce ? 'polite' : 'off'} ref={ref} inert={inert}>
        <div className="update-banner-head">
          <span className="update-banner-badge"><RefreshCw size={14} aria-hidden /></span>
          <div className="update-banner-copy">
            <div className="update-banner-title">正在安装 v{check.latestVersion}</div>
            <div className="update-banner-sub">系统弹出权限确认时请选“是”；确认后应用会自动关闭，装完再自动打开</div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="update-banner" role={announce ? 'status' : undefined} aria-live={announce ? 'polite' : 'off'} ref={ref} inert={inert}>
      <div className="update-banner-head">
        <span className="update-banner-badge"><RefreshCw size={14} aria-hidden /></span>
        <div className="update-banner-copy">
          <div className="update-banner-title">
            {blocked && ready
              ? deltaReady ? `v${check.latestVersion} 增量包需要重试` : `v${check.latestVersion} 的完整包需要重新下载`
              : ready ? `v${check.latestVersion} 已准备好`
              : check.downgrade ? `可换回正式版 v${check.latestVersion}`
              : `发现新版本 v${check.latestVersion}`}
            {check.latestVersion.includes('-') ? ' · 测试版' : !check.downgrade && check.currentVersion.includes('-') ? ' · 正式版' : ''}{forced ? ' · 必须升级' : ''}
          </div>
          <div className="update-banner-sub">
            当前 v{check.currentVersion}
            {deltaReady && download
              ? ` · 增量包 ${formatBytes(download.totalBytes)}`
              : check.asset ? ` · 安装包 ${formatBytes(check.asset.size)}` : ''}
            {ready ? (autoInstallOnQuit && !deltaReady ? ' · 重启或退出应用都会完成升级' : deltaReady ? ' · 重启后按增量升级' : ' · 重启即可完成升级') : ''}
            {ready && download?.signed ? ' · 已签名' : ''}
            {forced && !ready ? ' · 当前版本太低，这版发布后不再提供旧版支持' : ''}
          </div>
        </div>
        {forced ? null : (
          <button type="button" className="update-banner-close" aria-label="忽略此版本" data-tip="忽略此版本（不再提示这一版）" onClick={onDismiss}>
            <X size={15} aria-hidden />
          </button>
        )}
      </div>

      {downloading && (
        <div className="update-progress" aria-label={`已下载 ${percent}%`}>
          <div className="update-progress-bar"><span style={{ transform: `translateX(${percent - 100}%)` }} /></div>
          <div className="update-progress-note">
            {download?.state === 'verifying'
              ? '正在校验签名与 SHA256…'
              : connecting
                ? `正在连接${sourceLabel ? ` ${sourceLabel}` : '下载地址'}…`
                : `正在下载 ${percent}%${speed > 0 ? ` · ${formatBytes(speed)}/s` : ''}${etaLabel}${sourceLabel ? ` · 源 ${sourceLabel}` : ''}`}
          </div>
        </div>
      )}

      {paused && (
        <div className="update-progress-note">
          下载已暂停，已保存 {formatBytes(download?.receivedBytes ?? 0)}，继续时从断点接着下。
        </div>
      )}

      {download?.state === 'failed' && download.error && (
        <div className="update-banner-error">{download.error}</div>
      )}

      {blocked && <div className="update-banner-error">{blocked}</div>}
      {ready && installError && !blocked && <div className="update-banner-error">{installError}</div>}

      {/* 被拒以后不再留“确认重启”：留着它，再点只会原样再被拒一次，看起来像点了没反应。 */}
      {confirming && !blocked && (
        <InstallConfirm busy={busy} onConfirm={() => void install(deltaReady)} onCancel={() => setConfirming(false)} />
      )}

      {!confirming && (
        <div className="update-banner-actions">
          {ready ? (
            blocked || installError ? (
              <>
                {installError && !blocked && (
                  <button type="button" className="btn primary sm" disabled={busy} onClick={() => setConfirming(true)}>
                    <Check aria-hidden />重试安装
                  </button>
                )}
                {portableBlocked && (
                  <button type="button" className="btn primary sm" disabled={busy} onClick={() => void install(true)}>
                    <RefreshCw aria-hidden />重试增量升级
                  </button>
                )}
                {blocked && !portableBlocked && (
                  <button type="button" className="btn primary sm" disabled={busy} onClick={() => void start(true)}>
                    <Download aria-hidden />重新下载完整包
                  </button>
                )}
                {installError && !blocked && deltaReady && (
                  <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void start(true)}>
                    <Download aria-hidden />下载完整包
                  </button>
                )}
                <button type="button" className="btn ghost sm" onClick={() => void reveal()}>
                  <FolderOpen aria-hidden />打开文件夹
                </button>
                {onEnableQuitInstall && !autoInstallOnQuit && installerReady && download?.signed && (
                  <button type="button" className="btn ghost sm" onClick={onEnableQuitInstall}>
                    <RefreshCw aria-hidden />下次退出时自动装
                  </button>
                )}
              </>
            ) : (
              <>
                <button type="button" className="btn primary sm" disabled={busy} onClick={() => setConfirming(true)}>
                  <Check aria-hidden />{deltaReady ? '重启并按增量升级' : '重启并升级'}
                </button>
                <button type="button" className="btn ghost sm" onClick={() => void reveal()}>
                  {deltaReady ? '增量文件' : '安装包'}
                </button>
                {deltaReady && (
                  <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void start(true)}>
                    <Download aria-hidden />下载完整包
                  </button>
                )}
                {onSnooze && <button type="button" className="btn ghost sm" onClick={() => onSnooze(24)}>24 小时后</button>}
              </>
            )
          ) : paused ? (
            <button type="button" className="btn primary sm" disabled={busy} onClick={() => void start()}>
              <Download aria-hidden />继续下载
            </button>
          ) : (
            <>
              {!downloading && (
                <button
                  type="button"
                  className="btn primary sm"
                  disabled={busy || !check.asset}
                  onClick={() => void start()}
                >
                  <Download aria-hidden />
                  {busy ? '准备下载…' : download?.state === 'failed' ? '重新下载' : '开始下载'}
                </button>
              )}
              {pauseable && (
                <button type="button" className="btn sm" onClick={() => void pause()}>
                  <Pause aria-hidden />暂停
                </button>
              )}
              {download?.state === 'failed' && (
                <>
                  <button type="button" className="btn ghost sm" onClick={() => openExternalUrl(check.asset?.url || check.releaseUrl)}>
                    <ExternalLink aria-hidden />用浏览器下载
                  </button>
                  <button type="button" className="btn ghost sm" onClick={() => void copyDownloadLink()}>
                    <Copy aria-hidden />复制直链
                  </button>
                </>
              )}
            </>
          )}
          {onOpenReleaseNotes && (
            <button type="button" className="btn ghost sm" onClick={onOpenReleaseNotes}>
              <Megaphone aria-hidden />更新公告
            </button>
          )}
          <button type="button" className="btn ghost sm" onClick={onOpenSettings}>
            <ExternalLink aria-hidden />详情
          </button>
        </div>
      )}
    </div>
  )
}
