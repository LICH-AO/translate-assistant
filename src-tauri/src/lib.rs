// 翻译助手 - Tauri v2 后端主模块
mod config;
mod logger;
mod screenshot;

use base64::Engine;
use config::{AppConfig, ConfigStore};
use futures_util::StreamExt;
use logger::Logger;
use screenshot::ScreenRect;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::image::Image;
use tauri::{
    menu::{MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_global_shortcut::{
    Code, GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState,
};

const MAX_HTTP_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
const HTTP_TIMEOUT_SECS: u64 = 120;

// ============ 应用状态 ============
struct AppState {
    config_store: ConfigStore,
    // Arc 化：让重 IO 的 spawn_blocking 任务（截图裁剪等）能持有 logger 而不必克隆
    logger: std::sync::Arc<Logger>,
    last_screenshot_trigger: Mutex<i64>,
    is_interacting: Mutex<bool>,
    // 窗口几何（移动/缩放）写盘防抖的代次号：
    // 每次几何事件 +1，只有「最新一代」的延迟写盘线程真正落盘，其余自我放弃
    geometry_save_gen: AtomicU64,
}

/// 窗口几何变化的防抖落盘：每次事件领取一个代次号，400ms 后仅当自己仍是
/// 最新代次时才真正写盘 —— 拖动/缩放期间的高频事件全部被后面的代次取消。
fn schedule_geometry_save(app_handle: &AppHandle) {
    let state = app_handle.state::<AppState>();
    let gen = state.geometry_save_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app_handle.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(400));
        let state = app.state::<AppState>();
        if state.geometry_save_gen.load(Ordering::SeqCst) != gen {
            return; // 之后又有新的几何事件，由最新代次负责写盘
        }
        state.config_store.save_to_disk();
    });
}

// ============ Tauri Commands ============

#[tauri::command]
fn get_config(state: tauri::State<'_, AppState>) -> AppConfig {
    state.config_store.get_config()
}

#[tauri::command]
fn save_config(state: tauri::State<'_, AppState>, config: AppConfig) -> Result<(), String> {
    state.config_store.save_config(config);
    Ok(())
}

#[tauri::command]
fn hide_window(window: tauri::WebviewWindow) {
    window.hide().ok();
}

#[tauri::command]
fn minimize_window(window: tauri::WebviewWindow) {
    window.minimize().ok();
}

#[tauri::command]
fn resize_window(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    size: ScreenRect,
) {
    let w = (size.width as f64).max(360.0);
    let h = (size.height as f64).max(300.0);

    let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize {
        width: w,
        height: h,
    }));

    // 只更新内存；写盘走 Resized 事件自带的 schedule_geometry_save 防抖。
    // 之前这里同步全量写盘，前端高频调用时会连环写 config.json。
    let mut config = state.config_store.get_config();
    config.window.default_width = w;
    config.window.default_height = h;
    state.config_store.set_config_no_save(config);

    window
        .emit(
            "window-size-changed",
            serde_json::json!({ "width": w, "height": h }),
        )
        .ok();
}

#[tauri::command]
fn toggle_always_on_top(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<bool, String> {
    let current = window.is_always_on_top().unwrap_or(false);
    let new_state = !current;
    window
        .set_always_on_top(new_state)
        .map_err(|e| e.to_string())?;
    state.config_store.set_always_on_top(new_state);
    Ok(new_state)
}

#[tauri::command]
fn get_always_on_top(window: tauri::WebviewWindow) -> bool {
    window.is_always_on_top().unwrap_or(false)
}

#[tauri::command]
fn get_hide_on_blur(state: tauri::State<'_, AppState>) -> bool {
    state.config_store.is_hide_on_blur()
}

#[tauri::command]
fn set_hide_on_blur(state: tauri::State<'_, AppState>, enabled: bool) {
    state.config_store.set_hide_on_blur(enabled);
    state
        .logger
        .info("window", &format!("hide_on_blur set to {}", enabled));
}

#[tauri::command]
fn capture_screen(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<(), String> {
    {
        let mut last = state.last_screenshot_trigger.lock().unwrap();
        let now = chrono::Utc::now().timestamp_millis();
        if now - *last < 300 {
            return Ok(());
        }
        *last = now;
    }

    trigger_screenshot_flow(&app);
    Ok(())
}

/// 截图流程（隐藏主窗 → 预抓全屏 → 创建/复用选择器窗口），必须整体在独立线程执行。
///
/// v1.0.24：新会话开始时复位 reveal 护栏 —— 暖窗口模式下 selector 窗口
/// 常驻不销毁，旧版的"窗口 Destroyed 复位护栏"机制已不存在，护栏必须
/// 在每个新会话开始时显式复位，同时让上一会话残留的 500ms 兜底线程
/// 拿到新画面后自然失效（护栏幂等仍由 REVEALED_FLAG 保证）。
///
/// 关键原因：global-shortcut 的回调运行在主（事件循环）线程上，而
/// `WebviewWindowBuilder::build()` 要同步等事件循环泵完 WebView2 的异步初始化。
/// 若在回调里直接建窗，事件循环正被回调本身占着，WebView2 初始化的消息
/// 永远得不到泵送 → 整个进程死锁（2026-09-10 日志实证：预抓完成后进程假死，
/// 连单实例唤起都无法响应）。
fn trigger_screenshot_flow(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<AppState>();

        // v1.0.27：会话占用从**抓屏那一刻**开始算，而不是等遮罩显示。
        //
        // 此前 SCREENSHOT_ACTIVE 只在 reveal（遮罩真正显示）时才置 true，
        // 于是"抓屏 + 建窗"这 ~200ms 的准备期成了守卫真空区 —— 用户连按两下
        // 快捷键就会开出两套会话（定格帧 / 选区状态互相覆盖，即"叠加"）。
        // 顺带记录代次号与开始时刻（见两个静态变量的注释）。
        SESSION_GEN.fetch_add(1, Ordering::SeqCst);
        SCREENSHOT_ACTIVE.store(true, Ordering::SeqCst);
        SESSION_STARTED_AT.store(
            chrono::Utc::now().timestamp_millis() as u64,
            Ordering::SeqCst,
        );

        // 新会话：复位 reveal 护栏（暖窗口下窗口不销毁，护栏必须显式复位）
        REVEALED_FLAG.store(false, Ordering::SeqCst);

        // 诊断：按下快捷键时主窗是否处于前台。若为 true，说明用户想截的"弹窗"
        // 极可能属于本应用自身 —— 它随主窗一起隐藏是设计行为，换任何快捷键都无效。
        let main_focused = app
            .get_webview_window("main")
            .and_then(|w| w.is_focused().ok())
            .unwrap_or(false);

        if let Some(w) = app.get_webview_window("main") {
            w.hide().ok();
        }

        let config = state.config_store.get_config();

        // 延时抓屏：给用户留出"按完快捷键再用鼠标打开弹窗"的时间。
        // 对于右键菜单 / 输入法候选这类被任何按键一碰就收起的浮层，
        // 这是唯一能稳定抓到的路径（按键与抓屏在同一瞬间，必然抓不到）。
        let delay = config.screenshot_delay_ms.clamp(0, 10_000) as u64;
        if delay > 0 {
            state.logger.info(
                "screenshot",
                &format!("延时抓屏 {}ms（等待用户打开目标弹窗）", delay),
            );
            std::thread::sleep(Duration::from_millis(delay));
        }

        let t0 = Instant::now();
        // 关键：WGC 抓的是 DWM 合成后的位图。主窗 hide() 请求到达合成器
        // 通常在一帧（~16ms）内生效，无需人为等待——v1.0.11 曾为此加过
        // 80ms 固定 sleep，实测纯增加延迟（用户反馈"抓得太慢"），已去掉。
        // 即使偶发残影：主窗 hide 后本帧残留的概率远低于用户对速度的感知，
        // 且窗口内容是半透明小浮窗，残影对截图几乎无影响。
        // 暖窗口模式下这里**每次会话都必须重抓**：缓存里可能是上一会话的旧画面。
        screenshot::prepare_snapshot(&state.logger);
        state.logger.info(
            "screenshot",
            &format!(
                "抓屏耗时={}ms 主窗先前是否前台={} 延时={}ms",
                t0.elapsed().as_millis(),
                main_focused,
                delay
            ),
        );

        if let Err(e) = create_selector_window_inner(&app, &config) {
            // 建窗失败 → 立刻交还会话占用，否则守卫会一直挡着后续截图
            // （用户体验为"按快捷键没反应"）。
            SCREENSHOT_ACTIVE.store(false, Ordering::SeqCst);
            state
                .logger
                .error("screenshot", &format!("创建截图选择器失败: {}", e));
        }
    });
}

