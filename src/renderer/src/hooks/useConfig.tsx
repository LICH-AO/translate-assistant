import { useState, useEffect, useRef, createContext, useContext, useCallback, useMemo } from 'react'
import type { ApiConfigShape, FunctionConfig, FunctionKey, Provider, ProviderCreds } from '../config/types'
import { snapSliderValue } from '../utils/slider'

export interface Config {
  sourceLang: string
  targetLang: string
  hotkeyShow: string
  hotkeyScreenshot: string
  /**
   * 截图延时（毫秒，0=立即抓）。按下截图快捷键后先等这么久再抓屏，
   * 让用户能"先按快捷键、再用鼠标打开目标弹窗"。
   */
  screenshotDelayMs: number
  api: ApiConfigShape
  theme: {
    opacity: number
    borderRadius: number
    fontSize: number
    primaryColor: string
    accentColor: string
    textColor: string // 字体颜色
    backgroundStyle: 'solid' | 'gradient'
    backgroundColor: string
    // enableShadow 已移除（不暴露给用户调节）
  }
  window: {
    defaultWidth: number
    defaultHeight: number
    // maxWidth 已移除：窗口尺寸不再受上限约束，完全由鼠标拖拽决定
  }
  screenshot: {
    /** 截图选择区外的遮罩背景色，默认 #8c8c8c（轻度灰色 + 透明叠加） */
    overlayColor: string
    /** 遮罩透明度 0-1 */
    overlayOpacity: number
  }
  // 主题版本号：用于做迁移/重置（每次破坏性主题变更时 +1，强制重置为默认主题）
  themeVersion: number
  // 源语言版本号：用于强制 sourceLang 重置为 'auto'（默认原语言自动检测）
  sourceLangVersion: number
  // 截图配置版本号：用于强制重置为新的默认遮罩色（破坏性变更时 +1）
  screenshotVersion: number
  // 输入框是否允许粘贴图片（关闭后粘贴图片将被忽略，仅粘贴文本）
  pasteImageEnabled: boolean
  // 截图翻译结果窗口的上下分割比例（0-100）；属纯 UI 偏好，不参与版本迁移
  textSplitRatio: number
  // 主窗口分屏方向：horizontal=左右分屏（默认），vertical=上下分屏；纯 UI 偏好，不参与版本迁移
  layoutMode: 'vertical' | 'horizontal'
  /**
   * 截图划区完成后自动检测语种并翻译（默认开）。
   * 检测语种没有独立接口，真实结果只在图片翻译的 from 字段里，
   * 所以自动检测 = 自动跑一次图片翻译，译文一并呈现。
   */
  autoTranslateOnSelect: boolean
}

// 各厂商在各功能下的默认接口地址（用户可改，预填只是方便）
// 只声明该厂商真正支持的功能：DeepSeek 只出现在大模型翻译里。
export const PROVIDER_ENDPOINTS: Record<FunctionKey, Partial<Record<Provider, string>>> = {
  textGeneral: {
    baidu: 'https://fanyi-api.baidu.com/api/trans/vip/translate',
  },
  textLLM: {
    baidu: 'https://fanyi-api.baidu.com/ait/api/aiTextTranslate',
    deepseek: 'https://api.deepseek.com/chat/completions',
  },
  detect: {
    baidu: 'https://fanyi-api.baidu.com/api/trans/vip/language',
  },
  image: {
    baidu: 'https://fanyi-api.baidu.com/api/trans/sdk/picture',
  },
}

// 凭据安全：发布版不预填任何百度凭据。密钥硬编码在二进制里等于公开共享同一个
// 配额池（任何人可提取，还可能被封号）。自用机不受影响——凭据已存于本地
// config.json，只有全新安装才需要用户自行填写。
// 旧版曾预填的试用凭据（20230908...）已随 v1.0.6 发布版移除。

// 构建功能关系：功能只记录当前厂商和各厂商 endpoint；认证凭据统一放在 api.providers。
function buildFunction(fn: FunctionKey): FunctionConfig {
  return {
    current: 'baidu',
    endpoints: { ...PROVIDER_ENDPOINTS[fn] },
  }
}

// 新建配置时的厂商凭据：全部留空待填，由用户到各平台控制台自行申请。
function buildSharedProviders(): Partial<Record<Provider, ProviderCreds>> {
  return {
    baidu: {},
    deepseek: {},
  }
}

