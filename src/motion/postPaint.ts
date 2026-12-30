/**
 * 等首帧完成布局/绘制后再批量测量一组几何。
 *
 * 同一页上会有多个滑块（设置页的顶部分类与二级分页），若各自在不同帧里读 rect 并写回样式，
 * 第一次写回会把布局弄脏，第二个滑块再读时又强制整页重排一次，切页过场里正好连掉两帧。
 * 这里把同批挂载的测量合到同一帧：先统一读完所有几何（只有第一次读需要布局），
 * 再统一写回所有状态，交由 React 在同一个任务里批量提交。
 */
type Task = { read: () => unknown; apply: (value: unknown) => void }

const queue: Task[] = []
let raf1 = 0
let raf2 = 0

function flush(): void {
  raf1 = 0
  raf2 = 0
  const tasks = queue.splice(0, queue.length)
  if (tasks.length === 0) return
  const values = tasks.map(task => task.read())
  for (let index = 0; index < tasks.length; index += 1) tasks[index].apply(values[index])
}

export function scheduleAfterPaint<T>(read: () => T, apply: (value: T) => void): () => void {
  const task: Task = { read, apply: value => apply(value as T) }
  queue.push(task)
  if (!raf1) {
    raf1 = window.requestAnimationFrame(() => {
      raf1 = 0
      raf2 = window.requestAnimationFrame(flush)
    })
  }
  return () => {
    const index = queue.indexOf(task)
    if (index >= 0) queue.splice(index, 1)
    if (queue.length === 0) {
      if (raf1) { window.cancelAnimationFrame(raf1); raf1 = 0 }
      if (raf2) { window.cancelAnimationFrame(raf2); raf2 = 0 }
    }
  }
}
