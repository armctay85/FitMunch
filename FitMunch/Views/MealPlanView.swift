import SwiftUI
import UIKit

/// AI meal planner. Same `/api/meal-plan/generate` rail as the web app.
struct MealPlanView: View {
    var embedded: Bool = false

    @State private var calories = "2000"
    @State private var protein = "150"
    @State private var goal = "general_fitness"
    @State private var plan: MealPlanPayload?
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var showPaywall = false
    @State private var plansGenerated = 0
    @State private var freeLimitHits = 0
    @State private var showConsent = false
    /// Server notice and source for the plan on screen. Never dropped: a
    /// fallback (non-AI) plan always says so.
    @State private var planNotice: String?
    @State private var planSource: String?
    /// One step of undo for repeat-day and alternate-dinners. Nil hides Undo.
    @State private var undoSnapshot: MealPlanPayload?
    @State private var editStatus: String?
    @State private var showAltPanel = false
    @State private var repeatDayIndex = 0
    @State private var altDinnerA = 0
    @State private var altDinnerB = 0
    /// Plan key of the week as first generated or restored. Edits keep it, so
    /// shopping ticks stay with the same week.
    @State private var planOrigin: String?
    /// Backend row for the week on screen. Nil until a sync succeeds.
    @State private var savedRowId: String?
    /// Fingerprint of the last week saved on this device. Nil if none.
    @State private var lastSavedFingerprint: String?
    @State private var hasUnsaved = false
    @State private var isSaving = false
    @State private var isSyncing = false
    /// Restore the saved week once per view lifetime, so it never lands over a
    /// notice-only generate result.
    @State private var didRestore = false
    @EnvironmentObject private var auth: AuthManager
    @ObservedObject private var network = NetworkMonitor.shared
    @ObservedObject private var consent = AIDataConsent.shared

    private let goals: [(id: String, label: String)] = [
        ("general_fitness", "General"),
        ("lose_weight", "Cut"),
        ("muscle_gain", "Build"),
        ("maintain", "Maintain"),
    ]

    var body: some View {
        Group {
            if embedded {
                planContent
            } else {
                NavigationStack {
                    planContent
                        .navigationTitle("Plan")
                }
            }
        }
    }

