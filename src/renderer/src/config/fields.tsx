import { useState, type ReactNode } from 'react'
import { Copy, Eye, EyeOff, RefreshCw } from 'lucide-react'
import type { CredKey, ProviderCreds } from './types'

// ============================================================
// 凭据字段的对象模型
//
// 一个字段 = 一份"如何填写 + 如何校验 + 如何渲染"的规格。
// 新增一种字段形态（比如数字、开关、多行代码编辑器）只需要加一个子类，
// 不必去改任何渲染函数 —— 这是这次重构的核心收益。
// ============================================================

/** 渲染字段时由调用方注入的上下文（值、回写、主题色） */
export interface FieldRenderContext {
  value: string
  onChange: (next: string) => void
  /** 仅接口地址字段提供：恢复官方默认地址 */
  onReset?: () => void
  primaryColor: string
}

interface FieldOptions {
  placeholder?: string
  hint?: string
  /** 值非空时右侧显示复制按钮 */
  copyable?: boolean
  /** 该字段为该厂商在该功能下的必填项，未填会影响可用性 */
  required?: boolean
  /** 新建配置时的默认值 */
  defaultValue?: string
}

export abstract class CredField {
  /** 字段形态，用于调试与日志 */
  abstract readonly kind: string
  readonly key: CredKey
  readonly label: string
  readonly placeholder: string
  readonly hint?: string
  readonly copyable: boolean
  readonly required: boolean
  readonly defaultValue?: string

  constructor(key: CredKey, label: string, options: FieldOptions = {}) {
    this.key = key
    this.label = label
    this.placeholder = options.placeholder ?? ''
    this.hint = options.hint
    this.copyable = options.copyable ?? false
    this.required = options.required ?? false
    this.defaultValue = options.defaultValue
  }

  /** 未填写时返回人话提示，已填写返回 null */
  validate(value: string | undefined): string | null {
    if (!this.required) return null
    return value && value.trim() ? null : `${this.label}未填写`
  }

  /** 由子类决定自己长什么样 */
  abstract render(ctx: FieldRenderContext): ReactNode
}

/** 普通文本输入 */
export class TextField extends CredField {
  readonly kind = 'text'
  render(ctx: FieldRenderContext) {
    return <InputControl key={this.key} field={this} ctx={ctx} secret={false} />
  }
}

/** 密钥输入：默认隐藏，用户可显式切换显示。 */
export class SecretField extends CredField {
  readonly kind = 'secret'
  render(ctx: FieldRenderContext) {
    return <InputControl key={this.key} field={this} ctx={ctx} secret />
  }
}

/** 接口地址：右侧多一个"恢复默认"按钮 */
export class EndpointField extends CredField {
  readonly kind = 'endpoint'
  render(ctx: FieldRenderContext) {
    return <InputControl key={this.key} field={this} ctx={ctx} secret={false} resettable />
  }
}

/** 多行文本（如自定义请求头 JSON） */
export class TextAreaField extends CredField {
  readonly kind = 'textarea'
  readonly rows: number
  constructor(key: CredKey, label: string, options: FieldOptions & { rows?: number } = {}) {
    super(key, label, options)
    this.rows = options.rows ?? 2
  }
  render(ctx: FieldRenderContext) {
    return (
      <FieldShell key={this.key} field={this}>
        <textarea
          value={ctx.value}
          onChange={(e) => ctx.onChange(e.target.value)}
          placeholder={this.placeholder}
          rows={this.rows}
          className="w-full px-3 py-2 bg-themed-04 border border-themed-06 rounded-md text-[13px] text-themed-90 placeholder:text-themed-20 focus:border-themed-20 focus:outline-none font-mono resize-y"
        />
      </FieldShell>
    )
  }
}

/** 下拉选择（如厂商特定型号选项） */
export class SelectField extends CredField {
  readonly kind = 'select'
  readonly options: string[]
  constructor(key: CredKey, label: string, options: FieldOptions & { options: string[] }) {
    super(key, label, options)
    this.options = options.options
  }
  render(ctx: FieldRenderContext) {
    return (
      <FieldShell key={this.key} field={this}>
        <select
          value={ctx.value || this.options[0] || ''}
          onChange={(e) => ctx.onChange(e.target.value)}
          className="w-full px-3 py-2 bg-themed-04 border border-themed-06 rounded-md text-[13px] text-themed-90 focus:border-themed-20 focus:outline-none"
        >
          {this.options.map((opt) => (
            <option key={opt} value={opt} className="text-themed-90 bg-white">
              {opt}
            </option>
          ))}
        </select>
      </FieldShell>
    )
  }
}