/// v1.0.24：reveal 幂等护栏的进程级存储。reveal_selector_window 用它做
/// 幂等（前端 onLoad 与 500ms 兜底只允许第一次真正显示）；每个新截图
/// 会话由 trigger_screenshot_flow 复位（暖窗口复用后窗口永不销毁，
/// 旧版的"Destroyed 事件复位"已不存在）。
static REVEALED_FLAG: AtomicBool = AtomicBool::new(false);

/// v1.0.25：截图会话是否进行中（遮罩已显示）。
///
/// 为什么不复用 `w.is_visible()`：遮罩的显示走的是裸 `SetWindowPos(SWP_SHOWWINDOW)`
/// （v1.0.22 Snipaste 式原子显示），完全绕过了 tao 的 `show()` —— tao 内部的
/// visible 状态与真实 Win32 状态可能不同步，`is_visible()` 不可信。
/// v1.0.24 的 Esc 守卫正是栽在这里：`if w.is_visible()` 恒为 false →
/// Esc 分支直接 return → 用户被锁死在截图里退不出去。
/// 自己维护一个权威状态，不依赖任何第三方窗口状态缓存。
static SCREENSHOT_ACTIVE: AtomicBool = AtomicBool::new(false);

/// v1.0.27：截图会话代次号。每开一次新会话 +1。
///
/// 存在的唯一理由是修一个**时序竞态**（2026-09-22 日志实证）：
/// 用户「退出 → 立刻再按快捷键」时，两条线程并行 ——
///   ① cancel 线程：注销 Esc → 隐藏窗口 →（最后）cleanup 并清缓存
///   ② 新会话线程：复位护栏 → 抓屏（命中旧缓存，0ms）→ 通知前端换帧
/// 若 ① 的清缓存落在 ② 的抓屏之后，就会把**新会话刚准备好的定格帧**清掉，
/// 前端拿到 null → "无可用预抓帧，退化为实时屏幕"（用户看到先实时屏后定格），
/// 同时新会话要重抓一次全屏 → 就是那「1 秒左右的等待」。
/// 日志原文：`抓屏耗时=0ms` → `会话收尾完成` → `无可用预抓帧，退化为实时屏幕`。
///
/// 修法：cancel 收尾时先记下自己的代次，清缓存前再读一次 —— 若代次已被
/// 更新的会话推进，说明"我清的是别人的帧"，直接跳过。
static SESSION_GEN: AtomicU64 = AtomicU64::new(0);

/// v1.0.27：当前会话的开始时刻（Unix 毫秒）。
///
/// 与 SCREENSHOT_ACTIVE 配合做「重复触发」判定与**僵尸会话自愈**：
/// 会话标记只应在遮罩可见期间为 true。若它因任何异常路径残留为 true
/// （例如建窗线程 panic、reveal 从未发生），用户会陷入"再也截不了图"的死局 ——
/// 比"叠加"更糟。因此判定时同时看"窗口是否真的可见"与"会话已进行多久"，
/// 两者都说不清时才认为标记残留，自动收尾重开。
static SESSION_STARTED_AT: AtomicU64 = AtomicU64::new(0);

/// 截图会话期间注册全局 Esc 热键（会话结束即注销）。
///
/// **必须按需注册，不能常驻**：Win32 的 RegisterHotKey 是系统级抢占 ——
/// 常驻注册 Escape 会让用户在浏览器 / 编辑器 / 游戏里按 Esc 全部失效。
/// 每次截图会话开始时注册、结束时注销，日常 Esc 完全不受影响。
///
/// 先 unregister 再 register：暖窗口复用下同一会话可能重复调用，
/// 重复注册同一热键在部分实现里会失败，先清后立最稳。
///
/// ⚠️ 同样禁止从热键回调（handle_shortcut）里调用 —— 本函数内部会 unregister，
/// 而回调被执行时插件正持有内部锁，会死锁（详见 cancel_screenshot 的源码分析）。
fn register_esc_hotkey(app: &AppHandle) {
    let _ = app.global_shortcut().unregister("Escape");
    match "Escape".parse::<Shortcut>() {
        Ok(esc) => match app.global_shortcut().register(esc) {
            Ok(()) => app
                .state::<AppState>()
                .logger
                .info("screenshot", "已注册全局 Esc 取消热键（会话级）"),
            Err(e) => app.state::<AppState>().logger.warn(
                "screenshot",
                &format!("注册全局 Esc 热键失败: {}（可点工具栏「退出」按钮）", e),
            ),
        },
        Err(e) => app
            .state::<AppState>()
            .logger
            .warn("screenshot", &format!("解析 Esc 快捷键失败: {}", e)),
    }
}

/// 注销会话级 Esc 热键（截图结束 / 取消时调用），把 Esc 还给系统。
///
/// ⚠️ 绝对不能从热键回调（handle_shortcut）里直接调用 —— 热键回调是在
/// 插件持有内部 shortcuts 锁的状态下被调用的（见 cancel_screenshot 里的
/// 源码分析），而本函数内部的 unregister 最后一步会再次 lock 同一把锁，
/// std::sync::Mutex 不可重入 → 死锁。必须从独立线程调用。
fn unregister_esc_hotkey(app: &AppHandle) {
    let _ = app.global_shortcut().unregister("Escape");
}

/// 大 IO command 统一 async：Tauri v2 的同步 command 在主线程执行，
/// read_image（大图读盘+base64）、save_image（解码+PNG编码+写盘）、
/// screenshot_completed（缓存过期时现场重抓全屏最长 3s + 裁剪 + 写盘）
/// 之前都会卡住主线程导致掉帧甚至假死。async fn 由 tauri 调度到线程池。
#[tauri::command]
async fn read_image_as_base64(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || screenshot::read_image_as_base64(&path))
        .await
        .map_err(|e| format!("任务调度失败: {}", e))?
}

#[tauri::command]
async fn save_image_from_data_url(data_url: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || screenshot::save_image_from_data_url(&data_url))
        .await
        .map_err(|e| format!("任务调度失败: {}", e))?
}

#[tauri::command]
async fn copy_image_from_data_url(app: AppHandle, data_url: String) -> Result<bool, String> {
    // 解码部分移出主线程，剪贴板写入保留在原线程（tauri API 要求）
    let img = tauri::async_runtime::spawn_blocking(move || {
        let (_, b64) = screenshot::try_parse_data_url(&data_url).ok_or("无效的图片数据")?;
        let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, &b64)
            .map_err(|e| format!("Base64解码失败: {}", e))?;
        Image::from_bytes(&bytes).map_err(|e| format!("图片解析失败: {}", e))
    })
    .await
    .map_err(|e| format!("任务调度失败: {}", e))??;
    app.clipboard()
        .write_image(&img)
        .map_err(|e| format!("复制失败: {}", e))?;
    Ok(true)
}

/// 完成截图：把前端框选的选区从定格快照中裁出，落临时 PNG 并返回路径。
/// 纯截图模式（Snipaste 式）唯一的结果出口——前端复制 / 保存都基于这张裁剪图。
#[tauri::command]
async fn screenshot_completed(
    state: tauri::State<'_, AppState>,
    rect: ScreenRect,
    viewport: Option<screenshot::ViewportSize>,
) -> Result<Option<String>, String> {
    if rect.width <= 10 || rect.height <= 10 {
        return Ok(None);
    }

    let logger = state.logger.clone();
    let path = tauri::async_runtime::spawn_blocking(move || {
        screenshot::crop_and_save(&rect, viewport.as_ref(), &logger)
    })
    .await
    .map_err(|e| format!("任务调度失败: {}", e))??;

    Ok(Some(path))
}

