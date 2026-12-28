import SwiftUI
import UIKit

@main
struct WorkspaceApp: App {
    @StateObject private var chats = Chats()
    @Environment(\.scenePhase) private var phase
    @State private var tab = 0

    var body: some Scene {
        WindowGroup {
            TabView(selection: $tab) {
                ChatList(tab: $tab)
                    .tabItem { Label("Чаты", systemImage: "bubble.left.and.bubble.right") }.tag(0)
                ComputerView()
                    .tabItem { Label("Мой ПК", systemImage: "desktopcomputer") }.tag(1)
                SettingsView(tab: $tab)
                    .tabItem { Label("Настройки", systemImage: "gearshape") }.tag(2)
            }
            .environmentObject(chats)
            .tint(.white)
            .preferredColorScheme(.dark)
            .alert("Workspace", isPresented: Binding(
                get: { chats.error != nil }, set: { if !$0 { chats.error = nil } }
            )) { Button("Закрыть") { chats.error = nil } } message: { Text(chats.error ?? "") }
            .onChange(of: phase) { _, value in if value != .active { chats.save() } }
        }
    }
}

struct Primary: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.headline).frame(maxWidth: .infinity).frame(minHeight: 54)
            .foregroundStyle(.black).background(.white, in: RoundedRectangle(cornerRadius: 16))
            .opacity(configuration.isPressed ? 0.65 : 1)
    }
}

struct ChatList: View {
    @EnvironmentObject private var chats: Chats
    @Binding var tab: Int
    @State private var path: [UUID] = []
    @State private var search = ""

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if chats.items.isEmpty {
                    VStack(alignment: .leading, spacing: 18) {
                        Image("Mark").resizable().frame(width: 68, height: 68).clipShape(.rect(cornerRadius: 18))
                        Text("Чат без компьютера").font(.title.bold())
                        Text("iPhone отправляет сообщения прямо в OpenRouter. История хранится на этом устройстве.")
                            .foregroundStyle(.secondary)
                    }.padding(.vertical, 24).listRowBackground(Color.clear)
                }
                ForEach(chats.items.sorted { $0.updated > $1.updated }.filter { chat in
                    search.isEmpty || chat.messages.contains { $0.text.localizedCaseInsensitiveContains(search) }
                }) { chat in
                    NavigationLink(value: chat.id) {
                        VStack(alignment: .leading, spacing: 7) {
                            Text(chat.title).font(.headline).lineLimit(1)
                            Text(chat.messages.last?.text ?? chat.draft).lineLimit(2).foregroundStyle(.secondary)
                            HStack {
                                Text(chat.model.label)
                                Spacer()
                                Text(chat.updated, style: .relative)
                            }.font(.caption).foregroundStyle(.secondary)
                        }.padding(.vertical, 7)
                    }
                    .swipeActions {
                        if chats.running != chat.id {
                            Button("Удалить", role: .destructive) {
                                chats.items.removeAll { $0.id == chat.id }
                                chats.save()
                            }
                        }
                    }
                }
            }
            .navigationTitle("Workspace")
            .searchable(text: $search, prompt: "Поиск по сообщениям")
            .navigationDestination(for: UUID.self) { id in
                if let index = chats.items.firstIndex(where: { $0.id == id }) {
                    ConversationView(chat: $chats.items[index])
                }
            }
            .safeAreaInset(edge: .bottom) {
                Button {
                    guard chats.connected else { tab = 2; return }
                    let chat = Chat()
                    chats.items.append(chat)
                    path.append(chat.id)
                } label: {
                    Label(chats.connected ? "Новый чат" : "Подключить OpenRouter",
                          systemImage: chats.connected ? "square.and.pencil" : "key")
                }.buttonStyle(Primary()).padding()
            }
        }
    }
}

struct ModelList: View {
    @Binding var selected: Model
    @Environment(\.dismiss) private var dismiss
    @State private var rows: [RouterEntry] = []
    @State private var query = ""
    @State private var freeOnly = false
    @State private var failed = false
    private func load() async {
        failed = false
        do { rows = try await Router.catalog() } catch { failed = true }
    }
    var body: some View {
        NavigationStack {
            List {
                Toggle("Только бесплатные", isOn: $freeOnly)
                if failed { Button("Ошибка загрузки · повторить") { Task { await load() } } }
                else if rows.isEmpty { ProgressView() }
                ForEach(rows.filter { row in
                    (!freeOnly || row.free) && (query.isEmpty || (row.name + row.id).localizedCaseInsensitiveContains(query))
                }) { row in
                    Button {
                        selected = Model(rawValue: row.id)
                        dismiss()
                    } label: {
                        VStack(alignment: .leading, spacing: 5) {
                            Text((selected.id == row.id ? "✓ " : "") + row.name).bold()
                            Text(row.id).font(.caption).foregroundStyle(.secondary)
                            Text(row.cost).font(.caption)
                        }
                    }
                }
            }.navigationTitle("Модели · \(rows.count)")
                .searchable(text: $query, prompt: "Название или ID")
                .refreshable { await load() }
                .task { await load() }
                .toolbar { Button("Закрыть") { dismiss() } }
        }
    }
}

