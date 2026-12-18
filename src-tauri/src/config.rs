// 翻译助手 - 配置存储模块
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use crate::logger::Logger;

// API 配置以通用 JSON 形式存储，schema 由前端管理。
// 支持按功能（通用文本 / 大模型 / 语种识别 / 图片翻译）独立配置，
// 每个功能下可保存多个厂商的端点和参数（当前为百度 / DeepSeek），
// 厂商认证凭据由前端按厂商共享保存。
// 旧版扁平结构（type/appId/key/llmApiKey/textApiType）作为 JSON 字段保留，
// 由前端在加载时迁移到新结构。
pub type ApiConfig = serde_json::Value;

// 新版 API 配置的默认值：默认通用翻译，各功能预填官方 endpoint。
//
// 安全说明：这里不再预填任何百度试用凭据。
// 曾经硬编码在安装包里的 APPID/密钥会被任何人从二进制中提取，
// 等于让全部用户共享同一个配额池。凭据一律由用户到官方控制台自行申请后填写。
fn default_api_config() -> serde_json::Value {
    serde_json::json!({
        "apiVersion": 6,
        "textApiType": "general",
        "providers": {
            "baidu": {},
            "deepseek": {}
        },
        "textGeneral": {
            "current": "baidu",
            "endpoints": {
                "baidu": "https://fanyi-api.baidu.com/api/trans/vip/translate"
            }
        },
        "textLLM": {
            "current": "baidu",
            "endpoints": {
                "baidu": "https://fanyi-api.baidu.com/ait/api/aiTextTranslate",
                "deepseek": "https://api.deepseek.com/chat/completions"
            }
        },
        "detect": {
            "current": "baidu",
            "endpoints": {
                "baidu": "https://fanyi-api.baidu.com/api/trans/vip/language"
            }
        },
        "image": {
            "current": "baidu",
            "endpoints": {
                "baidu": "https://fanyi-api.baidu.com/api/trans/sdk/picture"
            }
        }
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ThemeConfig {
    pub opacity: f64,
    #[serde(rename = "borderRadius")]
    pub border_radius: f64,
    #[serde(rename = "fontSize")]
    pub font_size: f64,
    #[serde(rename = "primaryColor")]
    pub primary_color: String,
    #[serde(rename = "accentColor")]
    pub accent_color: String,
    #[serde(rename = "textColor")]
    pub text_color: String,
    #[serde(rename = "backgroundStyle")]
    pub background_style: String,
    #[serde(rename = "backgroundColor")]
    pub background_color: String,
}

impl Default for ThemeConfig {
    fn default() -> Self {
        Self {
            opacity: 1.0,
            border_radius: 16.0,
            font_size: 16.7,
            primary_color: "#4F8AFF".to_string(),
            accent_color: "#9D7AFF".to_string(),
            text_color: "#000000".to_string(),
            background_style: "solid".to_string(),
            background_color: "#ffffff".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct WindowConfig {
    #[serde(rename = "defaultWidth")]
    pub default_width: f64,
    #[serde(rename = "defaultHeight")]
    pub default_height: f64,
    // maxWidth 字段已移除：窗口尺寸不再受上限约束，大小完全由鼠标拖拽决定。
    // 旧 config.json 里残留的 maxWidth 键会被 serde 自动忽略。
}

impl Default for WindowConfig {
    fn default() -> Self {
        Self {
            default_width: 480.0,
            default_height: 400.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ScreenshotConfig {
    #[serde(rename = "overlayColor")]
    pub overlay_color: String,
    #[serde(rename = "overlayOpacity")]
    pub overlay_opacity: f64,
}

impl Default for ScreenshotConfig {
    fn default() -> Self {
        Self {
            overlay_color: "#8c8c8c".to_string(),
            overlay_opacity: 0.0,
        }
    }
}

fn default_true() -> bool {
    true
}

fn default_split_ratio() -> f64 {
    50.0
}

fn default_layout_mode() -> String {
    "horizontal".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(rename = "sourceLang", default)]
    pub source_lang: String,
    #[serde(rename = "targetLang", default)]
    pub target_lang: String,
    #[serde(rename = "hotkeyShow", default)]
    pub hotkey_show: String,
    #[serde(rename = "hotkeyScreenshot", default)]
    pub hotkey_screenshot: String,
    // 截图延时（毫秒，0=立即抓）。按下截图快捷键后先等这么久再抓屏，
    // 让用户能"先按快捷键、再用鼠标打开目标弹窗"——右键菜单 / 输入法候选
    // 这类浮层被任何按键一碰就收起，延时抓屏是稳定截到它们的唯一办法。
    #[serde(rename = "screenshotDelayMs", default)]
    pub screenshot_delay_ms: i64,
    #[serde(default = "default_api_config")]
    pub api: ApiConfig,
    #[serde(default)]
    pub theme: ThemeConfig,
    #[serde(default)]
    pub window: WindowConfig,
    #[serde(default)]
    pub screenshot: ScreenshotConfig,
    #[serde(rename = "themeVersion", default)]
    pub theme_version: i32,
    #[serde(rename = "sourceLangVersion", default)]
    pub source_lang_version: i32,
    #[serde(rename = "screenshotVersion", default)]
    pub screenshot_version: i32,
    #[serde(rename = "pasteImageEnabled", default = "default_true")]
    pub paste_image_enabled: bool,
    // 截图翻译结果窗口的上下分割比例（0-100）。此前不在 Rust 结构里，
    // 未知字段反序列化时被丢弃 → 前端存了也白存。
    #[serde(rename = "textSplitRatio", default = "default_split_ratio")]
    pub text_split_ratio: f64,
    // 主窗口分屏方向：horizontal=左右分屏（默认），vertical=上下分屏。
    // 同 textSplitRatio：未知字段会被 serde 丢弃，必须落在 Rust 结构里才能真正持久化。
    #[serde(rename = "layoutMode", default = "default_layout_mode")]
    pub layout_mode: String,
    // 截图划区完成后是否自动检测语种并翻译（默认开）。
    // 「检测语种」没有独立接口 —— 真实检测结果只在图片翻译的返回里（from 字段），
    // 且部分厂商会把它回落成请求参数。所以自动检测必然伴随一次图片翻译请求，
    // 那就把译文也一并呈现，用户划完区直接看到结果。
    // 同 textSplitRatio：必须落在 Rust 结构里，否则前端存了会被 serde 丢弃。
    #[serde(rename = "autoTranslateOnSelect", default = "default_true")]
    pub auto_translate_on_select: bool,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            source_lang: "auto".to_string(),
            target_lang: "zh".to_string(),
            hotkey_show: "Ctrl+Q".to_string(),
            hotkey_screenshot: "Alt+2".to_string(),
            screenshot_delay_ms: 0,
            api: default_api_config(),
            theme: ThemeConfig::default(),
            window: WindowConfig::default(),
            screenshot: ScreenshotConfig::default(),
            theme_version: 3,
            source_lang_version: 1,
            screenshot_version: 2,
            paste_image_enabled: true,
            text_split_ratio: 50.0,
            layout_mode: "horizontal".to_string(),
            auto_translate_on_select: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoreData {
    #[serde(default)]
    config: AppConfig,
    #[serde(rename = "windowPosition", default)]
    window_position: Option<WindowPosition>,
    #[serde(rename = "isAlwaysOnTop", default)]
    is_always_on_top: bool,
    /// 失焦时隐藏至后台（点击窗口外自动收起）。默认开启，与历史行为一致。
    #[serde(rename = "hideOnBlur", default = "default_hide_on_blur")]
    hide_on_blur: bool,
}

fn default_hide_on_blur() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct WindowPosition {
    x: f64,
    y: f64,
}

impl Default for StoreData {
    fn default() -> Self {
        Self {
            config: AppConfig::default(),
            window_position: None,
            is_always_on_top: false,
            hide_on_blur: true,
        }
    }
}

pub struct ConfigStore {
    file_path: PathBuf,
    data: Mutex<StoreData>,
    logger: Logger,
}

impl ConfigStore {
    pub fn new(app_data_dir: PathBuf, logger: Logger) -> Self {
        let file_path = app_data_dir.join("config.json");
        let data = match Self::load_from_file(&file_path) {
            Ok(data) => data,
            Err(error) => {
                if file_path.exists() {
                    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
                    let backup = file_path.with_extension(format!("json.bak-{stamp}"));
                    let _ = fs::copy(&file_path, &backup);
                    logger.error(
                        "config",
                        &format!(
                            "读取配置失败，原文件已备份到 {}: {}",
                            backup.display(),
                            error
                        ),
                    );
                }
                StoreData::default()
            }
        };
        Self {
            file_path,
            data: Mutex::new(data),
            logger,
        }
    }

    fn load_from_file(path: &PathBuf) -> Result<StoreData, String> {
        let content = fs::read_to_string(path).map_err(|e| e.to_string())?;
        serde_json::from_str(&content).map_err(|e| e.to_string())
    }

    /// 原子写盘：先写临时文件再 rename 替换。
    /// 此前 fs::write 先截断再写，进程崩溃/关机时可能留下半截 JSON，
    /// 下次启动 serde 解析失败 → 整份配置回落到 Default（密钥全丢、主题归零 → 白屏）。
    ///
    /// 性能要点：锁内只做 clone（浅拷贝快），序列化和 IO 全部在锁外——
    /// get_config 会被主线程的快捷键回调/失焦事件调用，若持锁写盘，
    /// 磁盘忙时（杀毒扫描等）主线程会被这把锁卡住造成全局卡顿。
    fn save_to_file(&self) {
        let json = {
            let data = self.data.lock().unwrap();
            serde_json::to_string_pretty(&*data).ok()
        };
        let Some(json) = json else { return };
        if let Some(parent) = self.file_path.parent() {
            fs::create_dir_all(parent).ok();
        }
        let tmp_path = self.file_path.with_extension("json.tmp");
        if let Err(e) = fs::write(&tmp_path, json) {
            self.logger.error("config", &format!("保存配置失败: {}", e));
            return;
        }
        // std::fs::rename 在 Windows 上用 MoveFileEx(REPLACE_EXISTING)，替换是原子的
        if let Err(e) = fs::rename(&tmp_path, &self.file_path) {
            self.logger
                .error("config", &format!("替换配置文件失败: {}", e));
        }
    }

    pub fn get_config(&self) -> AppConfig {
        let data = self.data.lock().unwrap();
        data.config.clone()
    }

    pub fn save_config(&self, config: AppConfig) {
        let mut data = self.data.lock().unwrap();
        data.config = config;
        drop(data);
        self.save_to_file();
    }

    /// 只更新内存，不写盘。窗口拖动/缩放事件 60fps 触发时用，
    /// 由调用方做防抖后统一落盘（save_to_disk）。
    pub fn set_config_no_save(&self, config: AppConfig) {
        let mut data = self.data.lock().unwrap();
        data.config = config;
    }

    pub fn set_window_position_no_save(&self, x: f64, y: f64) {
        let mut data = self.data.lock().unwrap();
        data.window_position = Some(WindowPosition { x, y });
    }

    /// 把当前内存状态落盘（原子写）。
    pub fn save_to_disk(&self) {
        self.save_to_file();
    }

    pub fn get_window_position(&self) -> Option<(f64, f64)> {
        let data = self.data.lock().unwrap();
        data.window_position.as_ref().map(|p| (p.x, p.y))
    }

    pub fn is_always_on_top(&self) -> bool {
        let data = self.data.lock().unwrap();
        data.is_always_on_top
    }

    pub fn set_always_on_top(&self, value: bool) {
        let mut data = self.data.lock().unwrap();
        data.is_always_on_top = value;
        drop(data);
        self.save_to_file();
    }

    pub fn is_hide_on_blur(&self) -> bool {
        let data = self.data.lock().unwrap();
        data.hide_on_blur
    }

    pub fn set_hide_on_blur(&self, value: bool) {
        let mut data = self.data.lock().unwrap();
        data.hide_on_blur = value;
        drop(data);
        self.save_to_file();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_match_ui_contract() {
        let config = AppConfig::default();
        assert_eq!(config.hotkey_show, "Ctrl+Q");
        assert_eq!(config.hotkey_screenshot, "Alt+2");
        assert_eq!(config.theme.font_size, 16.7);
        assert_eq!(config.theme.opacity, 1.0);
        assert_eq!(config.layout_mode, "horizontal");
    }

    #[test]
    fn partial_old_theme_keeps_nested_field_defaults() {
        let store: StoreData = serde_json::from_value(serde_json::json!({
            "config": {
                "theme": { "backgroundColor": "#123456" }
            }
        }))
        .unwrap();
        assert_eq!(store.config.theme.font_size, 16.7);
        assert_eq!(store.config.theme.opacity, 1.0);
        assert_eq!(store.config.theme.background_color, "#123456");
        assert_eq!(store.config.layout_mode, "horizontal");
    }
}