/// v1.0.27：取本次会话定格帧的**本地文件路径**（前端渲染定格画面的主通道）。
///
/// 前端把路径交给 asset 协议转成 URL 直接喂 `<img>`，让 WebView2 走原生
/// 图片加载管线（可流式、有磁盘缓存）—— 取代 1.5~2MB 的 base64 data URL
/// 走 IPC，实测把「抓屏完成 → 遮罩显示」从 400~850ms 压到几十毫秒。
/// 返回 None 表示落盘失败，前端自动回退 `get_snapshot_preview`。
#[tauri::command]
async fn get_snapshot_frame() -> Result<Option<screenshot::SnapshotFrame>, String> {
    tauri::async_runtime::spawn_blocking(screenshot::snapshot_frame)
        .await
        .map_err(|e| format!("任务调度失败: {}", e))
}

/// 取本次会话预抓帧的 base64 data URL（**兜底通道**）。
///
/// 主通道是 `get_snapshot_frame`（本地文件 + asset 协议）；只有 asset 加载
/// 失败时才回退到这里。base64 是惰性编码，正常路径一次都不会执行。
#[tauri::command]
async fn get_snapshot_preview() -> Result<Option<screenshot::SnapshotPreview>, String> {
    tauri::async_runtime::spawn_blocking(screenshot::current_snapshot_preview)
        .await
        .map_err(|e| format!("任务调度失败: {}", e))
}

/// 前端把冻结帧渲染完成后调用：此时才真正把遮罩显示出来。
/// 隐藏创建 → 内容就绪再显示，避免先露出实时屏幕、再跳变成冻结画面的闪烁。
#[tauri::command]
fn show_screenshot_overlay(app: AppHandle) {
    reveal_selector_window(&app);
}

/// 用户开始在遮罩上框选时调用：正式接管前台焦点，让键盘可用
/// （Esc 退出等）。此刻冻结帧已经拿到，目标程序的浮层
/// 即使因为失去焦点而收起，也不影响我们框选与裁剪。
#[tauri::command]
fn focus_screenshot_overlay(app: AppHandle) {
    if let Some(w) = app.get_webview_window("screenshot-selector") {
        #[cfg(windows)]
        allow_activate(&w);
        let _ = w.set_focus();
        #[cfg(windows)]
        force_foreground(&w);
    }
}

/// 结束截图会话：v1.0.24 起窗口**隐藏而非销毁**（暖窗口复用）——
/// 销毁会丢掉已热的 WebView2，下一次截图又要吃 300~500ms 冷启动。
///
/// v1.0.25：这是**唯一**的会话退出出口（Esc 热键 / 工具栏退出按钮 /
/// 贴边双击等全部汇到这里），必须做到「一定会真的把窗口藏掉」：
/// ① 会话标志复位 → Esc 守卫立刻失效，重复按 Esc 不会反复触发；
/// ② REVEALED_FLAG 置 true → 上一会话残留的 500ms 兜底线程醒来后
///    无法再把窗口重新唤出来（这是"取消了又自己弹回来"的根因）；
/// ③ 注销会话级 Esc 热键 → 把 Esc 还给系统；
/// ④ tao hide() + Win32 ShowWindow(SW_HIDE) 双保险 —— tao 的 hide() 在
///    窗口 visible 状态与 Win32 不同步时可能不生效，Win32 调用是最终事实。
fn cancel_screenshot(app: &AppHandle) {
    // ① 标志先落地：纯原子写，纳秒级、无锁、任意线程安全。
    //
    // 本函数会被**主线程**调用（Esc 全局热键回调 handle_shortcut 就跑在主线程，
    // 因为 WM_HOTKEY 由消息循环线程处理），所以第一段必须零阻塞 ——
    // 标志一改，Esc 守卫立刻翻牌，重复按 Esc 不会重入。
    SCREENSHOT_ACTIVE.store(false, Ordering::SeqCst);
    REVEALED_FLAG.store(true, Ordering::SeqCst);
    // v1.0.27：记下「我负责收尾的是哪一代会话」。
    // 清缓存前会再核对一次 —— 若期间用户又按了快捷键（代次已推进），
    // 缓存里躺着的是**新会话**的定格帧，绝不能清（见下方 spawn 内注释）。
    let gen_at_cancel = SESSION_GEN.load(Ordering::SeqCst);

    // ② 所有会碰到 global_shortcut 的操作必须丢到工作线程执行。
    //
    // 【v1.0.26 卡死根因 —— 插件源码铁证】
    // tauri-plugin-global-shortcut 2.3.2 的事件分发长这样（lib.rs 416-425）：
    //     GlobalHotKeyEvent::set_event_handler(Some(move |e| {
    //         if let Some(shortcut) = shortcuts_.lock().unwrap().get(&e.id) {
    //             handler(&app_handle, &shortcut.shortcut, e);  // ← 调我们的 handle_shortcut
    //         }
    //     }));
    // 由于 if-let 临时值生命周期规则，那把 shortcuts_ 的 MutexGuard 会一直存活到
    // 整个 if-let 块结束 —— **我们的 handle_shortcut 就是在持有插件内部锁的
    // 状态下被调用的**。而 unregister() 内部最后一步恰恰是 `self.shortcuts.lock()`；
    // std::sync::Mutex 不可重入，同一线程二次加锁 → **永久死锁**。
    //
    // 症状完全吻合用户反馈：按 Esc 窗口不消失（卡在注销那行，后面的隐藏代码
    // 根本没轮到执行）→ 进程锁死、UI 无响应（点退出按钮自然也没反应）→
    // 只能强杀，表现为"程序卡退了"。
    //
    // 只要换一个不持有该锁的线程执行，unregister 就能正常加锁 ——
    // 这就是本次修复的核心。同理，热键回调里也绝不能调用 register。
    let app = app.clone();
    std::thread::spawn(move || {
        let logger = app.state::<AppState>().logger.clone();
        logger.info("screenshot", "会话收尾开始（工作线程）：注销 Esc 热键");
        unregister_esc_hotkey(&app);
        if let Some(w) = app.get_webview_window("screenshot-selector") {
            // 记录句柄可用性：若 hwnd() 拿不到句柄，Win32 保底隐藏会静默跳过，
            // 只剩 tao 的 hide() —— 而 tao 的状态可能与裸 SetWindowPos 显示
            // 不同步导致它早退。这条日志能直接指向根因。
            let hwnd_ok = w.hwnd().is_ok();
            let _ = w.hide();
            #[cfg(windows)]
            hide_window_win32(&w);
            logger.info(
                "screenshot",
                &format!("隐藏动作已执行：窗口句柄可用={}", hwnd_ok),
            );
        } else {
            logger.warn("screenshot", "收尾时找不到 screenshot-selector 窗口");
        }
        // v1.0.27（消除"退出后重开 ~1 秒等待"的关键修复）：
        // 只有当**没有更新的会话接手**时才清缓存。
        //
        // 竞态现场（2026-09-22 日志实证，时间戳为同一秒内连续三行）：
        //     抓屏耗时=0ms                      ← 新会话命中旧缓存，帧已就绪
        //     会话收尾完成                       ← 旧会话的收尾线程此刻才清缓存
        //     无可用预抓帧，退化为实时屏幕        ← 新会话的帧被清掉了
        // 结果：① 用户看到"先实时屏后定格"的闪动；② 新会话被迫现场重抓全屏
        // （130~160ms）+ 重新编码 + 重新传帧，叠加起来就是那 1 秒等待。
        if SESSION_GEN.load(Ordering::SeqCst) == gen_at_cancel {
            screenshot::clear_cached_snapshot();
        } else {
            logger.info(
                "screenshot",
                "已有新会话接手，跳过清缓存（保留新会话的定格帧）",
            );
        }
        logger.info("screenshot", "会话收尾完成：遮罩已隐藏、Esc 已归还系统");
    });
}

/// v1.0.27：窗口当前是否真的可见（Win32 `IsWindowVisible`）。
///
/// 为什么不问 tao：遮罩的显示 / 隐藏走的是裸 `SetWindowPos`
/// （Snipaste 式原子显示 + 三重保底隐藏），tao 内部的 visible 状态与真实
/// Win32 状态不同步 —— v1.0.24 的「按 Esc 退不出去」正是栽在
/// `w.is_visible()` 恒为 false 上。`WS_VISIBLE` 位才是最终事实。
#[cfg(windows)]
fn is_window_visible_win32(window: &tauri::WebviewWindow) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible;
    match window.hwnd() {
        Ok(h) => unsafe {
            IsWindowVisible(h.0 as isize as windows_sys::Win32::Foundation::HWND) != 0
        },
        Err(_) => false,
    }
}

