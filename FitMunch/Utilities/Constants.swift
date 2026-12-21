import Foundation

/// Application constants and configuration
enum Constants {
    /// App name
    static let appName = "FitMunch"
    
    /// RevenueCat API key (configured via Info.plist)
    static var revenueCatApiKey: String {
        if let key = Bundle.main.object(forInfoDictionaryKey: "REVENUECAT_API_KEY") as? String,
           !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return key
        }
        return "appl_xxx"
    }

    static var isRevenueCatConfigured: Bool {
        revenueCatApiKey != "appl_xxx"
    }

    /// Subscription entitlement IDs
    enum Entitlements {
        static let premium = "premium"
    }
    
    /// Subscription offering IDs
    enum Offerings {
        static let primary = "default"
    }

    /// App Store Connect product IDs sold on the v1.0 paywall.
    /// Weekly is not offered. Lifetime stays off this paywall.
    enum ProductIDs {
        static let monthly = "fitmunch_monthly"
        static let annual = "fitmunch_annual"
        static let sellable = [monthly, annual]
    }
    
    /// User defaults keys
    enum UserDefaultsKeys {
        static let hasCompletedOnboarding = "hasCompletedOnboarding"
        static let dailyMealLimit = "dailyMealLimit"
        static let lastAppVersion = "lastAppVersion"
        /// Daily targets. Zero or unset means use Constants.DefaultGoals.
        static let dailyCalorieGoal = "dailyCalorieGoal"
        static let dailyProteinGoal = "dailyProteinGoal"
        static let dailyCarbGoal = "dailyCarbGoal"
        static let dailyFatGoal = "dailyFatGoal"
    }
    
    /// Free tier limits
    enum FreeTier {
        static let dailyMealLimit = 3
        static let historyDaysLimit = 7
    }
    
    /// Default nutritional goals
    enum DefaultGoals {
        static let dailyCalories = 2000
        static let dailyProtein = 150 // grams
        static let dailyCarbs = 250   // grams
        static let dailyFats = 65     // grams
    }
    
    /// Fitness goal options
    enum FitnessGoals: String, CaseIterable {
        case weightLoss = "weight_loss"
        case muscleGain = "muscle_gain"
        case maintenance = "maintenance"
        case endurance = "endurance"
        
        var displayName: String {
            switch self {
            case .weightLoss: return "Weight Loss"
            case .muscleGain: return "Muscle Gain"
            case .maintenance: return "Maintenance"
            case .endurance: return "Endurance"
            }
        }
    }
    
    /// Notification identifiers
    enum Notifications {
        static let mealReminder = "mealReminder"
        static let progressUpdate = "progressUpdate"
    }
    
    /// Date formatting
    static let dateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .none
        return formatter
    }()
    
    /// Time formatting
    static let timeFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateStyle = .none
        formatter.timeStyle = .short
        return formatter
    }()
}

/// Daily calorie and macro targets. A port of public/js/fm-targets.js
/// (Mifflin-St Jeor, activity multiplier, goal adjustment, protein per kg,
/// fat share, floor and ceiling). Pure maths, no storage.
enum DailyTargets {
    enum Sex: String, CaseIterable, Identifiable {
        case male, female, other
        var id: String { rawValue }
        var title: String {
            switch self {
            case .male: return "Male"
            case .female: return "Female"
            case .other: return "Other"
            }
        }
        var floorKcal: Double {
            switch self {
            case .male: return 1500
            case .female: return 1200
            case .other: return 1350
            }
        }
        var bmrConstant: Double {
            switch self {
            case .male: return 5
            case .female: return -161
            case .other: return -78
            }
        }
    }

