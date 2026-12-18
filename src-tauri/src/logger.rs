// 翻译助手 - 日志模块
// 日志按天写入应用数据目录：<data_dir>/translate-assistant/logs/
use chrono::Local;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024; // 10MB 滚动
const MAX_FILES_PER_DAY: u32 = 5;

pub struct Logger {
    state: Mutex<LoggerState>,
}

struct LoggerState {
    current_date: String,
    current_file_index: u32,
    log_dir: PathBuf,
}

impl Logger {
    pub fn new(log_dir: PathBuf) -> Self {
        fs::create_dir_all(&log_dir).ok();
        let current_date = Local::now().format("%Y-%m-%d").to_string();
        Self {
            state: Mutex::new(LoggerState {
                current_date,
                current_file_index: 0,
                log_dir,
            }),
        }
    }

    fn file_path(log_dir: &Path, date: &str, index: u32) -> PathBuf {
        let filename = if index == 0 {
            format!("{date}.log")
        } else {
            format!("{date}-{index}.log")
        };
        log_dir.join(filename)
    }

    /// 选出下一条日志应写入的文件。
    /// 每次都按磁盘实际大小判断，不依赖缓存的句柄；写满后切到 -1..-4，
    /// 写满 5 个文件再回绕时删除最旧的 0 号文件，保证总大小有界。
    fn prepare_file(state: &mut LoggerState, incoming_bytes: u64) -> PathBuf {
        let today = Local::now().format("%Y-%m-%d").to_string();
        if state.current_date != today {
            state.current_date = today;
            state.current_file_index = 0;
        }

        loop {
            let path = Self::file_path(
                &state.log_dir,
                &state.current_date,
                state.current_file_index,
            );
            let len = fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
            if len == 0 || len.saturating_add(incoming_bytes) <= MAX_FILE_BYTES {
                return path;
            }
            let next = (state.current_file_index + 1) % MAX_FILES_PER_DAY;
            if next == 0 {
                // 回绕：删除最旧的 0 号文件后再从 0 开始写。
                let oldest = Self::file_path(&state.log_dir, &state.current_date, 0);
                let _ = fs::remove_file(oldest);
            }
            state.current_file_index = next;
        }
    }

    pub fn write(
        &self,
        level: &str,
        module: &str,
        message: &str,
        data: Option<&serde_json::Value>,
    ) {
        let timestamp = Local::now().format("%Y-%m-%dT%H:%M:%S%.3f%:z");
        let mut line = format!("{} [{}] [{}] {}", timestamp, level, module, message);

        if let Some(d) = data {
            if let Ok(json) = serde_json::to_string(&sanitize_for_log(d)) {
                line.push_str(" | ");
                line.push_str(&json);
            }
        }

        let line_bytes = line.len() as u64 + 1;
        {
            let mut state = self.state.lock().unwrap();
            let path = Self::prepare_file(&mut state, line_bytes);
            if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
                let _ = writeln!(file, "{line}");
            }
        }

        // 同时输出到控制台（锁外）；GUI 打包版通常没有控制台，写入失败无副作用。
        println!("[{}] [{}] {}", level, module, message);
    }

    pub fn info(&self, module: &str, msg: &str) {
        self.write("INFO", module, msg, None);
    }
    pub fn warn(&self, module: &str, msg: &str) {
        self.write("WARN", module, msg, None);
    }
    pub fn error(&self, module: &str, msg: &str) {
        self.write("ERROR", module, msg, None);
    }
}

fn is_sensitive_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    lower == "key"
        || lower == "q"
        || lower == "appid"
        || lower == "sign"
        || lower.contains("apikey")
        || lower.contains("api_key")
        || lower.contains("secret")
        || lower.contains("token")
        || lower.contains("password")
        || lower.contains("passwd")
        || lower.contains("authorization")
        || lower.contains("cookie")
}

fn sanitize_for_log(value: &serde_json::Value) -> serde_json::Value {
    match value {
        serde_json::Value::String(s) => {
            if s.len() > 512 {
                serde_json::Value::String(format!("[truncated {} chars]", s.len()))
            } else {
                value.clone()
            }
        }
        serde_json::Value::Array(arr) => {
            serde_json::Value::Array(arr.iter().map(sanitize_for_log).collect())
        }
        serde_json::Value::Object(obj) => {
            let mut out = serde_json::Map::new();
            for (k, v) in obj {
                if is_sensitive_key(k) {
                    out.insert(
                        k.clone(),
                        serde_json::Value::String("[redacted]".to_string()),
                    );
                    continue;
                }
                // 过滤 base64 / 图片大字段
                if k.contains("image")
                    || k.contains("base64")
                    || k.contains("paste_img")
                    || k.contains("src_img")
                {
                    if let serde_json::Value::String(s) = v {
                        out.insert(
                            k.clone(),
                            serde_json::Value::String(format!(
                                "[base64 hidden, length={}]",
                                s.len()
                            )),
                        );
                        continue;
                    }
                }
                out.insert(k.clone(), sanitize_for_log(v));
            }
            serde_json::Value::Object(out)
        }
        _ => value.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizer_redacts_credentials_and_request_text() {
        let value = serde_json::json!({
            "apiKey": "real-secret",
            "deepseekApiKey": "sk-test",
            "q": "private text",
            "headers": { "Authorization": "Bearer abc" },
            "nested": { "safe": "kept", "appId": "123" }
        });
        let clean = sanitize_for_log(&value);
        assert_eq!(clean["apiKey"], "[redacted]");
        assert_eq!(clean["deepseekApiKey"], "[redacted]");
        assert_eq!(clean["q"], "[redacted]");
        assert_eq!(clean["headers"]["Authorization"], "[redacted]");
        assert_eq!(clean["nested"]["safe"], "kept");
        assert_eq!(clean["nested"]["appId"], "[redacted]");
    }
}
