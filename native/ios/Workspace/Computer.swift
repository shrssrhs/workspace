import SwiftUI

private struct DesktopChat: Decodable, Identifiable {
    let id, title: String
}
private struct History: Decodable {
    struct Entry: Decodable, Identifiable {
        let id, role, content: String
        let error, modelLabel: String?
    }
    let messages: [Entry]
}
private struct Run: Decodable, Identifiable {
    struct Result: Decodable { let summary: String }
    let id, title, status: String
    let projectName, machineLabel, finishedAt, error: String?
    let elapsedMs: Int
    let result: Result?
}
private struct Approval: Decodable {
    struct Payload: Decodable {
        let argv: [String]
        let cwd: String
        let reason, consequences: String?
    }
    let id, operationHash, expiresAt: String
    let payload: Payload
}
private struct Snapshot: Decodable {
    struct Artifact: Decodable, Identifiable {
        let id, kind: String
        let content: String?
    }
    let run: Run
    let activeApproval: Approval?
    let artifacts: [Artifact]
}

// Separate cookie storage and transport: the iPhone OpenRouter key never goes to a PC.
private struct Desktop {
    private let origin: String
    private static let session = NoRedirect.session()

    init(_ address: String) throws {
        guard let url = URLComponents(string: address.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme == "https", url.port == 9443, let host = url.host?.lowercased(),
              host.hasSuffix(".ts.net"), url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, ["", "/"].contains(url.path),
              host.range(of: "^[a-z0-9.-]+$", options: .regularExpression) != nil else {
            throw Problem("Введите HTTPS-адрес из Workspace Phone с портом 9443.")
        }
        origin = "https://\(host):9443"
    }

    func call<T: Decodable>(_ path: String, _ body: [String: String]? = nil) async throws -> T {
        guard let url = URL(string: origin + "/api/" + path) else { throw Problem("Неверный адрес ПК.") }
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.setValue(origin, forHTTPHeaderField: "Origin")
        request.setValue("web", forHTTPHeaderField: "x-workspace-client")
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let (data, response) = try await Self.session.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            if (response as? HTTPURLResponse)?.statusCode == 409 {
                throw Problem("Решение устарело. Обновите задачу.")
            }
            throw Problem("Нет доступа. Проверьте Workspace Phone и аккаунт Tailscale.")
        }
        return try JSONDecoder().decode(T.self, from: data)
    }
}

struct ComputerView: View {
    @AppStorage("privateServer") private var saved = ""
    @State private var address = ""
    @State private var pc: Desktop?
    @State private var chats: [DesktopChat] = []
    @State private var runs: [Run] = []
    @State private var error = ""
    @State private var busy = false