    enum Activity: String, CaseIterable, Identifiable {
        case sedentary
        case light
        case moderate
        case active
        case veryActive = "very_active"
        var id: String { rawValue }
        var title: String {
            switch self {
            case .sedentary: return "Sedentary"
            case .light: return "Light"
            case .moderate: return "Moderate"
            case .active: return "Active"
            case .veryActive: return "Very active"
            }
        }
        var detail: String {
            switch self {
            case .sedentary: return "Desk job, little exercise"
            case .light: return "1 to 3 sessions a week"
            case .moderate: return "3 to 5 sessions a week"
            case .active: return "6 to 7 sessions a week"
            case .veryActive: return "Physical job plus training"
            }
        }
        var multiplier: Double {
            switch self {
            case .sedentary: return 1.2
            case .light: return 1.375
            case .moderate: return 1.55
            case .active: return 1.725
            case .veryActive: return 1.9
            }
        }
    }

    enum Goal: String, CaseIterable, Identifiable {
        case loseWeight = "lose_weight"
        case maintain = "maintain"
        case generalFitness = "general_fitness"
        case muscleGain = "muscle_gain"
        var id: String { rawValue }
        var title: String {
            switch self {
            case .loseWeight: return "Weight loss"
            case .maintain: return "Maintain"
            case .muscleGain: return "Muscle gain"
            case .generalFitness: return "General fitness"
            }
        }
        /// Fraction of TDEE added or removed.
        var adjust: Double {
            switch self {
            case .loseWeight: return -0.20
            case .maintain: return 0
            case .generalFitness: return 0
            case .muscleGain: return 0.10
            }
        }
        var proteinPerKg: Double {
            switch self {
            case .loseWeight: return 2.0
            case .maintain: return 1.6
            case .generalFitness: return 1.6
            case .muscleGain: return 2.0
            }
        }
    }

    struct Result: Equatable {
        let kcal: Int
        let protein: Int
        let carbs: Int
        let fat: Int
    }

    static let ceilingKcal: Double = 4500
    static let fatShare: Double = 0.25

    /// Returns nil when an input is outside the web ranges.
    static func compute(age: Double, sex: Sex, heightCm: Double, weightKg: Double,
                        activity: Activity, goal: Goal) -> Result? {
        guard age.isFinite, heightCm.isFinite, weightKg.isFinite else { return nil }
        guard age >= 16, age <= 100 else { return nil }
        guard heightCm >= 120, heightCm <= 230 else { return nil }
        guard weightKg >= 35, weightKg <= 300 else { return nil }
        let bmr = 10 * weightKg + 6.25 * heightCm - 5 * age + sex.bmrConstant
        let tdee = bmr * activity.multiplier
        let rounded = ((tdee * (1 + goal.adjust)) / 10).rounded() * 10
        let calories = min(ceilingKcal, max(sex.floorKcal, rounded))
        let heightM = heightCm / 100
        let proteinWeight = min(weightKg, 25 * heightM * heightM)
        let proteinCap = ((calories * 0.35) / 4).rounded(.down)
        let protein = min((proteinWeight * goal.proteinPerKg).rounded(), proteinCap)
        let fat = ((calories * fatShare) / 9).rounded()
        let carbs = max(0, ((calories - protein * 4 - fat * 9) / 4).rounded())
        return Result(kcal: Int(calories), protein: Int(protein), carbs: Int(carbs), fat: Int(fat))
    }

    /// Writes the four targets that HomeViewModel.goal(for:) reads.
    static func save(_ result: Result, to defaults: UserDefaults = .standard) {
        defaults.set(result.kcal, forKey: Constants.UserDefaultsKeys.dailyCalorieGoal)
        defaults.set(result.protein, forKey: Constants.UserDefaultsKeys.dailyProteinGoal)
        defaults.set(result.carbs, forKey: Constants.UserDefaultsKeys.dailyCarbGoal)
        defaults.set(result.fat, forKey: Constants.UserDefaultsKeys.dailyFatGoal)
    }

    /// Removes the four targets so Home uses Constants.DefaultGoals again.
    static func reset(in defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: Constants.UserDefaultsKeys.dailyCalorieGoal)
        defaults.removeObject(forKey: Constants.UserDefaultsKeys.dailyProteinGoal)
        defaults.removeObject(forKey: Constants.UserDefaultsKeys.dailyCarbGoal)
        defaults.removeObject(forKey: Constants.UserDefaultsKeys.dailyFatGoal)
    }
}