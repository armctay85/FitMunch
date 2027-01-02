import Foundation

/// Errors surfaced by the FitMunch API layer.
enum APIError: LocalizedError {
    case badURL
    case unauthorised
    case server(String)
    case network(String)
    case decoding

    var errorDescription: String? {
        switch self {
        case .badURL: return "Invalid request."
        case .unauthorised: return "Session expired. Please sign in again."
        case .server(let message): return message
        case .network(let message): return "Network problem: \(message)"
        case .decoding: return "Unexpected server response."
        }
    }
}

/// Thin async client for the live FitMunch backend.
enum APIClient {
    static let base = URL(string: "https://www.fitmunch.com.au/api")!

    static func request<T: Decodable>(
        _ path: String,
        method: String = "GET",
        body: [String: Any]? = nil,
        authed: Bool = true,
        as type: T.Type
    ) async throws -> T {
        guard let url = URL(string: base.absoluteString + path) else { throw APIError.badURL }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if authed, let token = KeychainStore.token {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if let body = body {
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        req.timeoutInterval = 60

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await URLSession.shared.data(for: req)
        } catch {
            throw APIError.network(error.localizedDescription)
        }

        if let http = response as? HTTPURLResponse, http.statusCode == 401 {
            // Login and register are unauthenticated. A 401 there is a rejected
            // credential, and the server already sends the sentence to show.
            // Authenticated 401s stay "Session expired" so a dead token is obvious.
            if !authed,
               let generic = try? JSONDecoder().decode(GenericResponse.self, from: data),
               let message = generic.error ?? generic.message,
               !message.isEmpty {
                throw APIError.server(message)
            }
            throw APIError.unauthorised
        }
        if let http = response as? HTTPURLResponse, http.statusCode == 422 {
            let unreadable = "We couldn't read this receipt. Try again with a flat, well-lit photo."
            let unavailable = "Scanning is unavailable right now."
            let message = (try? JSONDecoder().decode(GenericResponse.self, from: data))?.error
            if message == unreadable || message == unavailable {
                throw APIError.server(message ?? unreadable)
            }
            throw APIError.server(unavailable)
        }

        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            // Try to surface a server-side error message before giving up.
            if let generic = try? JSONDecoder().decode(GenericResponse.self, from: data),
               let message = generic.error ?? generic.message {
                throw APIError.server(message)
            }
            throw APIError.decoding
        }
    }
}

// MARK: - Shared response models

struct GenericResponse: Decodable {
    let success: Bool?
    let error: String?
    let message: String?
}

struct APIUser: Decodable {
    let id: String
    let name: String
    let email: String
    let subscriptionTier: String?
    let role: String?
    /// Account AI choice. Nil means the account has not answered.
    let aiDataConsent: Bool?
    let aiDataConsentVersion: Int?

    init(id: String, name: String, email: String, subscriptionTier: String?, role: String?, aiDataConsent: Bool? = nil, aiDataConsentVersion: Int? = nil) {
        self.id = id
        self.name = name
        self.email = email
        self.subscriptionTier = subscriptionTier
        self.role = role
        self.aiDataConsent = aiDataConsent
        self.aiDataConsentVersion = aiDataConsentVersion
    }

    enum CodingKeys: String, CodingKey {
        case id, name, email, subscriptionTier, role, aiDataConsent, aiDataConsentVersion
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decodeIfPresent(String.self, forKey: .name) ?? ""
        email = try container.decodeIfPresent(String.self, forKey: .email) ?? ""
        subscriptionTier = try container.decodeIfPresent(String.self, forKey: .subscriptionTier)
        role = try container.decodeIfPresent(String.self, forKey: .role)
        aiDataConsent = try container.decodeIfPresent(Bool.self, forKey: .aiDataConsent)
        aiDataConsentVersion = try container.decodeIfPresent(Int.self, forKey: .aiDataConsentVersion)
    }
}

