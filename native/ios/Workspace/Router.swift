import Foundation
import Security

struct Problem: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

enum Credentials {
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: Bundle.main.bundleIdentifier ?? "Workspace",
         kSecAttrAccount as String: "openrouter"]
    }

    static func read() throws -> String? {
        var attributes = query
        attributes[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(attributes as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data,
              let key = String(data: data, encoding: .utf8) else {
            throw Problem("Не удалось прочитать ключ. Разблокируйте iPhone.")
        }
        return key
    }

    static func set(_ key: String?) throws {
        let status: OSStatus
        if let key {
            let changes: [String: Any] = [
                kSecValueData as String: Data(key.utf8),
                kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            ]
            let updated = SecItemUpdate(query as CFDictionary, changes as CFDictionary)
            status = updated == errSecItemNotFound
                ? SecItemAdd(query.merging(changes) { _, new in new } as CFDictionary, nil)
                : updated
        } else {
            status = SecItemDelete(query as CFDictionary)
            if status == errSecItemNotFound { return }
        }
        guard status == errSecSuccess else { throw Problem("Не удалось обновить связку ключей iPhone.") }
    }
}

final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    static func session() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.timeoutIntervalForRequest = 75
        config.timeoutIntervalForResource = 300
        return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }
}

struct Model: RawRepresentable, Codable, Identifiable, Hashable {
    let rawValue: String
    static let free = Model(rawValue: "openrouter/free")
    var id: String { rawValue }
    var label: String { self == .free ? "OpenRouter Free" : rawValue }
    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws { rawValue = try decoder.singleValueContainer().decode(String.self) }
    func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        try value.encode(rawValue)
    }
}

struct RouterEntry: Identifiable, Decodable {
    struct Prices: Decodable { let prompt: String?; let completion: String?; let request: String? }
    struct Architecture: Decodable { let output_modalities: [String]? }
    let id: String
    let name: String
    let context_length: Int?
    let pricing: Prices?
    let architecture: Architecture?
    var free: Bool { (id == "openrouter/free" || id.hasSuffix(":free")) && Double(pricing?.prompt ?? "") == 0 && Double(pricing?.completion ?? "") == 0 && Double(pricing?.request ?? "0") == 0 }
    var cost: String {
        if free { return "Free" }
        if let fee = Double(pricing?.request ?? ""), fee > 0 { return "$\(fee) / запрос" }
        guard let a = Double(pricing?.prompt ?? ""), let b = Double(pricing?.completion ?? ""), a >= 0, b >= 0 else { return "Цена по маршруту" }
        return String(format: "$%.5g / $%.5g за 1M", a * 1e6, b * 1e6)
    }
}

enum Router {
    private static let session = NoRedirect.session()
    static func catalog() async throws -> [RouterEntry] {
        struct Response: Decodable { let data: [RouterEntry] }
        let (data, response) = try await session.data(from: URL(string: "https://openrouter.ai/api/v1/models")!)
        try check(response)
        let rows = try JSONDecoder().decode(Response.self, from: data).data.filter {
            $0.architecture?.output_modalities?.contains("text") != false
        }
        guard !rows.isEmpty else { throw Problem("Пустой каталог OpenRouter") }
        return rows
    }
    private static func request(_ endpoint: String, key: String) -> URLRequest {
        var request = URLRequest(url: URL(string: "https://openrouter.ai/api/v1/" + endpoint)!)
        request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
        request.setValue("Workspace for iPhone", forHTTPHeaderField: "X-Title")
        return request
    }

    private static func check(_ response: URLResponse) throws {
        switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
        case 200: return
        case 401, 403: throw Problem("OpenRouter отклонил ключ. Проверьте его в настройках.")
        case 402: throw Problem("Проверьте баланс и лимит ключа OpenRouter.")
        case 429: throw Problem("Лимит запросов исчерпан. Повторите позже.")
        case 400, 413: throw Problem("Проверьте размер сообщения или начните новый чат.")
        default: throw Problem("Нет ответа от модели. Попробуйте позже или смените модель.")
        }
    }

    static func validate(_ key: String) async throws {
        guard key.hasPrefix("sk-or-"), !key.contains(where: { $0.isWhitespace }) else {
            throw Problem("Вставьте API-ключ OpenRouter без пробелов.")
        }
        let (data, response) = try await session.data(for: request("key", key: key))
        try check(response)
        struct Result: Decodable {
            struct Info: Decodable { let label: String }
            let data: Info
        }
        _ = try JSONDecoder().decode(Result.self, from: data)
    }

    private struct Chunk: Decodable {
        struct Choice: Decodable {
            struct Delta: Decodable { let content: String? }
            let delta: Delta?
            let finish_reason: String?
        }
        struct Failure: Decodable {}
        let choices: [Choice]?
        let error: Failure?
    }

    static func stream(_ chat: Chat, append: @MainActor (String) -> Void) async throws {
        guard let key = try Credentials.read() else { throw Problem("Подключите OpenRouter в настройках.") }
        var req = request("chat/completions", key: key)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let messages = chat.messages.filter { !$0.text.isEmpty && !$0.interrupted }
            .map { ["role": $0.user ? "user" : "assistant", "content": $0.text] }
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "model": chat.model.rawValue, "messages": messages, "stream": true, "max_tokens": 2048
        ])
        let (bytes, response) = try await session.bytes(for: req)
        try check(response)
        var received = false
        for try await line in bytes.lines {
            try Task.checkCancellation()
            guard line.hasPrefix("data:") else { continue }
            let payload = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
            if payload == "[DONE]" {
                guard received else { throw Problem("Модель не вернула текст. Выберите другую модель.") }
                return
            }
            let event = try JSONDecoder().decode(Chunk.self, from: Data(payload.utf8))
            let first = event.choices?.first
            if event.error != nil || first?.finish_reason == "error" {
                throw Problem("Провайдер прервал ответ. Проверьте лимиты или выберите другую модель.")
            }
            if let text = first?.delta?.content, !text.isEmpty {
                received = true
                await append(text)
            }
        }
        throw Problem("Поток прерван. Приложение не отправляло запрос повторно.")
    }
}
