// 翻译助手 - 截图模块
// 跨平台：Windows 走 WinRT Windows.Graphics.Capture（DWM 合成后位图，能抓 dropdown /
// tooltip / IME / WebView2 子窗等浮层），其他平台回退到 GDI `screenshots` crate。
use base64::Engine;
use image::{ImageBuffer, Rgba};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use crate::logger::Logger;

const MAX_IMAGE_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScreenRect {
    #[serde(default)]
    pub x: i32,
    #[serde(default)]
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// 前端框选时的视口尺寸（CSS 像素）。
/// 遮罩窗口铺满显示器，但 CSS 坐标受 DPI 缩放影响，与快照的物理像素不等值，
/// 所以裁剪必须按"比例"换算，不能直接把 CSS 坐标当物理像素用。
#[derive(Debug, Clone, Deserialize)]
pub struct ViewportSize {
    pub width: f64,
    pub height: f64,
}

pub struct CachedSnapshot {
    /// 全屏 PNG（无损）——唯一的裁剪基准
    pub image_data: Vec<u8>,
    /// 定格帧 JPEG 原始字节。落盘给前端渲染用，同时作为
    /// asset 协议不可用时的 base64 兜底源（惰性编码，正常路径不做 base64）。
    pub preview_jpeg: Vec<u8>,
    /// 定格帧落盘的本地路径（v1.0.27 主通道）。
    ///
    /// 前端用 asset 协议直接加载这个文件，绕开"base64 巨串走 IPC" ——
    /// 1920x1080 的 JPEG data URL 约 1.5~2MB，序列化 + 跨进程拷贝 +
    /// JS 侧字符串解析 + data: 解码，实测吃掉 400~850ms（日志里
    /// 「抓屏完成 → 遮罩显示」的间隔），是"退出后重开 1 秒等待"的最大头。
    /// 写盘失败时为 None，前端自动回退 base64 通道，功能不退化。
    pub preview_path: Option<String>,
    pub width: u32,
    pub height: u32,
    /// 抓取时刻。仅用于诊断；
    /// 缓存策略已改为"会话内固定一帧"，不再按时间刷新。
    #[allow(dead_code)]
    pub captured_at: i64,
}

static CACHED_SNAPSHOT: Mutex<Option<CachedSnapshot>> = Mutex::new(None);

/// 送给前端渲染"冻结画面"的预览帧。
#[derive(Debug, Clone, Serialize)]
pub struct SnapshotPreview {
    #[serde(rename = "dataUrl")]
    pub data_url: String,
    pub width: u32,
    pub height: u32,
}

/// v1.0.27：定格帧的本地文件句柄 —— 前端渲染定格画面的**主通道**。
/// 前端把 `filePath` 交给 asset 协议转成 URL 直接喂给 `<img>`，
/// 让 WebView2 走原生图片加载管线（可流式、有磁盘缓存）。
#[derive(Debug, Clone, Serialize)]
pub struct SnapshotFrame {
    #[serde(rename = "filePath")]
    pub file_path: String,
    pub width: u32,
    pub height: u32,
}

/// 取定格帧的本地文件路径。返回 None 表示本会话没有可用快照，
/// 或落盘失败（调用方应回退到 `current_snapshot_preview` 的 base64 通道）。
pub fn snapshot_frame() -> Option<SnapshotFrame> {
    let cache = CACHED_SNAPSHOT.lock().unwrap();
    let snap = cache.as_ref()?;
    let file_path = snap.preview_path.clone()?;
    Some(SnapshotFrame {
        file_path,
        width: snap.width,
        height: snap.height,
    })
}

/// 取当前预抓帧的预览数据。返回 None 表示本会话没有可用快照
/// （抓屏失败或已被清理），前端据此退化为"透传实时屏幕"。
pub fn current_snapshot_preview() -> Option<SnapshotPreview> {
    let cache = CACHED_SNAPSHOT.lock().unwrap();
    cache.as_ref().map(|snap| SnapshotPreview {
        data_url: {
            // v1.0.27：base64 改为**惰性**编码 —— 主通道（asset 协议读本地
            // 文件）用不到它，只有前端在 asset 加载失败回退时才走到这里。
            // 正常路径因此一次 base64 都不做（省 10~30ms + 数 MB 临时内存）。
            let b64 = base64::engine::general_purpose::STANDARD.encode(&snap.preview_jpeg);
            format!("data:image/jpeg;base64,{}", b64)
        },
        width: snap.width,
        height: snap.height,
    })
}

/// 当前缓存快照的物理尺寸 (宽, 高)。无缓存时返回 (0, 0)。仅诊断用。
pub fn snapshot_dimensions() -> (u32, u32) {
    let cache = CACHED_SNAPSHOT.lock().unwrap();
    cache
        .as_ref()
        .map(|s| (s.width, s.height))
        .unwrap_or((0, 0))
}

/// 抓图前的准备：一次截图会话只固定一帧。
///
/// 只要缓存存在就复用，缓存只在遮罩窗口销毁时清除 —— 保证
/// "遮罩上框到的"和"最终裁出来的"是同一张图（所见即所裁）。
///
/// 主窗口的 hide 由调用方负责——必须在调用前 `main_window.hide()`，
/// 否则 Tauri 自己也会出现在位图里。
pub fn prepare_snapshot(logger: &Logger) {
    let mut cache = CACHED_SNAPSHOT.lock().unwrap();
    if cache.is_some() {
        return;
    }

    match capture_full_screen() {
        Ok(snap) => {
            logger.info(
                "screenshot",
                &format!(
                    "全屏图已预抓 {}x{} 定格帧通道={}（会话内锁定此帧作为裁剪基准）",
                    snap.width,
                    snap.height,
                    match &snap.preview_path {
                        Some(p) => format!("asset 本地文件 {}", p),
                        None => "base64 兜底（落盘失败）".to_string(),
                    }
                ),
            );
            *cache = Some(snap);
        }
        Err(e) => {
            logger.error("screenshot", &format!("预抓全屏图失败: {}", e));
        }
    }
}

/// 抓一张全屏 PNG。
///
/// Windows：WinRT `Windows.Graphics.Capture`（DXGI 路径），抓 DWM 合成后的位图。
/// 其他：`screenshots` crate 的 GDI 抓屏。
fn capture_full_screen() -> Result<CachedSnapshot, String> {
    #[cfg(windows)]
    {
        capture_full_screen_wgc()
    }
    #[cfg(not(windows))]
    {
        capture_full_screen_gdi()
    }
}

/// 把一帧 RGBA 原始像素加工成缓存条目：
/// 无损 PNG（裁剪基准）+ JPEG 预览（前端冻结画面）。
fn build_snapshot(rgba: Vec<u8>, width: u32, height: u32) -> Result<CachedSnapshot, String> {
    let img: ImageBuffer<Rgba<u8>, Vec<u8>> =
        ImageBuffer::from_raw(width, height, rgba).ok_or("RGBA 数据转换失败")?;

    let mut png_data = Vec::new();
    {
        let encoder = image::codecs::png::PngEncoder::new(&mut png_data);
        use image::ImageEncoder;
        encoder
            .write_image(&img, width, height, image::ExtendedColorType::Rgba8)
            .map_err(|e| format!("PNG 编码失败: {}", e))?;
    }

    // 消费 img 转 RGB（JPEG 无 alpha），避免整帧再拷一份
    let rgb = image::DynamicImage::ImageRgba8(img).to_rgb8();
    let mut preview_jpeg = Vec::new();
    {
        let encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut preview_jpeg, 90);
        use image::ImageEncoder;
        encoder
            .write_image(&rgb, width, height, image::ExtendedColorType::Rgb8)
            .map_err(|e| format!("JPEG 编码失败: {}", e))?;
    }

    // v1.0.27：定格帧落盘，供前端走 asset 协议直读（免 base64 巨串走 IPC）。
    // 文件名必须唯一（带毫秒时间戳）—— 固定文件名会让 WebView2 命中上一次
    // 的 HTTP 缓存，前端就会渲染出旧画面。历史文件由 cleanup_preview_files 回收。
    let preview_path = write_preview_file(&preview_jpeg);

    Ok(CachedSnapshot {
        image_data: png_data,
        preview_jpeg,
        preview_path,
        width,
        height,
        captured_at: chrono::Utc::now().timestamp_millis(),
    })
}