struct AuthResponse: Decodable {
    let success: Bool
    let token: String?
    let user: APIUser?
    let error: String?
}

struct MeResponse: Decodable {
    let success: Bool
    let user: APIUser?
    let error: String?
}

struct MealPlanGenerateResponse: Decodable {
    let success: Bool?
    let upgrade: Bool?
    let error: String?
    let plan: MealPlanPayload?
    /// "ai" or "ai_retry" for a model plan. "builder" or "fixed" means the
    /// food-database plan was served instead and `notice` says why.
    let source: String?
    let notice: String?
}

struct MealPlanPayload: Decodable, Encodable {
    let planName: String?
    let summary: String?
    var days: [MealPlanDay]?
    let weeklyBudgetEst: Int?
    var avgDailyCalories: Int?
    var avgDailyProtein: Int?
    /// Extra plan-level notes the server may attach (for example allergy checks).
    var notes: [String]? = nil
}

struct MealPlanDay: Decodable, Encodable {
    let day: String?
    let meals: MealPlanMeals?
    let dailyTotals: MealPlanTotals?
}

struct MealPlanMeals: Decodable, Encodable {
    let breakfast: MealPlanMeal?
    let lunch: MealPlanMeal?
    let dinner: MealPlanMeal?
    let snack: MealPlanMeal?
}

/// One ingredient line on a meal: a name and a quantity string such as "150g".
struct MealPlanIngredient: Equatable, Encodable {
    let name: String
    let qty: String
}

struct MealPlanMeal: Decodable, Encodable {
    let name: String?
    let calories: Int?
    let protein: Int?
    let carbs: Int?
    let fat: Int?
    let prepMins: Int?
    /// Empty when the server sent none or sent a shape we do not know.
    var ingredients: [MealPlanIngredient] = []

    enum CodingKeys: String, CodingKey {
        case name, calories, protein, carbs, fat, prepMins, ingredients
    }
}

extension MealPlanMeal {
    /// Tolerant decode: numbers may arrive as Int, Double or String, and
    /// ingredients may be objects, plain strings or an item-to-quantity map.
    /// Nothing here throws on a missing or odd key.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try? c.decodeIfPresent(String.self, forKey: .name)
        calories = c.looseInt(.calories)
        protein = c.looseInt(.protein)
        carbs = c.looseInt(.carbs)
        fat = c.looseInt(.fat)
        prepMins = c.looseInt(.prepMins)
        if let list = try? c.decodeIfPresent([LooseIngredient].self, forKey: .ingredients) {
            ingredients = list.compactMap { $0.asIngredient }
        } else if let map = try? c.decodeIfPresent([String: LooseScalar].self, forKey: .ingredients) {
            ingredients = map.keys.sorted().compactMap { key in
                let item = key.trimmingCharacters(in: .whitespacesAndNewlines)
                return item.isEmpty ? nil : MealPlanIngredient(name: item, qty: map[key]?.text ?? "")
            }
        } else {
            ingredients = []
        }
    }
}

private extension KeyedDecodingContainer {
    func looseInt(_ key: Key) -> Int? {
        if let value = try? decodeIfPresent(Int.self, forKey: key) { return value }
        if let value = try? decodeIfPresent(Double.self, forKey: key) { return Int(value.rounded()) }
        if let text = try? decodeIfPresent(String.self, forKey: key), let value = Double(text) {
            return Int(value.rounded())
        }
        return nil
    }
}