// ============================================================
// 字段的渲染外壳（label + 控件 + 提示），所有形态共用
// ============================================================
function FieldShell({ field, children }: { field: CredField; children: ReactNode }) {
  return (
    <div>
      <label className="text-[12px] text-themed-40 mb-1 block uppercase tracking-wider">
        {field.label}
        {field.required && <span className="ml-1 opacity-60">必填</span>}
      </label>
      {children}
      {field.hint && <div className="mt-1 text-[11px] text-themed-25 leading-relaxed">{field.hint}</div>}
    </div>
  )
}

/** 单行输入控件：按需要挂载"恢复默认 / 复制 / 显隐"尾部按钮 */
function InputControl({
  field,
  ctx,
  secret,
  resettable,
}: {
  field: CredField
  ctx: FieldRenderContext
  secret: boolean
  resettable?: boolean
}) {
  // 默认掩码；只有用户主动点击眼睛按钮才显示明文。
  const [visible, setVisible] = useState(false)
  const [copied, setCopied] = useState(false)

  // 尾部按钮会让文字被遮住，按按钮数量留出右侧内边距（动态类名 Tailwind 扫描不到，用内联样式）
  const trailingCount = (resettable ? 1 : 0) + (field.copyable ? 1 : 0) + (secret ? 1 : 0)
  const paddingRight = trailingCount > 0 ? trailingCount * 22 + 8 : undefined

  const copy = () => {
    if (!ctx.value) return
    navigator.clipboard.writeText(ctx.value)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <FieldShell field={field}>
      <div className="relative">
        <input
          type={secret && !visible ? 'password' : 'text'}
          value={ctx.value}
          onChange={(e) => ctx.onChange(e.target.value)}
          placeholder={field.placeholder}
          style={paddingRight ? { paddingRight } : undefined}
          className="w-full px-3 py-2 bg-themed-04 border border-themed-06 rounded-md text-[13px] text-themed-90 placeholder:text-themed-20 focus:border-themed-20 focus:outline-none font-mono"
        />
        {trailingCount > 0 && (
          <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
            {resettable && (
              <button
                type="button"
                onClick={ctx.onReset}
                className="p-1 text-themed-30 hover:text-themed-70 transition-colors"
                title="恢复官方默认地址"
              >
                <RefreshCw size={12} />
              </button>
            )}
            {field.copyable && (
              <button
                type="button"
                onClick={copy}
                className="p-1 text-themed-30 hover:text-themed-70 transition-colors"
                title="复制"
              >
                {copied ? <span className="text-[11px] font-semibold text-green-500">✓</span> : <Copy size={12} />}
              </button>
            )}
            {secret && (
              <button
                type="button"
                onClick={() => setVisible((v) => !v)}
                aria-label={visible ? '隐藏密钥' : '显示密钥'}
                className="p-1 text-themed-30 hover:text-themed-70 transition-colors"
                title={visible ? '隐藏' : '显示'}
              >
                {visible ? <EyeOff size={13} /> : <Eye size={13} />}
              </button>
            )}
          </div>
        )}
      </div>
    </FieldShell>
  )
}

// ============================================================
// 便捷构造函数：让各厂商的字段声明读起来像配置表
// ============================================================
export const field = {
  text: (key: CredKey, label: string, o?: FieldOptions) => new TextField(key, label, o),
  secret: (key: CredKey, label: string, o?: FieldOptions) => new SecretField(key, label, o),
  endpoint: (key: CredKey, label: string, o?: FieldOptions) => new EndpointField(key, label, o),
  area: (key: CredKey, label: string, o?: FieldOptions & { rows?: number }) => new TextAreaField(key, label, o),
  select: (key: CredKey, label: string, o: FieldOptions & { options: string[] }) => new SelectField(key, label, o),
}

export function credsValue(creds: ProviderCreds, key: CredKey): string {
  return (creds[key] as string) || ''
}