    private func connect() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        struct Account: Decodable { struct User: Decodable { let id: String }; let account: User }
        struct Conversations: Decodable { let conversations: [DesktopChat] }
        struct Runs: Decodable { let runs: [Run] }
        do {
            let server = try Desktop(address)
            let _: Account = try await server.call("auth/me")
            let history: Conversations = try await server.call("conversations")
            let tasks: Runs = try await server.call("runs")
            chats = history.conversations
            runs = tasks.runs
            saved = address
            pc = server
            error = ""
        } catch { self.error = error.localizedDescription }
    }

    var body: some View {
        NavigationStack {
            List {
                if !error.isEmpty { Text(error).foregroundStyle(.orange) }
                if let pc {
                    Section("Агенты") {
                        if runs.isEmpty { Text("Нет запусков") }
                        ForEach(runs) { run in
                            NavigationLink { RunView(pc: pc, id: run.id) } label: {
                                VStack(alignment: .leading) {
                                    Text(run.title)
                                    Text(run.status == "awaiting_approval" ? "Нужно разрешение" : run.status)
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                    Section("История на ПК · только чтение") {
                        ForEach(chats) { chat in
                            NavigationLink(chat.title) { HistoryView(pc: pc, chat: chat) }
                        }
                    }
                    Button("Отключить ПК", role: .destructive) {
                        self.pc = nil
                        saved = ""
                        address = ""
                        chats = []
                        runs = []
                        error = ""
                    }.disabled(busy)
                } else {
                    Section("Необязательное подключение") {
                        Text("Запустите Workspace Phone на ПК. Войдите в Tailscale на обоих устройствах под одним аккаунтом. Вставьте адрес из окна на ПК.")
                        TextField("https://имя.сеть.ts.net:9443", text: $address)
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled().disabled(busy)
                        Button(busy ? "Подключение…" : "Подключить ПК") { Task { await connect() } }
                            .disabled(busy || address.isEmpty)
                    }
                }
            }
            .refreshable { if pc != nil { await connect() } }
            .navigationTitle("Мой ПК")
            .task {
                if !saved.isEmpty && pc == nil {
                    address = saved
                    await connect()
                }
            }
        }
    }
}

private struct HistoryView: View {
    let pc: Desktop
    let chat: DesktopChat
    @State private var history: History?
    @State private var error = ""
    var body: some View {
        List {
            if let history {
                ForEach(history.messages) { message in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(message.role == "user" ? "Вы" : message.modelLabel ?? "Ассистент").font(.caption)
                        Text(verbatim: message.error ?? message.content).textSelection(.enabled)
                    }
                }
            } else if !error.isEmpty { Text(error) } else { ProgressView() }
        }
        .navigationTitle(chat.title).navigationBarTitleDisplayMode(.inline)
        .task {
            do { history = try await pc.call("conversations/" + chat.id) }
            catch { self.error = error.localizedDescription }
        }
    }
}

private struct RunView: View {
    let pc: Desktop
    let id: String
    @State private var snapshot: Snapshot?
    @State private var error = ""
    @State private var deciding = false
    @State private var revision = 0

    private func resolve(_ approval: Approval, _ decision: String) {
        guard !deciding else { return }
        deciding = true
        Task {
            defer { deciding = false; revision += 1 }
            struct Resolution: Decodable { let snapshot: Snapshot }
            do {
                let result: Resolution = try await pc.call("runs/\(id)/approvals/\(approval.id)/decision", [
                    "decision": decision, "operationHash": approval.operationHash,
                    "idempotencyKey": approval.id + "-" + decision
                ])
                snapshot = result.snapshot
                error = ""
            } catch { self.error = error.localizedDescription }
        }
    }

    var body: some View {
        List {
            if !error.isEmpty { Text(error).foregroundStyle(.orange) }
            if let snapshot {
                let run = snapshot.run
                Section {
                    Text(String(format: "%02d:%02d", run.elapsedMs / 60000, run.elapsedMs / 1000 % 60))
                        .font(.system(size: 50, weight: .semibold)).monospacedDigit()
                    Text(run.machineLabel ?? "—")
                    Text(run.result?.summary ?? run.error ?? run.status)
                }
                if let approval = snapshot.activeApproval {
                    let payload = approval.payload
                    Section("Нужно разрешение") {
                        Text(payload.argv.joined(separator: " ")).font(.body.monospaced()).textSelection(.enabled)
                        Text("\(run.projectName ?? "")/\(payload.cwd)")
                        Text(payload.reason ?? "")
                        Text(payload.consequences ?? "").font(.footnote)
                        Text("До \(approval.expiresAt)").font(.caption)
                        Button("Разрешить один раз") { resolve(approval, "allow_once") }
                        Button("Отклонить") { resolve(approval, "deny") }
                    }.disabled(deciding || !error.isEmpty)
                }
                ForEach(snapshot.artifacts) { item in
                    if let text = item.content, item.kind == "diff" {
                        Text(verbatim: text).font(.caption.monospaced()).textSelection(.enabled)
                    }
                }
            } else if error.isEmpty { ProgressView() }
        }
        .navigationTitle(snapshot?.run.title ?? "Задача").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Обновить", systemImage: "arrow.clockwise") { revision += 1 }.disabled(deciding) }
        .task(id: revision) {
            while !Task.isCancelled {
                do {
                    let current: Snapshot = try await pc.call("runs/" + id)
                    try Task.checkCancellation()
                    if !deciding {
                        snapshot = current
                        error = ""
                        if current.run.finishedAt != nil { break }
                    }
                    try await Task.sleep(for: .seconds(3))
                } catch {
                    if !Task.isCancelled { self.error = error.localizedDescription }
                    break
                }
            }
        }
    }
}