#[cfg(not(windows))]
fn is_window_visible_win32(window: &tauri::WebviewWindow) -> bool {
    window.is_visible().unwrap_or(false)
}

/// Win32 强制隐藏：三重手段，从"逻辑隐藏"一路兜到"物理上不可见"。
///
/// 为什么需要这么狠：遮罩是用裸 `SetWindowPos(SWP_SHOWWINDOW)` 显示的，
/// tao 内部的 visible 状态可能仍是 false —— 于是 `w.hide()` 会因"状态没变"
/// 而早退，不发 SW_HIDE，窗口就赖在屏幕上（用户说的"退不出去"）。
/// 这里不再相信任何框架状态，直接对窗口句柄动手：
///   ① `ShowWindow(SW_HIDE)` —— 清除 WS_VISIBLE，标准隐藏；
///   ② `SetWindowPos(SWP_HIDEWINDOW)` —— 冗余保险，双通道清可见位；
///   ③ 把窗口整体挪到屏幕外 (-32000,-32000) —— 终极保底：即使前两步因为
///      任何未知原因没生效，窗口也在物理上看不见了，用户一定能退出去。
///      下次截图会话的显示路径会重新把它钉回显示器矩形，无副作用。
#[cfg(windows)]
fn hide_window_win32(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, ShowWindow, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SWP_NOZORDER, SW_HIDE,
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = hwnd.0 as isize as windows_sys::Win32::Foundation::HWND;
    unsafe {
        ShowWindow(hwnd, SW_HIDE);
        SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            0,
            0,
            0,
            0,
            SWP_HIDEWINDOW | SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER,
        );
        // 终极保底：挪到屏幕外（尺寸不动，只改位置）
        SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            -32000,
            -32000,
            0,
            0,
            SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER,
        );
    }
}

/// v1.0.26：改为 async command。
///
/// 非 async 的 tauri command 在**主线程**执行，而本函数会触及
/// global_shortcut 的注销 —— 那条路是 run_on_main_thread + 阻塞等待，
/// 主线程调用即自等死锁（与 Esc 回调同一个坑）。
/// async command 由 tauri 调度到线程池，彻底避开主线程。
#[tauri::command]
async fn screenshot_cancelled(app: AppHandle) -> Result<(), String> {
    cancel_screenshot(&app);
    Ok(())
}

/// v1.0.26：改为 async —— 同样是为了避开 unregister_all 在主线程自锁。
#[tauri::command]
async fn unregister_all_shortcuts(app: AppHandle) -> Result<(), String> {
    app.global_shortcut()
        .unregister_all()
        .map_err(|e| e.to_string())
}

/// v1.0.26：改为 async —— 内部 unregister_all + register 都会
/// run_on_main_thread 并阻塞等待，主线程执行会死锁。
#[tauri::command]
async fn register_all_shortcuts(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    register_shortcuts_inner(&app, &state)
}

#[tauri::command]
fn start_interaction(state: tauri::State<'_, AppState>) {
    let mut interacting = state.is_interacting.lock().unwrap();
    *interacting = true;
}

#[tauri::command]
fn end_interaction(state: tauri::State<'_, AppState>) {
    let mut interacting = state.is_interacting.lock().unwrap();
    *interacting = false;
}

#[tauri::command]
fn log_message(
    state: tauri::State<'_, AppState>,
    level: String,
    module: String,
    message: String,
    data: Option<serde_json::Value>,
) {
    let data_ref = data.as_ref();
    match level.to_uppercase().as_str() {
        "ERROR" => state.logger.write("ERROR", &module, &message, data_ref),
        "WARN" => state.logger.write("WARN", &module, &message, data_ref),
        "DEBUG" => state.logger.write("DEBUG", &module, &message, data_ref),
        _ => state.logger.write("INFO", &module, &message, data_ref),
    }
}

/// HTTP 代理的完整响应。
/// 早期版本只把 body 文本传回前端，导致 401 / 403 / 429 这类状态码丢失，
/// 前端只能把异常当成一种"网络错误"笼统提示。带上 status 后可以做精确的错误分类。
#[derive(serde::Serialize)]
struct HttpResponsePayload {
    status: u16,
    ok: bool,
    headers: std::collections::HashMap<String, String>,
    body: String,
}

fn is_loopback_host(host: &str) -> bool {
    let host = host.trim_matches(['[', ']']).to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") {
        return true;
    }
    match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => ip.is_loopback(),
        Ok(std::net::IpAddr::V6(ip)) => ip.is_loopback(),
        Err(_) => false,
    }
}

fn is_private_host(host: &str) -> bool {
    let host = host.trim_matches(['[', ']']).to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") {
        return true;
    }
    match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => {
            ip.is_loopback()
                || ip.is_private()
                || ip.is_link_local()
                || ip.is_broadcast()
                || ip.is_unspecified()
        }
        Ok(std::net::IpAddr::V6(ip)) => {
            let first = ip.segments()[0];
            ip.is_loopback()
                || ip.is_unspecified()
                || (first & 0xfe00) == 0xfc00
                || (first & 0xffc0) == 0xfe80
        }
        Err(_) => false,
    }
}

/// 校验请求目标：只支持 GET/POST；远程必须走 HTTPS；拒绝内网/本机字面地址（loopback 本地调试除外）。
fn validate_http_request(
    method: &str,
    raw_url: &str,
) -> Result<(reqwest::Method, reqwest::Url), String> {
    let method = reqwest::Method::from_bytes(method.as_bytes())
        .map_err(|e| format!("无效的 HTTP 方法: {}", e))?;
    if method != reqwest::Method::GET && method != reqwest::Method::POST {
        return Err("HTTP 代理只支持 GET 和 POST".to_string());
    }
    let url = reqwest::Url::parse(raw_url).map_err(|e| format!("无效的接口地址: {}", e))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("接口地址只支持 http/https".to_string());
    }
    let host = url.host_str().ok_or("接口地址缺少主机名")?;
    let loopback = is_loopback_host(host);
    if url.scheme() == "http" && !loopback {
        return Err("远程接口必须使用 HTTPS；HTTP 仅允许 localhost/127.0.0.1".to_string());
    }
    if is_private_host(host) && !loopback {
        return Err("不允许访问本机或内网地址".to_string());
    }
    Ok((method, url))
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))
}

#[tauri::command]
async fn http_request(
    url: String,
    method: String,
    headers: std::collections::HashMap<String, String>,
    body: Option<String>,
    body_base64: Option<String>,
) -> Result<HttpResponsePayload, String> {
    let (method, url) = validate_http_request(&method, &url)?;
    let client = http_client()?;
    let mut req = client.request(method, url);
    for (k, v) in &headers {
        req = req.header(k.as_str(), v.as_str());
    }
    if let Some(b64) = &body_base64 {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| format!("Base64 解码失败: {}", e))?;
        req = req.body(bytes);
    } else if let Some(b) = &body {
        req = req.body(b.clone());
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("HTTP 请求失败: {}", e))?;

    let status = resp.status().as_u16();
    let mut out_headers = std::collections::HashMap::new();
    for (name, value) in resp.headers().iter() {
        if let Ok(v) = value.to_str() {
            out_headers.insert(name.as_str().to_string(), v.to_string());
        }
    }
    let mut stream = resp.bytes_stream();
    let mut body_bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("读取响应失败: {}", e))?;
        if body_bytes.len().saturating_add(chunk.len()) > MAX_HTTP_RESPONSE_BYTES {
            return Err("响应体超过 16MB 上限".to_string());
        }
        body_bytes.extend_from_slice(&chunk);
    }
    let body_text = String::from_utf8_lossy(&body_bytes).into_owned();

    Ok(HttpResponsePayload {
        ok: (200..300).contains(&status),
        status,
        headers: out_headers,
        body: body_text,
    })
}