/// v1.0.27：定格帧落盘目录 = `<data_dir>/translate-assistant/preview`。
///
/// 放在应用数据目录而非系统 Temp：路径稳定，便于在 tauri.conf.json 里用
/// `$APPDATA/**` 精确授权 asset 协议读取，也不会被系统清理工具误删。
fn preview_dir() -> PathBuf {
    dirs::data_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("translate-assistant")
        .join("preview")
}

/// 写入定格帧并返回绝对路径。任何一步失败都返回 None ——
/// 前端会自动回退到 base64 通道，功能不退化，只是慢一点。
fn write_preview_file(jpeg: &[u8]) -> Option<String> {
    let dir = preview_dir();
    std::fs::create_dir_all(&dir).ok()?;
    let path = dir.join(format!(
        "selector-preview-{}.jpg",
        chrono::Utc::now().timestamp_millis()
    ));
    std::fs::write(&path, jpeg).ok()?;
    cleanup_preview_files();
    Some(path.to_string_lossy().to_string())
}

/// 回收 preview 目录里的历史定格帧（保留最近 5 分钟内的），避免长期累积。
fn cleanup_preview_files() {
    let dir = preview_dir();
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    let cutoff = chrono::Utc::now().timestamp_millis() - 300_000;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with("selector-preview-") || !name.ends_with(".jpg") {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            if let Ok(modified) = meta.modified() {
                if let Ok(since_epoch) = modified.duration_since(std::time::UNIX_EPOCH) {
                    if (since_epoch.as_millis() as i64) < cutoff {
                        let _ = std::fs::remove_file(&path);
                    }
                }
            }
        }
    }
}

