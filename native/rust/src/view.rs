use super::*;
use gpui_component::input::Input;

const BG: u32 = 0x0b0b0e;
const PANEL: u32 = 0x151519;
const EDGE: u32 = 0x2b2b32;
const INK: u32 = 0xf6f6f7;
const MUTED: u32 = 0xa5a5ae;

fn logo(id: &str, side: f32) -> Div {
    use std::sync::{Arc, LazyLock};
    static LOGOS: LazyLock<std::collections::HashMap<&str, Arc<Image>>> = LazyLock::new(|| {
        let files: &[(&str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/logos.rs"));
        files
            .iter()
            .map(|&(key, bytes)| {
                (
                    key,
                    Arc::new(Image::from_bytes(ImageFormat::Png, bytes.to_vec())),
                )
            })
            .collect()
    });
    let (provider, model) = id
        .trim_start_matches('~')
        .split_once('/')
        .unwrap_or((id, ""));
    let key = match provider {
        "google" if model.starts_with("gemma") => "gemma",
        "meta-llama" => "meta",
        "bytedance-seed" => "bytedance",
        p => p,
    };
    let icon = div()
        .size(px(side))
        .flex_shrink_0()
        .flex()
        .justify_center()
        .items_center();
    if let Some(image) = LOGOS.get(key) {
        icon.child(img(image.clone()).size_full())
    } else {
        icon.rounded_lg()
            .bg(rgb(0x393650))
            .text_color(rgb(0xe1d9ff))
            .text_size(px(side * 0.46))
            .font_weight(FontWeight::SEMIBOLD)
            .child(key.chars().take(2).collect::<String>().to_uppercase())
    }
}

fn short_name(name: &str) -> &str {
    name.split_once(": ").map_or(name, |(_, title)| title)
}

fn col() -> Div {
    div().flex().flex_col().gap_3()
}
fn row() -> Div {
    div().flex().items_center().gap_2()
}
fn note(s: impl Into<SharedString>) -> Div {
    div()
        .text_size(px(13.))
        .text_color(rgb(MUTED))
        .child(s.into())
}
fn heading(s: impl Into<SharedString>) -> Div {
    div()
        .font_weight(FontWeight::SEMIBOLD)
        .text_size(px(26.))
        .child(s.into())
}
fn card() -> Div {
    col()
        .p_5()
        .bg(rgb(PANEL))
        .border_1()
        .border_color(rgb(EDGE))
        .rounded_xl()
        .flex_shrink_0()
}

fn button(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    cmd: Command,
    bright: bool,
    cx: &mut Context<Workspace>,
) -> Stateful<Div> {
    div()
        .id(id)
        .flex()
        .flex_shrink_0()
        .items_center()
        .justify_center()
        .h(px(39.))
        .px_3()
        .rounded_lg()
        .cursor_pointer()
        .bg(rgb(if bright { INK } else { 0x212126 }))
        .text_color(rgb(if bright { BG } else { INK }))
        .text_size(px(13.))
        .font_weight(FontWeight::MEDIUM)
        .hover(move |el| el.bg(rgb(if bright { 0xdddddf } else { 0x303038 })))
        .child(div().truncate().child(label.into()))
        .on_click(cx.listener(move |this, _, window, cx| this.command(cmd, window, cx)))
}

impl Workspace {
    fn sidebar(&self, cx: &mut Context<Self>) -> Div {
        let mut list = col()
            .gap_1()
            .id("history")
            .overflow_y_scroll()
            .min_h_0()
            .flex_1();
        for (i, c) in self.chats.iter().enumerate() {
            if c.messages.is_empty() || c.archived {
                continue;
            }
            let active = self.page == Page::Chat && self.active == i;
            list = list.child(
                button(("chat", i), c.title(), Command::Chat(i), false, cx)
                    .justify_start()
                    .flex_shrink_0()
                    .bg(rgb(if active { EDGE } else { 0x111114 })),
            );
        }
        let mut nav = col().gap_1();
        for (i, (name, cmd, active)) in [
            ("⌂    Главная", Command::Home, self.page == Page::Home),
            ("◇    Модели", Command::Catalog, self.page == Page::Catalog),
            (
                "▤    Общие чаты",
                Command::Panel("conversations"),
                matches!(self.page, Page::Shared | Page::Panel("conversations")),
            ),
            (
                "▷    Агенты",
                Command::Agents,
                matches!(self.page, Page::Agents | Page::Run),
            ),
            (
                "▣    Машины",
                Command::Panel("devices"),
                self.page == Page::Panel("devices"),
            ),
            (
                "$    Расходы",
                Command::Panel("usage"),
                self.page == Page::Panel("usage"),
            ),
            (
                "○    Уведомления",
                Command::Panel("notifications"),
                self.page == Page::Panel("notifications"),
            ),
            (
                "◎    Профиль",
                Command::Panel("profile"),
                self.page == Page::Panel("profile"),
            ),
        ]
        .into_iter()
        .enumerate()
        {
            nav = nav.child(
                button(("nav", i), name, cmd, false, cx)
                    .h(px(31.))
                    .justify_start()
                    .bg(rgb(if active { EDGE } else { 0x111114 })),
            );
        }
        col()
            .w(px(222.))
            .h_full()
            .flex_shrink_0()
            .p_4()
            .bg(rgb(0x111114))
            .border_r_1()
            .border_color(rgb(EDGE))
            .child(
                row().py_4().child(
                    div()
                        .text_size(px(23.))
                        .font_weight(FontWeight::BOLD)
                        .child("///  workspace"),
                ),
            )
            .child(button("new", "＋   Новый чат", Command::New, true, cx))
            .child(nav)
            .child(
                button(
                    "history-link",
                    "Чаты   /   Поиск и архив",
                    Command::History,
                    false,
                    cx,
                )
                .h(px(30.)),
            )
            .child(list)
            .child(button(
                "keys",
                if self.connected {
                    "OpenRouter   ·   подключён"
                } else {
                    "Подключить OpenRouter"
                },
                Command::Key,
                false,
                cx,
            ))
    }

    fn home(&self, cx: &mut Context<Self>) -> Div {
        let mut recent = col().flex_1().min_h_0().id("recent").overflow_y_scroll();
        for (i, c) in self
            .chats
            .iter()
            .enumerate()
            .filter(|(_, c)| !c.messages.is_empty() && !c.archived)
            .take(12)
        {
            recent = recent.child(
                button(
                    ("recent", i),
                    format!("{}    ·    {}", c.title(), c.model),
                    Command::Chat(i),
                    false,
                    cx,
                )
                .justify_start(),
            );
        }
        if self
            .chats
            .iter()
            .all(|c| c.messages.is_empty() || c.archived)
        {
            recent = recent.child(note("Здесь появятся ваши локальные чаты."));
        }
        col()
            .flex_1()
            .min_h_0()
            .gap_4()
            .child(
                row()
                    .justify_between()
                    .child(heading("Главная"))
                    .child(button(
                        "overview",
                        "Сводка за неделю  →",
                        Command::Panel("home"),
                        false,
                        cx,
                    )),
            )
            .child(
                card()
                    .gap_4()
                    .child(note("WORKSPACE    /    OPENROUTER"))
                    .child(heading("С чего начнём?"))
                    .child(note(self.catalog_status()))
                    .child(
                        row()
                            .child(button("begin", "Новый чат   ↗", Command::New, true, cx))
                            .child(button(
                                "browse",
                                "Выбрать модель   ▾",
                                Command::Catalog,
                                false,
                                cx,
                            ))
                            .child(button(
                                "tasks",
                                "Запустить агента",
                                Command::Agents,
                                false,
                                cx,
                            )),
                    ),
            )
            .child(
                row()
                    .child(
                        button(
                            "account",
                            if self.connected {
                                "Настройки ключа"
                            } else {
                                "Подключить OpenRouter"
                            },
                            Command::Key,
                            false,
                            cx,
                        )
                        .flex_1(),
                    )
                    .child(
                        button(
                            "phone",
                            "Чаты с телефона   →",
                            Command::Panel("conversations"),
                            false,
                            cx,
                        )
                        .flex_1(),
                    ),
            )
            .child(note("НЕДАВНИЕ   /   НА ЭТОМ ПК").mt_3())
            .child(recent)
    }

    fn history(&self, cx: &mut Context<Self>) -> Div {
        let q = self.history_search.read(cx).value().to_lowercase();
        let mut list = col().flex_1().min_h_0().id("all-chats").overflow_y_scroll();
        for (i, c) in self.chats.iter().enumerate() {
            if c.archived != self.archived
                || c.messages.is_empty()
                || !c
                    .messages
                    .iter()
                    .any(|m| m.text.to_lowercase().contains(&q))
            {
                continue;
            }
            list = list.child(
                button(
                    ("local", i),
                    format!("{}   ·   {}", c.title(), c.model),
                    Command::Chat(i),
                    false,
                    cx,
                )
                .justify_start(),
            );
        }
        col()
            .flex_1()
            .min_h_0()
            .child(
                row()
                    .justify_between()
                    .child(heading(if self.archived {
                        "Архив"
                    } else {
                        "Чаты на этом ПК"
                    }))
                    .child(button(
                        "switch",
                        if self.archived {
                            "Активные"
                        } else {
                            "Архив"
                        },
                        Command::ShowArchive,
                        false,
                        cx,
                    )),
            )
            .child(Input::new(&self.history_search))
            .child(list)
    }

    fn catalog_status(&self) -> String {
        if self.catalog_busy {
            "Обновляю каталог OpenRouter…".into()
        } else if self.catalog_error {
            format!(
                "Нет связи с OpenRouter. В памяти: {}. Нажмите «Обновить».",
                self.models.len()
            )
        } else {
            format!(
                "{} моделей   ·   {} бесплатных   ·   OpenRouter",
                self.models.len(),
                self.models.iter().filter(|m| m.free).count()
            )
        }
    }

    fn catalog(&self, cx: &mut Context<Self>) -> Div {
        let q = self.search.read(cx).value().trim().to_lowercase();
        let mut filters = row();
        for (i, title) in ["Все", "Free", "Vision", "★", "Tools"].iter().enumerate() {
            filters = filters.child(
                button(
                    ("filter", i),
                    *title,
                    Command::Filter(i as u8),
                    self.filter == i as u8,
                    cx,
                )
                .px_2()
                .h(px(27.)),
            );
        }
        let mut indices = Vec::with_capacity(self.models.len());
        for (i, m) in self.models.iter().enumerate() {
            if !(match self.filter {
                1 => m.free,
                2 => m.vision,
                3 => self.favorites.contains(&m.id),
                4 => m.tools,
                _ => true,
            }) || !m.search.contains(&q)
            {
                continue;
            }
            indices.push(i);
        }
        let count = indices.len();
        let list = uniform_list(
            "model-list",
            count,
            cx.processor(move |this, range: std::ops::Range<usize>, _, cx| {
                range
                    .map(|position| {
                        let i = indices[position];
                        let m = &this.models[i];
                        let selected =
                            this.chats[this.active].model == m.id || this.compare.contains(&m.id);
                        let favorite = this.favorites.contains(&m.id);
                        row()
                            .h(px(54.))
                            .w_full()
                            .gap_1()
                            .child(
                                row()
                                    .id(("choose", i))
                                    .h(px(50.))
                                    .rounded_lg()
                                    .px_2()
                                    .gap_3()
                                    .min_w_0()
                                    .flex_1()
                                    .bg(rgb(if selected { 0x303037 } else { 0x19191e }))
                                    .hover(|e| e.bg(rgb(0x34343a)))
                                    .cursor_pointer()
                                    .child(logo(&m.id, 28.))
                                    .child(
                                        div()
                                            .min_w_0()
                                            .flex_1()
                                            .truncate()
                                            .font_weight(FontWeight::MEDIUM)
                                            .child(short_name(&m.name).to_owned()),
                                    )
                                    .when(m.free, |e| {
                                        e.child(note("Free").text_color(rgb(0x92dcb1)))
                                    })
                                    .when(selected, |e| e.child("✓"))
                                    .on_click(cx.listener(move |this, _, window, cx| {
                                        this.command(Command::Model(i), window, cx)
                                    })),
                            )
                            .child(
                                button(
                                    ("star", i),
                                    if favorite { "★" } else { "☆" },
                                    Command::Favorite(i),
                                    false,
                                    cx,
                                )
                                .w(px(32.))
                                .px_0()
                                .text_size(px(19.))
                                .bg(rgb(0x19191e))
                                .text_color(rgb(if favorite { INK } else { MUTED })),
                            )
                    })
                    .collect::<Vec<_>>()
            }),
        )
        .track_scroll(self.model_scroll.clone())
        .flex_1()
        .min_h_0()
        .w_full();
        col()
            .absolute()
            .left_0()
            .bottom_0()
            .w(px(430.))
            .max_w_full()
            .max_h_full()
            .h(px(104. + 54. * count.clamp(1, 6) as f32))
            .p_3()
            .gap_2()
            .rounded_xl()
            .bg(rgb(0x19191e))
            .border_1()
            .border_color(rgb(0x393940))
            .shadow_lg()
            .occlude()
            .child(
                row()
                    .child(div().flex_1().child(Input::new(&self.search)))
                    .child(
                        button("close-list", "×", Command::Back, false, cx)
                            .h(px(32.))
                            .text_lg(),
                    ),
            )
            .child(
                filters
                    .child(div().flex_1())
                    .child(note(if self.catalog_busy {
                        "…".into()
                    } else {
                        count.to_string()
                    }))
                    .child(
                        button("refresh-models", "↻", Command::Reload, false, cx)
                            .h(px(27.))
                            .text_lg(),
                    ),
            )
            .when(count == 0, |e| {
                e.child(
                    note(if self.catalog_busy {
                        "Загрузка…"
                    } else if self.catalog_error {
                        "Нет связи с OpenRouter"
                    } else {
                        "Ничего не найдено"
                    })
                    .p_2(),
                )
            })
            .when(count > 0, |e| e.child(list))
    }

    fn dashboard(&self, name: &'static str, cx: &mut Context<Self>) -> Div {
        let p = &self.panel;
        let title = match name {
            "devices" => "Машины",
            "usage" => "Расходы",
            "profile" => "Профиль",
            "notifications" => "Уведомления",
            "home" => "Сводка за неделю",
            "conversation" => "Общий чат",
            _ => "Общие чаты",
        };
        let mut body = col()
            .flex_1()
            .min_h_0()
            .id(("panel", name.len()))
            .overflow_y_scroll();
        let money = |v: &Value| format!("${:.4}", v.as_f64().unwrap_or_default() / 1e6);
        let rows = |a: &Value| a.as_array().cloned().unwrap_or_default();
        if name == "usage" {
            let mut periods = row();
            for (i, s) in ["Сегодня", "7 дней", "30 дней", "Всё время"]
                .iter()
                .enumerate()
            {
                periods = periods.child(button(
                    ("period", i),
                    *s,
                    Command::Period(i),
                    i == self.period,
                    cx,
                ));
            }
            body = body
                .child(periods)
                .child(note(
                    "Здесь расходы сервера. Прямые запросы Windows учитывает OpenRouter.",
                ))
                .child(button(
                    "credits",
                    "Расходы ключа Windows",
                    Command::Panel("credits"),
                    false,
                    cx,
                ));
        }
        if !p.is_null() {
            match name {
                "home" => {
                    let c = &p["counts"];
                    body = body.child(
                        card()
                            .child(heading(format!(
                                "{} активных   ·   {} ждут решения",
                                c["active"], c["awaitingApproval"]
                            )))
                            .child(note(format!(
                                "Расходы сервера: {}   ·   Новых уведомлений: {}",
                                money(&p["spend"]["totalMicros"]),
                                c["unreadNotifications"]
                            )))
                            .child(button(
                                "all-agents",
                                "Перейти к агентам",
                                Command::Agents,
                                false,
                                cx,
                            )),
                    );
                    for r in rows(&p["recentRuns"]) {
                        body = body.child(
                            card()
                                .child(field(&r, "title"))
                                .child(note(field(&r, "status"))),
                        );
                    }
                }
                "devices" => {
                    body=body.child(card().child("Этот компьютер   ·   Windows").child(note("Локальный сервер 127.0.0.1:8788   ·   Аренда отключена в режиме OpenRouter."))
                    .child(button("pair","Подключить свой ПК",Command::Pair,false,cx)));
                    if rows(p).is_empty() {
                        body = body.child(note("Другие устройства не подключены."));
                    }
                    for (i, d) in rows(p).iter().enumerate() {
                        body = body.child(
                            card()
                                .child(field(d, "name"))
                                .child(note(format!(
                                    "{}   ·   {}   ·   {}",
                                    field(d, "platform"),
                                    field(d, "status"),
                                    field(d, "lastSeenAt")
                                )))
                                .child(note(field(&d["telemetry"], "cpuModel")))
                                .child(button(
                                    ("revoke", i),
                                    "Отозвать доступ",
                                    Command::Revoke(i),
                                    false,
                                    cx,
                                )),
                        );
                    }
                }
                "pair" => {
                    body=body.child(card().child(heading(field(p,"code"))).child(note("Введите этот код в workspace-agent на втором ПК. Срок действия — 3 минуты."))
                    .child(note(format!("{}   ·   {}",field(p,"status"),field(p,"name"))))
                    .child(button("check-pair","Проверить подключение",Command::CheckPair,false,cx))
                    .when(p["status"]=="claimed",|el|el.child(button("confirm-pair","Подтвердить устройство",Command::ConfirmPair,true,cx))));
                }
                "usage" => {
                    body = body.child(
                        card()
                            .child(heading(format!(
                                "{}   ·   тестовый баланс",
                                money(&p["balance"]["availableMicros"])
                            )))
                            .child(note(format!(
                                "Списано: {}   ·   BYOK и справочные: {}   ·   Резерв: {}",
                                money(&p["totals"]["billableMicros"]),
                                money(&p["totals"]["referenceMicros"]),
                                money(&p["balance"]["reservedMicros"])
                            ))),
                    );
                    for e in rows(&p["entries"]) {
                        body = body.child(
                            row()
                                .justify_between()
                                .child(note(field(&e, "description")).flex_1())
                                .child(money(&e["amountMicros"])),
                        );
                    }
                }
                "credits" => {
                    body = body.child(
                        card()
                            .child(heading(format!("${}   ·   OpenRouter", p["usage"])))
                            .child(note(format!(
                                "Сегодня: ${}   ·   За месяц: ${}",
                                p["usage_daily"], p["usage_monthly"]
                            )))
                            .child(note(format!(
                                "Лимит: {}",
                                p["limit"]
                                    .as_f64()
                                    .map(|n| format!("${n}"))
                                    .unwrap_or("не задан".into())
                            ))),
                    );
                }
                "profile" => {
                    let a = &p["account"];
                    body = body.child(
                        card()
                            .child(heading(field(a, "name")))
                            .child(
                                row()
                                    .child(div().flex_1().child(Input::new(&self.profile_name)))
                                    .child(button(
                                        "rename",
                                        "Изменить имя",
                                        Command::Rename,
                                        false,
                                        cx,
                                    )),
                            )
                            .child(note(field(a, "email")))
                            .child(note(format!(
                                "Язык веб-версии: {}   ·   Лимит: {}",
                                field(a, "locale"),
                                money(&a["spendLimitMicros"])
                            )))
                            .child(button(
                                "manage",
                                "OpenRouter   /   Управление ключом Windows",
                                Command::Key,
                                true,
                                cx,
                            ))
                            .child(button(
                                "sessions",
                                "Сеансы сервера",
                                Command::Panel("sessions"),
                                false,
                                cx,
                            )),
                    );
                }
                "sessions" => {
                    for (i, s) in rows(&p["sessions"]).iter().enumerate() {
                        body = body.child(
                            card()
                                .child(field(s, "userAgent"))
                                .child(note(field(s, "lastSeenAt")))
                                .when(s["current"] == false, |el| {
                                    el.child(button(
                                        ("end", i),
                                        "Завершить сеанс",
                                        Command::EndSession(i),
                                        false,
                                        cx,
                                    ))
                                }),
                        );
                    }
                }
                "notifications" => {
                    body = body.child(note(format!("Непрочитанных: {}", p["unread"])));
                    for (i, n) in rows(&p["notifications"]).iter().enumerate() {
                        body = body.child(
                            card()
                                .child(field(n, "title"))
                                .child(note(field(n, "body")))
                                .when(n["readAt"].is_null(), |el| {
                                    el.child(button(
                                        ("read", i),
                                        "Прочитано",
                                        Command::Read(i),
                                        false,
                                        cx,
                                    ))
                                })
                                .when(n["runId"].is_string(), |el| {
                                    el.child(button(
                                        ("related", i),
                                        "К задаче",
                                        Command::Related(i),
                                        false,
                                        cx,
                                    ))
                                }),
                        );
                    }
                }
                "conversation" => {
                    body = body.child(heading(field(&p["conversation"], "title")));
                    body=body.child(note("Копия доступна в веб-версии и на телефоне. Для ответа с ключом Windows скопируйте последнюю текстовую ветку."))
                        .child(button("import","Продолжить в приватной копии",Command::Import,false,cx));
                    for m in rows(&p["messages"]) {
                        body = body.child(
                            card()
                                .child(note(if m["role"] == "user" {
                                    "Вы".into()
                                } else {
                                    field(&m, "modelId")
                                }))
                                .child(field(&m, "content")),
                        );
                    }
                }
                _ => {
                    body=body.child(note("Чаты сервера с телефона и веб-версии. Приватные чаты Windows остаются на этом ПК."));
                    if rows(&p["conversations"]).is_empty() {
                        body = body.child(note("Здесь пока нет чатов."));
                    }
                    for (i, c) in rows(&p["conversations"]).iter().enumerate() {
                        body = body.child(
                            button(
                                ("shared", i),
                                format!("{}   ·   {}", field(c, "title"), field(c, "modelId")),
                                Command::Shared(i),
                                false,
                                cx,
                            )
                            .justify_start(),
                        );
                    }
                }
            }
        }
        let back = match name {
            "conversation" => Some("conversations"),
            "pair" => Some("devices"),
            "sessions" => Some("profile"),
            "credits" => Some("usage"),
            _ => None,
        };
        col()
            .flex_1()
            .min_h_0()
            .child(
                row()
                    .justify_between()
                    .child(heading(match name {
                        "pair" => "Подключение ПК",
                        "sessions" => "Сеансы",
                        "credits" => "Расходы ключа",
                        _ => title,
                    }))
                    .child(button(
                        "panel-refresh",
                        if back.is_some() {
                            "← Назад"
                        } else {
                            "Обновить"
                        },
                        Command::Panel(back.unwrap_or(name)),
                        false,
                        cx,
                    )),
            )
            .child(body)
    }

    fn settings(&self, cx: &mut Context<Self>) -> Div {
        let mut box_=card()
            .child(heading("OpenRouter"))
            .child(note("Ваш ключ хранится в диспетчере учётных данных Windows. Проверка обращается только к OpenRouter, без отправки запроса модели."))
            .child(div().id("key-link").cursor_pointer().text_sm().child("Создать ключ на openrouter.ai   ↗")
                .on_click(|_,_,cx|cx.open_url("https://openrouter.ai/settings/keys")))
            .child(div().capture_key_down(|ev,_,cx| {
                let k=&ev.keystroke;
                if (k.modifiers.control && matches!(k.key.as_str(),"c"|"x"|"insert"))
                    || (k.modifiers.shift && k.key=="delete") { cx.stop_propagation(); }
            }).child(Input::new(&self.secret).disabled(self.cancel.is_some())))
            .child(button("save",if self.connected {"Проверить и заменить ключ"} else {"Проверить и подключить"},Command::Save,true,cx));
        if self.connected {
            box_ = box_.child(button(
                "remove",
                "Удалить ключ с ПК",
                Command::Remove,
                false,
                cx,
            ));
        }
        col().flex_1().justify_center().items_center()
            .child(col().max_w(px(535.)).w_full().child(box_)
                .child(note("История чатов зашифрована для вашего профиля Windows. Она не синхронизируется с веб-версией или телефоном."))
                .child(button("back","К чатам",Command::Back,false,cx)))
    }

    fn chat(&self, cx: &mut Context<Self>) -> Div {
        let chat = &self.chats[self.active];
        let name = self
            .model(&chat.model)
            .map_or(chat.model.as_str(), |m| m.name.as_str());
        let mut models = row().child(
            row()
                .id("selector")
                .h(px(38.))
                .px_2()
                .rounded_lg()
                .cursor_pointer()
                .hover(|e| e.bg(rgb(EDGE)))
                .min_w_0()
                .max_w(px(325.))
                .child(logo(&chat.model, 22.))
                .child(div().truncate().child(short_name(name).to_owned()))
                .child(note(if self.page == Page::Catalog {
                    "▴"
                } else {
                    "▾"
                }))
                .on_click(cx.listener(|this, _, w, cx| this.command(Command::Catalog, w, cx))),
        );
        if self.mode == Mode::Chat && self.compare.len() < 2 {
            models = models.child(button(
                "compare",
                "＋ Сравнить",
                Command::Compare,
                false,
                cx,
            ));
        }
        if !self.compare.is_empty() {
            models = models.child(button(
                "reset",
                "Сбросить",
                Command::ClearCompare,
                false,
                cx,
            ));
        }
        let mut top = row()
            .justify_between()
            .child(heading(chat.title()).truncate().flex_1());
        if let Some(r) = &self.review {
            return col()
                .flex_1()
                .min_h_0()
                .child(heading("Разрешение агента"))
                .child(note(format!(
                    "{}   ·   {}",
                    self.folder
                        .as_deref()
                        .unwrap_or(std::path::Path::new(""))
                        .display(),
                    chat.model
                )))
                .child(
                    div()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(r.title.clone()),
                )
                .child(
                    div()
                        .id("tool-preview")
                        .flex_1()
                        .min_h_0()
                        .bg(rgb(PANEL))
                        .p_3()
                        .rounded_lg()
                        .overflow_y_scroll()
                        .font_family("Consolas")
                        .text_size(px(14.))
                        .whitespace_normal()
                        .child(r.preview.clone()),
                )
                .child(
                    row()
                        .child(button(
                            "allow-once",
                            r.action,
                            Command::Review(true),
                            true,
                            cx,
                        ))
                        .child(button(
                            "decline-once",
                            "Отклонить",
                            Command::Review(false),
                            false,
                            cx,
                        ))
                        .child(button(
                            "relay",
                            if self.relay.is_some() {
                                "Ожидание…"
                            } else {
                                "На телефон"
                            },
                            Command::Relay,
                            false,
                            cx,
                        ))
                        .child(button("abort-agent", "Стоп", Command::Stop, false, cx)),
                );
        }
        let mut modes = row().gap_1();
        for (i, (name, mode)) in [
            ("Chat", Mode::Chat),
            ("Research", Mode::Research),
            ("Agent", Mode::Agent),
        ]
        .into_iter()
        .enumerate()
        {
            modes = modes.child(
                button(
                    ("mode", i),
                    name,
                    Command::Mode(mode),
                    self.mode == mode,
                    cx,
                )
                .h(px(30.))
                .px_2(),
            );
        }
        if self.mode == Mode::Agent {
            modes = modes
                .child(div().flex_1())
                .child(
                    button(
                        "edit-permission",
                        if self.edits {
                            "✓ Правки"
                        } else {
                            "Правки"
                        },
                        Command::EditTools,
                        self.edits,
                        cx,
                    )
                    .h(px(30.)),
                )
                .child(
                    button(
                        "test-permission",
                        if self.tests { "✓ Node" } else { "Node" },
                        Command::TestTools,
                        self.tests,
                        cx,
                    )
                    .h(px(30.)),
                );
        }
        if !chat.messages.is_empty() {
            top = top
                .child(button("share", "На телефон", Command::Share, false, cx))
                .child(button(
                    "archive",
                    if chat.archived {
                        "Из архива"
                    } else {
                        "В архив"
                    },
                    Command::Archive,
                    false,
                    cx,
                ))
                .child(button("del", "Удалить", Command::Delete, false, cx));
        }
        let mut body = col()
            .flex_1()
            .min_h_0()
            .id("conversation")
            .overflow_y_scroll()
            .track_scroll(&self.scroll);
        if chat.messages.is_empty() && self.page != Page::Catalog {
            body = body
                .justify_center()
                .items_center()
                .child(
                    div()
                        .text_size(px(40.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(match self.mode {
                            Mode::Chat => "Чем могу помочь?",
                            Mode::Research => "Что исследовать?",
                            Mode::Agent => "Задача по проекту",
                        }),
                )
                .child(note(match self.mode {
                    Mode::Chat => "Текст, код, изображения и PDF",
                    Mode::Research => "Поиск и чтение страниц через OpenRouter · возможна оплата",
                    Mode::Agent => {
                        "Новые файлы — с подтверждением · «Правки» — для изменения существующих"
                    }
                }));
        }
        for (i, m) in chat.messages.iter().enumerate() {
            let mut message = card()
                .bg(rgb(if m.user { PANEL } else { BG }))
                .child(
                    row()
                        .justify_between()
                        .child(note(m.label.clone()).flex_1().truncate())
                        .when(m.user, |el| {
                            el.child(
                                button(
                                    ("branch", i),
                                    "Изменить в новой ветке",
                                    Command::Branch(i),
                                    false,
                                    cx,
                                )
                                .h(px(27.)),
                            )
                        })
                        .when(!m.text.is_empty(), |el| {
                            el.child(
                                button(("copy", i), "Копировать", Command::Copy(i), false, cx)
                                    .h(px(27.)),
                            )
                        }),
                )
                .when(!m.text.is_empty(), |el| {
                    el.child(
                        div()
                            .line_height(px(23.))
                            .whitespace_normal()
                            .child(m.text.clone()),
                    )
                });
            if !m.complete {
                message = message.child(if self.streaming && i + 1 == chat.messages.len() {
                    note("Получаю ответ…")
                } else {
                    let can_retry = !self.streaming
                        && !m.alternative
                        && chat.messages[..i].iter().any(|message| message.user);
                    row()
                        .child(
                            note(m.failure.clone().unwrap_or_else(|| {
                                "Ответ не завершён. Причина не сохранилась.".into()
                            }))
                            .whitespace_normal()
                            .text_color(rgb(0xf2c688))
                            .flex_1(),
                        )
                        .when(can_retry, |el| {
                            el.child(
                                button(
                                    ("retry", i),
                                    "Восстановить запрос",
                                    Command::Retry(i),
                                    false,
                                    cx,
                                )
                                .h(px(27.)),
                            )
                        })
                });
            }
            if m.alternative && m.complete {
                message = message.child(button(
                    ("use", i),
                    "Использовать этот ответ в истории",
                    Command::Use(i),
                    false,
                    cx,
                ));
            }
            body = body.child(message);
        }
        if !self.activity.is_empty() {
            body = body.child(
                note(self.activity.join("   →   "))
                    .whitespace_normal()
                    .flex_shrink_0(),
            );
        }
        let send = if self.streaming {
            button("stop", "Остановить", Command::Stop, true, cx)
        } else if !self.connected {
            button("connect", "Подключить ключ", Command::Key, true, cx)
        } else {
            button(
                "send",
                if self.pending == Some(Command::Send) {
                    "Подтвердить  ↑"
                } else {
                    "Отправить  ↑"
                },
                Command::Send,
                true,
                cx,
            )
        };
        col()
            .flex_1()
            .min_h_0()
            .child(top)
            .when(!self.compare.is_empty(), |el| {
                el.child(note(format!(
                    "Сравнение: {}   ·   В историю войдёт один ответ",
                    self.compare.join("  / ")
                )))
            })
            .child(
                div()
                    .relative()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_h_0()
                    .child(body)
                    .when(self.page == Page::Catalog, |el| {
                        el.child(div().absolute().inset_0().occlude().on_mouse_down(
                            MouseButton::Left,
                            cx.listener(|this, _, w, cx| this.command(Command::Back, w, cx)),
                        ))
                        .child(self.catalog(cx))
                    }),
            )
            .child(
                card()
                    .p_3()
                    .gap_2()
                    .child(modes)
                    .child(models)
                    .when(self.mode == Mode::Agent, |e| {
                        e.child(
                            row()
                                .child(
                                    button("folder", "Папка проекта", Command::Folder, false, cx)
                                        .h(px(30.)),
                                )
                                .child(
                                    note(
                                        self.folder
                                            .as_ref()
                                            .map_or("Не выбрана".into(), |f| {
                                                f.display().to_string()
                                            }),
                                    )
                                    .truncate()
                                    .flex_1(),
                                ),
                        )
                    })
                    .when(!self.images.is_empty(), |el| {
                        el.child(
                            note(
                                self.images
                                    .iter()
                                    .map(|(name, _)| name.as_str())
                                    .collect::<Vec<_>>()
                                    .join("  ·  "),
                            )
                            .truncate(),
                        )
                    })
                    .child(
                        div()
                            .when(self.page == Page::Catalog, |el| {
                                el.on_mouse_down(
                                    MouseButton::Left,
                                    cx.listener(|this, _, w, cx| {
                                        this.command(Command::Back, w, cx)
                                    }),
                                )
                            })
                            .child(
                                Input::new(&self.draft)
                                    .appearance(false)
                                    .disabled(self.streaming),
                            ),
                    )
                    .child(
                        row()
                            .justify_between()
                            .when(self.mode == Mode::Chat || !self.images.is_empty(), |e| {
                                e.child(button(
                                    "images",
                                    if self.images.is_empty() {
                                        "+ Файл"
                                    } else {
                                        "Убрать файлы"
                                    },
                                    Command::Attach,
                                    false,
                                    cx,
                                ))
                            })
                            .child(note(if self.mode == Mode::Research {
                                "Веб · до 4 вызовов · платные инструменты".to_string()
                            } else if self.mode == Mode::Agent
                                && !self.model(&chat.model).is_some_and(|m| m.tools)
                            {
                                "Выберите модель с фильтром Tools".to_string()
                            } else if self.model(&chat.model).is_some_and(|m| m.free)
                                && self.compare.is_empty()
                            {
                                "Free   /   лимиты провайдера".to_string()
                            } else {
                                self.model(&chat.model)
                                    .map_or("OpenRouter".to_string(), |m| m.details.clone())
                            }))
                            .child(send),
                    ),
            )
    }

    fn agents(&self, cx: &mut Context<Self>) -> Div {
        let mut list = col().flex_1().min_h_0().id("tasks").overflow_y_scroll();
        if let Some(runs) = self.runs.as_array() {
            if runs.is_empty() {
                list = list.child(note("Нет запусков."));
            }
            for (i, r) in runs.iter().enumerate() {
                list = list.child(
                    button(
                        ("run", i),
                        format!(
                            "{}   ·   {}   ·   {}",
                            field(r, "title"),
                            field(r, "status"),
                            field(r, "createdAt")
                        ),
                        Command::Run(i),
                        false,
                        cx,
                    )
                    .justify_start()
                    .flex_shrink_0(),
                );
            }
        }
        col().flex_1().min_h_0().child(row().justify_between().child(heading("Агенты")).child(button("reload","Обновить",Command::Agents,false,cx)))
            .child(card().child("reading-list   /   Исправить поиск по названию")
                .child(note("Демо не использует ИИ. Для выбора исправления с ИИ используется модель текущего чата и отдельный ключ веб-версии."))
                .child(note(self.chats[self.active].model.clone()))
                .child(row().child(button("run","Запустить демо",Command::Start,true,cx)).child(button("guided","С моделью",Command::Guided,false,cx)).child(button("choose-agent","Выбрать модель",Command::Catalog,false,cx))))
            .child(list)
    }

    fn detail(&self, cx: &mut Context<Self>) -> Div {
        let r = &self.snapshot["run"];
        let mut body = col()
            .flex_1()
            .min_h_0()
            .id("snapshot")
            .overflow_y_scroll()
            .child(heading(field(r, "title")))
            .child(note(format!(
                "{}   ·   {}   ·   {} с",
                field(r, "machineLabel"),
                field(r, "status"),
                r["elapsedMs"].as_u64().unwrap_or(0) / 1000
            )));
        if matches!(
            r["status"].as_str(),
            Some("queued" | "preparing" | "running" | "paused" | "awaiting_approval" | "pausing")
        ) {
            body = body.child(
                row()
                    .when(r["status"] == "running", |el| {
                        el.child(button(
                            "pause",
                            "Пауза",
                            Command::Control("pause"),
                            false,
                            cx,
                        ))
                    })
                    .when(r["status"] == "paused", |el| {
                        el.child(button(
                            "resume",
                            "Продолжить",
                            Command::Control("resume"),
                            false,
                            cx,
                        ))
                    })
                    .child(button(
                        "cancel",
                        "Отменить задачу",
                        Command::Control("cancel"),
                        false,
                        cx,
                    )),
            );
        }
        let a = &self.snapshot["activeApproval"];
        if a.is_object() {
            let p = &a["payload"];
            let command = p["argv"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(" ");
            body = body.child(
                card()
                    .child("Нужно разрешение")
                    .child(div().font_family("Consolas").child(command))
                    .child(note(format!(
                        "{}/{}   ·   до {}",
                        field(r, "projectName"),
                        field(p, "cwd"),
                        field(a, "expiresAt")
                    )))
                    .child(field(p, "reason"))
                    .child(note(field(p, "consequences")))
                    .child(
                        row()
                            .child(
                                button("allow", "Разрешить один раз", Command::Allow, false, cx)
                                    .flex_1(),
                            )
                            .child(button("deny", "Отклонить", Command::Deny, false, cx).flex_1()),
                    ),
            );
        }
        if let Some(summary) = r["result"]["summary"]
            .as_str()
            .or_else(|| r["error"].as_str())
        {
            body = body.child(card().child(summary.to_owned()));
        }
        if let Some(diff) = artifact(&self.snapshot, "diff") {
            body = body.child(
                card()
                    .font_family("Consolas")
                    .text_sm()
                    .child(diff.to_owned()),
            );
        }
        if artifact(&self.snapshot, "patch").is_some() {
            body = body.child(
                row()
                    .child(button(
                        "patch",
                        "Копировать патч",
                        Command::CopyPatch,
                        false,
                        cx,
                    ))
                    .child(button(
                        "save-patch",
                        "Сохранить",
                        Command::SavePatch,
                        false,
                        cx,
                    ))
                    .when(r["outcome"] == "tests_passed", |el| {
                        el.child(button(
                            "apply",
                            "Применить в копии",
                            Command::Control("apply"),
                            false,
                            cx,
                        ))
                    }),
            );
        }
        col()
            .flex_1()
            .min_h_0()
            .child(
                row()
                    .justify_between()
                    .child(button("tasks", "←  Все задачи", Command::Agents, false, cx))
                    .child(button(
                        "refresh",
                        "Обновить статус",
                        Command::Refresh,
                        true,
                        cx,
                    )),
            )
            .child(body)
    }
}

impl Render for Workspace {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let content = match self.page {
            Page::History => self.history(cx),
            Page::Home => self.home(cx),
            Page::Catalog => self.chat(cx),
            Page::Panel(name) => self.dashboard(name, cx),
            Page::Shared => self.dashboard("conversation", cx),
            Page::Chat => self.chat(cx),
            Page::Key => self.settings(cx),
            Page::Agents => self.agents(cx),
            Page::Run => self.detail(cx),
        };
        let mut center = col()
            .size_full()
            .max_w(px(990.))
            .min_w_0()
            .p_6()
            .child(content);
        if !self.status.is_empty() {
            center = center.child(note(self.status.clone()).text_color(rgb(0xf2c688)));
        } else if self.cancel.is_some() && !self.streaming {
            center = center.child(note("Подключение…"));
        }
        row()
            .size_full()
            .bg(rgb(BG))
            .text_color(rgb(INK))
            .font_family("Segoe UI")
            .text_size(px(15.))
            .capture_key_down(cx.listener(|this, ev: &KeyDownEvent, window, cx| {
                if this.page == Page::Catalog && ev.keystroke.key == "escape" {
                    cx.stop_propagation();
                    this.command(Command::Back, window, cx);
                    return;
                }
                if ev.keystroke.modifiers.control
                    && ev.keystroke.key == "enter"
                    && this.page == Page::Chat
                {
                    cx.stop_propagation();
                    if !ev.is_held {
                        this.command(Command::Send, window, cx);
                    }
                }
            }))
            .child(self.sidebar(cx))
            .child(
                row()
                    .h_full()
                    .flex_1()
                    .min_w_0()
                    .justify_center()
                    .child(center),
            )
    }
}
