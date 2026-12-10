use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use prost::Message as ProstMessage;
use tungstenite::{connect, Message};

use super::client::{
    extract_post_content, get_cached_attachment_path, save_attachment, LarkClient,
};
use super::proto::{Frame, Header};

static GLOBAL_PROCESSED_IDS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn get_processed_ids() -> &'static Mutex<HashSet<String>> {
    GLOBAL_PROCESSED_IDS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn extract_service_id(url: &str) -> i32 {
    if let Some(pos) = url.find("service_id=") {
        let after = &url[pos + "service_id=".len()..];
        let num_str: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
        num_str.parse::<i32>().unwrap_or(0)
    } else {
        0
    }
}

pub trait LarkEventHandler: Send + Sync + 'static {
    fn on_connected(&self);
    fn on_disconnected(&self, reason: &str);
    fn on_error(&self, reason: &str);
    fn on_text_message(
        &self,
        chat_id: String,
        chat_type: String,
        message_id: String,
        sender_open_id: String,
        text: String,
        parent_id: Option<String>,
    );
    fn on_card_action(
        &self,
        operator_open_id: String,
        action_value: serde_json::Value,
    );
}

pub struct LarkWsClient {
    client: Arc<LarkClient>,
    handler: Arc<dyn LarkEventHandler>,
    stop_signal: Arc<AtomicBool>,
    start_time_ms: u64,
}

impl LarkWsClient {
    pub fn new(
        client: Arc<LarkClient>,
        handler: Arc<dyn LarkEventHandler>,
        stop_signal: Arc<AtomicBool>,
    ) -> Self {
        let start_time_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        Self {
            client,
            handler,
            stop_signal,
            start_time_ms,
        }
    }

