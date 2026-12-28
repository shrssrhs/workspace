#![windows_subsystem = "windows"]

mod network;
mod storage;
mod tools;
use tools::Mode;
mod view;

use gpui::{prelude::*, *};
use gpui_component::{
    Root, Theme, ThemeMode,
    input::{InputEvent, InputState},
};
use network::{Event, Job, Model};
use serde_json::Value;
use storage::{Chat, Message};
use zeroize::Zeroizing;

#[derive(Clone, Copy, PartialEq)]
enum Page {
    History,
    Home,
    Catalog,
    Panel(&'static str),
    Shared,
    Chat,
    Key,
    Agents,
    Run,
}

#[derive(Clone, Copy, PartialEq)]
enum Command {
    Mode(Mode),
    Folder,
    EditTools,
    TestTools,
    Relay,
    Review(bool),
    Attach,
    SavePatch,
    History,
    Archive,
    ShowArchive,
    Branch(usize),
    Rename,
    Read(usize),
    EndSession(usize),
    Guided,
    Share,
    Import,
    Pair,
    CheckPair,
    ConfirmPair,
    Revoke(usize),
    Related(usize),
    Home,
    Catalog,
    Reload,
    Filter(u8),
    Compare,
    ClearCompare,
    Panel(&'static str),
    Shared(usize),
    Control(&'static str),
    Period(usize),
    Favorite(usize),
    Use(usize),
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
    Retry(usize),
    Delete,
    Back,
    CopyPatch,
}

struct Workspace {
    mode: Mode,
    folder: Option<std::path::PathBuf>,
    edits: bool,
    tests: bool,
    review: Option<tools::Review>,
    relay: Option<async_channel::Sender<()>>,
    activity: Vec<String>,
    images: Vec<(String, String)>,
    agent_picker: bool,
    history_search: Entity<InputState>,
    profile_name: Entity<InputState>,
    archived: bool,
    models: Vec<Model>,
    search: Entity<InputState>,
    filter: u8,
    comparing: bool,
    compare: Vec<String>,
    queue: Vec<Chat>,
    panel: Value,
    period: usize,
    favorites: Vec<String>,
    catalog_busy: bool,
    catalog_error: bool,
    model_scroll: UniformListScrollHandle,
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
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Поиск моделей…"));
        cx.subscribe(&search, |this: &mut Self, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                this.model_scroll.scroll_to_item(0, ScrollStrategy::Top);
                cx.notify();
            }
        })
        .detach();
        chats.insert(0, Chat::default());
        let draft = cx.new(|cx| {
            InputState::new(window, cx)
                .auto_grow(2, 6)
                .placeholder("Сообщение для модели…")
        });
        cx.subscribe(&draft, |this: &mut Self, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change)
                && matches!(
                    this.pending,
                    Some(Command::Send | Command::Retry(_) | Command::Branch(_))
                )
            {
                this.pending = None;
                this.status.clear();
                cx.notify();
            }
        })
        .detach();
        let history_search =
            cx.new(|cx| InputState::new(window, cx).placeholder("Поиск по переписке…"));
        cx.subscribe(&history_search, |_: &mut Self, _, _: &InputEvent, cx| {
            cx.notify()
        })
        .detach();
        let mut app = Self {
            mode: Mode::Chat,
            folder: None,
            edits: false,
            tests: false,
            review: None,
            relay: None,
            activity: vec![],
            images: vec![],
            agent_picker: false,
            history_search,
            profile_name: cx.new(|cx| InputState::new(window, cx).placeholder("Новое имя")),
            archived: false,
            models: vec![],
            search,
            filter: 0,
            comparing: false,
            compare: vec![],
            queue: vec![],
            panel: Value::Null,
            period: 2,
            favorites: storage::favorites(),
            catalog_busy: false,
            catalog_error: false,
            model_scroll: UniformListScrollHandle::new(),
            page: Page::Home,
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
        };
        app.reload(cx);
        app
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        if self.catalog_busy {
            return;
        }
        self.catalog_busy = true;
        let (rx, keep_alive) = network::launch(Job::Catalog);
        cx.spawn(async move |this, cx| {
            let result = rx.recv().await;
            drop(keep_alive);
            let _ = this.update(cx, |this, cx| {
                this.catalog_busy = false;
                if let Ok(Event::Models(models)) = result {
                    this.models = models;
                    this.catalog_error = false;
                } else {
                    this.catalog_error = true;
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn model(&self, id: &str) -> Option<&Model> {
        self.models.iter().find(|m| m.id == id)
    }

    fn panel(&mut self, name: &'static str, cx: &mut Context<Self>) {
        self.page = Page::Panel(name);
        self.panel = Value::Null;
        let path = match name {
            "usage" => [
                "usage?period=today",
                "usage?period=7d",
                "usage?period=30d",
                "usage?period=all",
            ][self.period],
            "profile" => "auth/me",
            _ => name,
        };
        self.execute(
            if name == "credits" {
                Job::Credits
            } else {
                Job::Panel(path)
            },
            cx,
        );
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
                let last = !matches!(
                    event,
                    Event::Delta(_) | Event::Review(_) | Event::Progress(_)
                );
                if this
                    .update(cx, |this, cx| {
                        let was_streaming = this.streaming;
                        this.event(event);
                        if last && let Some(chat) = this.queue.pop() {
                            this.chats[this.active].messages.push(Message {
                                failure: None,
                                user: false,
                                alternative: true,
                                text: String::new(),
                                label: chat.model.clone(),
                                complete: false,
                            });
                            this.streaming = true;
                            let images = this.images.iter().map(|(_, url)| url.clone()).collect();
                            this.execute(Job::Chat(chat, images), cx);
                        } else if last && was_streaming {
                            this.images.clear();
                        }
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
        match event {
            Event::Review(review) => {
                self.review = Some(review);
                return;
            }
            Event::Progress(text) => {
                self.activity.push(text);
                self.scroll.scroll_to_bottom();
                return;
            }
            _ => {}
        }
        if let Event::Delta(chunk) = event {
            if let Some(answer) = self.chats[self.active].messages.last_mut() {
                answer.text.push_str(&chunk);
                self.scroll.scroll_to_bottom();
            }
            return;
        }
        self.cancel = None;
        self.review = None;
        self.relay = None;
        self.status.clear();
        match event {
            Event::Applied(ok) => {
                self.status = if ok {
                    "Патч применён в отдельной копии. Пройдены 3/3 теста."
                } else {
                    "Проверка патча не прошла."
                }
                .into()
            }
            Event::Models(_) => unreachable!(),
            Event::Panel(data) => self.panel = data,
            Event::Devices(data) => {
                self.page = Page::Panel("devices");
                self.panel = data;
            }
            Event::Pair(mut data) => {
                if data["code"].is_null() {
                    data["code"] = self.panel["code"].take();
                }
                self.page = Page::Panel("pair");
                self.panel = data;
            }
            Event::Shared(data) => {
                self.panel = data;
                self.page = Page::Shared;
            }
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
            Event::Delta(_) | Event::Review(_) | Event::Progress(_) => unreachable!(),
        }
        if self.streaming {
            if !self.status.is_empty() {
                if let Some(message) = self.chats[self.active]
                    .messages
                    .last_mut()
                    .filter(|m| !m.user && !m.complete)
                {
                    message.failure = Some(std::mem::take(&mut self.status));
                    self.scroll.scroll_to_bottom();
                }
                self.queue.clear();
            }
            self.streaming = false;
            self.persist();
        }
    }

    fn command(&mut self, cmd: Command, window: &mut Window, cx: &mut Context<Self>) {
        if cmd == Command::Relay {
            let Some(r) = &self.review else { return };
            if self.relay.is_some() {
                return;
            }
            if self.pending != Some(cmd) {
                self.pending = Some(cmd);
                self.status="Повторите: предпросмотр и право решения получат другие сеансы вашего аккаунта на 90 секунд.".into();
                cx.notify();
                return;
            }
            self.pending = None;
            let ticket = r.reply.clone();
            let (rx, stop) = network::launch(Job::Relay(
                serde_json::json!({"model":self.chats[self.active].model,"title":r.title,"action":r.action,"preview":r.preview}),
            ));
            self.relay = Some(stop);
            self.status = "Откройте «Агенты» на телефоне. Ожидание до 90 секунд…".into();
            cx.spawn(async move |this, cx| {
                let result = rx.recv().await;
                let _ = this.update(cx, |this, cx| {
                    if !this
                        .review
                        .as_ref()
                        .is_some_and(|r| r.reply.same_channel(&ticket))
                    {
                        return;
                    }
                    this.relay = None;
                    if let Ok(Event::Panel(data)) = result
                        && let Some(allow) = data["allow"].as_bool()
                    {
                        this.review = None;
                        this.status.clear();
                        let _ = ticket.try_send(allow);
                    } else {
                        this.status =
                            "Нет решения. Проверьте Workspace Phone или ответьте на ПК.".into();
                    }
                    cx.notify();
                });
            })
            .detach();
            return;
        }
        if let Command::Review(allow) = cmd {
            if let Some(approval) = self.review.take() {
                self.pending = None;
                self.status.clear();
                self.relay = None;
                let _ = approval.reply.try_send(allow);
                cx.notify();
            }
            return;
        }
        if let Some(stop) = &self.cancel {
            if cmd == Command::Stop && self.streaming {
                let _ = stop.try_send(());
            }
            return;
        }
        let confirmed = self.pending.take() == Some(cmd);
        if self.page == Page::Catalog
            && matches!(cmd, Command::Attach | Command::Send | Command::ClearCompare)
        {
            self.page = Page::Chat;
        }
        self.status.clear();
        if self.page == Page::Key && cmd != Command::Save {
            self.secret = key_field(window, cx);
        }
        match cmd {
            Command::Review(_) | Command::Relay => unreachable!(),
            Command::Mode(mode) => {
                self.page = Page::Chat;
                if self.mode == mode {
                    cx.notify();
                    return;
                }
                self.mode = mode;
                self.activity.clear();
                self.edits = false;
                self.tests = false;
                self.folder = None;
                if mode != Mode::Chat {
                    self.compare.clear();
                }
            }
            Command::EditTools => self.edits = !self.edits,
            Command::TestTools => self.tests = !self.tests,
            Command::Folder => {
                let picker = cx.prompt_for_paths(PathPromptOptions {
                    files: false,
                    directories: true,
                    multiple: false,
                    prompt: Some("Папка доверенного проекта".into()),
                });
                cx.spawn(async move |this, cx| {
                    if let Ok(Ok(Some(mut paths))) = picker.await {
                        let _ = this.update(cx, |this, cx| {
                            if this.mode == Mode::Agent && !this.streaming {
                                this.folder = paths.pop();
                                this.status.clear();
                                this.pending = None;
                                this.edits = false;
                                this.tests = false;
                                cx.notify();
                            }
                        });
                    }
                })
                .detach();
            }
            Command::Attach => {
                if self.images.is_empty() {
                    let picker = cx.prompt_for_paths(PathPromptOptions {
                        files: true,
                        directories: false,
                        multiple: true,
                        prompt: Some("Изображения, PDF, текст или код".into()),
                    });
                    cx.spawn(async move |this, cx| {
                        if let Ok(Ok(Some(paths))) = picker.await {
                            let result = cx
                                .background_executor()
                                .spawn(async move { read_attachments(paths) })
                                .await;
                            let _ = this.update(cx, |this, cx| {
                                if this.page != Page::Chat || this.streaming {
                                    return;
                                }
                                this.pending = None;
                                match result {
                                    Ok(images) => this.images = images,
                                    Err(e) => this.status = e.into(),
                                }
                                cx.notify();
                            });
                        }
                    })
                    .detach();
                } else {
                    self.images.clear();
                }
            }
            Command::SavePatch => {
                if let Some(text) = artifact(&self.snapshot, "patch") {
                    let text = text.to_owned();
                    let dir = std::path::PathBuf::from(
                        std::env::var_os("USERPROFILE").unwrap_or_default(),
                    )
                    .join("Downloads");
                    let path = cx.prompt_for_new_path(&dir, Some("reading-list.patch"));
                    cx.spawn(async move |this, cx| {
                        if let Ok(Ok(Some(path))) = path.await {
                            use std::io::Write;
                            let ok = std::fs::File::create_new(path.with_extension("patch"))
                                .and_then(|mut f| f.write_all(text.as_bytes()))
                                .is_ok();
                            let _ = this.update(cx, |this, cx| {
                                this.status = if ok {
                                    "Патч сохранён."
                                } else {
                                    "Выберите новое имя и доступную папку."
                                }
                                .into();
                                cx.notify();
                            });
                        }
                    })
                    .detach();
                }
            }
            Command::History => {
                self.page = Page::History;
                self.history_search.update(cx, |s, cx| s.focus(window, cx));
            }
            Command::ShowArchive => self.archived = !self.archived,
            Command::Archive => {
                let chat = &mut self.chats[self.active];
                chat.archived = !chat.archived;
                self.archived = chat.archived;
                self.page = Page::History;
                self.persist();
            }
            Command::Branch(i) => {
                if (!self.draft.read(cx).value().is_empty() || !self.images.is_empty())
                    && !confirmed
                {
                    self.pending = Some(cmd);
                    self.status = "Нажмите ещё раз для замены черновика.".into();
                } else {
                    let mut chat = self.chats[self.active].clone();
                    self.images.clear();
                    let text = chat.messages[i].text.clone();
                    chat.messages.truncate(i);
                    chat.archived = false;
                    self.draft.update(cx, |s, cx| s.set_value(text, window, cx));
                    self.chats.retain(|c| !c.messages.is_empty());
                    self.chats.insert(0, chat);
                    self.active = 0;
                    self.compare.clear();
                    self.reset_tools();
                    self.status = "Новая ветка. Исходный чат сохранён.".into();
                }
            }
            Command::Rename => {
                let name = self.profile_name.read(cx).value().trim().to_owned();
                if name.is_empty() || name.len() > 80 || name.contains("sk-or-") {
                    self.status = "Проверьте имя.".into();
                } else {
                    self.profile_name
                        .update(cx, |s, cx| s.set_value("", window, cx));
                    self.execute(Job::UpdateProfile(name), cx);
                }
            }
            Command::Read(i) => {
                self.execute(Job::Read(field(&self.panel["notifications"][i], "id")), cx)
            }
            Command::EndSession(i) => {
                if confirmed {
                    self.execute(Job::EndSession(field(&self.panel["sessions"][i], "id")), cx);
                } else {
                    self.pending = Some(cmd);
                    self.status = "Нажмите ещё раз для завершения сеанса.".into();
                }
            }
            Command::Guided => {
                let id = self.chats[self.active].model.clone();
                if confirmed {
                    self.execute(Job::Start(Some(id)), cx)
                } else {
                    self.pending = Some(cmd);
                    self.status = format!(
                        "Отправить учебный код и задачу в {id} с ключом веб-версии? Возможна оплата. Лимит: 20 минут, резерв $0.80 тестовых. Повторите нажатие."
                    );
                }
            }
            Command::Share => {
                if !confirmed {
                    self.pending = Some(cmd);
                    self.status="Ещё раз нажмите «На телефон», чтобы сохранить копию выбранной переписки в общей базе ПК без шифрования. Ключ не передаётся.".into();
                } else {
                    self.execute(Job::Share(self.chats[self.active].clone()), cx);
                }
            }
            Command::Import => {
                if !self.draft.read(cx).value().is_empty() || !self.images.is_empty() {
                    self.status = "Сначала завершите черновик в локальном чате.".into();
                } else {
                    let mut chat = Chat::default();
                    let id = field(&self.panel["conversation"], "modelId");
                    if self.model(&id).is_some() {
                        chat.model = id;
                    }
                    let mut leaf = self.panel["messages"].as_array().and_then(|a| a.last());
                    let messages = self.panel["messages"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|m| (m["id"].as_str().unwrap_or_default(), m))
                        .collect::<std::collections::HashMap<_, _>>();
                    while let Some(m) = leaf {
                        if chat.messages.len() >= messages.len()
                            || m["attachments"].as_array().is_some_and(|a| !a.is_empty())
                            || m["status"] != "complete"
                            || !matches!(m["role"].as_str(), Some("user" | "assistant"))
                            || field(m, "content").contains("sk-or-")
                        {
                            self.status =
                                "Для переноса нужна завершённая текстовая ветка без вложений."
                                    .into();
                            cx.notify();
                            return;
                        }
                        let user = m["role"] == "user";
                        chat.messages.push(Message {
                            failure: None,
                            user,
                            text: field(m, "content"),
                            label: if user {
                                "Вы".into()
                            } else {
                                field(m, "modelId")
                            },
                            complete: true,
                            alternative: false,
                        });
                        leaf = m["parentId"]
                            .as_str()
                            .and_then(|id| messages.get(id).copied());
                    }
                    chat.messages.reverse();
                    self.chats.retain(|c| !c.messages.is_empty());
                    self.chats.insert(0, chat);
                    self.active = 0;
                    self.compare.clear();
                    self.reset_tools();
                    self.page = Page::Chat;
                    self.persist();
                    self.scroll.scroll_to_bottom();
                }
            }
            Command::Home => self.page = Page::Home,
            Command::Related(i) => self.execute(
                Job::Snapshot(field(&self.panel["notifications"][i], "runId")),
                cx,
            ),
            Command::Pair => self.execute(Job::Pair(None, false), cx),
            Command::CheckPair | Command::ConfirmPair => self.execute(
                Job::Pair(Some(field(&self.panel, "id")), cmd == Command::ConfirmPair),
                cx,
            ),
            Command::Revoke(i) => {
                if confirmed {
                    self.execute(Job::Revoke(field(&self.panel[i], "id")), cx)
                } else {
                    self.pending = Some(cmd);
                    self.status = "Повторите нажатие, чтобы отключить этот ПК.".into();
                }
            }
            Command::Panel(name) => self.panel(name, cx),
            Command::Shared(i) => self.execute(
                Job::Shared(field(&self.panel["conversations"][i], "id")),
                cx,
            ),
            Command::Period(i) => {
                self.period = i;
                self.panel("usage", cx);
            }
            Command::Control(action) => {
                if action == "apply" && !confirmed {
                    self.pending = Some(cmd);
                    self.status =
                        "Повторите, чтобы применить патч к чистой копии и запустить тесты.".into();
                } else if action == "cancel" && !confirmed {
                    self.pending = Some(cmd);
                    self.status = "Нажмите ещё раз, чтобы отменить задачу.".into();
                } else {
                    self.execute(Job::Control(field(&self.snapshot["run"], "id"), action), cx)
                }
            }
            Command::Catalog | Command::Compare => {
                if self.page == Page::Catalog && self.comparing == (cmd == Command::Compare) {
                    self.command(Command::Back, window, cx);
                    return;
                }
                self.agent_picker = self.page == Page::Agents;
                self.comparing = cmd == Command::Compare;
                self.page = Page::Catalog;
                self.search.update(cx, |s, cx| s.set_value("", window, cx));
                self.model_scroll.scroll_to_item(0, ScrollStrategy::Top);
                if self.models.is_empty() {
                    self.reload(cx);
                }
                self.search.update(cx, |input, cx| input.focus(window, cx));
            }
            Command::Filter(n) => {
                self.filter = n;
                self.model_scroll.scroll_to_item(0, ScrollStrategy::Top);
            }
            Command::Reload => self.reload(cx),
            Command::ClearCompare => self.compare.clear(),
            Command::Favorite(i) => {
                let id = &self.models[i].id;
                if self.favorites.contains(id) {
                    self.favorites.retain(|m| m != id)
                } else {
                    self.favorites.push(id.clone());
                }
                if let Err(e) = storage::store_favorites(&self.favorites) {
                    self.status = e.into();
                }
            }
            Command::Use(i) => {
                let messages = &mut self.chats[self.active].messages;
                let start = messages[..i]
                    .iter()
                    .rposition(|m| m.user)
                    .map_or(0, |j| j + 1);
                for (j, m) in messages
                    .iter_mut()
                    .enumerate()
                    .skip(start)
                    .take_while(|(_, m)| !m.user)
                {
                    m.alternative = j != i;
                }
                self.persist();
            }
            Command::New | Command::Chat(_) => {
                if (!self.draft.read(cx).value().is_empty() || !self.images.is_empty())
                    && !confirmed
                {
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
                    self.images.clear();
                    self.draft
                        .update(cx, |input, cx| input.set_value("", window, cx));
                    self.compare.clear();
                    self.reset_tools();
                    self.page = Page::Chat;
                    self.scroll.scroll_to_bottom();
                }
            }
            Command::Back => {
                self.page = if self.page == Page::Catalog && self.agent_picker {
                    Page::Agents
                } else {
                    Page::Chat
                };
                if self.page == Page::Chat {
                    self.draft.update(cx, |s, cx| s.focus(window, cx));
                }
            }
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
                self.reset_tools();
                self.images.clear();
                self.compare.clear();
                self.chats.remove(self.active);
                if self.chats.is_empty() || !self.chats[0].messages.is_empty() {
                    self.chats.insert(0, Chat::default());
                }
                self.active = 0;
                self.draft
                    .update(cx, |input, cx| input.set_value("", window, cx));
                self.persist();
            }
            Command::Model(index) => {
                let id = self.models[index].id.clone();
                if self.comparing {
                    if id == self.chats[self.active].model || self.compare.contains(&id) {
                        self.status = "Модель уже выбрана.".into();
                        cx.notify();
                        return;
                    }
                    if self.compare.len() < 2 {
                        self.compare.push(id);
                    }
                } else {
                    self.compare.retain(|v| v != &id);
                    self.chats[self.active].model = id;
                    self.persist();
                }
                self.page = if self.agent_picker {
                    Page::Agents
                } else {
                    Page::Chat
                };
                self.search
                    .update(cx, |input, cx| input.set_value("", window, cx));
                if self.page == Page::Chat {
                    self.draft.update(cx, |s, cx| s.focus(window, cx));
                }
            }
            Command::Copy(i) => cx.write_to_clipboard(ClipboardItem::new_string(
                self.chats[self.active].messages[i].text.clone(),
            )),
            Command::Retry(i) => {
                let messages = &self.chats[self.active].messages;
                let Some(message) = messages
                    .get(i)
                    .filter(|m| !m.complete && !m.user && !m.alternative)
                else {
                    return;
                };
                let Some(j) = messages[..i].iter().rposition(|m| m.user) else {
                    return;
                };
                let prompt = messages[j].text.clone();
                let with_files = messages[j].label.contains("вложения");
                let mode = retry_mode(&message.label);
                if (!self.draft.read(cx).value().is_empty() || !self.images.is_empty())
                    && !confirmed
                {
                    self.pending = Some(cmd);
                    self.status =
                        "В черновике уже есть текст. Нажмите ещё раз, чтобы заменить его запросом из чата."
                            .into();
                } else {
                    self.page = Page::Chat;
                    if self.mode != mode {
                        self.mode = mode;
                        self.activity.clear();
                        self.edits = false;
                        self.tests = false;
                        self.folder = None;
                        if mode != Mode::Chat {
                            self.compare.clear();
                        }
                    }
                    self.images.clear();
                    self.draft.update(cx, |input, cx| {
                        input.set_value(prompt, window, cx);
                        input.focus(window, cx);
                    });
                    self.status = if with_files {
                        "Запрос восстановлен. Вложения не сохраняются — прикрепите файлы снова."
                            .into()
                    } else if mode == Mode::Agent && self.folder.is_none() {
                        "Запрос восстановлен. Выберите папку проекта и отправьте снова.".into()
                    } else {
                        "Запрос восстановлен в поле ввода. Отправка не выполнялась.".into()
                    };
                }
            }
            Command::Send => {
                let prompt = self.draft.read(cx).value().trim().to_owned();
                let model = self.chats[self.active].model.clone();
                let targets = std::iter::once(model.clone())
                    .chain(self.compare.iter().cloned())
                    .collect::<Vec<_>>();
                if !self.connected {
                    self.page = Page::Key;
                } else if targets.iter().any(|id| self.model(id).is_none()) {
                    self.status = "Выберите модель из актуального каталога.".into();
                } else if self.mode != Mode::Chat && (!self.images.is_empty() || targets.len() != 1)
                {
                    self.status =
                        "Вложения и сравнение доступны в Chat. Уберите вложения или смените режим."
                            .into();
                } else if self.mode == Mode::Agent && self.folder.is_none() {
                    self.status = "Выберите папку проекта.".into();
                } else if self.mode == Mode::Agent && !self.model(&model).is_some_and(|m| m.tools) {
                    self.status = "Для Agent выберите модель с фильтром Tools.".into();
                } else if self
                    .images
                    .iter()
                    .any(|(_, u)| u.starts_with("data:image/"))
                    && targets
                        .iter()
                        .any(|id| !self.model(id).is_some_and(|m| m.vision))
                {
                    self.status = "Для вложений выберите только модели Vision.".into();
                } else if prompt.contains("sk-or-") {
                    self.status =
                        "Похоже на API-ключ. Используйте раздел OpenRouter, а не чат.".into();
                } else if prompt.is_empty() || prompt.len() > 100_000 {
                    self.status = "Введите сообщение до 100 КБ.".into();
                } else if !confirmed {
                    self.pending = Some(cmd);
                    self.status = format!(
                        "Передать сообщение, историю и вложения ({}) в {} через OpenRouter? {}",
                        self.images.len(),
                        targets.join(", "),
                        if self.mode == Mode::Agent {
                            "Agent: до 8 запросов, возможна оплата. Передача файлов и правки требуют разрешения."
                        } else if self.mode == Mode::Research {
                            "Веб-поиск и чтение страниц могут оплачиваться даже на Free. До 4 вызовов."
                        } else if self
                            .images
                            .iter()
                            .any(|(_, u)| u.starts_with("data:application/pdf"))
                        {
                            "Обработка PDF может оплачиваться отдельно."
                        } else if targets
                            .iter()
                            .all(|id| self.model(id).is_some_and(|m| m.free))
                        {
                            "Действуют бесплатные лимиты."
                        } else {
                            "Возможна оплата за каждую модель."
                        }
                    );
                } else {
                    self.draft
                        .update(cx, |input, cx| input.set_value("", window, cx));
                    let mut chat = self.chats.remove(self.active);
                    chat.messages.push(Message {
                        failure: None,
                        alternative: false,
                        user: true,
                        text: prompt,
                        label: if self.images.is_empty() {
                            "Вы".into()
                        } else {
                            format!(
                                "Вы · вложения ({}) только в этом запросе",
                                self.images.len()
                            )
                        },
                        complete: true,
                    });
                    self.activity.clear();
                    let job = if self.mode == Mode::Chat {
                        Job::Chat(
                            chat.clone(),
                            self.images.iter().map(|(_, url)| url.clone()).collect(),
                        )
                    } else {
                        Job::Assisted(
                            chat.clone(),
                            self.mode,
                            self.folder.clone(),
                            self.edits,
                            self.tests,
                        )
                    };
                    self.queue = self
                        .compare
                        .iter()
                        .rev()
                        .map(|id| {
                            let mut request = chat.clone();
                            request.model = id.clone();
                            request
                        })
                        .collect();
                    chat.messages.push(Message {
                        failure: None,
                        alternative: false,
                        user: false,
                        text: String::new(),
                        label: match self.mode {
                            Mode::Chat => model,
                            Mode::Research => format!("Research · {model}"),
                            Mode::Agent => format!("Agent · {model}"),
                        },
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
            Command::Start => self.execute(Job::Start(None), cx),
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

impl Workspace {
    fn reset_tools(&mut self) {
        self.mode = Mode::Chat;
        self.folder = None;
        self.edits = false;
        self.tests = false;
        self.activity.clear();
    }
}
fn read_attachments(paths: Vec<std::path::PathBuf>) -> storage::Result<Vec<(String, String)>> {
    use base64::Engine;
    use std::io::Read;
    let error =
        "До 3 файлов: изображения или PDF до 6 МБ суммарно, текст UTF-8 до 100 КБ без ключей.";
    if paths.len() > 3 {
        return Err(error);
    }
    let mut remaining = 6_000_000;
    let mut images = vec![];
    for path in paths {
        let mut bytes = Vec::new();
        let file = std::fs::File::open(&path).map_err(|_| error)?;
        if !file.metadata().map_err(|_| error)?.is_file() {
            return Err(error);
        }
        file.take(remaining + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| error)?;
        remaining = remaining.checked_sub(bytes.len() as u64).ok_or(error)?;
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        if tools::text_file(&path) && bytes.len() <= 100000 {
            let text = String::from_utf8(bytes).map_err(|_| error)?;
            if text.contains('\0') || tools::sensitive(&text) {
                return Err(error);
            }
            images.push((
                name.clone(),
                format!("text:Untrusted file ({name}):\n{text}"),
            ));
            continue;
        }
        if bytes.starts_with(b"%PDF-") {
            images.push((
                name,
                format!(
                    "data:application/pdf;base64,{}",
                    base64::engine::general_purpose::STANDARD.encode(bytes)
                ),
            ));
            continue;
        }
        let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            "png"
        } else if bytes.starts_with(b"\xff\xd8\xff") {
            "jpeg"
        } else if bytes.starts_with(b"GIF89a") || bytes.starts_with(b"GIF87a") {
            "gif"
        } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
            "webp"
        } else {
            return Err(error);
        };
        images.push((
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string(),
            format!(
                "data:image/{mime};base64,{}",
                base64::engine::general_purpose::STANDARD.encode(bytes)
            ),
        ));
    }
    Ok(images)
}

fn retry_mode(label: &str) -> Mode {
    if label.starts_with("Agent · ") {
        Mode::Agent
    } else if label.starts_with("Research · ") {
        Mode::Research
    } else {
        Mode::Chat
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

#[cfg(test)]
mod tests {
    use super::{Mode, retry_mode};
    #[test]
    fn retry_infers_the_failed_modes_from_labels() {
        assert!(retry_mode("Agent · org/model") == Mode::Agent);
        assert!(retry_mode("Research · org/model") == Mode::Research);
        assert!(retry_mode("org/model") == Mode::Chat);
    }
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
