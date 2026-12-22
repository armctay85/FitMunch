import Foundation

/// The edited week a user saved from the Plan tab, kept on this device.
struct SavedWeek: Codable {
    var plan: MealPlanPayload
    /// Server notice and source for the plan, so a fallback week still says so.
    var notice: String?
    var source: String?
    /// FitMunch backend row this week was saved to. Nil until a sync succeeds.
    var rowId: String?
    /// Plan key of the week as first generated. Shopping ticks hang off this,
    /// so Repeat and Alternate edits keep their ticks.
    var originKey: String?
    var goal: String?
    /// True while the latest local save has not reached /meal-plans (offline,
    /// signed out, or the server failed). Retried until a sync succeeds.
    var needsSync: Bool = false
}

extension SavedWeek {
    /// Weeks saved before needsSync existed decode with it false.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        plan = try c.decode(MealPlanPayload.self, forKey: .plan)
        notice = try c.decodeIfPresent(String.self, forKey: .notice)
        source = try c.decodeIfPresent(String.self, forKey: .source)
        rowId = try c.decodeIfPresent(String.self, forKey: .rowId)
        originKey = try c.decodeIfPresent(String.self, forKey: .originKey)
        goal = try c.decodeIfPresent(String.self, forKey: .goal)
        needsSync = try c.decodeIfPresent(Bool.self, forKey: .needsSync) ?? false
    }
}

/// Saved week in UserDefaults, scoped by account so a different sign-in never
/// sees it. Signed-out use falls back to "local".
enum SavedWeekStore {
    static let keyPrefix = "savedWeek.v1."

    static func scope(_ userId: String?) -> String {
        let trimmed = (userId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "local" : trimmed
    }

    static func storageKey(userId: String?) -> String {
        keyPrefix + scope(userId)
    }

    static func save(_ week: SavedWeek, userId: String?, defaults: UserDefaults = .standard) {
        guard let data = try? JSONEncoder().encode(week) else { return }
        defaults.set(data, forKey: storageKey(userId: userId))
    }

    static func load(userId: String?, defaults: UserDefaults = .standard) -> SavedWeek? {
        guard let data = defaults.data(forKey: storageKey(userId: userId)) else { return nil }
        return try? JSONDecoder().decode(SavedWeek.self, from: data)
    }

    static func clear(userId: String?, defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: storageKey(userId: userId))
    }

    /// Stable text for a week, used to tell whether the screen differs from the
    /// last saved week. Sorted keys keep it identical across encodes.
    static func fingerprint(_ plan: MealPlanPayload) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard let data = try? encoder.encode(plan) else { return "" }
        return String(decoding: data, as: UTF8.self)
    }

    /// Body for POST /meal-plans and PUT /meal-plans/:id, the same fields the
    /// web "Save to my schedule" sends. Days go through JSON so the request
    /// holds plain arrays and dictionaries.
    static func syncBody(plan: MealPlanPayload, goal: String, userEdited: Bool) -> [String: Any] {
        var body: [String: Any] = [
            "name": plan.planName ?? "My week",
            "goalType": goal,
            "totalCalories": plan.avgDailyCalories ?? 0,
            "totalProtein": plan.avgDailyProtein ?? 0,
            "meals": jsonObject(plan.days ?? []),
        ]
        if let summary = plan.summary { body["description"] = summary }
        if userEdited { body["userEdited"] = true }
        return body
    }

    private static func jsonObject(_ days: [MealPlanDay]) -> [Any] {
        guard let data = try? JSONEncoder().encode(days),
              let object = try? JSONSerialization.jsonObject(with: data) as? [Any] else { return [] }
        return object
    }
}
