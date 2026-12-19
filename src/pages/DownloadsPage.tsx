import { useEffect, useState } from 'react'
import { ArrowDownToLine, ArrowRight, CheckCircle2, CircleStop, Clock3, DownloadCloud, FolderOpen, HardDrive } from 'lucide-react'
import { api } from '../api'
import type { DownloadJob, ModelDirectoryState } from '../types'

function bytes(value: number | null | undefined) {
  if (!value) return '—'
  const gb = value / 1024 / 1024 / 1024
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(value / 1024 / 1024)} MB`
}
function rate(bytesPerSecond: number | null | undefined) {
  if (!bytesPerSecond || bytesPerSecond <= 0) return '测速中…'
  const mb = bytesPerSecond / 1024 / 1024
  return mb >= 1 ? `${mb.toFixed(1)} MB/s` : `${Math.max(1, Math.round(bytesPerSecond / 1024))} KB/s`
}
function eta(seconds: number | null | undefined) {
  if (seconds == null || seconds <= 0) return ''
  if (seconds < 60) return `${Math.ceil(seconds)} 秒`
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`
}
function stateLabel(job: DownloadJob) {
  if (job.state === 0) return '下载中'
  if (job.state === 4) return '排队中'
  if (job.state === 1) return '已完成'
  if (job.state === 3) return '已取消'
  return '失败'
}
function stateChip(job: DownloadJob) {
  if (job.state === 0) return 'accent'
  if (job.state === 4) return 'warn'
  if (job.state === 1) return 'success'
  if (job.state === 3) return 'warn'
  return 'danger'
}
/** 这次下载实际走的是哪个源；合并模式下同一档位有多个来源，只有下载完才知道用的是哪个。 */
function sourceLabel(kind: number | null | undefined) {
  if (kind === 0) return '魔搭'
  if (kind === 1) return 'Hugging Face'
  if (kind === 2) return '魔搭国际'
  if (kind === 3) return 'OpenCSG'
  return ''
}
const active = (job: DownloadJob) => job.state === 0 || job.state === 4

export function DownloadsPage({ jobs, refresh, toast, onOpenLibrary }: { jobs: DownloadJob[]; refresh: () => void; toast: (message: string) => void; onOpenLibrary?: (origin?: HTMLElement) => void }) {
  const [directory, setDirectory] = useState<ModelDirectoryState | null>(null)
  useEffect(() => { void api.modelDirectory().then(setDirectory).catch(() => {}) }, [])
  const running = jobs.filter(j => j.state === 0)
  const queued = jobs.filter(j => j.state === 4)
  const done = jobs.filter(j => j.state === 1)
  const failed = jobs.filter(j => j.state === 2 || j.state === 3)
  const used = jobs.reduce((sum, j) => sum + (j.state === 1 ? j.bytes : 0), 0)

  async function cancel(job: DownloadJob) {
    try {
      await api.cancelDownload(job.id)
      toast('已取消，已下载分片将保留在 .part 文件中')
      refresh()
    } catch (e) { toast(e instanceof Error ? e.message : '取消失败') }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow" lang="en">Downloads</div>
          <h1 className="page-title">下载中心</h1>
        </div>
        <div className="head-actions">
          <button className="btn ghost" onClick={refresh}><DownloadCloud />刷新</button>
        </div>
      </div>

      <div className="downloads-layout">
      <div className="download-list">
        {jobs.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon"><DownloadCloud /></div>
            <h3>暂无下载任务</h3>
            <p>前往「模型库」选择模型。推荐页会按本机内存与显存筛选可运行档位，点击即可开始下载。</p>
            {onOpenLibrary && <button className="btn primary empty-cta" data-guide="downloads-empty-cta" onClick={event => onOpenLibrary(event.currentTarget)}><ArrowRight />前往模型库</button>}
          </div>
        ) : jobs.map((job, index) => {
          const pct = Math.max(0, Math.min(1, job.percent || 0))
          return (
            <article className="download-row" key={job.id} data-guide={index === 0 ? 'downloads-first' : undefined}>
              <div className="download-cover">{job.modelName.slice(0, 1).toUpperCase()}</div>
              <div style={{ minWidth: 0 }}>
                <div className="download-name">{job.modelName}</div>
                <div className="download-sub">
                  {job.fileName}
                  {job.state !== 0 && job.state !== 4 ? ` · ${job.message}` : ''}
                </div>
              </div>
              <div className="progress-wrap">
                <div className="progress-head">
                  <span>{job.state === 4 ? stateLabel(job) : `${Math.round(pct * 100)}%`}</span>
                  <span>{job.state === 0 ? rate(job.bytesPerSecond) : bytes(job.totalBytes || job.bytes)}</span>
                </div>
                <div className={`progress ${job.state === 1 ? 'completed' : job.state === 2 || job.state === 3 ? 'failed' : ''}`}>
                  <i style={{ transform: `translateX(${(job.state === 1 ? 0 : pct - 1) * 100}%)` }} />
                </div>
                {job.state === 0 && (
                  <div className="progress-detail">
                    <span>已接收 {bytes(job.bytes)} / {bytes(job.totalBytes || job.bytes)}</span>
                    <span>{eta(job.etaSeconds) ? `剩余 ${eta(job.etaSeconds)}` : '剩余时间计算中'}</span>
                  </div>
                )}
                {job.state === 4 && (
                  <div className="progress-detail">
                    <span>前面还有 {Math.max(0, (job.queuePosition || 1) - 1)} 个任务</span>
                    <span>等待空闲位</span>
                  </div>
                )}
              </div>
              <div className="download-action">
                {job.usedSource != null && sourceLabel(job.usedSource) && (
                  <span className="chip" data-tip="这次下载实际使用的来源">来自 {sourceLabel(job.usedSource)}</span>
                )}
                {active(job) ? <button className="btn ghost sm" onClick={() => void cancel(job)}><CircleStop />取消</button> :
                  <span className={`chip ${stateChip(job)}`}>{job.state === 1 ? <CheckCircle2 /> : <Clock3 />}{stateLabel(job)}</span>}
              </div>
            </article>
          )
        })}
      </div>

      <div className="side-stack">
        <div className="side-card">
          <div className="side-title">队列概览</div>
          <div className="metric-row">
            <div className="metric"><div className="metric-label">进行中</div><div className="metric-value">{running.length}</div></div>
            <div className="metric"><div className="metric-label">排队中</div><div className="metric-value">{queued.length}</div></div>
            <div className="metric"><div className="metric-label">已完成</div><div className="metric-value">{done.length}</div></div>
            <div className="metric"><div className="metric-label">失败 / 取消</div><div className="metric-value">{failed.length}</div></div>
            <div className="metric"><div className="metric-label">已占用</div><div className="metric-value metric-value-sm">{bytes(used)}</div></div>
          </div>
        </div>
        <div className="side-card">
          <div className="side-title">本地模型</div>
          {directory && <div className="note" data-tip={directory.current}>落盘目录：<code>{directory.custom ? directory.current : "默认目录"}</code></div>}
          {done.length === 0 ? <div className="note">暂无已完成模型。</div> : done.slice(0, 8).map(job => (
            <div className="mini-model" key={job.id}><i className="mini-dot" /><span className="mini-name">{job.modelName}</span><span className="mini-size">{bytes(job.bytes)}</span></div>
          ))}
        </div>
      </div>
      </div>
    </div>
  )
}
