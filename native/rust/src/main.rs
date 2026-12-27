#![windows_subsystem = "windows"]

mod network;
mod storage;
mod view;

use gpui::{prelude::*, *};
use gpui_component::{
    Root, Theme, ThemeMode,
    input::{InputEvent, InputState},
};
use network::{Event, Job, MODELS};
use serde_json::Value;
use storage::{Chat, Message};
use zeroize::Zeroizing;

#[derive(Clone, Copy, PartialEq)]
enum Page {
    Chat,
    Key,
    Agents,
    Run,
}

#[derive(Clone, Copy, PartialEq)]
enum Command {
    New,
    Chat(usize),
    Key,
    Save,
    Remove,
    Agents,
    Run(usize),
    Start,
    Refresh,
    Allow,
    Deny,
    Model(usize),
    Send,
    Stop,
    Copy(usize),
    Delete,
    Back,
    CopyPatch,
}

struct Workspace {
    page: Page,
    chats: Vec<Chat>,
    active: usize,
    draft: Entity<InputState>,
    secret: Entity<InputState>,
    connected: bool,
    writable: bool,
    pending: Option<Command>,
    status: String,
    cancel: Option<async_channel::Sender<()>>,
    streaming: bool,
    scroll: ScrollHandle,
    runs: Value,
    snapshot: Value,
}

fn key_field(window: &mut Window, cx: &mut Context<Workspace>) -> Entity<InputState> {
    cx.new(|cx| {
        InputState::new(window, cx)
            .masked(true)
            .placeholder("sk-or-…")
    })
}