// ============ Windows: WinRT GraphicsCapture ============

#[cfg(windows)]
fn capture_full_screen_wgc() -> Result<CachedSnapshot, String> {
    use windows_capture::capture::{Context, GraphicsCaptureApiHandler};
    use windows_capture::frame::Frame;
    use windows_capture::graphics_capture_api::InternalCaptureControl;
    use windows_capture::monitor::Monitor;
    use windows_capture::settings::{
        ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
        MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
    };

    /// 单次截图 handler：抓一帧就停。
    /// 共享 `data` + `ready_flag` 把帧内容传回主调用方。
    struct OneShotCapture {
        data: std::sync::Arc<Mutex<Option<(Vec<u8>, u32, u32)>>>,
        ready: std::sync::Arc<(std::sync::Mutex<bool>, std::sync::Condvar)>,
    }

    impl GraphicsCaptureApiHandler for OneShotCapture {
        type Flags = (
            std::sync::Arc<Mutex<Option<(Vec<u8>, u32, u32)>>>,
            std::sync::Arc<(std::sync::Mutex<bool>, std::sync::Condvar)>,
        );
        type Error = Box<dyn std::error::Error + Send + Sync>;

        fn new(ctx: Context<Self::Flags>) -> Result<Self, Self::Error> {
            Ok(Self {
                data: ctx.flags.0,
                ready: ctx.flags.1,
            })
        }

        fn on_frame_arrived(
            &mut self,
            frame: &mut Frame,
            capture_control: InternalCaptureControl,
        ) -> Result<(), Self::Error> {
            // 取无 padding 的 RGBA 缓冲（行对齐的 padding 字节不要混进 image crate）
            let w = frame.width();
            let h = frame.height();
            let mut frame_buf = frame.buffer()?;
            let rgba_slice: &[u8] = frame_buf.as_nopadding_buffer()?;
            let buf = rgba_slice.to_vec();
            drop(frame_buf);
            *self.data.lock().unwrap() = Some((buf, w, h));
            // 唤醒等待方，立刻停 capture
            let (lock, cvar) = &*self.ready;
            *lock.lock().unwrap() = true;
            cvar.notify_all();
            capture_control.stop();
            Ok(())
        }

        fn on_closed(&mut self) -> Result<(), Self::Error> {
            Ok(())
        }
    }

    let data: std::sync::Arc<Mutex<Option<(Vec<u8>, u32, u32)>>> =
        std::sync::Arc::new(Mutex::new(None));
    let ready: std::sync::Arc<(std::sync::Mutex<bool>, std::sync::Condvar)> =
        std::sync::Arc::new((std::sync::Mutex::new(false), std::sync::Condvar::new()));

    // 主显示器。多屏场景未来可由调用方传 monitor id，现在简单起见抓主屏。
    let monitor = Monitor::primary().map_err(|e| format!("获取主显示器失败: {}", e))?;
    let settings = Settings::new(
        monitor,
        // 不抓光标：跨屏时光标在 WGC 抓出来是双份（自己画的光标 + 系统光标），看着像重影
        CursorCaptureSettings::WithoutCursor,
        DrawBorderSettings::WithoutBorder,
        SecondaryWindowSettings::Default,
        MinimumUpdateIntervalSettings::Default,
        DirtyRegionSettings::Default,
        ColorFormat::Rgba8,
        (data.clone(), ready.clone()),
    );

    // start_free_threaded 返回 CaptureControl：超时/成功后都能显式 stop 并 join，
    // 不会像裸 thread::spawn 那样在无帧时把 WinRT 消息循环和线程永久泄露。
    let control = OneShotCapture::start_free_threaded(settings)
        .map_err(|e| format!("启动抓屏失败: {}", e))?;

    // 等结果（3 秒超时）
    let (lock, cvar) = &*ready;
    let mut ready_flag = lock.lock().unwrap();
    let (guard, _) = cvar
        .wait_timeout(ready_flag, Duration::from_secs(3))
        .map_err(|e| format!("条件变量等待失败: {}", e))?;
    ready_flag = guard;
    if !*ready_flag {
        drop(ready_flag);
        let _ = control.stop();
        return Err("WinRT 截图超时（3s 未收到首帧）".to_string());
    }
    drop(ready_flag);
    let _ = control.stop();

    let (rgba, width, height) = data
        .lock()
        .unwrap()
        .take()
        .ok_or_else(|| "未捕获到帧".to_string())?;

    build_snapshot(rgba, width, height)
}

