use crate::storage::{self, Chat, Result};
use async_channel::{Receiver, Sender};
use reqwest::{Client, Response, redirect::Policy};
use serde_json::{Value, json};
use std::time::Duration;
use zeroize::Zeroizing;

pub struct Model {
    pub id: String,
    pub name: String,
    pub search: String,
    pub details: String,
    pub free: bool,
    pub vision: bool,
}
fn catalog(value: Value) -> Result<Vec<Model>> {
    let mut rows = vec![];
    for m in value["data"].as_array().into_iter().flatten() {
        let Some(id) = m["id"].as_str() else { continue };
        if id.len() > 200
            || !id.contains('/')
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-~@/:".contains(&b))
        {
            continue;
        }
        if m["architecture"]["output_modalities"]
            .as_array()
            .is_some_and(|a| !a.iter().any(|v| v == "text"))
        {
            continue;
        }
        let vision = m["architecture"]["input_modalities"]
            .as_array()
            .is_some_and(|a| a.iter().any(|v| v == "image"));
        let price = |key: &str| {
            m["pricing"][key]
                .as_str()?
                .parse::<f64>()
                .ok()
                .filter(|n| n.is_finite() && *n >= 0.0)
                .map(|n| n * 1e6)
        };
        let (input, output) = (price("prompt"), price("completion"));
        let free = (id == "openrouter/free" || id.ends_with(":free"))
            && input == Some(0.)
            && output == Some(0.)
            && m["pricing"]
                .as_object()
                .is_some_and(|p| p.keys().all(|key| price(key) == Some(0.)));
        let cost = match (input, output) {
            _ if free => "Free".to_owned(),
            _ if price("request").is_some_and(|n| n > 0.) => {
                format!("${} / запрос", price("request").unwrap_or_default() / 1e6)
            }
            (Some(a), Some(b)) => format!("${a:.4} / ${b:.4} за 1M"),
            _ => "Цена по маршруту".to_owned(),
        };
        let context = m["context_length"]
            .as_u64()
            .map(|n| format!("{}k", n / 1000))
            .unwrap_or("—".into());
        let name: String = m["name"].as_str().unwrap_or(id).chars().take(160).collect();
        rows.push(Model {
            id: id.into(),
            search: format!("{name} {id}").to_lowercase(),
            name,
            details: format!(
                "{context}  {}  ·  {cost}",
                if vision { "Vision" } else { "" }
            ),
            free,
            vision,
        });
    }
    if rows.is_empty() {
        return Err("Каталог пуст. Обновите список моделей.");
    }
    rows.sort_by_key(|m| m.id != "openrouter/free");
    Ok(rows)
}
const CHECK: &str = "https://openrouter.ai/api/v1/key";
const CHAT: &str = "https://openrouter.ai/api/v1/chat/completions";
const LOCAL: &str = "http://127.0.0.1:8788/api";
const NETWORK: &str = "Не удалось связаться с OpenRouter. Проверьте подключение.";
const SERVER: &str = "Сервер Workspace недоступен. Запустите Workspace Phone или openrouter.cmd и обновите страницу.";
const INVALID: &str = "OpenRouter не подтвердил ключ.";
const BROKEN: &str = "Ответ прерван. Повторной отправки не было.";
const MAX: usize = 2 * 1024 * 1024;