impl Workspace {
    fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let saved = storage::load();
        let writable = saved.is_ok();
        let key = storage::key();
        let status = saved
            .as_ref()
            .err()
            .or(key.as_ref().err())
            .copied()
            .unwrap_or("")
            .to_string();
        let connected = matches!(key, Ok(Some(_)));
        let mut chats = saved.unwrap_or_default();
        for chat in &mut chats {
            if chat.model >= MODELS.len() {
                chat.model = 0;
            }
        }
        chats.insert(0, Chat::default());
        let draft = cx.new(|cx| {
            InputState::new(window, cx)
                .auto_grow(2, 6)
                .placeholder("Сообщение для модели…")
        });
        cx.subscribe(&draft, |this: &mut Self, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) && this.pending == Some(Command::Send) {
                this.pending = None;
                this.status.clear();
                cx.notify();
            }
        })
        .detach();
        Self {
            page: if connected { Page::Chat } else { Page::Key },
            chats,
            active: 0,
            connected,
            writable,
            status,
            draft,
            secret: key_field(window, cx),
            pending: None,
            cancel: None,
            streaming: false,
            scroll: ScrollHandle::new(),
            runs: Value::Null,
            snapshot: Value::Null,
        }
    }

    fn persist(&mut self) {
        if !self.writable {
            self.status =
                "Не удалось открыть историю. Изменения доступны только до закрытия окна.".into();
            return;
        }
        let start = usize::from(self.chats[0].messages.is_empty());
        if let Err(e) = storage::save(&self.chats[start..]) {
            self.status = e.into();
        }
    }

    fn execute(&mut self, job: Job, cx: &mut Context<Self>) {
        let (events, stop) = network::launch(job);
        self.cancel = Some(stop);
        cx.spawn(async move |this, cx| {
            while let Ok(event) = events.recv().await {
                let last = !matches!(event, Event::Delta(_));
                if this
                    .update(cx, |this, cx| {
                        this.event(event);
                        cx.notify();
                    })
                    .is_err()
                    || last
                {
                    return;
                }
            }
            let _ = this.update(cx, |this, cx| {
                this.event(Event::Failed("Задача завершилась без ответа."));
                cx.notify();
            });
        })
        .detach();
    }

    fn event(&mut self, event: Event) {
        if let Event::Delta(chunk) = event {
            if let Some(answer) = self.chats[self.active].messages.last_mut() {
                answer.text.push_str(&chunk);
                self.scroll.scroll_to_bottom();
            }
            return;
        }
        self.cancel = None;
        self.status.clear();
        match event {
            Event::Connected => {
                self.connected = true;
                self.page = Page::Chat;
                self.status = "Ключ проверен и сохранён в Windows.".into();
            }
            Event::Done => {
                if let Some(m) = self.chats[self.active].messages.last_mut() {
                    m.complete = true;
                }
            }
            Event::Failed(err) => self.status = err.into(),
            Event::Stopped => {
                self.status =
                    "Ответ остановлен. Провайдер мог учесть уже обработанные токены.".into()
            }
            Event::Runs(list) => {
                self.runs = list;
                self.page = Page::Agents;
            }
            Event::Snapshot(snapshot) => {
                self.snapshot = snapshot;
                self.page = Page::Run;
            }
            Event::Delta(_) => unreachable!(),
        }
        if self.streaming {
            self.streaming = false;
            self.persist();
        }
    }

    fn command(&mut self, cmd: Command, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(stop) = &self.cancel {
            if cmd == Command::Stop && self.streaming {
                let _ = stop.try_send(());
            }
            return;
        }
        let confirmed = self.pending.take() == Some(cmd);
        self.status.clear();
        if self.page == Page::Key && cmd != Command::Save {
            self.secret = key_field(window, cx);
        }
        match cmd {
            Command::New | Command::Chat(_) => {
                if !self.draft.read(cx).value().is_empty() && !confirmed {
                    self.pending = Some(cmd);
                    self.status = "Есть черновик. Нажмите ещё раз, чтобы перейти без него.".into();
                } else {
                    if let Command::Chat(i) = cmd {
                        self.active = i;
                    } else {
                        if !self.chats[0].messages.is_empty() {
                            self.chats.insert(0, Chat::default());
                        }
                        self.active = 0;
                    }
                    self.draft
                        .update(cx, |input, cx| input.set_value("", window, cx));
                    self.page = Page::Chat;
                    self.scroll.scroll_to_bottom();
                }
            }
            Command::Back => self.page = Page::Chat,
            Command::Key => self.page = Page::Key,
            Command::Save => {
                let value = Zeroizing::new(self.secret.read(cx).value().trim().to_owned());
                self.secret = key_field(window, cx);
                self.execute(Job::Validate(value), cx);
            }
            Command::Remove if confirmed => match storage::remove_key() {
                Ok(()) => {
                    self.connected = false;
                    self.status = "Ключ удалён с этого ПК.".into();
                }
                Err(e) => self.status = e.into(),
            },
            Command::Remove | Command::Delete | Command::Start if !confirmed => {
                self.pending = Some(cmd);
                self.status=match cmd {
                    Command::Remove => "Подтвердите удаление ключа из Windows повторным нажатием.",
                    Command::Delete => "Нажмите «Удалить» ещё раз, чтобы удалить этот чат.",
                    _ => "Повторите нажатие для запуска reading-list без ИИ. 20 минут, резерв $0.80 тестовых."
                }.into();
            }
            Command::Delete => {
                self.chats.remove(self.active);
                if self.chats.is_empty() || !self.chats[0].messages.is_empty() {
                    self.chats.insert(0, Chat::default());
                }
                self.active = 0;
                self.draft
                    .update(cx, |input, cx| input.set_value("", window, cx));
                self.persist();
            }
            Command::Model(index) => self.chats[self.active].model = index,
            Command::Copy(i) => cx.write_to_clipboard(ClipboardItem::new_string(
                self.chats[self.active].messages[i].text.clone(),
            )),
            Command::Send => {
                let prompt = self.draft.read(cx).value().trim().to_owned();
                let model = self.chats[self.active].model;
                if !self.connected {
                    self.page = Page::Key;
                } else if prompt.contains("sk-or-") {
                    self.status =
                        "Похоже на API-ключ. Используйте раздел OpenRouter, а не чат.".into();
                } else if prompt.is_empty() || prompt.len() > 100_000 {
                    self.status = "Введите сообщение до 100 КБ.".into();
                } else if !confirmed {
                    self.pending = Some(cmd);
                    self.status = format!(
                        "Отправить сообщение и историю в {} через OpenRouter? {}",
                        MODELS[model].1,
                        if model == 0 {
                            "Действуют бесплатные лимиты."
                        } else {
                            "Платный запрос."
                        }
                    );
                } else {
                    self.draft
                        .update(cx, |input, cx| input.set_value("", window, cx));
                    let mut chat = self.chats.remove(self.active);
                    chat.messages.push(Message {
                        user: true,
                        text: prompt,
                        label: "Вы".into(),
                        complete: true,
                    });
                    let job = Job::Chat(chat.clone());
                    chat.messages.push(Message {
                        user: false,
                        text: String::new(),
                        label: MODELS[model].1.into(),
                        complete: false,
                    });
                    self.chats.retain(|c| !c.messages.is_empty());
                    self.chats.insert(0, chat);
                    self.active = 0;
                    self.streaming = true;
                    self.persist();
                    self.scroll.scroll_to_bottom();
                    self.execute(job, cx);
                }
            }
            Command::Agents => {
                self.page = Page::Agents;
                self.execute(Job::Agents, cx);
            }
            Command::Start => self.execute(Job::Start, cx),
            Command::Run(i) => self.execute(Job::Snapshot(field(&self.runs[i], "id")), cx),
            Command::Refresh => self.execute(Job::Snapshot(field(&self.snapshot["run"], "id")), cx),
            Command::Allow | Command::Deny => {
                let a = &self.snapshot["activeApproval"];
                self.execute(
                    Job::Decide {
                        run: field(&self.snapshot["run"], "id"),
                        approval: field(a, "id"),
                        hash: field(a, "operationHash"),
                        allow: cmd == Command::Allow,
                    },
                    cx,
                );
            }
            Command::CopyPatch => {
                if let Some(text) = artifact(&self.snapshot, "patch") {
                    cx.write_to_clipboard(ClipboardItem::new_string(text.to_owned()));
                    self.status = "Патч скопирован.".into();
                }
            }
            Command::Stop | Command::Remove => {}
        }
        cx.notify();
    }
}

