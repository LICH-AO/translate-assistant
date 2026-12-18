// 内置主题预设
// 每个预设都是一套完整的主题配置（背景、文字、图标色、渐变副色等）

export interface ThemePreset {
  id: string
  name: string
  description: string
  theme: {
    backgroundStyle: 'solid' | 'gradient'
    backgroundColor: string
    textColor: string
    primaryColor: string
    accentColor: string
  }
  // 预览渐变（用于缩略图卡片）
  previewGradient: string
}

// 1. 默认（白底黑字）
const PRESET_DEFAULT: ThemePreset = {
  id: 'default',
  name: '默认',
  description: '白底黑字，蓝色图标，干净利落',
  theme: {
    backgroundStyle: 'solid',
    backgroundColor: '#ffffff',
    textColor: '#000000',
    primaryColor: '#4F8AFF',
    accentColor: '#9D7AFF',
  },
  previewGradient: 'linear-gradient(135deg, #ffffff 0%, #f3f4f6 100%)',
}

// 2. 护眼（暖米色，淡琥珀图标）
const PRESET_EYECARE: ThemePreset = {
  id: 'eyecare',
  name: '护眼',
  description: '米黄底色 + 暖棕文字，长时间使用不易疲劳',
  theme: {
    backgroundStyle: 'solid',
    backgroundColor: '#F4ECD8',
    textColor: '#3E2C1C',
    primaryColor: '#B8763D',
    accentColor: '#D4A574',
  },
  previewGradient: 'linear-gradient(135deg, #F4ECD8 0%, #E5D5B5 100%)',
}

// 3. 暗黑（深色背景，浅色文字，柔和青色图标）
const PRESET_DARK: ThemePreset = {
  id: 'dark',
  name: '暗黑',
  description: '深邃夜色 + 柔和高亮，专注沉浸',
  theme: {
    backgroundStyle: 'solid',
    backgroundColor: '#1A1A1F',
    textColor: '#E8E8EC',
    primaryColor: '#7DD3FC',
    accentColor: '#A78BFA',
  },
  previewGradient: 'linear-gradient(135deg, #1A1A1F 0%, #2D2D38 100%)',
}

// 4. 柔光（粉紫渐变，温柔配色）
const PRESET_SOFT: ThemePreset = {
  id: 'soft',
  name: '柔光',
  description: '粉紫渐变 + 柔粉文字，温柔安静',
  theme: {
    backgroundStyle: 'gradient',
    backgroundColor: '#FFE4EC',
    textColor: '#7C3F58',
    primaryColor: '#F06292',
    accentColor: '#9575CD',
  },
  previewGradient: 'linear-gradient(135deg, #FFE4EC 0%, #E8D5F2 50%, #D5E8F2 100%)',
}

// 5. 自然（灰绿 + 鼠尾草色，平静自然）
const PRESET_NATURE: ThemePreset = {
  id: 'nature',
  name: '自然',
  description: '雾林灰绿 + 鼠尾草色，平静自然',
  theme: {
    backgroundStyle: 'gradient',
    backgroundColor: '#E8EDE5',
    textColor: '#2D3A33',
    primaryColor: '#7A9B76',
    accentColor: '#B5C9A7',
  },
  previewGradient: 'linear-gradient(135deg, #E8EDE5 0%, #C5D1BC 100%)',
}

export const THEME_PRESETS: ThemePreset[] = [PRESET_DEFAULT, PRESET_EYECARE, PRESET_DARK, PRESET_SOFT, PRESET_NATURE]

export function getPresetById(id: string): ThemePreset | undefined {
  return THEME_PRESETS.find((p) => p.id === id)
}