// ============ 流式 HTTP（SSE）：逐块推给前端 ============
//
// 为什么单开一条命令：http_request 用 resp.text() 全量缓冲，
// 流式响应要等整段结束才返回 —— 对 SSE 而言等于没有流。
//
// 为什么发 base64 而不是字符串：一个汉字的 UTF-8 编码是 3 字节，
// 网络分片边界经常正好切在中间。Rust 侧逐块 from_utf8 会把这半个字
// 变成乱码；发原始字节由前端 TextDecoder(stream:true) 拼接解码才正确。
#[tauri::command]
async fn http_request_stream(
    app: AppHandle,
    id: String,
    url: String,
    method: String,
    headers: std::collections::HashMap<String, String>,
    body: Option<String>,
) -> Result<(), String> {
    let (method, url) = validate_http_request(&method, &url)?;
    let client = http_client()?;
    let mut req = client.request(method, url);
    for (k, v) in &headers {
        req = req.header(k.as_str(), v.as_str());
    }
    if let Some(b) = &body {
        req = req.body(b.clone());
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("HTTP 请求失败: {}", e))?;
    let status = resp.status().as_u16();
    // 先报状态码：前端据此决定是解析 SSE 还是收集错误正文
    let _ = app.emit(
        "http-stream-status",
        serde_json::json!({ "id": id, "status": status }),
    );

    let mut stream = resp.bytes_stream();
    let mut total_bytes: usize = 0;
    while let Some(item) = stream.next().await {
        match item {
            Ok(bytes) => {
                total_bytes = total_bytes.saturating_add(bytes.len());
                if total_bytes > MAX_HTTP_RESPONSE_BYTES {
                    let msg = "流式响应超过 16MB 上限".to_string();
                    let _ = app.emit(
                        "http-stream-error",
                        serde_json::json!({ "id": id, "message": msg }),
                    );
                    return Err(msg);
                }
                let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                let _ = app.emit(
                    "http-stream-chunk",
                    serde_json::json!({ "id": id, "b64": b64 }),
                );
            }
            Err(e) => {
                let msg = format!("读取流式响应失败: {}", e);
                let _ = app.emit(
                    "http-stream-error",
                    serde_json::json!({ "id": id, "message": msg }),
                );
                return Err(msg);
            }
        }
    }

    let _ = app.emit("http-stream-done", serde_json::json!({ "id": id }));
    Ok(())
}

// ============ 辅助函数 ============

fn parse_hotkey(hotkey: &str) -> Result<Shortcut, String> {
    Shortcut::try_from(hotkey).map_err(|e| format!("解析快捷键 '{}' 失败: {}", hotkey, e))
}

fn create_main_window(app: &AppHandle, state: &AppState) -> Result<(), String> {
    let config = state.config_store.get_config();
    let pos = state.config_store.get_window_position();
    let always_on_top = state.config_store.is_always_on_top();

    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("翻译助手")
        .inner_size(config.window.default_width, config.window.default_height)
        .min_inner_size(360.0, 300.0)
        .decorations(false)
        // 窗口透明是"不透明度滑块"和"毛玻璃(acrylic)"的前提：
        // WebView 背景不透明的话，CSS 的 alpha 背景和系统亚克力都透不出来
        .transparent(true)
        .resizable(true)
        .skip_taskbar(true)
        .always_on_top(always_on_top)
        .visible(false)
        .center();

    if let Some((x, y)) = pos {
        builder = builder.position(x, y);
    }

    let window = builder
        .build()
        .map_err(|e| format!("创建主窗口失败: {}", e))?;

    let app_handle = app.clone();
    let window_clone = window.clone();
    window.on_window_event(move |event| {
        match event {
            WindowEvent::Focused(false) => {
                // 失焦隐藏由设置项"失焦时隐藏至后台"统一控制（默认开启）。
                // 注意：置顶状态不再强制跳过——那是旧的硬编码行为，
                // 曾让开着的用户误以为特性消失；现在开关就这一个入口。
                let state = app_handle.state::<AppState>();
                if !state.config_store.is_hide_on_blur() {
                    return;
                }
                let interacting = state.is_interacting.lock().unwrap();
                if !*interacting {
                    drop(interacting);
                    let w = window_clone.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(200));
                        if w.is_focused().unwrap_or(false) {
                            return;
                        }
                        w.hide().ok();
                    });
                }
            }
            WindowEvent::Moved(position) => {
                let state = app_handle.state::<AppState>();
                // WindowEvent 给的是物理像素；配置和窗口构造 API 使用逻辑像素。
                // 必须先换算，否则 125%/150% 缩放下每次重启都会放大窗口并漂移位置。
                let scale = window_clone.scale_factor().unwrap_or(1.0);
                let logical = position.to_logical::<f64>(scale);
                state
                    .config_store
                    .set_window_position_no_save(logical.x, logical.y);
                schedule_geometry_save(&app_handle);
            }
            WindowEvent::Resized(size) => {
                let state = app_handle.state::<AppState>();
                let scale = window_clone.scale_factor().unwrap_or(1.0);
                let logical = size.to_logical::<f64>(scale);
                let mut config = state.config_store.get_config();
                config.window.default_width = logical.width;
                config.window.default_height = logical.height;
                // 内存立即更新，写盘防抖（前端对事件本身另有 300ms debounce 消费）
                state.config_store.set_config_no_save(config);
                schedule_geometry_save(&app_handle);
                window_clone
                    .emit(
                        "window-size-changed",
                        serde_json::json!({
                            "width": logical.width,
                            "height": logical.height,
                        }),
                    )
                    .ok();
            }
            _ => {}
        }
    });

    Ok(())
}

fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn create_selector_window_inner(app: &AppHandle, _config: &AppConfig) -> Result<(), String> {
    // v1.0.25：**无论新建还是复用，每次会话都在这里（唯一入口）注册 Esc 热键**。
    // v1.0.24 的 bug：Esc 注册只写在"首次创建"分支里，复用分支直接 return ——
    // 而 register_shortcuts_inner 的 unregister_all() 会把它一起注销
    // （前端每次改设置 / 重注册热键都会触发），注销后再也没有任何地方补注册 →
    // 全局 Esc 永久失效，用户被锁死在截图里。
    register_esc_hotkey(app);

    // v1.0.24 暖窗口复用：截图窗口首次创建后**永不销毁**，只在隐藏态待命。
    // WebView2 冷启动（进程 + 页面加载 + 首帧合成）需要 300~500ms，此前每次按
    // 快捷键都重走一遍 —— 这段真空期屏幕是"裸"的实时屏，随后定格帧突然盖上
    // 就是用户看到的"先见实时屏再见定格 + 闪一下"。
    // 复用后关键路径只剩：抓屏(~170ms) → 通知已活窗口换图 → 原子显示。
    if let Some(w) = app.get_webview_window("screenshot-selector") {
        // 已有待命窗口：通知前端重取新定格帧（前端 revealOverlay 会再次触发
        // show_screenshot_overlay）。窗口此刻仍在隐藏态，用户无感知。
        let _ = w.emit("screenshot-session-start", ());
        return Ok(());
    }

    // 首次创建：出生即全屏（builder 用逻辑像素，物理像素 = 逻辑 × DPI）。
    let monitor = app.primary_monitor().ok().flatten();
    let (born_x, born_y, born_w, born_h, _scale) = monitor
        .map(|m| {
            let pos = m.position();
            let size = m.size();
            let scale = m.scale_factor();
            (
                pos.x as f64 / scale,
                pos.y as f64 / scale,
                size.width as f64 / scale,
                size.height as f64 / scale,
                scale,
            )
        })
        .unwrap_or((0.0, 0.0, 1920.0, 1080.0, 1.0));

    let window = WebviewWindowBuilder::new(
        app,
        "screenshot-selector",
        WebviewUrl::App("index.html#/screenshot".into()),
    )
    .title("截图选择")
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .resizable(false)
    .skip_taskbar(true)
    .visible(false)
    .position(born_x, born_y)
    .inner_size(born_w, born_h)
    // 刻意不用 .fullscreen(true)：tao 对无边框全屏窗口会**主动去掉 SWP_NOACTIVATE**
    // （其源码 window_state.rs 注释原文："fullscreen windows ... must be activated
    // (i.e. focused) so that they appear on top of the taskbar"），把整屏的前台焦点
    // 抢过来。目标程序随即收到 WM_ACTIVATE(WA_INACTIVE)，它的右键菜单 / 下拉 /
    // 输入法候选会由它自己立刻收起 —— 这就是"按截图快捷键后弹窗消失"的根因，
    // 与快捷键选什么组合键无关。
    // 改为显式铺满主显示器 + always_on_top，走 tao 的非激活路径。
    .focused(false)
    .build()
    .map_err(|e| format!("创建截图窗口失败: {}", e))?;

    // 物理像素精确校准（builder 的逻辑像素换算可能有舍入误差）
    if let Ok(Some(mon)) = window.primary_monitor() {
        let pos = mon.position();
        let size = mon.size();
        let _ = window.set_position(tauri::PhysicalPosition::new(pos.x, pos.y));
        let _ = window.set_size(tauri::PhysicalSize::new(size.width, size.height));
    }

    // v1.0.24：客户区 = 整个窗口矩形（根治 16×9px 漏缝）。
    // v1.0.21~23 的教训：SetWindowSubclass 是**线程亲和**的 —— 必须由窗口
    // 所属线程（主/事件循环线程）调用，在工作线程里调用会**静默失败**（返回
    // FALSE 且无人检查）。日志铁证：v1.0.21~23 每次显示后 inner 仍为
    // 1904x1071（比窗口小 16x9px），钩子从未生效。
    // 修复：把安装动作派发到主线程执行（run_on_main_thread）。
    #[cfg(windows)]
    {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || {
            install_nccalcsize_hook(&w);
        });
    }

    // 双保险：打上 WS_EX_NOACTIVATE 扩展样式。该样式下窗口仍可被点击、
    // 仍接收鼠标事件，但**永远不会成为前台窗口**，因此不会触发目标程序的
    // WM_ACTIVATE 收起逻辑。
    #[cfg(windows)]
    enforce_no_activate(&window);
    // 禁用 DWM 打开动画（"从中心缩放展开铺满全屏"的那一下）——
    // 必须在 show 之前设置才生效。
    #[cfg(windows)]
    disable_dwm_transition(&window);

    // Esc 全局热键注册已统一到本函数开头（register_esc_hotkey），
    // 新建 / 复用两条路径都覆盖 —— 见函数头部注释。

    // 遮罩窗口创建后**不在这里显示**。前端挂载后约 120ms 会调
    // show_screenshot_overlay —— 等 WebView2 首帧合成完再显示，避免
    // "先冒出一块矩形再铺满"的可见过程（v1.0.11 实测症状）。
    // 兜底：前端万一没喊（脚本异常），500ms 后也把窗口放出来。
    let fallback_app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(500));
        reveal_selector_window(&fallback_app);
    });

    Ok(())
}

