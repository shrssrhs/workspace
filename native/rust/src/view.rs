use super::*;
use gpui_component::input::Input;

const BG: u32 = 0x0b0b0e;
const PANEL: u32 = 0x151519;
const EDGE: u32 = 0x2b2b32;
const INK: u32 = 0xf6f6f7;
const MUTED: u32 = 0xa5a5ae;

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
            if c.messages.is_empty() {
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
            .child(button("agents", "Агенты", Command::Agents, false, cx))
            .child(note("ИСТОРИЯ").mt_5().px_2())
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
            .child(note("Windows   /   Rust  ·  0.1").px_2())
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
        let mut models = row();
        for (i, (_, name)) in MODELS.iter().enumerate() {
            models = models.child(button(
                ("model", i),
                *name,
                Command::Model(i),
                chat.model == i,
                cx,
            ));
        }
        let mut top = row()
            .justify_between()
            .child(heading(chat.title()).truncate().flex_1());
        if !chat.messages.is_empty() {
            top = top.child(button("del", "Удалить", Command::Delete, false, cx));
        }
        let mut body = col()
            .flex_1()
            .min_h_0()
            .id("conversation")
            .overflow_y_scroll()
            .track_scroll(&self.scroll);
        if chat.messages.is_empty() {
            body = body
                .justify_center()
                .items_center()
                .child(
                    div()
                        .text_size(px(40.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .child("Чем могу помочь?"),
                )
                .child(note(
                    "Прямое подключение к OpenRouter   ·   без локального сервера",
                ));
        }
        for (i, m) in chat.messages.iter().enumerate() {
            let mut message = card()
                .bg(rgb(if m.user { PANEL } else { BG }))
                .child(row().justify_between().child(note(m.label.clone())).child(
                    button(("copy", i), "Копировать", Command::Copy(i), false, cx).h(px(27.)),
                ))
                .child(
                    div()
                        .line_height(px(23.))
                        .whitespace_normal()
                        .child(m.text.clone()),
                );
            if !m.complete {
                message = message.child(note(if self.streaming && i + 1 == chat.messages.len() {
                    "Получаю ответ…"
                } else {
                    "Ответ прерван"
                }));
            }
            body = body.child(message);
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
            .child(models)
            .child(body)
            .child(
                card()
                    .p_3()
                    .child(
                        Input::new(&self.draft)
                            .appearance(false)
                            .disabled(self.streaming),
                    )
                    .child(
                        row()
                            .justify_between()
                            .child(note(if chat.model == 0 {
                                "Free   /   действуют лимиты провайдера"
                            } else {
                                "Оплата с баланса OpenRouter"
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
                .child(note("Встроенный сценарий на локальном сервере :8788. Ключ из этого клиента не используется."))
                .child(button("run","Запустить демо",Command::Start,true,cx)))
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
                button("patch", "Копировать патч", Command::CopyPatch, false, cx).flex_shrink_0(),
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