    private var planContent: some View {
        VStack(spacing: 0) {
            HealthDisclaimer()
                .padding(.horizontal, Theme.Spacing.four)
                .padding(.top, Theme.Spacing.two)
            targetsHeader
            planScroll
            generateBar
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(Theme.surface)
        .sensoryFeedback(.selection, trigger: goal)
        .sensoryFeedback(.success, trigger: plansGenerated)
        .sensoryFeedback(.warning, trigger: freeLimitHits)
        .fullScreenCover(isPresented: $showPaywall) {
            PaywallView()
        }
        .sheet(isPresented: $showConsent) {
            AIDataConsentSheet(
                onAllow: {
                    showConsent = false
                    Task {
                        await consent.allow(userId: auth.user?.id)
                        await consent.allow(userId: auth.user?.id)
                        guard consent.allows(auth.user?.id) else {
                            showConsent = true
                            return
                        }
                        await generate()
                    }
                },
                onNotNow: {
                    showConsent = false
                    consent.deny(userId: auth.user?.id)
                    errorMessage = AIConsentCopy.planBlocked
                }
            )
        }
        .onAppear {
            if ScreenshotLaunch.isActive && plan == nil {
                plan = ScreenshotLaunch.mealPlan()
            } else if plan == nil && !didRestore && planNotice == nil && !AuditLaunch.isAnyAudit {
                didRestore = true
                restoreSavedWeek()
                if plan == nil, let seed = Build13ProofLaunch.seedWeek() {
                    adopt(seed.plan, notice: seed.notice, source: seed.source)
                }
            }
            if AuditLaunch.isPlanLoading {
                isLoading = true
            }
            if !AuditLaunch.isAnyAudit { Task { await syncPendingWeek() } }
        }
        .onChange(of: network.isOnline) { _, online in
            if online { Task { await syncPendingWeek() } }
        }
    }

    /// Generate is a sibling under the week, so rows cannot draw through the bar.
    /// A generated plan parks Monday dinner at the bottom of that scroll view.
    /// Store and audit launches stay at the top and always show Monday
    /// breakfast, lunch, and dinner above the bar. Short phones get tighter
    /// spacing, not fewer rows.
    @ViewBuilder
    private var planScroll: some View {
        if keepsPlanSummaryVisible {
            fittedStoreWeek
        } else {
            ScrollViewReader { proxy in
                scrollBody
                    .onAppear { revealMondayDinner(proxy) }
                    .onChange(of: plan?.planName) { _, _ in revealMondayDinner(proxy) }
            }
        }
    }

    private func revealMondayDinner(_ proxy: ScrollViewProxy) {
        guard plan != nil, !keepsPlanSummaryVisible else { return }
        DispatchQueue.main.async {
            proxy.scrollTo("plan-monday-bottom", anchor: .bottom)
        }
    }

    /// App Store screenshots and audit launches use these flags.
    /// Release never reads them: each helper is empty outside Debug.
    private var keepsPlanSummaryVisible: Bool {
        if ScreenshotLaunch.isActive { return true }
        if AuditLaunch.isFlowQA { return true }
        return AuditLaunch.isAnyAudit
    }

    /// Hairline at the top of the Generate bar. UI tests measure the fold here,
    /// which is the scroll edge, not the green button below the padding.
    private var generateBar: some View {
        VStack(spacing: 0) {
            FoldMarker()
                .frame(height: 1)
                .frame(maxWidth: .infinity)
            generateButton
                .padding(.horizontal, Theme.Spacing.four)
                .padding(.vertical, Theme.Spacing.four)
        }
        .background(Theme.fmBackground)
    }

    /// Targets stay outside the scrolling week so the fields cannot slide
    /// under the Meals / Training switch.
    private var targetsHeader: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.three) {
            Picker("Goal", selection: $goal) {
                ForEach(goals, id: \.id) { item in
                    Text(item.label)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                        .tag(item.id)
                }
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("plan-goal")

            HStack {
                labeledField("Calories", text: $calories)
                labeledField("Protein g", text: $protein)
            }

            Text("Prices vary by store and week.")
                .font(.footnote)
                .foregroundStyle(Theme.fmSecondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, Theme.Spacing.four)
        .padding(.vertical, Theme.Spacing.two)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large, style: .continuous))
        .padding(.horizontal, Theme.Spacing.four)
        .padding(.top, Theme.Spacing.two)
        .padding(.bottom, Theme.Spacing.one)
    }

    private var scrollBody: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.three) {
                OfflineNotice()

                if let errorMessage {
                    Text(errorMessage)
                        .foregroundStyle(.red)
                        .font(.footnote)
                }

                noticeBanner

                if let plan {
                    planSummary(plan)
                } else if isLoading {
                    LoadingSkeleton(rows: 3, label: "Loading your week", identifier: "plan-loading")
                } else {
                    planEmptyState
                }
            }
            .padding(.horizontal, Theme.Spacing.four)
            .padding(.top, Theme.Spacing.two)
            .padding(.bottom, 24)
        }
        .defaultScrollAnchor(.top)
        .scrollClipDisabled(false)
        .contentMargins(.bottom, 16, for: .scrollContent)
    }

    /// Largest view of the week that fits above the Generate bar.
    /// `contentMargins` only pads the tail of a scroll view, so a row that
    /// lands on the resting fold stays cut. Extra rows past Monday dinner are
    /// added only when they fit. Monday breakfast, lunch, and dinner are never
    /// dropped: on the short phone (6.5) the compact layout trims padding and
    /// spacing, never type size, so all three rows rest above the fold. The
    /// bottom padding is inside the fitted height, so the last line ends above
    /// the fold.
    private var fittedStoreWeek: some View {
        ViewThatFits(in: .vertical) {
            storeWeek(.full)
            storeWeek(.snack)
            storeWeek(.dinner)
            storeWeek(.dinner, compact: true)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }

    private func storeWeek(_ stop: StoreWeekStop, compact: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: compact ? Theme.Spacing.two : Theme.Spacing.three) {
            OfflineNotice()
            if let errorMessage {
                Text(errorMessage)
                    .foregroundStyle(.red)
                    .font(.footnote)
            }
            noticeBanner
            if let plan {
                fittedPlan(plan, stop: stop, compact: compact)
            } else if isLoading {
                LoadingSkeleton(rows: 3, label: "Loading your week", identifier: "plan-loading")
            } else {
                planEmptyState
            }
        }
        .padding(.horizontal, Theme.Spacing.four)
        .padding(.top, compact ? Theme.Spacing.one : Theme.Spacing.two)
        .padding(.bottom, compact ? Theme.Spacing.two : 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func fittedPlan(_ plan: MealPlanPayload, stop: StoreWeekStop, compact: Bool) -> some View {
        VStack(alignment: .leading, spacing: compact ? Theme.Spacing.two : Theme.Spacing.three) {
            VStack(alignment: .leading, spacing: compact ? Theme.Spacing.one : Theme.Spacing.two) {
                Text(plan.planName ?? "Your plan")
                    .font(.title3.bold())
                    .accessibilityIdentifier("plan-preview")
                if let summary = plan.summary {
                    Text(summary)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("plan-summary")
                }
            }
            if let monday = (plan.days ?? []).first(where: { $0.day == "Monday" }) {
                fittedDay(monday, stop: stop, compact: compact)
            }
            if stop == .full {
                ForEach((plan.days ?? []).filter { $0.day != "Monday" }, id: \.day) { day in
                    fittedDay(day, stop: .full, compact: compact)
                }
            }
        }
    }

    private func fittedDay(_ day: MealPlanDay, stop: StoreWeekStop, compact: Bool) -> some View {
        VStack(alignment: .leading, spacing: compact ? 6 : Theme.Spacing.two) {
            Text(day.day ?? "Day")
                .font(.headline)
            mealRow("Breakfast", day.meals?.breakfast)
            mealRow("Lunch", day.meals?.lunch)
            mealRow("Dinner", day.meals?.dinner, identifier: day.day == "Monday" ? "plan-monday-dinner" : nil)
            if stop.includes("Snack") {
                mealRow("Snack", day.meals?.snack)
            }
            if stop == .full || stop == .snack, let totals = day.dailyTotals {
                Text("Day total · \(totals.calories ?? 0) kcal · \(totals.protein ?? 0)g protein")
                    .font(.footnote)
                    .foregroundStyle(Theme.fmSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, Theme.Spacing.four)
        .padding(.vertical, compact ? 10 : Theme.Spacing.four)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large, style: .continuous))
    }

    private func planSummary(_ plan: MealPlanPayload) -> some View {
        let days = plan.days ?? []
        let shopping = PlanShoppingAggregator.items(from: days)
        return VStack(alignment: .leading, spacing: Theme.Spacing.three) {
            VStack(alignment: .leading, spacing: Theme.Spacing.two) {
                Text(plan.planName ?? "Your plan")
                    .font(.title3.bold())
                    .accessibilityIdentifier("plan-preview")
                if let summary = plan.summary {
                    Text(summary)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("plan-summary")
                }
                if plan.avgDailyCalories != nil || plan.avgDailyProtein != nil {
                    Text("Average per day · \(plan.avgDailyCalories ?? 0) kcal · \(plan.avgDailyProtein ?? 0)g protein")
                        .font(.footnote)
                        .foregroundStyle(Theme.fmSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("plan-averages")
                }
            }

            customiseCard(days)

            ForEach(Array(days.enumerated()), id: \.offset) { _, day in
                VStack(alignment: .leading, spacing: Theme.Spacing.two) {
                    Text(day.day ?? "Day")
                        .font(.headline)
                    mealRow("Breakfast", day.meals?.breakfast, showIngredients: true)
                    mealRow("Lunch", day.meals?.lunch, showIngredients: true)
                    mealRow("Dinner", day.meals?.dinner, identifier: day.day == "Monday" ? "plan-monday-dinner" : "plan-dinner-\(day.day ?? "day")", showIngredients: true)
                    mealRow("Snack", day.meals?.snack, showIngredients: true)
                    if let totals = day.dailyTotals {
                        Text("Day total · \(totals.calories ?? 0) kcal · \(totals.protein ?? 0)g protein")
                            .font(.footnote)
                            .foregroundStyle(Theme.fmSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(Theme.Spacing.four)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.secondarySystemBackground))
                .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large, style: .continuous))
                .id(day.day == "Monday" ? "plan-monday-bottom" : nil)
            }

            PlanShoppingListSection(items: shopping, userId: auth.user?.id, planKey: planOrigin ?? PlanShoppingAggregator.planKey(for: shopping))
        }
    }

    // MARK: - Notice banner

    private static let aiSources: Set<String> = ["ai", "ai_retry"]

    /// True when the server says the week did not come from the AI source.
    private var isFallbackPlan: Bool {
        guard let source = planSource?.lowercased(), !source.isEmpty else { return false }
        return !MealPlanView.aiSources.contains(source)
    }

    /// Server notice, then plan notes, de-duplicated. A fallback plan with no
    /// text still gets a plain-language line so it is never silent.
    private var noticeLines: [String] {
        var lines: [String] = []
        func add(_ text: String?) {
            let value = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !value.isEmpty && !lines.contains(value) { lines.append(value) }
        }
        add(planNotice)
        for note in plan?.notes ?? [] { add(note) }
        if lines.isEmpty && isFallbackPlan {
            add("This week was built from our food database, not by AI. Check the ingredients suit you.")
        }
        return lines
    }

    @ViewBuilder
    private var noticeBanner: some View {
        let lines = noticeLines
        if !lines.isEmpty {
            VStack(alignment: .leading, spacing: Theme.Spacing.one) {
                Text(plan != nil && isFallbackPlan ? "FOOD-DATABASE PLAN" : "PLAN NOTE")
                    .font(.caption.weight(.bold))
                    .tracking(0.5)
                    .foregroundStyle(.primary)
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    Text(line)
                        .font(.subheadline)
                        .foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(Theme.Spacing.three)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.orange.opacity(0.18))
            .overlay(
                RoundedRectangle(cornerRadius: Theme.Radius.medium, style: .continuous)
                    .stroke(Color.orange.opacity(0.7), lineWidth: 1)
            )
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium, style: .continuous))
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("plan-notice")
        }
    }

    // MARK: - Customise the week

    private static let weekdayNames = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

    private func dayName(_ days: [MealPlanDay], _ index: Int) -> String {
        if days.indices.contains(index), let name = days[index].day, !name.isEmpty { return name }
        return MealPlanView.weekdayNames[index % MealPlanView.weekdayNames.count]
    }

    private func totals(for meals: MealPlanMeals?) -> MealPlanTotals {
        let all = [meals?.breakfast, meals?.lunch, meals?.dinner, meals?.snack].compactMap { $0 }
        return MealPlanTotals(
            calories: all.reduce(0) { $0 + ($1.calories ?? 0) },
            protein: all.reduce(0) { $0 + ($1.protein ?? 0) },
            carbs: all.reduce(0) { $0 + ($1.carbs ?? 0) },
            fat: all.reduce(0) { $0 + ($1.fat ?? 0) }
        )
    }

    private func dinnerOptions(_ days: [MealPlanDay]) -> [PlanDinnerOption] {
        var options: [PlanDinnerOption] = []
        for (index, day) in days.enumerated() {
            guard let dinner = day.meals?.dinner else { continue }
            let short = String(dayName(days, index).prefix(3))
            var label = "\(short): \(dinner.name ?? "Dinner")"
            if let cal = dinner.calories, cal > 0 { label += " (\(cal) cal)" }
            options.append(PlanDinnerOption(id: index, label: label))
        }
        return options
    }

    /// Same defaults as the web panel: A is the repeat day's dinner, B the
    /// first dinner with a different name.
    private func fillAltPickers(_ days: [MealPlanDay]) {
        let options = dinnerOptions(days)
        guard let firstOption = options.first else { return }
        let a = options.contains(where: { $0.id == repeatDayIndex }) ? repeatDayIndex : firstOption.id
        let nameA = days[a].meals?.dinner?.name ?? ""
        let other = options.first(where: { (days[$0.id].meals?.dinner?.name ?? "") != nameA })
        altDinnerA = a
        altDinnerB = other?.id ?? a
    }

    private func resetEdits() {
        undoSnapshot = nil
        editStatus = nil
        showAltPanel = false
        repeatDayIndex = 0
        altDinnerA = 0
        altDinnerB = 0
    }

    private static let savedLocalCopy = "Saved on this device."
    private static let savedSyncedCopy = "Saved to your schedule."

    private func fingerprint(_ plan: MealPlanPayload?) -> String? {
        guard let plan else { return nil }
        return SavedWeekStore.fingerprint(plan)
    }

    private func refreshUnsaved() {
        hasUnsaved = plan != nil && fingerprint(plan) != lastSavedFingerprint
    }

    /// Puts a new week on screen. It counts as unsaved until the user saves it.
    /// The previous saved week stays on disk until then.
    private func adopt(_ newPlan: MealPlanPayload, notice: String?, source: String?) {
        plan = newPlan
        planNotice = notice
        planSource = source
        savedRowId = nil
        planOrigin = PlanShoppingAggregator.planKey(for: PlanShoppingAggregator.items(from: newPlan.days ?? []))
        resetEdits()
        refreshUnsaved()
    }

    /// Shows this account's saved week, if one exists.
    private func restoreSavedWeek() {
        guard let week = SavedWeekStore.load(userId: auth.user?.id) else { return }
        plan = week.plan
        planNotice = week.notice
        planSource = week.source
        savedRowId = week.rowId
        planOrigin = week.originKey
        if let saved = week.goal, goals.contains(where: { $0.id == saved }) { goal = saved }
        lastSavedFingerprint = SavedWeekStore.fingerprint(week.plan)
        resetEdits()
        editStatus = "Restored your saved week."
        refreshUnsaved()
    }

    /// Local save first, always. Then the backend, like the web "Save to my
    /// schedule": POST the first time, PUT the same row afterwards, POST again
    /// if the row is gone. Any failure keeps the local save.
    private func saveWeek() async {
        guard let current = plan, !isSaving else { return }
        isSaving = true
        defer { isSaving = false }
        let userId = auth.user?.id
        let saved = fingerprint(current)
        let week = SavedWeek(
            plan: current,
            notice: planNotice,
            source: planSource,
            rowId: savedRowId,
            originKey: planOrigin,
            goal: goal,
            needsSync: true
        )
        SavedWeekStore.save(week, userId: userId)
        lastSavedFingerprint = saved
        refreshUnsaved()
        editStatus = MealPlanView.savedLocalCopy
        isSaving = false
        await syncPendingWeek()
    }

    /// Sends a saved week that has not reached /meal-plans yet. Runs when the
    /// Plan view appears, after a save, and when the device comes online. Keeps
    /// using the stored row id (PUT) so it never creates a duplicate row.
    private func syncPendingWeek() async {
        // Proof runs never touch the network.
        guard !isSyncing, !Build13ProofLaunch.isActive,
              KeychainStore.token != nil,
              NetworkMonitor.shared.isOnline else { return }
        let userId = auth.user?.id
        guard !(userId ?? "").isEmpty else { return }
        isSyncing = true
        defer { isSyncing = false }
        // A save during a sync leaves needsSync set, so go round again.
        for _ in 0..<3 {
            guard let week = SavedWeekStore.load(userId: userId), week.needsSync else { return }
            let sent = SavedWeekStore.fingerprint(week.plan)
            do {
                let id = try await syncWeek(week.plan, rowId: week.rowId, goal: week.goal ?? goal)
                guard var latest = SavedWeekStore.load(userId: userId) else { return }
                latest.rowId = id ?? week.rowId
                let unchanged = SavedWeekStore.fingerprint(latest.plan) == sent
                if unchanged { latest.needsSync = false }
                SavedWeekStore.save(latest, userId: userId)
                if auth.user?.id == userId {
                    if unchanged, fingerprint(plan) == sent {
                        savedRowId = latest.rowId
                        editStatus = MealPlanView.savedSyncedCopy
                    } else if unchanged == false, fingerprint(plan) == SavedWeekStore.fingerprint(latest.plan) {
                        savedRowId = latest.rowId
                    }
                }
                if unchanged { return }
            } catch {
                return
            }
        }
    }

    private func syncWeek(_ week: MealPlanPayload, rowId: String?, goal: String) async throws -> String? {
        if let rowId {
            let response = try await APIClient.request(
                "/meal-plans/\(rowId)",
                method: "PUT",
                body: SavedWeekStore.syncBody(plan: week, goal: goal, userEdited: true),
                as: MealPlanSaveResponse.self
            )
            if response.success == true { return response.plan?.id ?? rowId }
            let missing = (response.error ?? "").lowercased().contains("not found")
            if !missing { throw APIError.server(response.error ?? "Could not save.") }
        }
        let response = try await APIClient.request(
            "/meal-plans",
            method: "POST",
            body: SavedWeekStore.syncBody(plan: week, goal: goal, userEdited: false),
            as: MealPlanSaveResponse.self
        )
        guard response.success == true else { throw APIError.server(response.error ?? "Could not save.") }
        return response.plan?.id
    }

    /// Keeps one undo step, swaps in the new days, and recomputes averages.
    /// The change is not saved until the user taps Save week, so the status
    /// line says so.
    private func commit(_ newDays: [MealPlanDay], message: String) {
        guard var current = plan else { return }
        undoSnapshot = current
        current.days = newDays
        let count = max(newDays.count, 1)
        let calSum = newDays.reduce(0) { $0 + ($1.dailyTotals?.calories ?? 0) }
        let proSum = newDays.reduce(0) { $0 + ($1.dailyTotals?.protein ?? 0) }
        current.avgDailyCalories = Int((Double(calSum) / Double(count)).rounded())
        current.avgDailyProtein = Int((Double(proSum) / Double(count)).rounded())
        plan = current
        editStatus = message + " Not saved yet."
        refreshUnsaved()
    }

    private func repeatDay() {
        guard let current = plan, let days = current.days, days.indices.contains(repeatDayIndex) else { return }
        let source = days[repeatDayIndex]
        let count = max(7, days.count)
        var out: [MealPlanDay] = []
        for index in 0..<count {
            out.append(MealPlanDay(day: dayName(days, index), meals: source.meals, dailyTotals: totals(for: source.meals)))
        }
        commit(out, message: "\(dayName(days, repeatDayIndex)) repeated across all \(count) days.")
    }

    private func alternateDinners() {
        guard let current = plan, let days = current.days, !days.isEmpty else { return }
        guard days.indices.contains(altDinnerA), days.indices.contains(altDinnerB),
              let dinnerA = days[altDinnerA].meals?.dinner,
              let dinnerB = days[altDinnerB].meals?.dinner else {
            editStatus = "Pick two dinners from the plan."
            return
        }
        if altDinnerA == altDinnerB || (dinnerA.name ?? "") == (dinnerB.name ?? "") {
            editStatus = "Pick two different dinners to alternate."
            return
        }
        let count = max(7, days.count)
        var out: [MealPlanDay] = []
        for index in 0..<count {
            let base = days[index % days.count]
            let meals = MealPlanMeals(
                breakfast: base.meals?.breakfast,
                lunch: base.meals?.lunch,
                dinner: index % 2 == 0 ? dinnerA : dinnerB,
                snack: base.meals?.snack
            )
            out.append(MealPlanDay(day: dayName(days, index), meals: meals, dailyTotals: totals(for: meals)))
        }
        commit(out, message: "Dinners alternate: \(dinnerA.name ?? "A") and \(dinnerB.name ?? "B").")
        showAltPanel = false
    }

    private func undoLastChange() {
        guard let snapshot = undoSnapshot else { return }
        plan = snapshot
        let maxIndex = max((snapshot.days?.count ?? 0) - 1, 0)
        repeatDayIndex = min(max(repeatDayIndex, 0), maxIndex)
        altDinnerA = min(max(altDinnerA, 0), maxIndex)
        altDinnerB = min(max(altDinnerB, 0), maxIndex)
        undoSnapshot = nil
        refreshUnsaved()
        editStatus = hasUnsaved ? "Last change undone. Not saved yet." : "Last change undone."
    }

    @ViewBuilder
    private func customiseCard(_ days: [MealPlanDay]) -> some View {
        let options = dinnerOptions(days)
        VStack(alignment: .leading, spacing: Theme.Spacing.three) {
            Text("Customise your week")
                .font(.headline)

            if days.count > 1 {
                Picker("Day to repeat", selection: $repeatDayIndex) {
                    ForEach(Array(days.enumerated()), id: \.offset) { index, _ in
                        Text(dayName(days, index)).tag(index)
                    }
                }
                .pickerStyle(.menu)
                .frame(minHeight: 44, alignment: .leading)
                .accessibilityIdentifier("plan-day-pick")
            }

            Button {
                repeatDay()
            } label: {
                Text("Repeat this day all week")
            }
            .buttonStyle(PlanControlButtonStyle(prominent: false))
            .disabled(days.isEmpty)
            .accessibilityIdentifier("plan-repeat-day")

            Button {
                showAltPanel.toggle()
                if showAltPanel { fillAltPickers(days) }
            } label: {
                Text("Alternate two dinners")
            }
            .buttonStyle(PlanControlButtonStyle(prominent: false))
            .disabled(options.isEmpty)
            .accessibilityValue(showAltPanel ? "Expanded" : "Collapsed")
            .accessibilityIdentifier("plan-alt-open")

            if showAltPanel && !options.isEmpty {
                VStack(alignment: .leading, spacing: Theme.Spacing.two) {
                    Text("Dinner A (days 1, 3, 5, 7)")
                        .font(.subheadline.weight(.semibold))
                    Picker("Dinner A (days 1, 3, 5, 7)", selection: $altDinnerA) {
                        ForEach(options) { option in
                            Text(option.label).tag(option.id)
                        }
                    }
                    .pickerStyle(.menu)
                    .labelsHidden()
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .accessibilityLabel("Dinner A")
                    .accessibilityIdentifier("plan-alt-a")

                    Text("Dinner B (days 2, 4, 6)")
                        .font(.subheadline.weight(.semibold))
                    Picker("Dinner B (days 2, 4, 6)", selection: $altDinnerB) {
                        ForEach(options) { option in
                            Text(option.label).tag(option.id)
                        }
                    }
                    .pickerStyle(.menu)
                    .labelsHidden()
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .accessibilityLabel("Dinner B")
                    .accessibilityIdentifier("plan-alt-b")

                    Button {
                        alternateDinners()
                    } label: {
                        Text("Alternate these two dinners")
                    }
                    .buttonStyle(PlanControlButtonStyle(prominent: true))
                    .accessibilityIdentifier("plan-alt-apply")
                }
            }

            if hasUnsaved {
                Button {
                    Task { await saveWeek() }
                } label: {
                    Text(isSaving ? "Save week..." : "Save week")
                }
                .buttonStyle(PlanControlButtonStyle(prominent: true))
                .disabled(isSaving)
                .accessibilityIdentifier("plan-save-week")
            }

            if undoSnapshot != nil {
                Button {
                    undoLastChange()
                } label: {
                    Text("Undo last change")
                }
                .buttonStyle(PlanControlButtonStyle(prominent: false))
                .accessibilityIdentifier("plan-undo")
            }

            if let editStatus, !editStatus.isEmpty {
                Text(editStatus)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.fmSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("plan-edit-status")
            }
        }
        .padding(Theme.Spacing.four)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("plan-customise")
    }

    /// Symbol, explanation, and action. A lone button is not an empty state.
    private var planEmptyState: some View {
        VStack(spacing: Theme.Spacing.three) {
            Image(systemName: "calendar")
                .font(.system(size: 32))
                .symbolRenderingMode(.hierarchical)
                .foregroundStyle(Theme.fmBrand)
            Text("No plan yet")
                .font(.headline.weight(.semibold))
            Text("Set your targets and FitMunch builds 7 days of meals.")
                .font(.subheadline)
                .foregroundStyle(Theme.fmSecondary)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, Theme.Spacing.six)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("plan-empty")
    }

    private var generateButton: some View {
        Button {
            Task { await generate() }
        } label: {
            Text(isLoading ? "Building your week…" : (plan == nil ? "Build my week" : "Generate 7-day plan"))
                .font(.headline.weight(.semibold))
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 52)
        }
        .background(Theme.fmBrand.opacity(isLoading ? 0.85 : 1))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .disabled(isLoading)
        .accessibilityLabel("Generate 7-day plan")
        .accessibilityIdentifier("plan-generate")
    }

    private func labeledField(_ title: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.one) {
            Text(title).font(.caption).foregroundStyle(.secondary)
            TextField(title, text: text)
                .keyboardType(.numberPad)
                .textFieldStyle(.roundedBorder)
        }
    }

    /// The id is on the meal-name text, a leaf static text. Container ids were
    /// not in the XCTest tree.
    @ViewBuilder
    private func mealRow(_ label: String, _ meal: MealPlanMeal?, identifier: String? = nil, showIngredients: Bool = false) -> some View {
        if let meal {
            if let identifier {
                mealRowLabel(label, meal, identifier: identifier, showIngredients: showIngredients)
                    .id(identifier)
            } else {
                mealRowLabel(label, meal, identifier: nil, showIngredients: showIngredients)
                    .accessibilityElement(children: .contain)
            }
        }
    }

    private func mealRowLabel(_ label: String, _ meal: MealPlanMeal, identifier: String? = nil, showIngredients: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            mealName(label, meal, identifier: identifier)
            Text("\(meal.calories ?? 0) kcal · \(meal.protein ?? 0)g protein per serve · \(meal.prepMins ?? 0) min")
                .font(.caption)
                .foregroundStyle(.secondary)
            if showIngredients {
                ingredientList(meal)
            }
        }
    }

    /// Ingredients with quantities under a meal. A meal with none says so.
    @ViewBuilder
    private func ingredientList(_ meal: MealPlanMeal) -> some View {
        if meal.ingredients.isEmpty {
            Text("No ingredient list for this meal.")
                .font(.caption)
                .foregroundStyle(Theme.fmSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 4)
                .accessibilityIdentifier("plan-ingredients-empty")
        } else {
            PlanIngredientsToggle(ingredients: meal.ingredients)
                .padding(.top, 2)
        }
    }

    /// Own expand state and a plain Button toggle, so the control and every
    /// ingredient line carry their own leaf identifiers (no container ids).
    private struct PlanIngredientsToggle: View {
        let ingredients: [MealPlanIngredient]
        @State private var isExpanded = false

        var body: some View {
            VStack(alignment: .leading, spacing: 4) {
                Button {
                    isExpanded.toggle()
                } label: {
                    HStack(spacing: 6) {
                        Text("Ingredients (\(ingredients.count))")
                            .font(.footnote.weight(.semibold))
                        Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                            .font(.caption.weight(.semibold))
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(Theme.brandGreen)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(isExpanded ? "expanded" : "collapsed")
                .accessibilityIdentifier("plan-ingredients-toggle")

                if isExpanded {
                    ForEach(Array(ingredients.enumerated()), id: \.offset) { index, ingredient in
                        Text(ingredient.qty.isEmpty ? ingredient.name : "\(ingredient.name) · \(ingredient.qty)")
                            .font(.footnote)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityIdentifier("plan-ingredient-line-\(index)")
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func mealName(_ label: String, _ meal: MealPlanMeal, identifier: String?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label.uppercased())
                .font(.caption.weight(.semibold))
                .tracking(0.5)
                .foregroundStyle(Theme.fmSecondary)
            Text(meal.name ?? "Meal")
                .font(.headline.weight(.semibold))
                .modifier(MealNameID(identifier: identifier))
        }
    }

    private struct MealNameID: ViewModifier {
        let identifier: String?
        func body(content: Content) -> some View {
            if let identifier {
                content.accessibilityIdentifier(identifier)
            } else {
                content
            }
        }
    }

    private func generate() async {
        errorMessage = nil
        if consent.needsPrompt(auth.user?.id) {
            showConsent = true
            return
        }
        if consent.isDenied(auth.user?.id) {
            errorMessage = AIConsentCopy.planBlocked
            return
        }
        isLoading = true
        defer { isLoading = false }
        do {
            let response = try await APIClient.request(
                "/meal-plan/generate",
                method: "POST",
                body: [
                    "goal": goal,
                    "calories": Int(calories) ?? 2000,
                    "protein": Int(protein) ?? 150,
                    "days": 7,
                ],
                as: MealPlanGenerateResponse.self
            )
            if response.upgrade == true {
                freeLimitHits += 1
                showPaywall = true
                errorMessage = response.error ?? "Upgrade for more AI meal plans."
                return
            }
            guard response.success == true, let newPlan = response.plan else {
                // A success with no week and a notice (for example an unreadable
                // allergy list) must show that notice, not a generic failure.
                let note = (response.notice ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if response.success == true, !note.isEmpty {
                    self.plan = nil
                    planNotice = note
                    planSource = response.source
                    resetEdits()
                    refreshUnsaved()
                    return
                }
                throw APIError.server(response.error ?? "Could not generate plan.")
            }
            adopt(newPlan, notice: response.notice, source: response.source)
            plansGenerated += 1
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

/// How much of the seeded week fits above the Generate bar. Monday
/// breakfast, lunch, and dinner are always shown; only extras are optional.
private enum StoreWeekStop {
    case full, snack, dinner

    func includes(_ meal: String) -> Bool {
        switch self {
        case .full, .snack:
            return true
        case .dinner:
            return meal != "Snack"
        }
    }
}

/// One-point fold marker. A SwiftUI shape's accessibility frame was not the
/// bar's top edge, so the UI test reads this view's bounds.
private struct FoldMarker: UIViewRepresentable {
    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isAccessibilityElement = true
        view.accessibilityIdentifier = "plan-fold"
        view.accessibilityLabel = "plan-fold"
        view.backgroundColor = UIColor.separator
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {}
}

/// A dinner choice in the alternate-two-dinners pickers. `id` is the day index.
private struct PlanDinnerOption: Identifiable {
    let id: Int
    let label: String
}

/// Full-width control, at least 44pt tall, wraps at large Dynamic Type.
private struct PlanControlButtonStyle: ButtonStyle {
    let prominent: Bool
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(prominent ? Color.white : Theme.brandGreen)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, minHeight: 44)
            .padding(.vertical, Theme.Spacing.two)
            .padding(.horizontal, Theme.Spacing.three)
            .background(
                prominent ? Theme.buttonFill : Theme.brandGreenSoft,
                in: RoundedRectangle(cornerRadius: Theme.Radius.medium, style: .continuous)
            )
            .opacity(!isEnabled ? 0.55 : (configuration.isPressed ? 0.88 : 1))
            .contentShape(Rectangle())
    }
}

/// One line on the 7-day shopping list.
private struct PlanShoppingItem: Identifiable, Equatable {
    /// Normalised ingredient name. Stable across launches.
    let id: String
    let name: String
    let qty: String
}

/// Builds the week's shopping list from every meal's ingredients. Items are
/// merged by normalised name. Quantities are summed only when the units
/// match; otherwise they are listed side by side. The server sends no
/// category, so the list is alphabetical.
private enum PlanShoppingAggregator {
    private struct Accumulator {
        var name: String
        var units: [String] = []
        var totals: [String: Double] = [:]
        var extras: [String] = []
        var mealCount = 0
    }

    private static let unitAliases: [String: String] = [
        "gram": "g", "grams": "g", "gm": "g",
        "kilogram": "kg", "kilograms": "kg", "kgs": "kg",
        "milliliter": "ml", "millilitre": "ml", "milliliters": "ml", "millilitres": "ml", "mls": "ml",
        "litre": "l", "liter": "l", "litres": "l", "liters": "l",
        "tablespoon": "tbsp", "tablespoons": "tbsp", "tbs": "tbsp",
        "teaspoon": "tsp", "teaspoons": "tsp",
        "cups": "cup", "slices": "slice", "pieces": "piece", "pcs": "piece", "cloves": "clove",
    ]

    private static let attachedUnits: Set<String> = ["g", "kg", "mg", "ml", "l"]

    static func items(from days: [MealPlanDay]) -> [PlanShoppingItem] {
        var table: [String: Accumulator] = [:]
        for day in days {
            let meals = [day.meals?.breakfast, day.meals?.lunch, day.meals?.dinner, day.meals?.snack]
            for case let meal? in meals {
                for ingredient in meal.ingredients {
                    let key = normalise(ingredient.name)
                    if key.isEmpty { continue }
                    var entry = table[key] ?? Accumulator(name: display(ingredient.name))
                    entry.mealCount += 1
                    if let parsed = parse(ingredient.qty) {
                        if entry.totals[parsed.unit] == nil { entry.units.append(parsed.unit) }
                        entry.totals[parsed.unit, default: 0] += parsed.amount
                    } else {
                        let raw = ingredient.qty.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !raw.isEmpty && !entry.extras.contains(raw) { entry.extras.append(raw) }
                    }
                    table[key] = entry
                }
            }
        }
        let built: [PlanShoppingItem] = table.map { key, entry in
            var parts: [String] = entry.units.map { unit in
                format(entry.totals[unit] ?? 0, unit: unit)
            }
            parts.append(contentsOf: entry.extras)
            if parts.isEmpty {
                parts.append("for \(entry.mealCount) meal\(entry.mealCount == 1 ? "" : "s")")
            }
            return PlanShoppingItem(id: key, name: entry.name, qty: parts.joined(separator: " + "))
        }
        return built.sorted { lhs, rhs in
            let order = lhs.name.localizedCaseInsensitiveCompare(rhs.name)
            if order == .orderedSame { return lhs.id < rhs.id }
            return order == .orderedAscending
        }
    }

    /// Stable identity for a plan: FNV-1a over the sorted item names.
    /// Swift's own hashValue changes every launch, so it cannot be used.
    static func planKey(for items: [PlanShoppingItem]) -> String {
        let joined = items.map { $0.id }.sorted().joined(separator: "|")
        var hash: UInt64 = 14695981039346656037
        for byte in joined.utf8 {
            hash ^= UInt64(byte)
            hash = hash &* 1099511628211
        }
        return String(hash, radix: 16)
    }

    private static func withoutParentheses(_ text: String) -> String {
        var out = ""
        var depth = 0
        for ch in text {
            if ch == "(" {
                depth += 1
            } else if ch == ")" {
                depth = max(0, depth - 1)
            } else if depth == 0 {
                out.append(ch)
            }
        }
        return out
    }

    private static func normalise(_ name: String) -> String {
        let words = withoutParentheses(name.lowercased())
            .split(whereSeparator: { !$0.isLetter && !$0.isNumber })
            .map { String($0) }
        var joined = words.joined(separator: " ")
        if joined.count > 3 && joined.hasSuffix("s") && !joined.hasSuffix("ss") && !joined.hasSuffix("us") {
            joined.removeLast()
        }
        return joined
    }

    private static func display(_ name: String) -> String {
        let words = withoutParentheses(name)
            .split(whereSeparator: { $0.isWhitespace })
            .map { String($0) }
        let cleaned = words.joined(separator: " ")
        return cleaned.isEmpty ? name.trimmingCharacters(in: .whitespacesAndNewlines) : cleaned
    }

    /// "150g", "2 tbsp" and "3" parse. Anything with extra words, such as
    /// "2 large eggs" or "1/2 cup", returns nil and is listed as written.
    private static func parse(_ raw: String) -> (amount: Double, unit: String)? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        var number = ""
        var index = text.startIndex
        while index < text.endIndex, text[index].isASCII, text[index].isNumber || text[index] == "." {
            number.append(text[index])
            index = text.index(after: index)
        }
        guard !number.isEmpty, let amount = Double(number) else { return nil }
        let rest = String(text[index...]).trimmingCharacters(in: .whitespaces)
        var unit = ""
        var tail = rest.startIndex
        while tail < rest.endIndex, rest[tail].isLetter {
            unit.append(rest[tail])
            tail = rest.index(after: tail)
        }
        let remainder = String(rest[tail...]).trimmingCharacters(in: .whitespaces)
        if !remainder.isEmpty { return nil }
        return (amount, unitAliases[unit] ?? unit)
    }

    private static func format(_ amount: Double, unit: String) -> String {
        let rounded = (amount * 10).rounded() / 10
        let number: String
        if abs(rounded) < 1_000_000_000 && rounded == rounded.rounded() {
            number = String(Int(rounded))
        } else {
            number = String(format: "%.1f", rounded)
        }
        if unit.isEmpty { return number }
        return attachedUnits.contains(unit) ? number + unit : number + " " + unit
    }
}

/// The 7-day shopping list with check-off. Ticks persist in UserDefaults
/// per plan and normalised ingredient name, so they survive relaunch and
/// edits of the same week but never carry to a different plan.
private struct PlanShoppingListSection: View {
    let items: [PlanShoppingItem]
    let userId: String?
    let planKey: String

    @State private var ticked: Set<String> = []

    /// One key per plan, holding normalised ingredient names (item.id). The
    /// caller passes the plan's original key, so Repeat and Alternate edits of
    /// the same week keep their ticks and a different plan starts clean.
    private var storageKey: String { "planShoppingTicks." + SavedWeekStore.scope(userId) + "." + planKey }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.two) {
            Text("Shopping list for the week")
                .font(.headline)

            if items.isEmpty {
                Text("No ingredients to list yet. They appear here when the plan includes ingredients.")
                    .font(.footnote)
                    .foregroundStyle(Theme.fmSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("plan-shopping-empty")
            } else {
                Text("\(ticked.count) of \(items.count) ticked")
                    .font(.footnote)
                    .foregroundStyle(Theme.fmSecondary)
                    .accessibilityIdentifier("plan-shopping-count")

                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    row(index: index, item: item)
                }

                Button {
                    clearTicks()
                } label: {
                    Text("Clear ticks")
                }
                .buttonStyle(PlanControlButtonStyle(prominent: false))
                .disabled(ticked.isEmpty)
                .accessibilityIdentifier("plan-shopping-clear")
            }
        }
        .padding(Theme.Spacing.four)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("plan-shopping-list")
        .onAppear { loadTicks() }
        .onChange(of: planKey) { _, _ in loadTicks() }
        .onChange(of: userId) { _, _ in loadTicks() }
        .onChange(of: items) { _, _ in loadTicks() }
    }

    private func row(index: Int, item: PlanShoppingItem) -> some View {
        let isTicked = ticked.contains(item.id)
        return Button {
            toggle(item)
        } label: {
            HStack(alignment: .top, spacing: Theme.Spacing.three) {
                Image(systemName: isTicked ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(isTicked ? Theme.brandGreen : Theme.fmSecondary)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.name)
                        .font(.body)
                        .strikethrough(isTicked)
                        .foregroundStyle(isTicked ? Theme.fmSecondary : Color.primary)
                        .fixedSize(horizontal: false, vertical: true)
                    if !item.qty.isEmpty {
                        Text(item.qty)
                            .font(.caption)
                            .foregroundStyle(Theme.fmSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(item.qty.isEmpty ? item.name : "\(item.name), \(item.qty)")
        .accessibilityValue(isTicked ? "Ticked" : "Not ticked")
        .accessibilityIdentifier("plan-shopping-item-\(index)")
    }

    private func toggle(_ item: PlanShoppingItem) {
        if ticked.contains(item.id) {
            ticked.remove(item.id)
        } else {
            ticked.insert(item.id)
        }
        saveTicks()
    }

    private func clearTicks() {
        ticked = []
        saveTicks()
    }

    private func loadTicks() {
        let saved = UserDefaults.standard.stringArray(forKey: storageKey) ?? []
        ticked = Set(saved).intersection(Set(items.map { $0.id }))
    }

    /// Merge into the stored set so ticks on items outside the current plan survive.
    private func saveTicks() {
        let saved = Set(UserDefaults.standard.stringArray(forKey: storageKey) ?? [])
        let current = Set(items.map { $0.id })
        let merged = saved.subtracting(current).union(ticked)
        if merged.isEmpty {
            UserDefaults.standard.removeObject(forKey: storageKey)
        } else {
            // Cap growth: keep the current plan's ticks first, then the
            // alphabetically first leftovers, up to 300 names in total.
            let maxStored = 300
            let keepCurrent = Array(ticked.sorted().prefix(maxStored))
            let room = maxStored - keepCurrent.count
            let others = Array(merged.subtracting(ticked).sorted().prefix(room))
            UserDefaults.standard.set((keepCurrent + others).sorted(), forKey: storageKey)
        }
    }
}

#Preview {
    MealPlanView()
        .environmentObject(AuthManager.shared)
}
