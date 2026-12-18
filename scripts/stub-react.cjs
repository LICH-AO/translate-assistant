// 桩 React：verifySanitizeFix.ts 通过 esbuild bundle useConfig.tsx 时用它替换 react 模块
// useConfig.tsx 的 sanitizeApi 是纯函数，不需要真实 React
module.exports = {
  useState: (v) => [v, () => {}],
  useEffect: () => {},
  useRef: (v) => ({ current: v }),
  createContext: () => ({}),
  useContext: () => undefined,
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
}
