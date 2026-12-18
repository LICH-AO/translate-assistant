/** @type {import('tailwindcss').Config} */
export default {
  content: ['./src/renderer/index.html', './src/renderer/src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        primary: '#6366F1',
        accent: '#22D3EE',
        glass: 'rgba(255, 255, 255, 0.85)',
      },
      fontFamily: {
        // 与 src/renderer/src/index.css 的 --font-sans 保持一致（单一事实来源）
        sans: [
          'Microsoft YaHei UI',
          'Segoe UI Variable Text',
          'Segoe UI',
          'Microsoft YaHei',
          'HarmonyOS Sans SC',
          'PingFang SC',
          'Noto Sans SC',
          'sans-serif',
        ],
        mono: ['Cascadia Code', 'SF Mono', 'Menlo', 'Consolas', 'monospace'],
        serif: ['Noto Serif SC', 'Source Han Serif SC', 'Georgia', 'serif'],
      },
      borderRadius: {
        DEFAULT: '12px',
      },
      boxShadow: {
        glass: '0 8px 32px rgba(0, 0, 0, 0.15)',
      },
    },
  },
  plugins: [],
}