fn field(v: &Value, name: &str) -> String {
    v[name].as_str().unwrap_or("—").to_owned()
}
fn artifact<'a>(v: &'a Value, kind: &str) -> Option<&'a str> {
    v["artifacts"]
        .as_array()?
        .iter()
        .find(|a| a["kind"] == kind)?["content"]
        .as_str()
}

fn main() {
    use windows_sys::Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, GetLastError},
        System::Threading::CreateMutexW,
    };
    let name: Vec<_> = "Local\\WorkspaceNativeDesktop"
        .encode_utf16()
        .chain([0])
        .collect();
    // Keep the named mutex alive until process exit: one history writer per desktop.
    unsafe {
        let handle = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
        if handle.is_null() || GetLastError() == ERROR_ALREADY_EXISTS {
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                FindWindowW, IsIconic, SW_RESTORE, SetForegroundWindow, ShowWindow,
            };
            let title: Vec<_> = "Workspace Native".encode_utf16().chain([0]).collect();
            let window = FindWindowW(std::ptr::null(), title.as_ptr());
            if !window.is_null() {
                if IsIconic(window) != 0 {
                    ShowWindow(window, SW_RESTORE);
                }
                SetForegroundWindow(window);
            }
            return;
        }
    }
    Application::new().run(|cx| {
        gpui_component::init(cx);
        Theme::change(ThemeMode::Dark, None, cx);
        cx.on_window_closed(|cx| {
            if cx.windows().is_empty() {
                cx.quit();
            }
        })
        .detach();
        let bounds = Bounds::centered(None, size(px(1080.), px(740.)), cx);
        let options = WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            window_min_size: Some(size(px(860.), px(590.))),
            titlebar: Some(TitlebarOptions {
                title: Some("Workspace Native".into()),
                ..Default::default()
            }),
            ..Default::default()
        };
        cx.open_window(options, |window, cx| {
            let app = cx.new(|cx| Workspace::new(window, cx));
            cx.new(|cx| Root::new(app, window, cx))
        })
        .expect("Unable to open Workspace");
        cx.activate(true);
    });
}