pub enum Job {
    UpdateProfile(String),
    Read(String),
    EndSession(String),
    Share(Chat),
    Pair(Option<String>, bool),
    Revoke(String),
    Credits,
    Catalog,
    Panel(&'static str),
    Shared(String),
    Control(String, &'static str),
    Validate(Zeroizing<String>),
    Chat(Chat, Vec<String>),
    Agents,
    Snapshot(String),
    Decide {
        run: String,
        approval: String,
        hash: String,
        allow: bool,
    },
    Start(Option<String>),
}

pub enum Event {
    Applied(bool),
    Devices(Value),
    Pair(Value),
    Models(Vec<Model>),
    Panel(Value),
    Shared(Value),
    Connected,
    Delta(String),
    Done,
    Stopped,
    Runs(Value),
    Snapshot(Value),
    Failed(&'static str),
}

pub fn launch(job: Job) -> (Receiver<Event>, Sender<()>) {
    let (tx, rx) = async_channel::bounded(64);
    let (stop, cancel) = async_channel::bounded(1);
    std::thread::spawn(move || {
        let result = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| NETWORK)
            .and_then(|rt| {
                rt.block_on(async {
                    tokio::select! {
                        biased;
                        _ = cancel.recv() => Ok(Event::Stopped),
                        result = execute(job, &tx) => result,
                    }
                })
            });
        let _ = tx.send_blocking(result.unwrap_or_else(Event::Failed));
    });
    (rx, stop)
}

fn client(cloud: bool) -> Result<Client> {
    Client::builder()
        .https_only(cloud)
        .no_proxy()
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(if cloud { 150 } else { 10 }))
        .build()
        .map_err(|_| NETWORK)
}

fn check(res: Response) -> Result<Response> {
    match res.status().as_u16() {
        200 => Ok(res),
        401 | 403 => Err(INVALID),
        402 => Err("Проверьте баланс и лимит ключа на OpenRouter."),
        429 => Err("Исчерпан лимит запросов. Попробуйте позже."),
        400 | 413 => Err("Проверьте размер истории или начните новый чат."),
        _ => Err("Модель недоступна. Проверьте настройки провайдера."),
    }
}

async fn limited(mut res: Response) -> Result<Value> {
    let mut data = Vec::new();
    while let Some(part) = res.chunk().await.map_err(|_| BROKEN)? {
        if data.len() + part.len() > MAX {
            return Err("Слишком большой ответ.");
        }
        data.extend_from_slice(&part);
    }
    serde_json::from_slice(&data).map_err(|_| "Некорректный ответ сервера.")
}

async fn execute(job: Job, tx: &Sender<Event>) -> Result<Event> {
    match job {
        Job::Credits => {
            let key = storage::key()?.ok_or("Подключите ключ OpenRouter в Windows.")?;
            let res = client(true)?
                .get(CHECK)
                .bearer_auth(key.as_str())
                .send()
                .await
                .map_err(|_| NETWORK)?;
            let body = limited(check(res)?).await?;
            let d = &body["data"];
            Ok(Event::Panel(
                json!({"usage":d["usage"],"usage_daily":d["usage_daily"],"usage_monthly":d["usage_monthly"],"limit":d["limit"]}),
            ))
        }
        Job::Catalog => {
            let response = client(true)?
                .get("https://openrouter.ai/api/v1/models")
                .timeout(Duration::from_secs(12))
                .send()
                .await
                .map_err(|_| NETWORK)?;
            Ok(Event::Models(catalog(limited(check(response)?).await?)?))
        }
        Job::Validate(key) => {
            if !key.starts_with("sk-or-")
                || !(16..=400).contains(&key.len())
                || !key.bytes().all(|b| b.is_ascii_graphic())
            {
                return Err("Вставьте API-ключ OpenRouter без пробелов.");
            }
            let res = client(true)?
                .get(CHECK)
                .bearer_auth(key.as_str())
                .send()
                .await
                .map_err(|_| NETWORK)?;
            let body = limited(check(res)?).await?;
            if !body["data"]["label"].is_string() {
                return Err(INVALID);
            }
            storage::save_key(&key)?;
            Ok(Event::Connected)
        }
        Job::Chat(chat, images) => {
            let key = storage::key()?.ok_or(INVALID)?;
            let body = chat_body(&chat, &images)?;
            let response = client(true)?
                .post(CHAT)
                .bearer_auth(key.as_str())
                .header("X-Title", "Workspace Native")
                .json(&body)
                .send()
                .await
                .map_err(|_| NETWORK)?;
            drop(key);
            let mut res = check(response)?;
            let mut parser = Stream::default();
            while let Some(chunk) = res.chunk().await.map_err(|_| BROKEN)? {
                let (text, done) = parser.feed(&chunk)?;
                if !text.is_empty() {
                    tx.send(Event::Delta(text)).await.map_err(|_| BROKEN)?;
                }
                if done {
                    return Ok(Event::Done);
                }
            }
            Err(BROKEN)
        }
        other => agent(other).await,
    }
}

fn chat_body(chat: &Chat, images: &[String]) -> Result<Value> {
    let model = &chat.model;
    let mut messages: Vec<_> = chat
        .messages
        .iter()
        .filter(|m| m.complete && !m.alternative)
        .map(|m| json!({"role": if m.user {"user"} else {"assistant"}, "content": m.text}))
        .collect();
    if messages.is_empty() {
        return Err("Пустой запрос.");
    }
    if !images.is_empty() {
        let last = messages.last_mut().ok_or("Нет сообщения.")?;
        if last["role"] != "user" {
            return Err("Нет сообщения для вложения.");
        }
        let mut parts = vec![json!({"type":"text","text":last["content"]})];
        parts.extend(
            images
                .iter()
                .map(|url| json!({"type":"image_url","image_url":{"url":url}})),
        );
        last["content"] = Value::Array(parts);
    }
    Ok(json!({"model": model, "messages": messages, "stream":true, "max_tokens":2048}))
}

#[derive(Default)]
struct Stream {
    buffer: Vec<u8>,
    received: usize,
    has_text: bool,
}
impl Stream {
    fn feed(&mut self, bytes: &[u8]) -> Result<(String, bool)> {
        self.received += bytes.len();
        if self.received > MAX {
            return Err("Превышен размер ответа.");
        }
        self.buffer.extend_from_slice(bytes);
        let mut text = String::new();
        let mut used = 0;
        for line in self.buffer.split_inclusive(|b| *b == b'\n') {
            if !line.ends_with(b"\n") {
                break;
            }
            used += line.len();
            let Some(data) = line.strip_prefix(b"data:") else {
                continue;
            };
            let data = data.trim_ascii();
            if data == b"[DONE]" {
                if !self.has_text {
                    return Err("Модель не вернула текст.");
                }
                return Ok((text, true));
            }
            let event: Value = serde_json::from_slice(data).map_err(|_| BROKEN)?;
            let choice = &event["choices"][0];
            if !event["error"].is_null() || choice["finish_reason"] == "error" {
                return Err(BROKEN);
            }
            if let Some(delta) = choice["delta"]["content"].as_str() {
                self.has_text |= !delta.is_empty();
                text.push_str(delta);
            }
        }
        self.buffer.drain(..used);
        Ok((text, false))
    }
}

// Agent requests use a separate, fixed loopback origin. No provider credential is attached.
fn identifier(value: &str) -> Result<&str> {
    if !(1..=120).contains(&value.len())
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("Некорректный идентификатор.");
    }
    Ok(value)
}