    /// 启动后台长连接线程（支持心跳保活与智能重连）
    pub fn start_loop(self) {
        thread::spawn(move || {
            let mut backoff_secs = 2;
            let mut failed_attempts = 0;

            while !self.stop_signal.load(Ordering::Relaxed) {
                // 1. 获取长连接 Endpoint
                let ws_url = match self.client.get_ws_endpoint() {
                    Ok(url) => {
                        failed_attempts = 0;
                        backoff_secs = 2; // 重置退避
                        url
                    }
                    Err(err) => {
                        failed_attempts += 1;
                        if err.is_fatal {
                            eprintln!("[Hermes WS] 飞书鉴权/配置致命错误: {}", err);
                            self.handler.on_error(&err.message);
                            break; // 致命错误，停止重试
                        }

                        if failed_attempts >= 3 {
                            self.handler.on_error(&loom_core::i18n::msgf(
                                "hermes.ws.retry_exhausted",
                                &[
                                    ("attempts", &failed_attempts.to_string()),
                                    ("detail", &err.message),
                                ],
                            ));
                        } else {
                            self.handler.on_disconnected(&loom_core::i18n::msgf(
                                "hermes.ws.endpoint_unreachable",
                                &[("detail", &err.message)],
                            ));
                        }

                        if self.sleep_interruptible(backoff_secs) {
                            break;
                        }
                        backoff_secs = (backoff_secs * 2).min(60);
                        continue;
                    }
                };

                let service_id = extract_service_id(&ws_url);

                // 2. 建立 WebSocket 连接
                let (mut socket, _) = match connect(&ws_url) {
                    Ok(conn) => {
                        failed_attempts = 0;
                        backoff_secs = 2;
                        // 尝试获取并缓存当前机器人的 open_id，供群聊定向识别与机器人互聊过滤使用
                        if let Err(e) = self.client.get_bot_open_id() {
                            eprintln!("[Hermes WS] 获取当前 Bot 身份信息失败 (可能无权限或网络抖动): {}", e);
                        }
                        self.handler.on_connected();
                        conn
                    }
                    Err(err) => {
                        failed_attempts += 1;
                        let err_msg = loom_core::i18n::msgf(
                            "hermes.ws.connect_failed",
                            &[("detail", &err.to_string())],
                        );
                        eprintln!("[Hermes WS] {}", err_msg);
                        if failed_attempts >= 3 {
                            self.handler.on_error(&loom_core::i18n::msgf(
                                "hermes.ws.gateway_unreachable",
                                &[
                                    ("attempts", &failed_attempts.to_string()),
                                    ("detail", &err.to_string()),
                                ],
                            ));
                        } else {
                            self.handler.on_disconnected(&err_msg);
                        }

                        if self.sleep_interruptible(backoff_secs) {
                            break;
                        }
                        backoff_secs = (backoff_secs * 2).min(60);
                        continue;
                    }
                };

                // 设置底层 TCP 读取超时为 1 秒，以便循环响应 stop_signal 和发送心跳
                if let tungstenite::stream::MaybeTlsStream::NativeTls(stream) = socket.get_mut() {
                    let _ = stream.get_mut().set_read_timeout(Some(Duration::from_millis(1000)));
                }

                let mut last_ping = Instant::now();
                let ping_interval = Duration::from_secs(30);

                // 3. 消息循环
                while !self.stop_signal.load(Ordering::Relaxed) {
                    // 定时发送心跳 PingFrame 保活
                    if last_ping.elapsed() >= ping_interval {
                        let ping_frame = Frame {
                            seq_id: 0,
                            log_id: 0,
                            service: service_id,
                            method: 0, // FrameTypeControl
                            headers: vec![Header {
                                key: "type".to_string(),
                                value: "ping".to_string(),
                            }],
                            payload_encoding: None,
                            payload_type: None,
                            payload: None,
                            log_id_new: None,
                        };
                        let mut buf = Vec::new();
                        if ping_frame.encode(&mut buf).is_ok() {
                            if let Err(e) = socket.send(Message::Binary(buf)) {
                                eprintln!("[Hermes WS] 发送心跳 Ping 失败: {}", e);
                                if !self.stop_signal.load(Ordering::Relaxed) {
                                    self.handler.on_disconnected(&loom_core::i18n::msgf(
                                        "hermes.ws.heartbeat_failed",
                                        &[("detail", &e.to_string())],
                                    ));
                                }
                                break;
                            }
                        }
                        last_ping = Instant::now();
                    }

                    let msg = match socket.read() {
                        Ok(msg) => msg,
                        Err(tungstenite::Error::Io(ref e))
                            if e.kind() == std::io::ErrorKind::WouldBlock
                                || e.kind() == std::io::ErrorKind::TimedOut =>
                        {
                            // 读超时唤醒，继续检查 stop_signal 和心跳时间
                            continue;
                        }
                        Err(err) => {
                            if !self.stop_signal.load(Ordering::Relaxed) {
                                eprintln!("[Hermes WS] 读取连接中断: {}", err);
                                self.handler.on_disconnected(&loom_core::i18n::msgf(
                                    "hermes.ws.link_dropped",
                                    &[("detail", &err.to_string())],
                                ));
                            }
                            break;
                        }
                    };

                    match msg {
                        Message::Binary(bin) => {
                            let frame = match Frame::decode(&bin[..]) {
                                Ok(f) => f,
                                Err(e) => {
                                    eprintln!("[Hermes WS] protobuf decode frame error: {}", e);
                                    continue;
                                }
                            };

                            // method = 0: 控制帧 (Ping/Pong)
                            if frame.method == 0 {
                                let is_ping = frame.headers.iter().any(|h| h.key == "type" && h.value == "ping");
                                if is_ping {
                                    let pong_frame = Frame {
                                        seq_id: frame.seq_id,
                                        log_id: frame.log_id,
                                        service: frame.service,
                                        method: 0, // 控制帧 method 必须是 0
                                        headers: vec![Header {
                                            key: "type".to_string(),
                                            value: "pong".to_string(),
                                        }],
                                        payload_encoding: None,
                                        payload_type: None,
                                        payload: None,
                                        log_id_new: frame.log_id_new,
                                    };
                                    let mut buf = Vec::new();
                                    if pong_frame.encode(&mut buf).is_ok() {
                                        let _ = socket.send(Message::Binary(buf));
                                    }
                                }
                                continue;
                            }

                            // method = 1: 数据帧 (业务事件)
                            if frame.method == 1 {
                                // 立即回复 ACK
                                let ack_frame = Frame {
                                    seq_id: frame.seq_id,
                                    log_id: frame.log_id,
                                    service: frame.service,
                                    method: 1,
                                    headers: vec![Header {
                                        key: "type".to_string(),
                                        value: "pong".to_string(),
                                    }],
                                    payload_encoding: None,
                                    payload_type: None,
                                    payload: Some(b"{\"code\":200}".to_vec()),
                                    log_id_new: frame.log_id_new,
                                };
                                let mut ack_buf = Vec::new();
                                if ack_frame.encode(&mut ack_buf).is_ok() {
                                    let _ = socket.send(Message::Binary(ack_buf));
                                }

                                // 派发处理业务 Payload
                                if let Some(payload_bytes) = frame.payload {
                                    if let Ok(json_val) = serde_json::from_slice::<serde_json::Value>(&payload_bytes) {
                                        self.dispatch_event(json_val);
                                    }
                                }
                            }
                        }
                        Message::Ping(p) => {
                            let _ = socket.send(Message::Pong(p));
                        }
                        Message::Close(_) => {
                            if !self.stop_signal.load(Ordering::Relaxed) {
                                self.handler
                                    .on_disconnected(&loom_core::i18n::msg("hermes.ws.server_closed"));
                            }
                            break;
                        }
                        _ => {}
                    }
                }

                let _ = socket.close(None);
                if self.stop_signal.load(Ordering::Relaxed) {
                    break;
                }
                thread::sleep(Duration::from_millis(1500));
            }
        });
    }