// ============ 其他平台: GDI fallback ============

#[cfg(not(windows))]
fn capture_full_screen_gdi() -> Result<CachedSnapshot, String> {
    use screenshots::Screen;

    let screens = Screen::all().map_err(|e| format!("获取屏幕列表失败: {}", e))?;
    let primary = screens.first().ok_or("未检测到屏幕")?;

    let buf = primary.capture().map_err(|e| format!("截图失败: {}", e))?;
    let width = buf.width();
    let height = buf.height();

    let raw = buf.into_raw();
    build_snapshot(raw, width, height)
}

fn get_temp_path(filename: &str) -> PathBuf {
    std::env::temp_dir().join(filename)
}

/// 把前端框选的选区从定格快照中裁出，写临时 PNG 并返回路径。
/// 纯截图模式的唯一结果出口：前端拿到路径后自行完成复制 / 保存。
pub fn crop_and_save(
    rect: &ScreenRect,
    viewport: Option<&ViewportSize>,
    logger: &Logger,
) -> Result<String, String> {
    let data = {
        let mut cache = CACHED_SNAPSHOT.lock().unwrap();
        // 只在完全没有缓存时才补抓（异常兜底）。正常情况下永远裁遮罩上
        // 显示的那一帧——所见即所裁。旧实现的"缓存超 30s 就重抓"会让
        // 用户慢慢框选之后裁到一张弹窗早已消失的新图。
        if cache.is_none() {
            *cache = Some(capture_full_screen()?);
        }
        cache.as_ref().unwrap().image_data.clone()
    };

    let img = image::load_from_memory(&data).map_err(|e| format!("图片解析失败: {}", e))?;
    let (full_w, full_h) = (img.width(), img.height());

    // CSS 视口坐标 → 快照物理像素坐标。
    // 遮罩铺满显示器，两者是同一片像素，只是单位不同（DPI 缩放），
    // 所以按比例换算即可，125%/150% 缩放下同样对齐。
    let (rx, ry, rw, rh) = match viewport {
        Some(vp) if vp.width > 1.0 && vp.height > 1.0 => {
            let sx = full_w as f64 / vp.width;
            let sy = full_h as f64 / vp.height;
            (
                rect.x as f64 * sx,
                rect.y as f64 * sy,
                rect.width as f64 * sx,
                rect.height as f64 * sy,
            )
        }
        _ => (
            rect.x as f64,
            rect.y as f64,
            rect.width as f64,
            rect.height as f64,
        ),
    };

    let crop_x = rx.round().max(0.0) as u32;
    let crop_y = ry.round().max(0.0) as u32;
    let crop_x = crop_x.min(full_w.saturating_sub(1));
    let crop_y = crop_y.min(full_h.saturating_sub(1));
    let crop_w = (rw.round().max(1.0) as u32).min(full_w - crop_x).max(1);
    let crop_h = (rh.round().max(1.0) as u32).min(full_h - crop_y).max(1);

    let cropped = img.crop_imm(crop_x, crop_y, crop_w, crop_h);
    let temp_path = get_temp_path(&format!(
        "screenshot_{}.png",
        chrono::Utc::now().timestamp_millis()
    ));
    cropped
        .save(&temp_path)
        .map_err(|e| format!("保存截图失败: {}", e))?;

    logger.info(
        "screenshot",
        &format!("截图已保存: {}", temp_path.display()),
    );
    Ok(temp_path.to_string_lossy().to_string())
}