async fn agent(job: Job) -> Result<Event> {
    static SESSION: std::sync::Mutex<Option<Zeroizing<String>>> = std::sync::Mutex::new(None);
    let client = client(false)?;
    let saved = SESSION.lock().map_err(|_| SERVER)?.clone();
    let cookie = if let Some(value) = saved {
        value
    } else {
        let me = client
            .get(format!("{LOCAL}/auth/me"))
            .send()
            .await
            .map_err(|_| SERVER)?;
        let value = Zeroizing::new(
            me.headers()
                .get_all("set-cookie")
                .iter()
                .filter_map(|h| h.to_str().ok())
                .filter_map(|s| s.split(';').next())
                .find(|s| s.starts_with("ws_router_session="))
                .ok_or(SERVER)?
                .to_string(),
        );
        *SESSION.lock().map_err(|_| SERVER)? = Some(value.clone());
        value
    };
    let request = |path: String, body: Option<Value>| {
        let url = format!("{LOCAL}/{path}");
        let builder = if let Some(data) = body {
            client.post(url).json(&data)
        } else {
            client.get(url)
        };
        builder
            .header("Cookie", cookie.as_str())
            .header("x-workspace-client", "web")
            .header("Origin", "http://127.0.0.1:8788")
    };
    let apply = matches!(job, Job::Control(_, "apply"));
    let pair = matches!(job, Job::Pair(_, false));
    let refresh_devices = matches!(job, Job::Pair(_, true) | Job::Revoke(_));
    let delete = matches!(job, Job::Revoke(_) | Job::EndSession(_));
    let patch = matches!(job, Job::UpdateProfile(_));
    let after = match job {
        Job::Read(_) => Some("notifications"),
        Job::EndSession(_) => Some("sessions"),
        Job::UpdateProfile(_) => Some("auth/me"),
        _ => None,
    };
    let panel = matches!(job, Job::Panel(_));
    let shared = matches!(job, Job::Shared(_) | Job::Share(_));
    let (path, body, list) = match job {
        Job::UpdateProfile(name) => ("account".into(), Some(json!({"name":name})), false),
        Job::Read(id) => (
            format!("notifications/{}/read", identifier(&id)?),
            Some(json!({})),
            false,
        ),
        Job::EndSession(id) => (format!("sessions/{}", identifier(&id)?), None, false),
        Job::Share(chat) => {
            let messages = chat
                .messages
                .iter()
                .filter(|m| m.complete && !m.alternative)
                .map(|m| json!({"user":m.user,"text":m.text,"label":m.label}))
                .collect::<Vec<_>>();
            let data = json!({"modelId":chat.model,"messages":messages});
            if data.to_string().len() > 950_000
                || data["messages"].as_array().is_some_and(|a| a.len() > 500)
            {
                return Err("Для переноса доступно до 500 сообщений и 950 КБ текста.");
            }
            ("conversations/import".into(), Some(data), false)
        }
        Job::Pair(None, _) => ("pairs".into(), Some(json!({})), false),
        Job::Pair(Some(id), false) => (format!("pairs/{}", identifier(&id)?), None, false),
        Job::Pair(Some(id), true) => (
            format!("pairs/{}/confirm", identifier(&id)?),
            Some(json!({})),
            false,
        ),
        Job::Revoke(id) => (format!("devices/{}", identifier(&id)?), None, false),
        Job::Panel(path) => (path.to_owned(), None, false),
        Job::Shared(id) => (format!("conversations/{}", identifier(&id)?), None, false),
        Job::Control(id, action) => (
            format!("runs/{}/{}", identifier(&id)?, action),
            Some(json!({})),
            false,
        ),
        Job::Agents => ("runs?limit=50".into(), None, true),
        Job::Snapshot(id) => (format!("runs/{}", identifier(&id)?), None, false),
        Job::Decide {
            run,
            approval,
            hash,
            allow,
        } => {
            let decision = if allow { "allow_once" } else { "deny" };
            (
                format!(
                    "runs/{}/approvals/{}/decision",
                    identifier(&run)?,
                    identifier(&approval)?
                ),
                Some(
                    json!({"decision":decision,"operationHash":hash,"idempotencyKey":format!("{approval}-{decision}")}),
                ),
                false,
            )
        }
        Job::Start(model) => {
            let config = limited(
                request("config".into(), None)
                    .send()
                    .await
                    .map_err(|_| SERVER)?,
            )
            .await?;
            let demo = &config["demo"];
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|_| SERVER)?
                .as_nanos();
            let mut data = json!({"projectId":demo["projectId"],"instruction":demo["instruction"],
                "budgetMicros":1000000,"timeLimitMinutes":20,"idempotencyKey":format!("native-{stamp}")});
            if let Some(id) = model {
                if !config["providers"].as_array().is_some_and(|items| {
                    items
                        .iter()
                        .any(|p| p["id"] == "openrouter" && p["keyHint"].is_string())
                }) {
                    return Err("Для этого режима нужен отдельный ключ в веб-версии OpenRouter.");
                }
                data["executor"] = json!("guided");
                data["modelId"] = json!(id);
                data["consentModelId"] = json!(id);
            }
            ("runs".into(), Some(data), false)
        }
        _ => return Err(SERVER),
    };
    let builder = if delete || patch {
        let url = format!("{LOCAL}/{path}");
        let req = if delete {
            client.delete(url)
        } else {
            client.patch(url).json(&body)
        };
        req.header("Cookie", cookie.as_str())
            .header("x-workspace-client", "web")
            .header("Origin", "http://127.0.0.1:8788")
    } else {
        request(path, body)
    };
    let response = builder.send().await.map_err(|_| SERVER)?;
    if response.status().as_u16() == 401 {
        *SESSION.lock().map_err(|_| SERVER)? = None;
        return Err("Сессия закрыта. Обновите список задач.");
    }
    if !response.status().is_success() {
        return Err("Действие не подтверждено. Обновите список задач.");
    }
    if let Some(next) = after {
        let res = request(next.into(), None)
            .send()
            .await
            .map_err(|_| SERVER)?;
        if !res.status().is_success() {
            return Err(SERVER);
        }
        return Ok(Event::Panel(limited(res).await?));
    }
    if refresh_devices {
        let res = request("devices".into(), None)
            .send()
            .await
            .map_err(|_| SERVER)?;
        if !res.status().is_success() {
            return Err(SERVER);
        }
        return Ok(Event::Devices(limited(res).await?));
    }
    let mut value = limited(response).await?;
    if apply {
        return Ok(Event::Applied(
            value["testsOk"] == true && value["applied"] == true,
        ));
    }
    if pair {
        return Ok(Event::Pair(value));
    }
    if panel {
        return Ok(Event::Panel(value));
    }
    if shared {
        return Ok(Event::Shared(value));
    }
    if list {
        return Ok(Event::Runs(value["runs"].take()));
    }
    if value["snapshot"].is_object() {
        value = value["snapshot"].take();
    }
    Ok(Event::Snapshot(value))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fragmented_unicode_stream() {
        let data = ": ping\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"Привет!\"}}]}\r\n\r\ndata: [DONE]\n\n";
        for size in 1..=data.len() {
            let mut parser = Stream::default();
            let mut text = String::new();
            let mut finished = false;
            for chunk in data.as_bytes().chunks(size) {
                let (delta, done) = parser.feed(chunk).unwrap();
                text.push_str(&delta);
                if done {
                    finished = true;
                    break;
                }
            }
            assert!(finished);
            assert_eq!(text, "Привет!");
        }
    }
    #[test]
    fn no_echo_of_provider_errors_or_partial_messages() {
        let err = Stream::default()
            .feed(b"data: {\"error\":{\"message\":\"sensitive\"}}\n")
            .unwrap_err();
        assert!(!err.contains("sensitive"));
        let m = |complete| storage::Message {
            alternative: false,
            user: true,
            text: "fixture".into(),
            complete,
            label: "local".into(),
        };
        let body = chat_body(
            &Chat {
                archived: false,
                model: "openrouter/free".into(),
                messages: vec![m(true), m(false)],
            },
            &[],
        )
        .unwrap();
        assert_eq!(body["messages"].as_array().unwrap().len(), 1);
        assert_eq!(body["model"], "openrouter/free");
    }
    #[test]
    fn only_selected_context_and_current_images_are_sent() {
        let msg = |text: &str, user, alternative| storage::Message {
            user,
            alternative,
            complete: true,
            text: text.into(),
            label: "local".into(),
        };
        let chat = Chat {
            model: "org/any-model".into(),
            messages: vec![
                msg("question", true, false),
                msg("ignored", false, true),
                msg("kept", false, false),
                msg("follow up", true, false),
            ],
            ..Default::default()
        };
        let body = chat_body(&chat, &["data:image/png;base64,AA==".into()]).unwrap();
        assert_eq!(body["model"], "org/any-model");
        assert_eq!(body["messages"][1]["content"], "kept");
        assert_eq!(body["messages"][2]["content"][1]["type"], "image_url");
        assert!(!body.to_string().contains("ignored"));
        assert!(
            !chat_body(&chat, &[])
                .unwrap()
                .to_string()
                .contains("base64")
        );
    }
    #[test]
    fn model_ids_survive_reordering_and_unknown_prices_are_not_free() {
        let old: Chat = serde_json::from_str(r#"{"model":1,"messages":[]}"#).unwrap();
        assert_eq!(old.model, "openai/gpt-4.1-mini");
        let rows=catalog(json!({"data":[{"id":"~org/new:free","pricing":{"prompt":"0","completion":"0"}},{"id":"org/auto","pricing":{"prompt":"-1"}},{"id":"invalid"}]})).unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows[0].free && !rows[1].free);
        let rows=catalog(json!({"data":[{"id":"org/paid:free","pricing":{"prompt":"0","completion":"0","request":"0.1"}}]})).unwrap();
        assert!(!rows[0].free && rows[0].details.contains("$0.1 /"));
    }
}
