import SwiftUI

struct Message: Codable, Identifiable {
    var id = UUID()
    let user: Bool
    var text: String
    let model: Model
    var interrupted = false
}

struct Chat: Codable, Identifiable {
    var id = UUID()
    var model = Model.free
    var messages: [Message] = []
    var draft = ""
    var updated = Date()
    var title: String { String(messages.first?.text.prefix(64) ?? "Новый чат") }
}

@MainActor
final class Chats: ObservableObject {
    @Published var items: [Chat] = []
    @Published var connected = false
    @Published var error: String?
    @Published var running: UUID?
    private var task: Task<Void, Never>?
    private var writable = false
    private let file = URL.applicationSupportDirectory.appending(path: "chats.json")

    init() {
        do {
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            if FileManager.default.fileExists(atPath: file.path) {
                items = try JSONDecoder().decode([Chat].self, from: Data(contentsOf: file))
            }
            writable = true
            connected = try Credentials.read() != nil
        } catch { self.error = error.localizedDescription }
    }

    func save() {
        guard writable else { return }
        do {
            let safe = items.map { item in
                var copy = item
                if copy.draft.contains("sk-or-") { copy.draft = "" }
                return copy
            }
            try JSONEncoder().encode(safe).write(to: file, options: [.atomic, .completeFileProtection])
            var url = file
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try url.setResourceValues(values)
        } catch { self.error = "История не сохранена: " + error.localizedDescription }
    }

    func stop() { task?.cancel() }

    func send(_ id: UUID) {
        guard running == nil, connected, let index = items.firstIndex(where: { $0.id == id }) else { return }
        let text = items[index].draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        guard !text.contains("sk-or-") else {
            error = "Похоже на API-ключ. Введите его в настройках, а не в чате."
            return
        }
        let model = items[index].model
        items[index].draft = ""
        items[index].updated = Date()
        items[index].messages.append(Message(user: true, text: text, model: model))
        let history = items[index]
        let answer = Message(user: false, text: "", model: model, interrupted: true)
        items[index].messages.append(answer)
        running = id
        save()
        task = Task {
            defer { running = nil; task = nil; save() }
            do {
                try await Router.stream(history) { chunk in
                    guard let i = self.items.firstIndex(where: { $0.id == id }),
                          let j = self.items[i].messages.firstIndex(where: { $0.id == answer.id }) else { return }
                    self.items[i].messages[j].text += chunk
                }
                if let i = items.firstIndex(where: { $0.id == id }),
                   let j = items[i].messages.firstIndex(where: { $0.id == answer.id }) {
                    items[i].messages[j].interrupted = false
                }
            } catch {
                if !Task.isCancelled { self.error = error.localizedDescription }
            }
        }
    }
}