private struct LooseKey: CodingKey {
    var stringValue: String
    var intValue: Int? { return nil }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

/// A string, number or bool read as display text. Anything else is empty.
private struct LooseScalar: Decodable {
    let text: String
    init(from decoder: Decoder) throws {
        guard let single = try? decoder.singleValueContainer() else { text = ""; return }
        if let value = try? single.decode(String.self) {
            text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        } else if let value = try? single.decode(Int.self) {
            text = String(value)
        } else if let value = try? single.decode(Double.self) {
            let rounded = (value * 10).rounded() / 10
            text = rounded == rounded.rounded() ? String(Int(rounded)) : String(rounded)
        } else {
            text = ""
        }
    }
}

private func looseText(_ container: KeyedDecodingContainer<LooseKey>, _ keys: [String]) -> String {
    for raw in keys {
        guard let key = LooseKey(stringValue: raw) else { continue }
        if let value = try? container.decodeIfPresent(LooseScalar.self, forKey: key), !value.text.isEmpty {
            return value.text
        }
    }
    return ""
}

/// One ingredient as the server may send it: {item, qty}, {name, quantity,
/// unit}, or a bare string.
private struct LooseIngredient: Decodable {
    let name: String
    let qty: String

    init(from decoder: Decoder) throws {
        if let single = try? decoder.singleValueContainer(), let text = try? single.decode(String.self) {
            name = text.trimmingCharacters(in: .whitespacesAndNewlines)
            qty = ""
            return
        }
        guard let c = try? decoder.container(keyedBy: LooseKey.self) else {
            name = ""
            qty = ""
            return
        }
        let itemText = looseText(c, ["item", "name", "ingredient", "food"])
        var amount = looseText(c, ["qty", "quantity", "amount"])
        let unit = looseText(c, ["unit"])
        if !unit.isEmpty && !amount.isEmpty && !amount.lowercased().hasSuffix(unit.lowercased()) {
            amount += " " + unit
        }
        name = itemText
        qty = amount
    }

    var asIngredient: MealPlanIngredient? {
        name.isEmpty ? nil : MealPlanIngredient(name: name, qty: qty)
    }
}

struct MealPlanTotals: Decodable, Encodable {
    let calories: Int?
    let protein: Int?
    let carbs: Int?
    let fat: Int?
}

/// Reply from POST /meal-plans and PUT /meal-plans/:id. A missing row is a
/// 404 with only `error`, so every field is optional. The row id may be a
/// number or a string.
struct MealPlanSaveResponse: Decodable {
    struct Row: Decodable {
        let id: String?

        enum CodingKeys: String, CodingKey { case id }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            if let text = try? c.decodeIfPresent(String.self, forKey: .id), !text.isEmpty {
                id = text
            } else if let number = try? c.decodeIfPresent(Int.self, forKey: .id) {
                id = String(number)
            } else if let number = try? c.decodeIfPresent(Double.self, forKey: .id) {
                id = String(Int(number))
            } else {
                id = nil
            }
        }
    }

    let success: Bool?
    let plan: Row?
    let error: String?
}

struct ChatResponse: Decodable {
    let success: Bool
    let reply: String?
    let error: String?
    let remaining: Int?
    let upgrade: Bool?
}

struct AIUsageResponse: Decodable {
    let success: Bool
    let used: Int?
    let limit: Int?
    let remaining: Int?
    let tier: String?
}

/// Decodes numbers that may arrive as Int, Double or String.
struct FlexDouble: Decodable {
    let value: Double?
    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let d = try? container.decode(Double.self) { value = d }
        else if let s = try? container.decode(String.self) { value = Double(s) }
        else { value = nil }
    }
}

struct ReceiptScanResponse: Decodable {
    struct Nutrition: Decodable {
        let protein: FlexDouble?
        let carbs: FlexDouble?
        let fat: FlexDouble?
        let calories: FlexDouble?
    }
    struct Item: Decodable {
        let name: String
        let quantity: FlexDouble?
        let unit: String?
        let price: FlexDouble?
        let category: String?
        let nutrition: Nutrition?
    }
    struct Totals: Decodable {
        let protein: FlexDouble?
        let carbs: FlexDouble?
        let fat: FlexDouble?
        let calories: FlexDouble?
    }
    let success: Bool
    let error: String?
    /// A `fallback` value is a failed read. The app must not show those items.
    let scannerProvider: String?
    let items: [Item]?
    let weeklyTotals: Totals?
    let grade: String?
    let shareText: String?
}
