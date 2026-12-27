use crate::storage::{self, Chat, Result};
use async_channel::{Receiver, Sender};
use reqwest::{Client, Response, redirect::Policy};
use serde_json::{Value, json};
use std::time::Duration;
use zeroize::Zeroizing;

pub const MODELS: [(&str, &str); 4] = [
    ("openrouter/free", "OpenRouter Free"),
    ("openai/gpt-4.1-mini", "GPT-4.1 mini"),
    ("meta-llama/llama-3.3-70b-instruct", "Llama 3.3 70B"),
    ("mistralai/mistral-small-3.2-24b-instruct", "Mistral Small"),
];
const CHECK: &str = "https://openrouter.ai/api/v1/key";
const CHAT: &str = "https://openrouter.ai/api/v1/chat/completions";
const LOCAL: &str = "http://127.0.0.1:8788/api";
const NETWORK: &str = "Не удалось связаться с OpenRouter. Проверьте подключение.";
const SERVER: &str = "Не удалось связаться с агентами. Запустите openrouter.cmd на ПК.";
const INVALID: &str = "OpenRouter не подтвердил ключ.";
const BROKEN: &str = "Ответ прерван. Повторной отправки не было.";
const MAX: usize = 2 * 1024 * 1024;

pub enum Job {
    Validate(Zeroizing<String>),
    Chat(Chat),
    Agents,
    Snapshot(String),
    Decide {
        run: String,
        approval: String,
        hash: String,
        allow: bool,
    },
    Start,
}

pub enum Event {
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
        Job::Chat(chat) => {
            let key = storage::key()?.ok_or(INVALID)?;
            let body = chat_body(&chat)?;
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

fn chat_body(chat: &Chat) -> Result<Value> {
    let model = MODELS.get(chat.model).ok_or("Выберите модель.")?.0;
    let messages: Vec<_> = chat
        .messages
        .iter()
        .filter(|m| m.complete)
        .map(|m| json!({"role": if m.user {"user"} else {"assistant"}, "content": m.text}))
        .collect();
    if messages.is_empty() {
        return Err("Пустой запрос.");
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
    let (path, body, list) = match job {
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
        Job::Start => {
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
            (
                "runs".into(),
                Some(
                    json!({"projectId":demo["projectId"],"instruction":demo["instruction"],
                "budgetMicros":1000000,"timeLimitMinutes":20,"idempotencyKey":format!("native-{stamp}")}),
                ),
                false,
            )
        }
        _ => return Err(SERVER),
    };
    let response = request(path, body).send().await.map_err(|_| SERVER)?;
    if response.status().as_u16() == 401 {
        *SESSION.lock().map_err(|_| SERVER)? = None;
        return Err("Сессия закрыта. Обновите список задач.");
    }
    if !response.status().is_success() {
        return Err("Действие не подтверждено. Обновите список задач.");
    }
    let mut value = limited(response).await?;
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
            user: true,
            text: "fixture".into(),
            complete,
            label: "local".into(),
        };
        let body = chat_body(&Chat {
            model: 0,
            messages: vec![m(true), m(false)],
        })
        .unwrap();
        assert_eq!(body["messages"].as_array().unwrap().len(), 1);
        assert_eq!(body["model"], "openrouter/free");
    }
}