/// 显示截图遮罩：置顶、盖住任务栏，但不抢前台焦点。
///
/// v1.0.22 —— Snipaste 式单次原子显示：
/// Snipaste 的架构是"抓帧 → 建窗 → 窗口内绘制完成 → 一次性 ShowWindow"，
/// 显示动作之后**不再对窗口做任何修改**，DWM 没有任何可闪的时机。
/// 我们此前的顺序（show → 补刀 enforce_no_activate → topmost SetWindowPos）
/// 在 show 瞬间给合成器留了两帧"样式/位置可能变化"的窗口，是残余闪动来源。
/// 现在全部准备工作（样式、几何、NOACTIVATE）都在隐藏态完成，真正的显示
/// 只有一条原子的 SetWindowPos（HWND_TOPMOST + 矩形 + SWP_SHOWWINDOW），
/// show 之后零 Win32 调用。
fn reveal_selector_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("screenshot-selector") {
        // v1.0.20：幂等护栏。本函数有两个触发源 —— 前端 onLoad 后调
        // show_screenshot_overlay、500ms 兜底线程。此前两次调用都会重跑
        // "剥边框 + 物理钉位 + show + 置顶"，第二次的样式重写/置顶被
        // 用户看成一闪。只允许第一次真正执行。
        //
        // v1.0.24：护栏本体移到进程级 REVEALED_FLAG（见 trigger_screenshot_flow
        // 上方），每个新截图会话开始时由其复位 —— 暖窗口模式下窗口永不销毁，
        // 旧版"Destroyed 事件复位"已不存在。
        if REVEALED_FLAG.swap(true, Ordering::SeqCst) {
            return;
        }

        // v1.0.25：会话进入「进行中」——Esc 守卫与重复触发判定都以此为准
        // （不使用 tao 的 is_visible()，它与裸 SetWindowPos 显示的真实状态
        // 可能不同步，v1.0.24 的 Esc 失效正是栽在这里）。
        SCREENSHOT_ACTIVE.store(true, Ordering::SeqCst);

        #[cfg(windows)]
        disable_dwm_transition(&w);

        // v1.0.22：显示动作 = 一条原子 SetWindowPos。
        // 此前的 "w.show() + 补刀" 两段式已被 Snipaste 方案取代（见函数注释）。
        #[cfg(windows)]
        {
            show_no_activate_fullscreen(&w);
        }
        #[cfg(not(windows))]
        {
            let _ = w.show();
        }

        // v1.0.16：显示后回读窗口真实几何 + 抓取帧尺寸，落日志。
        // 若"定格画面偏移"再出现，这组数字能直接判定是窗口没贴对位置
        // （outer != monitor 矩形）还是视口/图像比例不匹配。
        let (outer_pos, outer_size, inner_size, scale) = (
            w.outer_position().ok(),
            w.outer_size().ok(),
            w.inner_size().ok(),
            w.scale_factor().ok(),
        );
        let snap_dim = crate::screenshot::snapshot_dimensions();
        app.state::<AppState>().logger.info(
            "screenshot",
            &format!(
                "遮罩已显示: 窗口outer=({},{}) 大小={}x{} inner={}x{} scale={:?} 抓帧={}x{}",
                outer_pos.map(|p| p.x).unwrap_or(-1),
                outer_pos.map(|p| p.y).unwrap_or(-1),
                outer_size.map(|s| s.width).unwrap_or(0),
                outer_size.map(|s| s.height).unwrap_or(0),
                inner_size.map(|s| s.width).unwrap_or(0),
                inner_size.map(|s| s.height).unwrap_or(0),
                scale,
                snap_dim.0,
                snap_dim.1,
            ),
        );
    }
}

/// v1.0.22：Snipaste 式原子显示 —— 一条 SetWindowPos 同时完成
/// 置顶（HWND_TOPMOST）+ 物理钉位到主显示器矩形 + 显示（SWP_SHOWWINDOW），
/// 且带 SWP_NOACTIVATE 不抢焦点。
///
/// 所有样式类准备（WS_EX_NOACTIVATE、WM_NCCALCSIZE 钩子）已在创建阶段 /
/// 隐藏态完成；本函数是显示路径上**唯一**的 Win32 调用，调用后不再做任何
/// 窗口修改 —— DWM 合成器从"未显示"到"已显示"之间不存在第二个状态，
/// 理论上不存在闪动时机。
#[cfg(windows)]
fn show_no_activate_fullscreen(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = hwnd.0 as isize as windows_sys::Win32::Foundation::HWND;
    unsafe {
        // 抓取基准固定为主显示器，所以钉位也固定贴主显示器矩形
        if let Ok(Some(mon)) = window.primary_monitor() {
            let pos = mon.position();
            let size = mon.size();
            SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                pos.x,
                pos.y,
                size.width as i32,
                size.height as i32,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        } else {
            SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }
}

/// 让无边框窗口的客户区 = 整个窗口矩形（v1.0.21）。
///
/// 原理：子类化窗口过程，拦截 WM_NCCALCSIZE（wParam=TRUE 分支）直接返回 0。
/// 返回 0 的含义是"客户区不需要从窗口矩形中扣除任何非客户区"，Windows 从此
/// 不再为本窗口保留 WS_THICKFRAME 的隐形缩放边框（左右各 8px + 底部 9px）。
///
/// 与 v1.0.20 的 SetWindowLongW 剥样式方案的本质区别：
///   1. 拦截挂在 wndproc 链上，tao 后续重写 GWL_STYLE / show() / set_size
///      都不影响 —— 每一轮 WM_NCCALCSIZE 都会被我们拦截，客户区恒等于窗口矩形；
///   2. 在窗口创建阶段（show 之前）安装，webview 从出生起就按全屏客户区
///      渲染首帧，显示时不存在"客户区尺寸突变 → 图像重排"的可见闪动；
///   3. WS_THICKFRAME 样式位可以保留不动（它只影响 WM_NCCALCSIZE 的默认
///      计算，而默认计算已被拦截），避免改样式本身触发额外重绘。
#[cfg(windows)]
fn install_nccalcsize_hook(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::WM_NCCALCSIZE;

    const SUBCLASS_ID: usize = 0x5A_57_4C; // 'ZWL' 随意固定标识，唯一即可

    unsafe extern "system" fn nccalcsize_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _id: usize,
        _data: usize,
    ) -> LRESULT {
        // wParam == TRUE：请求计算客户区矩形。返回 0 = 客户区 = 窗口矩形，
        // 不保留任何非客户区（边框/标题栏全部消失）。
        // wParam == FALSE 的调用只用于对齐/布局，交给默认处理。
        if msg == WM_NCCALCSIZE && wparam != 0 {
            return 0;
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }

    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = hwnd.0 as isize as HWND;
    unsafe {
        SetWindowSubclass(hwnd, Some(nccalcsize_proc), SUBCLASS_ID, 0);
        // 安装后立刻触发一轮客户区重算，让 webview 的当前（隐藏态）布局
        // 就按全尺寸客户区刷新，避免 show 后第一次布局。
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER,
            SWP_NOSIZE, SWP_NOZORDER,
        };
        SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            0,
            0,
            0,
            0,
            SWP_NOMOVE
                | SWP_NOSIZE
                | SWP_NOZORDER
                | SWP_NOOWNERZORDER
                | SWP_NOACTIVATE
                | SWP_FRAMECHANGED,
        );
    }
}