// 合法厂商集合（用于迁移时剥离已移除的厂商）
const VALID_PROVIDERS: Provider[] = ['baidu', 'deepseek']

// 清理整份 API 配置并归一化为 v6：认证凭据按厂商共享，endpoint 按功能保留。
// 读取 v5/v4/v3 时从旧的按功能配置中合并；用户主动写入的 '' 视为有效值，绝不回填。
// v6 起厂商精简为百度 + DeepSeek，已移除厂商（阿里/火山/腾讯/自定义）的
// 存量配置在此被剥离，current 失效时回退百度。
// export 仅供 scripts/verifySanitizeFix.mjs 单元测试使用，运行时由 loadConfig 内部调用
type RawFunctionConfig = {
  current?: unknown
  endpoints?: Partial<Record<Provider, string>>
  settings?: Partial<Record<Provider, ProviderCreds>>
  [key: string]: unknown
}

type RawApiConfig = Partial<Record<FunctionKey, RawFunctionConfig>> & {
  providers?: Partial<Record<Provider, ProviderCreds>>
  textApiType?: unknown
  apiVersion?: unknown
}

export function sanitizeApi(api: unknown): ApiConfigShape {
  const source = (api && typeof api === 'object' ? api : {}) as RawApiConfig
  const functionKeys: FunctionKey[] = ['textGeneral', 'textLLM', 'detect', 'image']
  const defaults = Object.fromEntries(functionKeys.map((fn) => [fn, buildFunction(fn)])) as Record<
    FunctionKey,
    FunctionConfig
  >
  const savedShared = source.providers || {}
  const shared: Partial<Record<Provider, ProviderCreds>> = {}

  for (const provider of VALID_PROVIDERS) {
    // 新结构优先；旧结构按功能顺序合并，保留第一个出现的字段（包括空字符串）。
    const merged: ProviderCreds = { ...(savedShared[provider] || {}) }
    const mergedRecord = merged as unknown as Record<string, unknown>
    for (const fn of functionKeys) {
      const oldCreds = (source[fn]?.[provider] || {}) as ProviderCreds
      for (const [key, value] of Object.entries(oldCreds)) {
        if (mergedRecord[key] === undefined && key !== 'endpoint') mergedRecord[key] = value
      }
    }
    shared[provider] = merged
  }

  const normalizedFunctions = Object.fromEntries(
    functionKeys.map((fn) => {
      const saved = source[fn] || {}
      const rawCurrent = saved.current
      const current =
        typeof rawCurrent === 'string' &&
        VALID_PROVIDERS.includes(rawCurrent as Provider) &&
        PROVIDER_ENDPOINTS[fn][rawCurrent as Provider] !== undefined
          ? (rawCurrent as Provider)
          : defaults[fn].current
      const endpoints: Partial<Record<Provider, string>> = { ...defaults[fn].endpoints }
      const settings: Partial<Record<Provider, ProviderCreds>> = {}
      for (const provider of VALID_PROVIDERS) {
        const legacy = (saved[provider] || {}) as ProviderCreds
        if (saved.endpoints?.[provider] !== undefined) endpoints[provider] = saved.endpoints[provider]
        else if (legacy.endpoint !== undefined) endpoints[provider] = legacy.endpoint
        // v5 结构里功能级参数存在 fn.settings[provider]（withCred 写入的位置）；
        // v4 及更早的旧配置存在 fn[provider]（与凭据混在一起），仅挑出功能参数字段。
        // 此前只读旧结构、丢新结构 —— 导致每次启动 region/模型等设置被静默重置。
        const savedSettings = (saved.settings?.[provider] || {}) as ProviderCreds
        const featureSettings: ProviderCreds = { ...savedSettings }
        const featureRecord = featureSettings as unknown as Record<string, unknown>
        const legacyRecord = legacy as unknown as Record<string, unknown>
        for (const key of ['deepseekModel']) {
          if (featureRecord[key] === undefined && legacyRecord[key] !== undefined) {
            featureRecord[key] = legacyRecord[key]
          }
        }
        if (Object.keys(featureSettings).length) settings[provider] = featureSettings
      }
      return [fn, { current, endpoints, settings }]
    }),
  ) as Record<FunctionKey, FunctionConfig>

  return {
    apiVersion: 6,
    textApiType: source.textApiType === 'llm' ? 'llm' : 'general',
    providers: shared,
    textGeneral: normalizedFunctions.textGeneral,
    textLLM: normalizedFunctions.textLLM,
    detect: normalizedFunctions.detect,
    image: normalizedFunctions.image,
  }
}

