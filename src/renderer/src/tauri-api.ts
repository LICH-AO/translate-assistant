// Tauri API 桥接层 —— 替代 Electron preload
//
// 这一层保留 `window.electron` 这个挂载点，是为了让从 Electron 迁移过来的
// 业务代码不必整体改写。新代码建议直接 `import api from './tauri-api'`。
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import type { ApiConfigShape } from './config/types'

export interface WindowSize {
  width: number
  height: number
}

export interface ScreenRect {
  x: number
  y: number
  width: number
  height: number
}

/** 框选时的视口尺寸（CSS 像素）。后端按比例换算成快照的物理像素再裁剪， */
/** 这样 125%/150% DPI 缩放下框到哪就裁到哪。 */
export interface ViewportSize {
  width: number
  height: number
}

/** 预抓帧预览：dataUrl 是给遮罩铺满用的"冻结画面"（兜底通道） */
export interface SnapshotPreview {
  dataUrl: string
  width: number
  height: number
}

/**
 * v1.0.27：定格帧的本地文件句柄 —— 渲染定格画面的**主通道**。
 *
 * 前端把 filePath 交给 asset 协议转成 URL 直接喂 `<img>`，图片数据完全不
 * 进入 JS 堆（对比 dataUrl：1920x1080 约 1.5~2MB 字符串要穿过 IPC →
 * JS 解析 → setState → 整树 re-render，实测 400~850ms，就是"退出后重开
 * 要等 1 秒"的最大头）。filePath 为空时前端自动回退 SnapshotPreview。
 */
export interface SnapshotFrame {
  filePath: string
  width: number
  height: number
}

/** 图片翻译接口的统一返回（各厂商字段差异在 service 层抹平） */
export interface ImageTranslateResultPayload {
  originalText: string
  translatedText: string
  from: string
  to: string
  pasteImg?: string
  srcImg?: string
  segments?: Array<{ src: string; dst: string; rect?: string }>
}

export type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG'

export interface ElectronAPI {
  getConfig: () => Promise<AppConfigPayload>
  saveConfig: (config: AppConfigPayload) => Promise<boolean>
  hideWindow: () => Promise<void>
  minimizeWindow: () => Promise<void>
  resizeWindow: (size: WindowSize) => Promise<void>
  /** 订阅窗口尺寸变化；返回取消订阅函数，调用方务必在卸载时调用 */
  onWindowSizeChanged: (callback: (size: WindowSize) => void) => () => void
  toggleAlwaysOnTop: () => Promise<boolean>
  getAlwaysOnTop: () => Promise<boolean>
  /** 失焦时隐藏至后台（点击窗口外自动收起），设置即时落盘 */
  getHideOnBlur: () => Promise<boolean>
  setHideOnBlur: (enabled: boolean) => Promise<void>
  captureScreen: () => Promise<void>
  readImageAsBase64: (imagePath: string) => Promise<string>
  saveImageFromDataUrl: (dataUrl: string) => Promise<boolean>
  copyImageFromDataUrl: (dataUrl: string) => Promise<boolean>
  screenshotCompleted: (rect: ScreenRect, viewport?: ViewportSize) => Promise<string | null>
  screenshotCancelled: () => Promise<boolean>
  /** 取预抓帧（冻结画面底图）；null 表示本会话没有可用快照 */
  getSnapshotFrame: () => Promise<SnapshotFrame | null>
  getSnapshotPreview: () => Promise<SnapshotPreview | null>
  /** 冻结帧就绪后调用，后端才显示遮罩 */
  showScreenshotOverlay: () => Promise<void>
  /** 开始框选时调用，让遮罩接管前台焦点、键盘可用 */
  focusScreenshotOverlay: () => Promise<void>
  unregisterAllShortcuts: () => void
  registerAllShortcuts: () => void
  startInteraction: () => void
  endInteraction: () => void
  log: (level: LogLevel, module: string, message: string, data?: unknown) => void
}

/**
 * 后端 AppConfig 的载荷形状。
 * api 段是自由 JSON（schema 由前端 useConfig 迁移管理），其余段结构固定。
 */