/// 给窗口打上 WS_EX_NOACTIVATE：窗口可被点击、可接收鼠标事件，
/// 但永不会成为前台窗口 —— 目标程序因此收不到 WM_ACTIVATE(WA_INACTIVE)，
/// 它的浮层（右键菜单 / 下拉 / 输入法候选 / tooltip）不会被收起。
#[cfg(windows)]
fn enforce_no_activate(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowLongW, GWL_EXSTYLE, WS_EX_NOACTIVATE,
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = hwnd.0 as isize as windows_sys::Win32::Foundation::HWND;
    unsafe {
        let ex = GetWindowLongW(hwnd, GWL_EXSTYLE);
        SetWindowLongW(hwnd, GWL_EXSTYLE, ex | WS_EX_NOACTIVATE as i32);
    }
}

/// 禁用 DWM 对该窗口的过渡动画（打开时"从中心缩放展开到全屏"的那一下）。
/// 用户反馈：按截图快捷键后能看到一个矩形从屏幕中间扩张铺满 —— 这不是页面
/// 里的遮罩层（已置 0），而是 DWM 给新显示窗口加的默认 open 动画。
/// 截图遮罩要求"按快捷键 = 屏幕瞬间定住"，任何过渡动画都是破坏体验的。
#[cfg(windows)]
fn disable_dwm_transition(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED,
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = hwnd.0 as isize as windows_sys::Win32::Foundation::HWND;
    let disable: u32 = 1;
    unsafe {
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_TRANSITIONS_FORCEDISABLED as u32,
            &disable as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        );
    }
}

/// 撤掉 WS_EX_NOACTIVATE —— 用户开始框选后要让遮罩能正常拿到前台焦点，
/// 否则窗口内的 textarea 收不到键盘输入（原文没法改、Enter 没法用）。
/// 时机由前端把握：此时冻结帧已在手，目标程序的浮层收起与否都不再影响结果。
#[cfg(windows)]
fn allow_activate(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowLongW, GWL_EXSTYLE, WS_EX_NOACTIVATE,
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = hwnd.0 as isize as windows_sys::Win32::Foundation::HWND;
    unsafe {
        let ex = GetWindowLongW(hwnd, GWL_EXSTYLE);
        SetWindowLongW(hwnd, GWL_EXSTYLE, ex & !(WS_EX_NOACTIVATE as i32));
    }
}

/// 撤掉 NOACTIVATE 之后仅 set_focus 有时仍抢不到前台
/// （Windows 对"非前台进程抢占前台"有限制），用 Win32 再顶一次。
#[cfg(windows)]
fn force_foreground(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetForegroundWindow, SetWindowPos, HWND_TOPMOST, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = hwnd.0 as isize as windows_sys::Win32::Foundation::HWND;
    unsafe {
        // 不带 SWP_NOACTIVATE：这次就是要激活
        SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
        );
        SetForegroundWindow(hwnd);
    }
}

fn register_shortcuts_inner(app: &AppHandle, state: &AppState) -> Result<(), String> {
    app.global_shortcut()
        .unregister_all()
        .map_err(|e| e.to_string())?;

    let config = state.config_store.get_config();

    // 注册显示/隐藏快捷键
    let show_hotkey = parse_hotkey(&config.hotkey_show)?;
    let show_name = show_hotkey.to_string();
    app.global_shortcut()
        .register(show_hotkey)
        .map_err(|e| format!("注册快捷键 {} 失败: {}", show_name, e))?;

    state
        .logger
        .info("shortcuts", &format!("已注册显示快捷键: {}", show_name));

    // 注册截图快捷键
    let screenshot_hotkey = parse_hotkey(&config.hotkey_screenshot)?;
    let screenshot_name = screenshot_hotkey.to_string();
    app.global_shortcut()
        .register(screenshot_hotkey)
        .map_err(|e| format!("注册截图快捷键 {} 失败: {}", screenshot_name, e))?;

    state.logger.info(
        "shortcuts",
        &format!("已注册截图快捷键: {}", screenshot_name),
    );

    // v1.0.25：unregister_all() 是"全部清空" —— 若此刻截图会话正好在进行，
    // 会话级的 Esc 热键也会被它一并注销。这里补注册，保证截图期间 Esc 不会
    // 因为前端重注册热键（改设置 / 热键冲突检测等）而静默失效 ——
    // 那正是 v1.0.24「按 Esc 退不出去」的根因之一。
    if SCREENSHOT_ACTIVE.load(Ordering::SeqCst) {
        register_esc_hotkey(app);
    }

    Ok(())
}