export const DEFAULT_CONFIG: Config = {
  sourceLang: 'auto',
  targetLang: 'zh',
  sourceLangVersion: 1, // < 1 时强制重置 sourceLang 为 'auto'（默认原语言自动检测）
  // 默认快捷键
  hotkeyShow: 'Ctrl+Q',
  hotkeyScreenshot: 'Alt+2',
  screenshotDelayMs: 0,
  api: {
    apiVersion: 6,
    // 按用户要求：取消"默认大模型"，默认走通用翻译
    textApiType: 'general',
    providers: buildSharedProviders(),
    textGeneral: buildFunction('textGeneral'),
    textLLM: buildFunction('textLLM'),
    detect: buildFunction('detect'),
    image: buildFunction('image'),
  },
  theme: {
    opacity: 1.0,
    borderRadius: 16,
    fontSize: 16.7,
    primaryColor: '#4F8AFF', // 主色调（图标色调）
    accentColor: '#9D7AFF', // 强调色（仅渐变模式用）
    textColor: '#000000', // 字体颜色：默认黑色
    backgroundStyle: 'solid', // 默认纯色背景
    backgroundColor: '#ffffff', // 背景颜色：默认白色
  },
  window: {
    defaultWidth: 480,
    defaultHeight: 400,
  },
  screenshot: {
    overlayColor: '#8c8c8c',
    // v1.0.13：默认无遮罩（0）。用户反馈"以无感体验为主"，遮罩层会在
    // 按快捷键后瞬间蒙一层灰、看着像弹出矩形。想加回遮罩去设置里调。
    overlayOpacity: 0,
  },
  // 当前主题 schema 版本：与"默认主题"绑定，更新默认主题时 +1
  themeVersion: 3,
  // 当前 screenshot schema 版本：更新默认遮罩色/透明度时 +1（强制旧用户迁移到新默认）
  screenshotVersion: 2,
  // 默认允许粘贴图片
  pasteImageEnabled: true,
  // 截图结果窗口默认上下各占一半
  textSplitRatio: 50,
  // 主窗口默认左右分屏
  layoutMode: 'horizontal',
  // 截图划区完成后自动检测语种并翻译（默认开）
  autoTranslateOnSelect: true,
}

interface ConfigContextType {
  config: Config
  updateConfig: (patch: Partial<Config>) => void
  loading: boolean
}

export const ConfigContext = createContext<ConfigContextType | undefined>(undefined)