export interface AppConfigPayload {
  sourceLang: string
  targetLang: string
  hotkeyShow: string
  hotkeyScreenshot: string
  /** 截图延时（毫秒，0=立即抓）：按下截图快捷键后先等这么久再抓屏 */
  screenshotDelayMs: number
  api: ApiConfigShape
  theme: {
    opacity: number
    borderRadius: number
    fontSize: number
    primaryColor: string
    accentColor: string
    textColor: string
    backgroundStyle: 'solid' | 'gradient'
    backgroundColor: string
  }
  window: {
    defaultWidth: number
    defaultHeight: number
    // maxWidth 已移除：窗口尺寸不再受上限约束，完全由鼠标拖拽决定
  }
  screenshot: {
    overlayColor: string
    overlayOpacity: number
  }
  themeVersion: number
  sourceLangVersion: number
  screenshotVersion: number
  pasteImageEnabled: boolean
  /** 截图结果窗口上下分割比例（0-100），与 Rust AppConfig.text_split_ratio 对应 */
  textSplitRatio: number
  /** 主窗口分屏方向，与 Rust AppConfig.layout_mode 对应 */
  layoutMode: 'vertical' | 'horizontal'
  /** 划区完成后自动翻译；旧配置无此字段时由前端默认开 */
  autoTranslateOnSelect?: boolean
}

const api: ElectronAPI = {
  getConfig: () => invoke<AppConfigPayload>('get_config'),
  saveConfig: (config) => invoke('save_config', { config }).then(() => true),

  hideWindow: () => invoke('hide_window'),
  minimizeWindow: () => invoke('minimize_window'),
  resizeWindow: (size) => invoke('resize_window', { size }),

  onWindowSizeChanged: (callback) => {
    // listen 是异步的：组件可能在订阅完成前就卸载。
    // 这里返回一个同步的取消函数，无论订阅是否就绪都能安全调用，
    // 避免旧实现那样把 UnlistenFn 丢掉导致监听器永久驻留。
    let unlisten: UnlistenFn | null = null
    let cancelled = false

    listen<WindowSize>('window-size-changed', (event) => {
      callback(event.payload)
    })
      .then((fn) => {
        if (cancelled) {
          fn()
          return
        }
        unlisten = fn
      })
      .catch(() => {
        /* 订阅失败时无需处理：取消函数本身就是空操作 */
      })

    return () => {
      cancelled = true
      unlisten?.()
      unlisten = null
    }
  },

  toggleAlwaysOnTop: () => invoke<boolean>('toggle_always_on_top'),
  getAlwaysOnTop: () => invoke<boolean>('get_always_on_top'),
  getHideOnBlur: () => invoke<boolean>('get_hide_on_blur'),
  setHideOnBlur: (enabled) =>
    invoke<void>('set_hide_on_blur', { enabled }).catch((e) => {
      console.warn('[tauri-api] 保存失焦隐藏设置失败', e)
    }),

  captureScreen: () => invoke('capture_screen'),
  readImageAsBase64: (imagePath) => invoke<string>('read_image_as_base64', { path: imagePath }),
  saveImageFromDataUrl: (dataUrl) => invoke<boolean>('save_image_from_data_url', { dataUrl }),
  copyImageFromDataUrl: (dataUrl) => invoke<boolean>('copy_image_from_data_url', { dataUrl }),

  /** 取本次截图会话预抓的那一帧（冻结画面底图）；null = 没有可用快照 */
  getSnapshotFrame: () => invoke<SnapshotFrame | null>('get_snapshot_frame'),
  getSnapshotPreview: () => invoke<SnapshotPreview | null>('get_snapshot_preview'),
  /** 冻结帧渲染完成后调用，后端才把遮罩显示出来（隐藏创建 → 就绪再显示，避免闪一下实时屏幕） */
  showScreenshotOverlay: () => invoke<void>('show_screenshot_overlay'),
  /** 用户开始框选时调用：正式接管前台焦点，让遮罩内键盘可用 */
  focusScreenshotOverlay: () => invoke<void>('focus_screenshot_overlay'),

  screenshotCompleted: (rect, viewport) => invoke<string | null>('screenshot_completed', { rect, viewport }),
  screenshotCancelled: () => invoke('screenshot_cancelled').then(() => true),

  // 快捷键的注册/注销是"发射后不管"的辅助操作：失败了也不能打断 UI，
  // 但静默吞掉会掩盖问题，所以至少落到 console。
  unregisterAllShortcuts: () => {
    invoke('unregister_all_shortcuts').catch((e) => console.warn('[tauri-api] 注销快捷键失败', e))
  },
  registerAllShortcuts: () => {
    invoke('register_all_shortcuts').catch((e) => console.warn('[tauri-api] 注册快捷键失败', e))
  },

  startInteraction: () => {
    invoke('start_interaction').catch(() => {})
  },
  endInteraction: () => {
    invoke('end_interaction').catch(() => {})
  },

  log: (level, module, message, data) => {
    invoke('log_message', { level, module, message, data }).catch(() => {})
  },
}

declare global {
  interface Window {
    /** 桥接层挂载点（历史命名，实为 Tauri invoke 封装） */
    electron: ElectronAPI
  }
}

window.electron = api

export default api
