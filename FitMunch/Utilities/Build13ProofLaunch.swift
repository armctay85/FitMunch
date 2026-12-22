import Foundation

/// Debug-only launch mode for the Build 13 rendered proof run.
///
/// `-Build13Proof` signs in a local proof persona, skips onboarding, grants AI
/// consent, and seeds a 7-day plan with ingredients on every meal. It does NOT
/// turn on the store-screenshot mode, so Plan renders its normal scroll layout.
///
/// `-Build13ProofFallback` seeds a food-database plan with a notice.
/// `-Build13ProofReset` clears the proof user's saved week, shopping ticks and
/// daily targets, so a first launch is clean. Relaunch without it to prove
/// persistence.
///
/// Release builds never read any of these flags. Proof mode makes no network
/// calls from Plan: saving is treated as offline.
enum Build13ProofLaunch {
    static let argument = "-Build13Proof"
    static let fallbackArgument = "-Build13ProofFallback"
    static let resetArgument = "-Build13ProofReset"

    static let userId = "build13-proof-user"
    static let personaName = "Proof"
    static let personaEmail = "build13-proof@fitmunch.invalid"

    static var isActive: Bool { has(argument) }
    static var wantsFallback: Bool { has(fallbackArgument) }
    static var wantsReset: Bool { has(resetArgument) }

    private static func has(_ name: String) -> Bool {
        #if DEBUG
        return ProcessInfo.processInfo.arguments.contains(name)
        #else
        return false
        #endif
    }

    /// Onboarding done, notifications flag set (so no system prompt), AI consent
    /// granted, optional clean slate. Called before the first frame.
    @MainActor
    static func prepareSession() {
        #if DEBUG
        guard isActive else { return }
        let defaults = UserDefaults.standard
        defaults.set(true, forKey: Constants.UserDefaultsKeys.hasCompletedOnboarding)
        defaults.set(personaName, forKey: "userDisplayName")
        defaults.set(personaEmail, forKey: "userEmail")
        defaults.set(true, forKey: "useMetricUnits")
        defaults.set(true, forKey: "notificationsEnabled")
        AIDataConsent.shared.grantLaunch(userId: userId)
        if wantsReset {
            SavedWeekStore.clear(userId: userId)
            for key in defaults.dictionaryRepresentation().keys where key.hasPrefix("planShoppingTicks.") {
                defaults.removeObject(forKey: key)
            }
            DailyTargets.reset(in: defaults)
        }
        #endif
    }

    /// The seeded week. Nil outside Debug or when the flag is off.
    static func seedWeek() -> (plan: MealPlanPayload, notice: String?, source: String)? {
        #if DEBUG
        guard isActive else { return nil }
        let fallback = wantsFallback
        return (
            plan: makePlan(),
            notice: fallback
                ? "Our AI planner was busy, so this week was built from our food database."
                : nil,
            source: fallback ? "builder" : "ai"
        )
        #else
        return nil
        #endif
    }

    #if DEBUG
    private typealias Spec = (name: String, kcal: Int, protein: Int, items: [(String, String)])

    private static func meal(_ spec: Spec, carbs: Int, fat: Int, mins: Int) -> MealPlanMeal {
        MealPlanMeal(
            name: spec.name,
            calories: spec.kcal,
            protein: spec.protein,
            carbs: carbs,
            fat: fat,
            prepMins: mins,
            ingredients: spec.items.map { MealPlanIngredient(name: $0.0, qty: $0.1) }
        )
    }

    private static func makePlan() -> MealPlanPayload {
        let names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
        let breakfasts: [Spec] = [
            ("Yoghurt, oats, berries", 420, 32, [("Greek yoghurt", "200g"), ("Rolled oats", "50g"), ("Blueberries", "80g")]),
            ("Eggs and toast", 390, 28, [("Eggs", "3"), ("Wholegrain bread", "2 slice"), ("Spinach", "40g")]),
        ]
        let lunches: [Spec] = [
            ("Chicken rice bowl", 610, 48, [("Chicken breast", "180g"), ("Brown rice", "90g"), ("Broccoli", "100g")]),
            ("Turkey wrap and salad", 560, 40, [("Turkey slices", "120g"), ("Wholemeal wrap", "1"), ("Mixed salad", "80g")]),
        ]
        let dinners: [Spec] = [
            ("Salmon, potatoes, greens", 680, 44, [("Salmon fillet", "160g"), ("Potatoes", "200g"), ("Broccoli", "100g")]),
            ("Beef mince and rice", 720, 46, [("Beef mince", "180g"), ("Brown rice", "90g"), ("Tomato passata", "100g")]),
            ("Chicken stir fry", 640, 50, [("Chicken breast", "180g"), ("Mixed vegetables", "150g"), ("Soy sauce", "1 tbsp")]),
            ("Lamb, couscous, salad", 700, 42, [("Lamb leg steak", "160g"), ("Couscous", "80g"), ("Cucumber", "80g")]),
            ("Prawn and veg noodles", 590, 38, [("Prawns", "150g"), ("Rice noodles", "80g"), ("Mixed vegetables", "150g")]),
            ("Turkey chilli bowl", 660, 47, [("Turkey mince", "170g"), ("Kidney beans", "120g"), ("Tomato passata", "100g")]),
            ("Baked cod and sweet potato", 610, 43, [("Cod fillet", "180g"), ("Sweet potato", "220g"), ("Green beans", "100g")]),
        ]
        let snacks: [Spec] = [
            ("Cottage cheese and fruit", 180, 18, [("Cottage cheese", "120g"), ("Pineapple", "60g")]),
            ("Protein yoghurt", 160, 20, [("Greek yoghurt", "150g"), ("Honey", "1 tsp")]),
        ]

        var days: [MealPlanDay] = []
        var calSum = 0
        var proSum = 0
        for (index, name) in names.enumerated() {
            let meals = MealPlanMeals(
                breakfast: meal(breakfasts[index % 2], carbs: 46, fat: 12, mins: 8),
                lunch: meal(lunches[index % 2], carbs: 58, fat: 16, mins: 15),
                dinner: meal(dinners[index], carbs: 52, fat: 22, mins: 20),
                snack: meal(snacks[index % 2], carbs: 14, fat: 4, mins: 3)
            )
            let all = [meals.breakfast, meals.lunch, meals.dinner, meals.snack].compactMap { $0 }
            let totals = MealPlanTotals(
                calories: all.reduce(0) { $0 + ($1.calories ?? 0) },
                protein: all.reduce(0) { $0 + ($1.protein ?? 0) },
                carbs: all.reduce(0) { $0 + ($1.carbs ?? 0) },
                fat: all.reduce(0) { $0 + ($1.fat ?? 0) }
            )
            calSum += totals.calories ?? 0
            proSum += totals.protein ?? 0
            days.append(MealPlanDay(day: name, meals: meals, dailyTotals: totals))
        }
        return MealPlanPayload(
            planName: "Build 13 proof week",
            summary: "Seven days with ingredients and quantities on every meal.",
            days: days,
            weeklyBudgetEst: nil,
            avgDailyCalories: Int((Double(calSum) / 7).rounded()),
            avgDailyProtein: Int((Double(proSum) / 7).rounded())
        )
    }
    #endif
}