export function ConfigProvider({ children }: { children: React.ReactNode }) {
  const [config, setConfig] = useState<Config>(DEFAULT_CONFIG)
  const [loading, setLoading] = useState(true)
  const loadConfigRef = useRef<() => Promise<void>>(async () => {})

  useEffect(() => {
    void loadConfigRef.current()
  }, [])

  useEffect(() => {
    // 修复 P1-9：拖动窗口时 60fps 触发 setConfig，加 300ms debounce 避免抖动和 localStorage 写穿
    let timer: ReturnType<typeof setTimeout> | null = null
    const handler = ({ width, height }: { width: number; height: number }) => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        setConfig((prev) => ({
          ...prev,
          window: {
            ...prev.window,
            defaultWidth: width,
            defaultHeight: height,
          },
        }))
      }, 300)
    }
    const unlisten = window.electron.onWindowSizeChanged(handler)
    return () => {
      if (timer) clearTimeout(timer)
      // 必须取消订阅：否则每次热重载/重挂载都会多一个监听器，
      // 窗口尺寸变化被处理 N 次，setConfig 抖动随之放大。
      unlisten()
    }
  }, [])

  // 所有配置写盘串行化：后提交的快照一定最后落盘，避免慢 IPC 把旧状态写回来。
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const persistConfig = useCallback((snapshot: Config): Promise<void> => {
    const next = saveQueueRef.current
      .catch(() => {})
      .then(async () => {
        await window.electron.saveConfig(snapshot)
      })
      .catch((error) => {
        console.error('Failed to save config:', error)
      })
    saveQueueRef.current = next
    return next
  }, [])

  const loadConfig = async () => {
    try {
      const savedConfig = await window.electron.getConfig()
      if (savedConfig) {
        // 旧版配置可能带有 providers 之外的扁平凭据字段；迁移时按可选字段读取。
        const savedApi = (savedConfig.api || {}) as ApiConfigShape & {
          appId?: string
          app_id?: string
          key?: string
          llmApiKey?: string
          llm_api_key?: string
          text_api_type?: string
        }

        // API 配置迁移：
        //  - apiVersion < 2：旧版扁平结构（type/appId/key/llmApiKey/textApiType），
        //    迁移到按功能+多厂商结构，保留用户已填凭据（删除的 key 保持空，不回填）。
        //  - apiVersion < 3：补齐缺失厂商的默认 endpoint。
        //  - apiVersion >= 3：已是新版，深合并补齐缺失厂商/功能区的默认 endpoint。
        // 迁移后统一经 sanitizeApi 清理：剥离已移除的 audioVideo/google/阿里/火山/腾讯/自定义，
        // 修正失效的 current（回退百度）。
        const oldApiVersion = Number(savedApi.apiVersion ?? 0)
        const isApiStale = oldApiVersion < 6
        // v0/v1 的扁平凭据先放入一个兼容功能块，再由 sanitizeApi 统一迁移到 providers。
        const legacyCreds = {
          appId: (savedApi.appId ?? savedApi.app_id ?? '') as string,
          key: (savedApi.key ?? '') as string,
          llmApiKey: (savedApi.llmApiKey ?? savedApi.llm_api_key ?? '') as string,
        }
        const migrationInput =
          oldApiVersion < 2
            ? {
                ...savedApi,
                textApiType: savedApi.textApiType ?? savedApi.text_api_type ?? 'general',
                textGeneral: { current: 'baidu', baidu: legacyCreds },
                textLLM: { current: 'baidu', baidu: legacyCreds },
                detect: { current: 'baidu', baidu: legacyCreds },
                image: { current: 'baidu', baidu: legacyCreds },
              }
            : savedApi
        // v4 的各功能凭据在这里会被合并为一份，endpoint 仍按功能独立保留。
        const mergedApi = sanitizeApi(migrationInput)

        // 主题版本迁移：若保存的 themeVersion 与当前不一致，强制重置为默认主题
        // （不影响其他设置：API、快捷键、窗口尺寸等）
        const isThemeStale = (savedConfig.themeVersion ?? 0) < DEFAULT_CONFIG.themeVersion
        const mergedThemeBase = isThemeStale
          ? DEFAULT_CONFIG.theme
          : {
              ...DEFAULT_CONFIG.theme,
              ...(savedConfig.theme || {}),
              // 毛玻璃样式已删除（Windows 22H2+ 材质降级无真实模糊），存量配置迁回纯色
              backgroundStyle:
                (savedConfig.theme as { backgroundStyle?: string } | undefined)?.backgroundStyle === 'glass'
                  ? 'solid'
                  : (savedConfig.theme?.backgroundStyle ?? DEFAULT_CONFIG.theme.backgroundStyle),
            }
        // 旧配置里出现过的 0.997 等无法精确命中的残值，统一吸附到 1% 网格；
        // 这样“100%”标签与实际 alpha 完全一致，最低值精确停在 30%。
        const normalizedOpacity = snapSliderValue(
          Number.isFinite(mergedThemeBase.opacity) ? mergedThemeBase.opacity : DEFAULT_CONFIG.theme.opacity,
          0.3,
          1,
          0.01,
        )
        const normalizedFontSize = snapSliderValue(
          Number.isFinite(mergedThemeBase.fontSize) ? mergedThemeBase.fontSize : DEFAULT_CONFIG.theme.fontSize,
          11,
          35,
          0.1,
        )
        const mergedTheme = {
          ...mergedThemeBase,
          opacity: normalizedOpacity,
          fontSize: normalizedFontSize,
        }
        const isThemeNormalized =
          normalizedOpacity !== mergedThemeBase.opacity || normalizedFontSize !== mergedThemeBase.fontSize

        // 源语言版本迁移：若保存的 sourceLangVersion 与当前不一致，强制 sourceLang = 'auto'
        const isSourceStale = (savedConfig.sourceLangVersion ?? 0) < DEFAULT_CONFIG.sourceLangVersion
        const mergedSourceLang = isSourceStale
          ? DEFAULT_CONFIG.sourceLang
          : (savedConfig.sourceLang ?? DEFAULT_CONFIG.sourceLang)

        // 截图配置版本迁移：若保存的 screenshotVersion 与当前不一致，强制重置为默认遮罩色
        const isScreenshotStale = (savedConfig.screenshotVersion ?? 0) < DEFAULT_CONFIG.screenshotVersion
        const mergedScreenshot = isScreenshotStale
          ? DEFAULT_CONFIG.screenshot
          : { ...DEFAULT_CONFIG.screenshot, ...(savedConfig.screenshot || {}) }

        const next = {
          ...DEFAULT_CONFIG,
          ...savedConfig,
          sourceLang: mergedSourceLang,
          // 修复 P2-12：快捷键完全独立于 theme 迁移，始终保留用户已设置的值
          hotkeyShow: savedConfig.hotkeyShow || DEFAULT_CONFIG.hotkeyShow,
          hotkeyScreenshot: savedConfig.hotkeyScreenshot || DEFAULT_CONFIG.hotkeyScreenshot,
          api: mergedApi,
          theme: mergedTheme,
          window: { ...DEFAULT_CONFIG.window, ...(savedConfig.window || {}) },
          screenshot: mergedScreenshot,
          themeVersion: DEFAULT_CONFIG.themeVersion,
          sourceLangVersion: DEFAULT_CONFIG.sourceLangVersion,
          screenshotVersion: DEFAULT_CONFIG.screenshotVersion,
          pasteImageEnabled: savedConfig.pasteImageEnabled ?? true,
          // 划区后自动翻译：旧配置无此字段时默认开（用户可在设置里关）
          autoTranslateOnSelect: savedConfig.autoTranslateOnSelect ?? true,
          // 分屏方向：仅接受合法值，异常/缺失时回退默认左右分屏
          layoutMode: (savedConfig.layoutMode === 'vertical' ? 'vertical' : 'horizontal') as Config['layoutMode'],
        }

        configRef.current = next
        setConfig(next)

        // 如果是迁移，把新配置写回（覆盖旧的过期字段）
        if (isApiStale || isThemeStale || isSourceStale || isScreenshotStale || isThemeNormalized) {
          // 异步写回，不阻塞 UI；与其他保存共用同一个串行队列。
          void persistConfig(next)
        }
      }
    } catch (error) {
      console.error('Failed to load config:', error)
    }
    setLoading(false)
  }
  loadConfigRef.current = loadConfig

  // updateConfig 始终从最新配置合并，避免闭包里的旧 config 覆盖并发改动
  const configRef = useRef(config)
  useEffect(() => {
    configRef.current = config
  })

  // 配置落盘防抖定时器（updateConfig 内每帧重置）
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const updateConfig = useCallback(
    (patch: Partial<Config>) => {
      // 浅合并：局部补丁只覆盖出现过的顶层字段，其余（API 密钥、主题、窗口）原样保留
      const merged = { ...configRef.current, ...patch }
      configRef.current = merged
      // 写入时确保 themeVersion / sourceLangVersion / screenshotVersion 与当前 schema 一致
      const toSave = {
        ...merged,
        themeVersion: DEFAULT_CONFIG.themeVersion,
        sourceLangVersion: DEFAULT_CONFIG.sourceLangVersion,
        screenshotVersion: DEFAULT_CONFIG.screenshotVersion,
      }
      setConfig(toSave)
      // 防抖落盘：滑块拖动时 updateConfig 每帧触发，全量 IPC 序列化写盘
      // 若不节流会卡顿；UI 状态（setConfig）仍即时更新保证跟手
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null
        void persistConfig(toSave)
      }, 300)
    },
    [persistConfig],
  )

  // 组件卸载时冲刷未落盘的配置，避免最后 300ms 内的修改丢失
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
        void persistConfig(configRef.current)
      }
    }
  }, [persistConfig])

  // Context value 用 useMemo 稳定：否则 Provider 每次渲染都生成新对象，
  // 所有 useConfig 消费者（含与本次修改无关的组件）全量重渲染
  const contextValue = useMemo(() => ({ config, updateConfig, loading }), [config, updateConfig, loading])

  return <ConfigContext.Provider value={contextValue}>{children}</ConfigContext.Provider>
}

export function useConfig() {
  const context = useContext(ConfigContext)
  if (context === undefined) {
    throw new Error('useConfig must be used within a ConfigProvider')
  }
  return context
}