    fn sleep_interruptible(&self, secs: u64) -> bool {
        for _ in 0..(secs * 10) {
            if self.stop_signal.load(Ordering::Relaxed) {
                return true;
            }
            thread::sleep(Duration::from_millis(100));
        }
        false
    }

    fn dispatch_event(&self, root: serde_json::Value) {
        // 0. 过滤 Hermes 本次启动前产生的历史离线事件，防止重启时旧消息被重复处理
        let event_time_ms = root
            .get("event")
            .and_then(|e| e.get("message"))
            .and_then(|m| m.get("create_time"))
            .and_then(parse_timestamp_ms)
            .or_else(|| {
                root.get("header")
                    .and_then(|h| h.get("create_time"))
                    .and_then(parse_timestamp_ms)
            });

        if let Some(create_time) = event_time_ms {
            if create_time < self.start_time_ms {
                println!(
                    "[Hermes WS] 过滤启动前的历史离线事件 (event_time: {}, start_time: {})",
                    create_time, self.start_time_ms
                );
                return;
            }
        }

        // 1. 根据 header.event_id 进行事件级去重，杜绝飞书服务端重发导致的重复触发
        if let Some(event_id) = root
            .get("header")
            .and_then(|h| h.get("event_id"))
            .and_then(|e| e.as_str())
        {
            if !event_id.is_empty() {
                let mut processed = get_processed_ids().lock().unwrap();
                if processed.contains(event_id) {
                    println!("[Hermes WS] 收到重复 event_id，已忽略: {}", event_id);
                    return;
                }
                if processed.len() >= 5000 {
                    processed.clear();
                }
                processed.insert(event_id.to_string());
            }
        }

        let event_type = root
            .get("header")
            .and_then(|h| h.get("event_type"))
            .and_then(|t| t.as_str())
            .unwrap_or_default();

        match event_type {
            "im.message.receive_v1" => {
                let event = match root.get("event") {
                    Some(e) => e,
                    None => return,
                };

                let sender_open_id = event
                    .get("sender")
                    .and_then(|s| s.get("sender_id"))
                    .and_then(|sid| sid.get("open_id"))
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();

                // 获取并检查自身机器人 open_id（若未缓存则尝试获取一次）
                let self_bot_open_id = self
                    .client
                    .cached_bot_open_id()
                    .or_else(|| self.client.get_bot_open_id().ok());

                // 过滤机器人自身发出的消息，防止群聊自循环
                // 注意：如果消息是由其他机器人发出的（sender_open_id != self_bot_open_id），必须允许流转，以支持机器人间互相 @ 协同
                if let Some(ref self_id) = self_bot_open_id {
                    if !sender_open_id.is_empty() && &sender_open_id == self_id {
                        return;
                    }
                } else {
                    // 若尚未获取到自身 open_id，且发件人为 app/bot，暂做兜底拦截
                    let sender_type = event
                        .get("sender")
                        .and_then(|s| s.get("sender_type"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("user");
                    if sender_type == "app" || sender_type == "bot" {
                        return;
                    }
                }

                let message = match event.get("message") {
                    Some(m) => m,
                    None => return,
                };

                let chat_id = message
                    .get("chat_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();
                let chat_type = message
                    .get("chat_type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("p2p")
                    .to_string();
                let message_id = message
                    .get("message_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();

                // 2. 根据 message_id 进行全局消息级去重
                if !message_id.is_empty() {
                    let mut processed = get_processed_ids().lock().unwrap();
                    if processed.contains(&message_id) {
                        println!("[Hermes WS] 收到重复 message_id，已忽略: {}", message_id);
                        return;
                    }
                    if processed.len() >= 5000 {
                        processed.clear();
                    }
                    processed.insert(message_id.clone());
                }

                let parent_id = message
                    .get("parent_id")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string());

                let msg_type = message
                    .get("message_type")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();

                let mentions = message.get("mentions").and_then(|m| m.as_array());

                // 从 mentions 中提取已知用户姓名预填充本地缓存
                if let Some(mention_list) = mentions {
                    for m in mention_list {
                        if let (Some(open_id), Some(name)) = (
                            m.get("id").and_then(|i| i.get("open_id")).and_then(|o| o.as_str()),
                            m.get("name").and_then(|n| n.as_str()),
                        ) {
                            self.client.cache_user_name(open_id, name);
                        }
                    }
                }

                let content_str = message
                    .get("content")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();

                let content_obj: serde_json::Value = match serde_json::from_str(content_str) {
                    Ok(v) => v,
                    Err(e) => {
                        eprintln!("[Hermes WS] 解析消息 content 失败: {}, raw: {}", e, content_str);
                        return;
                    }
                };

                let mut raw_text = String::new();
                let mut image_keys: Vec<String> = Vec::new();

                match msg_type {
                    "text" => {
                        if let Some(txt) = content_obj.get("text").and_then(|t| t.as_str()) {
                            raw_text = txt.to_string();
                        }
                    }
                    "post" => {
                        let extracted = extract_post_content(&content_obj);
                        raw_text = extracted.text;
                        image_keys = extracted.image_keys;
                    }
                    "image" => {
                        if let Some(img_key) = content_obj.get("image_key").and_then(|k| k.as_str()) {
                            if !img_key.is_empty() {
                                image_keys.push(img_key.to_string());
                            }
                        }
                    }
                    other => {
                        println!("[Hermes WS] 收到未适配的消息类型: {} (message_id: {})", other, message_id);
                        return;
                    }
                }

                // 群聊场景过滤规则判定
                if !should_respond_to_message(
                    self_bot_open_id.as_deref(),
                    &sender_open_id,
                    &chat_type,
                    &raw_text,
                    mentions.map(|v| v.as_slice()),
                ) {
                    return;
                }

                let cleaned_text = clean_text_mentions(&raw_text, mentions.map(|v| v.as_slice()));

                // 处理图片资源下载（多图防并发冲突与路径整合）
                let mut image_paths: Vec<String> = Vec::new();
                for img_key in &image_keys {
                    if let Some(cached) = get_cached_attachment_path(img_key, "png") {
                        image_paths.push(cached.to_string_lossy().to_string());
                        continue;
                    }

                    match self.client.download_message_resource(&message_id, img_key, "image") {
                        Ok(bytes) => match save_attachment(img_key, "png", &bytes) {
                            Ok(path) => {
                                image_paths.push(path.to_string_lossy().to_string());
                            }
                            Err(e) => {
                                eprintln!("[Hermes WS] 保存图片附件失败 (key: {}): {}", img_key, e);
                                image_paths.push(format!("[图片保存失败: {}]", img_key));
                            }
                        },
                        Err(e) => {
                            eprintln!("[Hermes WS] 下载图片资源失败 (key: {}): {}", img_key, e);
                            image_paths.push(format!("[图片下载失败: {}]", img_key));
                        }
                    }
                }

                // 拼接合成最终送入 Agent 的 Prompt 内容
                let final_prompt = match (cleaned_text.trim().is_empty(), image_paths.is_empty()) {
                    (false, true) => cleaned_text,
                    (false, false) => {
                        let mut combined = cleaned_text;
                        combined.push_str("\n\n");
                        if image_paths.len() == 1 {
                            combined.push_str(&format!("[附带图片: {}]", image_paths[0]));
                        } else {
                            combined.push_str(&format!("[附带图片共 {} 张]:\n", image_paths.len()));
                            for (idx, path) in image_paths.iter().enumerate() {
                                combined.push_str(&format!("- 图片 {}: {}\n", idx + 1, path));
                            }
                        }
                        combined
                    }
                    (true, false) => {
                        if image_paths.len() == 1 {
                            format!("[用户发送了 1 张图片: {}]", image_paths[0])
                        } else {
                            let mut combined = format!("[用户发送了 {} 张图片]:\n", image_paths.len());
                            for (idx, path) in image_paths.iter().enumerate() {
                                combined.push_str(&format!("- 图片 {}: {}\n", idx + 1, path));
                            }
                            combined
                        }
                    }
                    (true, true) => {
                        // 文字与图片均为空：
                        // 若带有 parent_id，说明用户是“引用回复”某条历史消息并呼叫机器人（无需额外加文本）
                        if parent_id.is_some() {
                            "请查看并协助处理上述引用的内容".to_string()
                        } else {
                            // 无引用且无有效内容，静默忽略
                            return;
                        }
                    }
                };

                println!(
                    "[Hermes WS] 成功派发消息 (msg_type: {}, message_id: {}, images: {})",
                    msg_type,
                    message_id,
                    image_keys.len()
                );

                self.handler.on_text_message(
                    chat_id,
                    chat_type,
                    message_id,
                    sender_open_id,
                    final_prompt,
                    parent_id,
                );
            }
            "card.action.trigger" => {
                let event = match root.get("event") {
                    Some(e) => e,
                    None => return,
                };
                let operator_open_id = event
                    .get("operator")
                    .and_then(|o| o.get("open_id"))
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();
                if let Some(action_val) = event.get("action").and_then(|a| a.get("value")) {
                    self.handler.on_card_action(operator_open_id, action_val.clone());
                }
            }
            _ => {}
        }
    }
}

/// 清洗群聊中的 @机器人 文本（如飞书占位符 `@_user_1 你好` -> `你好`）
/// 注意：绝对不能粗暴吞掉用户输入的指令（如 `@models`、`@new`）
pub fn clean_text_mentions(raw: &str, mentions: Option<&[serde_json::Value]>) -> String {
    let mut cleaned = raw.to_string();

    // 1. 如果有飞书 mentions 数组，精确剔除各 mention 的 key（如 "@_user_1"）
    if let Some(mention_list) = mentions {
        for m in mention_list {
            if let Some(key) = m.get("key").and_then(|k| k.as_str()) {
                if !key.is_empty() {
                    cleaned = cleaned.replace(key, "");
                }
            }
        }
    }

    // 2. 兜底清洗飞书标准占位符格式: @_user_1, @_user_2 等
    let mut result = String::new();
    let chars: Vec<char> = cleaned.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '@' && i + 6 < chars.len() {
            let slice: String = chars[i..i + 7].iter().collect();
            if slice == "@_user_" {
                i += 7;
                while i < chars.len() && chars[i].is_ascii_digit() {
                    i += 1;
                }
                continue;
            }
        }
        result.push(chars[i]);
        i += 1;
    }

    result.trim().to_string()
}

/// 判断某条文本消息是否应当在群聊中被当前机器人响应
/// - `self_bot_open_id`: 当前机器人自身的 open_id（若获取到）
/// - `sender_open_id`: 发送者 open_id
/// - `chat_type`: "group" 或 "p2p"
/// - `text`: 文本内容
/// - `mentions`: 飞书 mentions 数组
pub fn should_respond_to_message(
    self_bot_open_id: Option<&str>,
    sender_open_id: &str,
    chat_type: &str,
    text: &str,
    mentions: Option<&[serde_json::Value]>,
) -> bool {
    // 1. 如果发送者就是自己，坚决不回复，防止自循环
    if let Some(self_id) = self_bot_open_id {
        if !sender_open_id.is_empty() && sender_open_id == self_id {
            return false;
        }
    }

    // 2. 群聊场景判定
    if chat_type == "group" {
        if let Some(self_id) = self_bot_open_id {
            // 必须显式 @ 自身
            let mentioned_self = mentions.map(|arr| {
                arr.iter().any(|m| {
                    m.get("id")
                        .and_then(|i| i.get("open_id"))
                        .and_then(|o| o.as_str())
                        == Some(self_id)
                })
            }).unwrap_or(false);

            if !mentioned_self {
                return false;
            }
        } else {
            // 降级兜底逻辑
            let has_mentions = mentions.map(|arr| !arr.is_empty()).unwrap_or(false);
            let is_cmd = text.trim_start().starts_with('/') || text.trim_start().starts_with('@');
            if !has_mentions && !is_cmd {
                return false;
            }
        }
    }

    true
}

/// 解析飞书事件时间戳（支持毫秒字符串、秒字符串、数值毫秒及数值秒），统一返回毫秒
fn parse_timestamp_ms(val: &serde_json::Value) -> Option<u64> {
    let raw = if let Some(s) = val.as_str() {
        s.parse::<u64>().ok()?
    } else if let Some(n) = val.as_u64() {
        n
    } else if let Some(i) = val.as_i64() {
        if i >= 0 {
            i as u64
        } else {
            return None;
        }
    } else {
        return None;
    };

    if raw < 10_000_000_000 {
        Some(raw * 1000)
    } else {
        Some(raw)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_clean_text_mentions() {
        // 飞书占位符被剔除
        assert_eq!(clean_text_mentions("@_user_1 你好，世界", None), "你好，世界");
        assert_eq!(clean_text_mentions("@_user_1 /models", None), "/models");
        assert_eq!(clean_text_mentions("@_user_1 @models", None), "@models");

        // 用户输入的 @ 指令必须完整保留，不能被误吞
        assert_eq!(clean_text_mentions("@models", None), "@models");
        assert_eq!(clean_text_mentions("@new", None), "@new");
        assert_eq!(clean_text_mentions("/models", None), "/models");
        assert_eq!(clean_text_mentions("/help", None), "/help");
        assert_eq!(clean_text_mentions("没有mention的消息", None), "没有mention的消息");

        // 通过 mentions key 精确清洗
        let mentions = vec![serde_json::json!({
            "key": "@_user_1",
            "name": "机器人"
        })];
        assert_eq!(clean_text_mentions("@_user_1 @models", Some(&mentions)), "@models");
    }

    #[test]
    fn test_extract_service_id() {
        let url = "wss://msg-frontier.feishu.cn/ws/v2?fpid=493&service_id=33554678&ticket=abc";
        assert_eq!(extract_service_id(url), 33554678);

        let url_no_sid = "wss://msg-frontier.feishu.cn/ws/v2?fpid=493";
        assert_eq!(extract_service_id(url_no_sid), 0);
    }

    #[test]
    fn test_parse_timestamp_ms() {
        // 毫秒时间戳字符串
        assert_eq!(
            parse_timestamp_ms(&serde_json::json!("1700000000000")),
            Some(1700000000000)
        );
        // 秒时间戳字符串，转为毫秒
        assert_eq!(
            parse_timestamp_ms(&serde_json::json!("1700000000")),
            Some(1700000000000)
        );
        // 数值型
        assert_eq!(
            parse_timestamp_ms(&serde_json::json!(1700000000000u64)),
            Some(1700000000000)
        );
        assert_eq!(parse_timestamp_ms(&serde_json::json!("invalid")), None);
    }

    #[test]
    fn test_should_respond_to_message_group_mentions() {
        let self_id = "ou_bot_hermes_1";
        let other_bot_id = "ou_bot_hermes_2";
        let user_id = "ou_user_123";

        // 1. 发送者是自己 -> 坚决不回复（防止死循环）
        assert!(!should_respond_to_message(
            Some(self_id),
            self_id,
            "group",
            "hello",
            Some(&[serde_json::json!({ "id": { "open_id": self_id } })])
        ));

        // 2. 群聊中，其他人 @ 自己 -> 必须回复
        assert!(should_respond_to_message(
            Some(self_id),
            user_id,
            "group",
            "@hermes_1 你好",
            Some(&[serde_json::json!({ "id": { "open_id": self_id } })])
        ));

        // 3. 群聊中，其他机器人 @ 自己 -> 必须回复（支持机器人互相协同）
        assert!(should_respond_to_message(
            Some(self_id),
            other_bot_id,
            "group",
            "@hermes_1 请处理这个任务",
            Some(&[serde_json::json!({ "id": { "open_id": self_id } })])
        ));

        // 4. 群聊中，其他人只 @ 了另一个机器人 -> 当前机器人不回复
        assert!(!should_respond_to_message(
            Some(self_id),
            user_id,
            "group",
            "@hermes_2 你好",
            Some(&[serde_json::json!({ "id": { "open_id": other_bot_id } })])
        ));

        // 5. 群聊中，同时 @ 了多个机器人（包括自己） -> 当前机器人必须回复
        assert!(should_respond_to_message(
            Some(self_id),
            user_id,
            "group",
            "@hermes_1 @hermes_2 都在吗",
            Some(&[
                serde_json::json!({ "id": { "open_id": other_bot_id } }),
                serde_json::json!({ "id": { "open_id": self_id } }),
            ])
        ));

        // 6. 群聊中，未 @ 任何机器人且无指令 -> 不回复
        assert!(!should_respond_to_message(
            Some(self_id),
            user_id,
            "group",
            "大家吃饭了吗",
            None
        ));

        // 7. 群聊中，未 @ 自身但输入了 /help 等命令 -> 避免多机器人抢答冲突，不显式 @ 自己则不回复
        assert!(!should_respond_to_message(
            Some(self_id),
            user_id,
            "group",
            "/help",
            None
        ));

        // 8. 单聊场景 (p2p) -> 无需 @，直接响应
        assert!(should_respond_to_message(
            Some(self_id),
            user_id,
            "p2p",
            "你好",
            None
        ));

        // 9. 群聊中，富文本/代码块带 @ -> 必须回复
        assert!(should_respond_to_message(
            Some(self_id),
            user_id,
            "group",
            "@_user_1 ```bash\ngit status\n```",
            Some(&[serde_json::json!({ "id": { "open_id": self_id } })])
        ));

        // 10. 群聊中，纯图片带 @ -> 必须回复
        assert!(should_respond_to_message(
            Some(self_id),
            user_id,
            "group",
            "@_user_1",
            Some(&[serde_json::json!({ "id": { "open_id": self_id } })])
        ));
    }
}
