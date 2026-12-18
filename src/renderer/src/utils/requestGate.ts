/**
 * 请求归属令牌：后发请求或取消操作会让旧令牌立即失效。
 * UI 侧在每次 await 之后、提交结果之前检查 isCurrent，避免旧响应覆盖新状态。
 */
export class RequestGate {
  private current = 0

  begin(): number {
    this.current += 1
    return this.current
  }

  invalidate(): void {
    this.current += 1
  }

  isCurrent(token: number): boolean {
    return token === this.current
  }
}