struct ConversationView: View {
    @EnvironmentObject private var chats: Chats
    @Binding var chat: Chat
    @State private var confirm = false
    @State private var picking = false
    @FocusState private var focused: Bool

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 20) {
                    if chat.messages.isEmpty {
                        Text("Чем могу помочь?").font(.largeTitle.bold()).padding(.top, 48)
                    }
                    ForEach(chat.messages) { message in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(message.user ? "Вы" : message.model.label).font(.caption.bold()).foregroundStyle(.secondary)
                            Text(verbatim: message.text).textSelection(.enabled)
                            if message.interrupted {
                                if chats.running == chat.id && message.id == chat.messages.last?.id { ProgressView() }
                                else { Text("Ответ прерван").font(.caption).foregroundStyle(.orange) }
                            }
                        }
                        .padding(message.user ? 15 : 0)
                        .background(message.user ? Color.white.opacity(0.09) : Color.clear, in: RoundedRectangle(cornerRadius: 18))
                        .frame(maxWidth: .infinity, alignment: message.user ? .trailing : .leading)
                        .contextMenu {
                            Button("Скопировать", systemImage: "doc.on.doc") { UIPasteboard.general.string = message.text }
                        }
                    }
                    Color.clear.frame(height: 1).id("end")
                }.padding(18)
            }
            .scrollDismissesKeyboard(.interactively)
            .defaultScrollAnchor(.bottom)
            .onChange(of: chat.messages.last?.text) { _, _ in reader.scrollTo("end", anchor: .bottom) }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Button { picking = true } label: { Label(chat.model.label, systemImage: "chevron.down").lineLimit(1) }
                .disabled(chats.running == chat.id)
            }
        }
        .sheet(isPresented: $picking) { ModelList(selected: $chat.model) }
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 9) {
                Text(!chats.connected ? "Подключите ключ в настройках" :
                        chat.model == .free ? "OpenRouter Free · действуют лимиты" : "Оплата с баланса OpenRouter")
                    .font(.caption).foregroundStyle(.secondary)
                HStack(alignment: .bottom) {
                    TextField("Сообщение", text: $chat.draft, axis: .vertical)
                        .lineLimit(1...6).focused($focused).padding(.vertical, 11)
                    if chats.running == chat.id {
                        Button { chats.stop() } label: { Image(systemName: "stop.circle.fill").font(.largeTitle) }
                            .accessibilityLabel("Остановить")
                    } else {
                        Button {
                            if chat.messages.isEmpty || chat.messages.last?.model != chat.model || chat.model != .free {
                                confirm = true
                            } else { chats.send(chat.id) }
                        } label: { Image(systemName: "arrow.up.circle.fill").font(.largeTitle) }
                        .accessibilityLabel("Отправить")
                        .disabled(!chats.connected || chats.running != nil || chat.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }.padding(10).padding(.leading, 6).background(.thinMaterial, in: RoundedRectangle(cornerRadius: 24))
            }.padding(.horizontal).padding(.bottom, 8).background(.ultraThinMaterial)
        }
        .confirmationDialog("Отправить историю через OpenRouter?", isPresented: $confirm, titleVisibility: .visible) {
            Button("Отправить · \(chat.model.label)") { chats.send(chat.id) }
        } message: {
            Text(chat.model == .free ? "OpenRouter выберет доступную бесплатную модель. Она получит историю чата." :
                    "Модель получит историю чата. Стоимость запроса спишется с баланса OpenRouter.")
        }
        .onAppear { focused = chat.messages.isEmpty }
        .onDisappear { chats.save() }
    }
}

struct SettingsView: View {
    @EnvironmentObject private var chats: Chats
    @Binding var tab: Int
    @State private var key = ""
    @State private var checking = false
    @State private var remove = false

    var body: some View {
        NavigationStack {
            Form {
                Section("OpenRouter") {
                    Label(chats.connected ? "Подключено" : "Нужен API-ключ", systemImage: chats.connected ? "checkmark.circle.fill" : "key")
                    Link("Создать API-ключ ↗", destination: URL(string: "https://openrouter.ai/settings/keys")!)
                    SecureField("sk-or-…", text: $key).textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button(checking ? "Проверка…" : chats.connected ? "Заменить ключ" : "Подключить") {
                        let value = key.trimmingCharacters(in: .whitespacesAndNewlines)
                        checking = true
                        Task {
                            defer { checking = false; key = "" }
                            do {
                                try await Router.validate(value)
                                try Credentials.set(value)
                                chats.connected = true
                                tab = 0
                            } catch { chats.error = error.localizedDescription }
                        }
                    }.disabled(key.isEmpty || checking || chats.running != nil)
                    if chats.connected {
                        Button("Удалить ключ с iPhone", role: .destructive) { remove = true }
                            .disabled(checking || chats.running != nil)
                    }
                }
                Section("Конфиденциальность") {
                    Text("Ключ хранится в Связке ключей этого iPhone. При проверке ключа сообщения не отправляются.")
                    Text("При отправке история выбранного чата передаётся OpenRouter и провайдеру модели. Чаты на ПК и на телефоне хранятся отдельно.")
                }
            }
            .navigationTitle("Настройки")
            .confirmationDialog("Удалить ключ с iPhone?", isPresented: $remove) {
                Button("Удалить", role: .destructive) {
                    do { try Credentials.set(nil); chats.connected = false }
                    catch { chats.error = error.localizedDescription }
                }
            }
        }
    }
}