/// 全局快捷键统一回调。
///
/// ⚠️⚠️ 重要约束：本函数由 tauri-plugin-global-shortcut 在**持有其内部
/// shortcuts 互斥锁**的情况下调用（插件 lib.rs 416-425 行，if-let 临时值
/// 生命周期导致 MutexGuard 存活整个块）。因此这里**绝对不能**直接调用
/// `app.global_shortcut()` 的任何方法（register / unregister / unregister_all）
/// —— 它们内部会再次 lock 同一把锁，std::sync::Mutex 不可重入 → 死锁，
/// 整个应用会冻结（v1.0.25 的"按 Esc 卡死、程序卡退"就是这个原因）。
/// 需要操作热键时，一律 `std::thread::spawn` 到独立线程再执行。
fn handle_shortcut(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    // 只响应按下事件，实现切换型快捷键
    if event.state != ShortcutState::Pressed {
        return;
    }
    let app_state = app.state::<AppState>();
    let config = app_state.config_store.get_config();

    let show_hotkey = parse_hotkey(&config.hotkey_show).ok();
    let screenshot_hotkey = parse_hotkey(&config.hotkey_screenshot).ok();

    // Esc 取消截图：截图窗口刻意不抢焦点（避免目标 app 浮层收起），webview
    // 在用户点击前收不到任何键盘事件，前端的 keydown Esc 监听形同虚设。
    // v1.0.24：Esc 热键常驻注册（暖窗口下窗口永不销毁，无法再靠销毁注销），
    // 因此只在截图会话进行中（selector 窗口可见）才响应，日常 Esc 不受影响。
    //
    // v1.0.25：会话判定改用自维护的 SCREENSHOT_ACTIVE。此前用
    // `w.is_visible()` —— 遮罩是裸 SetWindowPos(SWP_SHOWWINDOW) 显示的，
    // tao 内部状态不同步，该判断恒为 false → Esc 分支永远直接 return，
    // 这就是"按 Esc 退不出去"的直接原因。
    if shortcut.mods.is_empty() && shortcut.key == Code::Escape {
        // 诊断日志：区分"热键回调根本没触发"与"触发了但守卫拦住"。
        // 用户报"按 Esc 没反应"时，日志里有没有这一行就是分水岭。
        let active = SCREENSHOT_ACTIVE.load(Ordering::SeqCst);
        app_state.logger.info(
            "screenshot",
            &format!("Esc 热键回调触发：会话进行中={}", active),
        );
        if active {
            cancel_screenshot(app);
        }
        return;
    }

    if let Some(ref show) = show_hotkey {
        if show == shortcut {
            if let Some(w) = app.get_webview_window("main") {
                let visible = w.is_visible().unwrap_or(false);
                let focused = w.is_focused().unwrap_or(false);
                if visible && focused {
                    // 可见且在最上层（前台有焦点）→ 隐藏
                    w.hide().ok();
                } else if visible {
                    // 可见但被其他窗口挡住 → 提到最上层并聚焦
                    w.unminimize().ok();
                    w.show().ok();
                    w.set_focus().ok();
                } else {
                    // 隐藏中 → 显示到最上层
                    w.show().ok();
                    w.set_focus().ok();
                }
            }
            return;
        }
    }

    if let Some(ref screenshot) = screenshot_hotkey {
        if screenshot == shortcut {
            {
                let mut last = app_state.last_screenshot_trigger.lock().unwrap();
                let now = chrono::Utc::now().timestamp_millis();
                if now - *last < 300 {
                    return;
                }
                *last = now;
            }

            // v1.0.27：会话进行中按截图快捷键 → **直接忽略**（用户明确要求）。
            //
            // 此前是"先收掉旧会话再重开"，实测害处更大：
            //   ① 收尾线程与新会话的抓屏并行，会把新会话刚准备好的定格帧清掉
            //      （前端退化为实时屏幕 → 用户看到闪动）；
            //   ② 一来一回重建，用户感知到「1 秒左右的等待」；
            //   ③ 与直觉相反 —— 会话中按这一下多半是手抖，不是想重开。
            // 真正想重截时，先退出（Esc / 右上角按钮）再按即可。
            //
            // 但守卫不能只有 SCREENSHOT_ACTIVE 一个条件：该标志若因异常路径
            // （建窗线程 panic、reveal 从未发生）残留为 true，用户会陷入
            // "再也截不了图"的死局 —— 那比叠加更糟。因此同时看窗口是否真的
            // 可见、以及会话已进行多久，两者都无法解释时才判定为残留标记，
            // 自愈式收尾后重开。
            if SCREENSHOT_ACTIVE.load(Ordering::SeqCst) {
                let started = SESSION_STARTED_AT.load(Ordering::SeqCst) as i64;
                let elapsed = chrono::Utc::now().timestamp_millis() - started;
                let visible = app
                    .get_webview_window("screenshot-selector")
                    .map(|w| is_window_visible_win32(&w))
                    .unwrap_or(false);
                // 准备期（抓屏 + 建窗，~200ms；给 1.5s 余量）内窗口尚未可见，
                // 属正常流程，不能误判为残留标记。
                if visible || elapsed < 1500 {
                    app_state.logger.info(
                        "screenshot",
                        &format!(
                            "会话进行中，忽略重复触发（窗口可见={} 已进行={}ms）",
                            visible, elapsed
                        ),
                    );
                    return;
                }
                app_state.logger.warn(
                    "screenshot",
                    &format!(
                        "会话标记残留（窗口不可见且已 {}ms），自愈收尾后重开",
                        elapsed
                    ),
                );
                cancel_screenshot(app);
            }

            // 不能在当前（主/事件循环）线程里建窗 —— 见 trigger_screenshot_flow 注释
            trigger_screenshot_flow(app);
        }
    }
}

// ============ 应用入口 ============

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let log_dir = dirs::data_dir()
        .unwrap_or_else(|| std::env::temp_dir())
        .join("translate-assistant")
        .join("logs");

    let logger = Logger::new(log_dir.clone());
    logger.info("app", "翻译助手启动中...");

    let app_data_dir = dirs::data_dir()
        .unwrap_or_else(|| std::env::temp_dir())
        .join("translate-assistant");

    tauri::Builder::default()
        // 单实例保护：必须第一个注册。旧实例还在托盘运行时再次启动 exe，
        // 新进程直接退出并唤起旧实例主窗口 —— 否则新旧实例并存，全局快捷键
        // 被旧实例占着，新版本"看起来没生效"（2026-09-08 实际踩坑）。
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    handle_shortcut(app, shortcut, event);
                })
                .build(),
        )
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_shell::init())
        .setup(move |app| {
            screenshot::cleanup_old_temp_files();
            let config_store = ConfigStore::new(app_data_dir.clone(), Logger::new(log_dir.clone()));
            let state = AppState {
                config_store,
                logger: std::sync::Arc::new(Logger::new(log_dir)),
                last_screenshot_trigger: Mutex::new(0),
                is_interacting: Mutex::new(false),
                geometry_save_gen: AtomicU64::new(0),
            };

            app.manage(state);

            // 诊断（v1.0.26）：把 panic 现场写进应用日志。
            // 打包后的 GUI 程序没有控制台，Rust panic 默认只打到 stderr ——
            // 用户完全看不到，表现出来就是"程序莫名卡退/闪退"。挂上 hook 后，
            // 任何线程的 panic（含文件路径、行号、消息）都会落进当天的日志，
            // 下次崩溃有据可查，不用靠猜。
            {
                let panic_logger = app.state::<AppState>().logger.clone();
                std::panic::set_hook(Box::new(move |info| {
                    panic_logger.write(
                        "ERROR",
                        "panic",
                        &format!("未捕获的 panic: {}", info),
                        None,
                    );
                }));
            }

            let app_state = app.state::<AppState>();
            create_main_window(app.handle(), &app_state)?;

            // 创建系统托盘
            let show_item = MenuItemBuilder::with_id("show", "显示翻译助手").build(app)?;
            let quit_item = MenuItemBuilder::with_id("quit", "退出").build(app)?;
            let menu = MenuBuilder::new(app)
                .item(&show_item)
                .separator()
                .item(&quit_item)
                .build()?;

            let _tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().cloned().unwrap())
                .tooltip("翻译助手")
                .menu(&menu)
                .on_menu_event(move |app, event| match event.id().as_ref() {
                    "show" => show_window(app),
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_window(tray.app_handle());
                    }
                })
                .build(app)?;

            if let Err(e) = register_shortcuts_inner(app.handle(), &app_state) {
                app_state
                    .logger
                    .error("app", &format!("注册快捷键失败: {}", e));
            }

            app_state.logger.info("app", "翻译助手已就绪");
            show_window(app.handle());

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_config,
            hide_window,
            minimize_window,
            resize_window,
            toggle_always_on_top,
            get_always_on_top,
            get_hide_on_blur,
            set_hide_on_blur,
            capture_screen,
            read_image_as_base64,
            save_image_from_data_url,
            copy_image_from_data_url,
            screenshot_completed,
            screenshot_cancelled,
            get_snapshot_frame,
            get_snapshot_preview,
            show_screenshot_overlay,
            focus_screenshot_overlay,
            unregister_all_shortcuts,
            register_all_shortcuts,
            start_interaction,
            end_interaction,
            log_message,
            http_request,
            http_request_stream,
        ])
        .run(tauri::generate_context!())
        .expect("启动翻译助手失败");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_proxy_accepts_official_https_endpoints() {
        assert!(validate_http_request("POST", "https://api.deepseek.com/chat/completions").is_ok());
        assert!(validate_http_request("GET", "https://fanyi-api.baidu.com/").is_ok());
        assert!(validate_http_request("POST", "http://127.0.0.1:11434/api/chat").is_ok());
    }

    #[test]
    fn http_proxy_rejects_unsafe_targets() {
        assert!(validate_http_request("GET", "http://example.com/").is_err());
        assert!(validate_http_request("GET", "file:///C:/Windows/win.ini").is_err());
        assert!(validate_http_request("DELETE", "https://api.deepseek.com/").is_err());
        assert!(validate_http_request("GET", "https://192.168.1.10/").is_err());
        assert!(validate_http_request("GET", "https://169.254.169.254/latest/meta-data/").is_err());
    }

    #[test]
    fn private_hosts_are_classified() {
        assert!(is_private_host("localhost"));
        assert!(is_private_host("10.0.0.1"));
        assert!(is_private_host("172.16.1.1"));
        assert!(is_private_host("192.168.0.1"));
        assert!(is_private_host("fe80::1"));
        assert!(!is_private_host("api.deepseek.com"));
    }
}
