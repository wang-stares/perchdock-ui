<p align="center">
  <img src="src/assets/brand-mark.png" width="96" alt="栖坞" />
</p>

<h1 align="center">栖坞 / PerchDock</h1>

<p align="center">
  <strong>PerchDock UI</strong> · 前端源码公开（非商用） · Windows 完整应用可下载<br />
  React 19 + TypeScript + Vite 的 Windows 桌面端界面
</p>

<p align="center">
  <code>v4.6.0</code> · <code>PolyForm Noncommercial</code>
</p>

<p align="center">
  <a href="https://github.com/wang-stares/perchdock-ui/releases/latest"><strong>下载 Windows 完整应用 →</strong></a>
</p>

<p align="center">
  <img src="docs/cover.png" alt="栖坞 1.x" width="880" />
</p>

## 下载

Windows 安装包与免安装压缩包见 **[Releases](https://github.com/wang-stares/perchdock-ui/releases/latest)**。

- `PerchDock-Setup-<版本>-x64.exe`：安装版
- `PerchDock-<版本>-win64.zip`：免安装版，解压后双击 `PerchDock.exe`
- 增量包：客户端按链条自动选择；没有可用增量时回退完整包
- `SHA256SUMS.txt`：下载校验
- `SHA256SUMS.txt.sig`：校验文件的签名，客户端用它确认更新包没被替换

> 正式版最新为 `4.6.0`；`4.7.0-beta.34` 等测试版是预发布，不接管 latest，需要在设置里打开「接收测试版更新」才会检测到。4.7.0-beta.15 起安装包与主程序改名为 `PerchDock-*`（此前是 `Tianshu-*`），旧版本可以正常升级。

Releases 中的二进制是完整应用构建产物，**不包含源码**；后端、推理、下载、Agent 工具、安装器与发布流水线源码仍不公开。

> 历史版本：1.0.0 → 4.7.0-beta.34 共 206 个版本已镜像到 Releases，其中 81 个带测试版后缀。1.0.0 / 1.0.1 是规则里程碑，只有版本记录，不含应用安装包；从 1.1.0 起提供 Windows 应用包。

> 历史版本的免安装 zip 已移除调试符号（`.pdb`）；下载校验以 Release 内的 `SHA256SUMS.txt` 为准。

> 视频回顾的是 1.x 的演进；这里下载的是当前完整版 4.6.0。

> 3.23.0 起更新分正式版和测试版两条通道：默认只检测正式版；在设置里打开「接收测试版更新」才会检测到测试版，关掉后如果正式版比当前的低，会问一次是否换回。
>
> 3.11.0 给更新加了签名与加速：发布附带 `SHA256SUMS.txt.sig`，客户端先验签再校验安装包，签名不过拒绝自动升级；下载优先走公共加速源，失败自动回退官方地址。
>
> 3.10.0 把升级做成默认路径：发现新版本后在后台下载并校验，下好后点「重启并升级」即完成覆盖安装；从托盘退出也会顺手装完。设置页新增更新通道（正式版 / 测试版）、退出时自动安装，并可在灰度发布中按比例收到新版本。检查结果跨启动复用 24 小时，不再反复请求 GitHub。

## 这是什么

这是「栖坞 / 星坞 StarDock」桌面应用的**前端界面**仓库，也是当前 Windows 完整应用的公开下载入口。

本仓库的源码只包含界面层：页面、组件、样式、前端状态与本地交互。以下内容**不在本仓库**，也不提供源码：

- 本地后端、模型目录服务、下载队列与完整性校验
- 推理路由、模型加载、会话存储与 Agent 工具执行
- 安装器、发布流水线、签名与构建产物

前端通过 HTTP API 与本地后端通信；没有后端时界面可以启动，但模型库、对话、下载等功能会处于未连接或空状态。

## 开发

要求 Node.js 20+。

```bash
npm install
npm run dev      # http://127.0.0.1:1420
npm run build
npm run preview
```

`npm run build` 只构建前端静态资源，不包含桌面壳、安装包或后端。

## 目录

```text
src/
  components/   通用界面组件
  pages/        模型库、对话、下载中心、设置等页面
  styles/       设计令牌与全局样式
  data/         前端展示数据
  api.ts        前端 HTTP 客户端
  types.ts      前端类型定义
```

## 设计语言

- 浅色底：`#F7F7F7`
- 主色：`#3482FF`
- 圆角：16px 为主
- 字体：MiSans VF
- 状态色与字阶统一由 `src/styles/global.css` 的设计令牌控制

## 许可

前端代码以 **PolyForm Noncommercial 1.0.0** 发布，见 [LICENSE](LICENSE)：**允许非商用**的使用、修改与再分发，**禁止商用**（含用于商业产品或服务）。需要商用授权请单独联系作者。

> 这不是 OSI 意义上的「开源」——开源定义要求允许商用，这里是「源码公开 + 非商用」。个人学习、研究、试验、业余项目，以及慈善机构、学校、公共研究机构、政府机构等非商业组织的使用都在许可范围内。

Releases 中的完整应用二进制、后端与安装器源码不在本许可范围内，相关权利保留。

2026-12-06 之前已经按 MIT 发布的版本与提交仍然按 MIT 授权，本许可不追溯既往。

「栖坞」「星坞 StarDock」「PerchDock」名称、图标与品牌视觉不在本许可范围内；如需再分发产品或使用品牌标识，请先获得授权。