pub fn clear_cached_snapshot() {
    {
        let mut cache = CACHED_SNAPSHOT.lock().unwrap();
        *cache = None;
    } // ← v1.0.27：锁必须在这里释放

    // 此前 cleanup_old_temp_files() 是在**持有 CACHED_SNAPSHOT 锁**的情况下
    // 调用的，而它会遍历整个系统临时目录（Windows 上常有数千~数万条目，
    // 全是同步 IO）。收尾线程持锁遍历期间，新会话的 prepare_snapshot() 会
    // 阻塞在同一把锁上 —— 这是"退出后立刻重开要等一会儿"的隐性成因之一
    // （与 SESSION_GEN 那处竞态叠加放大）。清理是纯旁路工作，必须放在锁外。
    cleanup_old_temp_files();
}

pub(crate) fn cleanup_old_temp_files() {
    let temp_dir = std::env::temp_dir();
    let Ok(entries) = std::fs::read_dir(&temp_dir) else {
        return;
    };
    let cutoff = chrono::Utc::now().timestamp_millis() - 3600_000; // 1 小时前
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with("screenshot_") || !name.ends_with(".png") {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            if let Ok(modified) = meta.modified() {
                if let Ok(since_epoch) = modified.duration_since(std::time::UNIX_EPOCH) {
                    if (since_epoch.as_millis() as i64) < cutoff {
                        let _ = std::fs::remove_file(&path);
                    }
                }
            }
        }
    }
}

fn is_allowed_screenshot_path(path: &Path) -> bool {
    let Ok(canonical) = std::fs::canonicalize(path) else {
        return false;
    };
    let Ok(temp_dir) = std::fs::canonicalize(std::env::temp_dir()) else {
        return false;
    };
    if canonical.parent() != Some(temp_dir.as_path()) {
        return false;
    }
    let Some(name) = canonical.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    name.starts_with("screenshot_") && name.ends_with(".png")
}

pub fn read_image_as_base64(path: &str) -> Result<String, String> {
    // 只开放给本应用写入系统临时目录的截图文件，避免命令被滥用读取任意本地文件。
    if !is_allowed_screenshot_path(Path::new(path)) {
        return Err("只允许读取应用生成的截图临时文件".to_string());
    }
    let canonical = std::fs::canonicalize(path).map_err(|e| format!("读取文件失败: {}", e))?;
    let meta = std::fs::metadata(&canonical).map_err(|e| format!("读取文件信息失败: {}", e))?;
    if !meta.is_file() {
        return Err("截图路径不是普通文件".to_string());
    }
    if meta.len() > MAX_IMAGE_BYTES {
        return Err("截图文件过大".to_string());
    }
    let data = std::fs::read(&canonical).map_err(|e| format!("读取文件失败: {}", e))?;
    if data.len() as u64 > MAX_IMAGE_BYTES {
        return Err("截图文件过大".to_string());
    }
    Ok(base64::engine::general_purpose::STANDARD.encode(&data))
}

pub(crate) fn try_parse_data_url(data_url: &str) -> Option<(String, String)> {
    let rest = data_url.strip_prefix("data:")?;
    let b64_pos = rest.find(";base64,")?;
    let mime = rest[..b64_pos].to_string();
    let b64 = rest[b64_pos + 8..].to_string();
    if mime.starts_with("image/") {
        Some((mime, b64))
    } else {
        None
    }
}

pub fn save_image_from_data_url(data_url: &str) -> Result<bool, String> {
    let (mime, b64) = try_parse_data_url(data_url).ok_or("无效的图片数据")?;
    // 扩展名只取自固定白名单，绝不把 data URL 的 MIME 直接拼进文件路径。
    let ext = match mime.as_str() {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/bmp" => "bmp",
        _ => return Err("不支持的图片格式".to_string()),
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&b64)
        .map_err(|e| format!("base64解码失败: {}", e))?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err("图片文件过大".to_string());
    }
    let pictures_dir = dirs::picture_dir().unwrap_or_else(std::env::temp_dir);
    let filename = format!(
        "translated-image-{}.{}",
        chrono::Utc::now().timestamp_millis(),
        ext
    );
    let path = pictures_dir.join(filename);
    std::fs::write(&path, bytes).map_err(|e| format!("保存图片失败: {}", e))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn screenshot_read_scope_is_limited_to_app_temp_files() {
        assert!(!is_allowed_screenshot_path(Path::new(
            r"C:\Windows\win.ini"
        )));
        let name = format!("screenshot_unit_test_{}.png", std::process::id());
        let path = std::env::temp_dir().join(&name);
        std::fs::write(&path, b"png").unwrap();
        assert!(is_allowed_screenshot_path(&path));
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn image_save_rejects_malicious_mime_extensions() {
        let malicious = r"data:image/a\..\..\escaped;base64,AAAA";
        assert!(save_image_from_data_url(malicious).is_err());
    }
}
