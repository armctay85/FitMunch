import SwiftData
import SwiftUI
import UIKit

/// Name and email drawn on Me. The retired Alex Chen placeholder stays blank.
/// A signed-in account keeps its own name and its own email.
enum SignedInProfile {
    static func lines(name rawName: String, email rawEmail: String) -> (name: String, email: String)? {
        let name = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
        let email = rawEmail.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty && email.isEmpty { return nil }
        if name == "Alex Chen" || email == "alex@fitmunch.com.au" { return nil }
        let title = name.isEmpty ? email : name
        return (title, email)
    }
}

/// Settings screen for user preferences and app management
struct SettingsView: View {
    var privacyRequest: Int = 0
    @StateObject private var viewModel = SettingsViewModel()
    @EnvironmentObject private var auth: AuthManager
    @State private var showLogoutAlert = false
    @State private var showResetAlert = false
    @State private var showDeleteAlert = false
    @State private var showDeleteError = false
    @State private var deleteErrorText = ""
    @State private var navigateToOnboarding = false
    @State private var showPaywall = false
    @State private var exportCSV: String?
    @State private var exportError: String?
    @State private var privacyExpanded = false
    @ObservedObject private var premium = PremiumManager.shared
    @ObservedObject private var consent = AIDataConsent.shared
    @Environment(\.modelContext) private var modelContext

    /// Signed-in name and email. A real account always shows both of its own fields.
    private var signedInProfile: (name: String, email: String)? {
        guard let user = auth.user else { return nil }
        return SignedInProfile.lines(name: user.name, email: user.email)
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
            List {
                Section {
                    NavigationLink {
                        HistoryView(modelContext: modelContext, embedded: true)
                    } label: {
                        Label("Progress", systemImage: "chart.line.uptrend.xyaxis")
                    }
                    .accessibilityIdentifier("me-progress")
                }

                // Profile section. Name and email come from the signed-in account only.
                Section {
                    if let profile = signedInProfile {
                        HStack(alignment: .center, spacing: Theme.Spacing.three) {
                            // FitMunch mark, never a person photo or a person glyph.
                            Image("LaunchLogo")
                                .resizable()
                                .scaledToFit()
                                .frame(width: 50, height: 50)
                                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                                .accessibilityHidden(true)
                                .accessibilityIdentifier("me-avatar-mark")

                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 8) {
                                    Text(profile.name)
                                        .font(.title3.weight(.semibold))
                                        .lineLimit(1)
                                        .truncationMode(.tail)
                                    if premium.isPremium {
                                        Text("Premium")
                                            .font(.footnote.weight(.semibold))
                                            .lineLimit(1)
                                            .padding(.horizontal, 10)
                                            .padding(.vertical, 6)
                                            .background(Color(red: 214.0 / 255, green: 235.0 / 255, blue: 221.0 / 255))
                                            .foregroundStyle(Color(red: 15.0 / 255, green: 95.0 / 255, blue: 46.0 / 255))
                                            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                            .accessibilityIdentifier("me-premium-badge")
                                    }
                                }
                                if !profile.email.isEmpty {
                                    Text(profile.email)
                                        .font(.subheadline)
                                        .foregroundStyle(Theme.fmSecondary)
                                        .lineLimit(1)
                                        .truncationMode(.middle)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }
                        }
                        .padding(.vertical, 8)
                        .accessibilityElement(children: .contain)
                    } else if ScreenshotLaunch.isActive {
                        // Screenshot flag only. The mark stays, with no seeded name or email.
                        HStack(alignment: .center, spacing: Theme.Spacing.three) {
                            Image("LaunchLogo")
                                .resizable()
                                .scaledToFit()
                                .frame(width: 50, height: 50)
                                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                                .accessibilityHidden(true)
                                .accessibilityIdentifier("me-avatar-mark")
                            if premium.isPremium {
                                Text("Premium")
                                    .font(.footnote.weight(.semibold))
                                    .lineLimit(1)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 6)
                                    .background(Color(red: 214.0 / 255, green: 235.0 / 255, blue: 221.0 / 255))
                                    .foregroundStyle(Color(red: 15.0 / 255, green: 95.0 / 255, blue: 46.0 / 255))
                                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                    .accessibilityIdentifier("me-premium-badge")
                            }
                        }
                        .padding(.vertical, 8)
                        .accessibilityElement(children: .contain)
                    } else {
                        VStack(alignment: .leading, spacing: Theme.Spacing.two) {
                            Label("No profile yet", systemImage: "person.crop.circle.badge.plus")
                                .font(.headline)
                                .symbolRenderingMode(.hierarchical)
                                .foregroundStyle(Theme.brandGreen)
                            Text("Sign in and your name and email show up here.")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                        .padding(.vertical, 8)
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("me-profile-empty")
                    }

                    // Dedicated full-width List row. Nested buttons inside the profile HStack were untappable on iPad.
                    if !premium.isPremium {
                        Button {
                            showPaywall = true
                        } label: {
                            Label("Upgrade", systemImage: "crown.fill")
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.borderless)
                        .accessibilityIdentifier("settings-upgrade")
                    }
                } header: {
                    sectionHeader("Profile")
                }

                Section {
                    HStack {
                        Text("Version")
                            .font(.body)
                        Spacer()
                        Text("\(viewModel.appVersion) (\(viewModel.buildNumber))")
                            .font(.body)
                            .foregroundStyle(Theme.fmSecondary)
                    }
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("me-about-version")
                    aboutRow("Privacy Policy", identifier: "me-about-privacy") {
                        viewModel.viewPrivacyPolicy()
                    }
                    aboutRow("Terms of Use", identifier: "me-about-terms") {
                        viewModel.viewTermsOfService()
                    }
                    aboutRow("Contact support", identifier: "me-about-support") {
                        viewModel.contactSupport()
                    }
                } header: {
                    sectionHeader("About", identifier: "me-about")
                }

                // Dark Mode is the last row at rest on 6.5, 6.7, and 6.9. The clear
                // footer keeps the tab bar's top edge in this gap, so no row is cut
                // by the bar. Notifications and Metric Units are one scroll below.
                Section {
                    Toggle("Dark Mode", isOn: $viewModel.isDarkMode)
                        .tint(Theme.fmBrand)
                        .accessibilityIdentifier("me-dark-mode")
                        .onChange(of: viewModel.isDarkMode) { _, newValue in
                            viewModel.applyDarkMode(newValue)
                        }
                } footer: {
                    Color.clear
                        .frame(height: 72)
                        .accessibilityHidden(true)
                }

                Section {
                    Toggle("Notifications", isOn: $viewModel.notificationsEnabled)
                        .onChange(of: viewModel.notificationsEnabled) { _, newValue in
                            viewModel.setNotificationsEnabled(newValue)
                        }
                    
                    Toggle("Metric Units", isOn: $viewModel.useMetricUnits)
                        .onChange(of: viewModel.useMetricUnits) { _, newValue in
                            viewModel.setMetricUnits(newValue)
                        }
                }

                Section {
                    Toggle("AI features", isOn: Binding(
                        get: { consent.allows(auth.user?.id) },
                        set: { turnedOn in
                            if turnedOn {
                                Task { await consent.allow(userId: auth.user?.id) }
                            } else {
                                consent.deny(userId: auth.user?.id)
                            }
                        }
                    ))
                    .accessibilityIdentifier("me-ai-consent")
                    // List buttons drop their accessibilityIdentifier on iOS 26.
                    // The id sits on this label, above the paragraph, so the row
                    // stays in the tree whenever Me is on screen.
                    PrivacyMoreRow(
                        title: privacyExpanded || privacyRequest > 0 ? "Show less" : "Read more"
                    ) {
                        privacyExpanded.toggle()
                    }
                    if privacyExpanded || privacyRequest > 0 {
                        Text("Coach sends up to 12 recent messages, including replies. The server keeps at most 20. Age, weight, height, goal, and diet come from the account profile. FitMunch may send this through OpenRouter (United States) to a model host with zero data retention, most likely in the United States. Otherwise, or if that fails, it tries xAI, then OpenAI, then Anthropic, all in the United States. A receipt photo may go through OpenRouter to a model host, or to xAI or OpenAI as fallbacks. It is processed most likely in the United States or in other countries outside China. FitMunch asks OpenRouter to skip providers based in China. It never goes to Anthropic. A failed read is not shown as your shop. A meal plan sends the goal as a label, calories, protein, and the number of days.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                } header: {
                    sectionHeader("Privacy", identifier: "me-privacy")
                } footer: {
                    Text("Off blocks Coach, receipt scan, meal plans, insights, and the weekly review.")
                }
                .id("me-privacy")
                
                // Subscription section
                Section {
                    if premium.isPremium {
                        HStack {
                            Text("Status")
                            Spacer()
                            Text("Active")
                                .foregroundColor(.green)
                                .fontWeight(.semibold)
                        }
                        
                        Button("Manage Subscription") {
                            if let url = URL(string: "https://apps.apple.com/account/subscriptions") {
                                UIApplication.shared.open(url)
                            }
                        }
                        .foregroundStyle(Theme.brandGreen)
                    } else {
                        Button {
                            showPaywall = true
                        } label: {
                            Label("Upgrade to Premium", systemImage: "crown.fill")
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.borderless)
                        .foregroundStyle(Theme.brandGreen)
                        .accessibilityIdentifier("settings-upgrade-premium")
                    }
                    
                    Button("Restore Purchases") {
                        Task {
                            await viewModel.restorePurchases()
                        }
                    }
                    .foregroundStyle(Theme.brandGreen)
                    .disabled(viewModel.isLoading)
                } header: {
                    sectionHeader("Subscription")
                }
                
                // Support section
                Section {
                    NavigationLink {
                        SourcesView()
                    } label: {
                        Text("Sources")
                            .accessibilityIdentifier("me-sources")
                    }
                    Button("Rate the App") {
                        if let url = URL(string: "https://apps.apple.com/app/id6760215679?action=write-review") {
                            UIApplication.shared.open(url)
                        }
                    }
                    .foregroundStyle(Theme.brandGreen)
                } header: {
                    sectionHeader("Support")
                }
                
                // Data section
                Section {
                    Button("Export Data") {
                        prepareExport()
                    }
                    .accessibilityIdentifier("settings-export")
                    .foregroundStyle(Theme.brandGreen)
                    .disabled(!premium.isPremium)
                    
                    Button("Reset Data", role: .destructive) {
                        showResetAlert = true
                    }
                } header: {
                    sectionHeader("Data")
                }
                
                // Account section
                Section {
                    if let user = auth.user {
                        HStack {
                            Text("Signed in as")
                            Spacer()
                            Text(user.email)
                                .foregroundColor(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                    }
                    Button("Log Out", role: .destructive) {
                        showLogoutAlert = true
                    }
                    Button("Delete Account", role: .destructive) {
                        showDeleteAlert = true
                    }
                    .accessibilityIdentifier("settings-delete-account")
                } header: {
                    sectionHeader("Account")
                }
            }
            .font(.body)
            .navigationTitle("Me")
            .scrollContentBackground(.hidden)
            .background(Theme.surface)
            .restsClearOfTabBar()
            .onAppear {
                viewModel.loadPreferences()
                if privacyRequest > 0 {
                    expandPrivacy(proxy)
                }
            }
            .onChange(of: privacyRequest) { _, value in
                guard value > 0 else { return }
                expandPrivacy(proxy)
            }
            .onReceive(NotificationCenter.default.publisher(for: .fitMunchOpenPrivacy)) { _ in
                expandPrivacy(proxy)
            }
            .overlay {
                if viewModel.isLoading {
                    LoadingSkeletonScreen(rows: 3, label: "Loading", identifier: "me-loading")
                }
            }
            .alert("Purchases", isPresented: Binding(
                get: { viewModel.noticeMessage != nil },
                set: { if !$0 { viewModel.noticeMessage = nil } }
            )) {
                Button("OK") {
                    viewModel.noticeMessage = nil
                }
            } message: {
                Text(viewModel.noticeMessage ?? "")
            }
            .alert("Error", isPresented: Binding(
                get: { viewModel.errorMessage != nil },
                set: { if !$0 { viewModel.errorMessage = nil } }
            )) {
                Button("OK") {
                    viewModel.errorMessage = nil
                }
            } message: {
                Text(viewModel.errorMessage ?? "")
            }
            .alert("Log Out", isPresented: $showLogoutAlert) {
                Button("Cancel", role: .cancel) { }
                Button("Log Out", role: .destructive) {
                    viewModel.logOut()
                    auth.logout()
                }
            } message: {
                Text("Are you sure you want to log out? Your local data will be preserved.")
            }
            .alert("Delete Account", isPresented: $showDeleteAlert) {
                Button("Cancel", role: .cancel) { }
                Button("Manage Subscription") {
                    if let url = URL(string: "https://apps.apple.com/account/subscriptions") {
                        UIApplication.shared.open(url)
                    }
                }
                Button("Delete Everything", role: .destructive) {
                    Task {
                        let deleted = await auth.deleteAccount()
                        if deleted {
                            wipeLocalAccountData()
                        } else {
                            deleteErrorText = auth.errorMessage ?? "Could not delete account."
                            showDeleteError = true
                        }
                    }
                }
            } message: {
                Text("This permanently deletes your FitMunch account and all data (meals, plans and progress) on all devices. Apple billing continues until you cancel it. This cannot be undone.")
            }
            .alert("Could not delete account", isPresented: $showDeleteError) {
                Button("OK", role: .cancel) { }
            } message: {
                Text(deleteErrorText)
            }
            .alert("Reset Data", isPresented: $showResetAlert) {
                Button("Cancel", role: .cancel) { }
                Button("Reset", role: .destructive) {
                    resetLocalLogs()
                }
            } message: {
                Text("This deletes the meal and workout logs on this iPhone. Your account, goals and synced history stay.")
            }
            .navigationDestination(isPresented: $navigateToOnboarding) {
                OnboardingView()
            }
            .fullScreenCover(isPresented: $showPaywall) {
                PaywallView()
            }
            .sheet(isPresented: Binding(
                get: { exportCSV != nil },
                set: { if !$0 { exportCSV = nil } }
            )) {
                if let exportCSV {
                    ExportSheet(data: exportCSV)
                }
            }
            .alert("Export", isPresented: Binding(
                get: { exportError != nil },
                set: { if !$0 { exportError = nil } }
            )) {
                Button("Try again") { prepareExport() }
                Button("OK", role: .cancel) { exportError = nil }
            } message: {
                Text(exportError ?? "")
            }
            }
        }
    }

    /// Upgrade uses a borderless list button and XCTest can see that identifier.
    /// A background label in this section did not publish me-about-privacy.
    /// The id sits on the 44pt label and on the button that receives the tap.
    private func sectionHeader(_ title: String, identifier: String? = nil) -> some View {
        Text(title.uppercased())
            .font(.footnote.weight(.semibold))
            .tracking(0.5)
            .foregroundStyle(Theme.fmSecondary)
            .textCase(nil)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityLabel(title)
            .modifier(SettingsHeaderID(identifier))
    }

    private func aboutRow(_ title: String, identifier: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Text(title)
                    .font(.body)
                    .foregroundStyle(.primary)
                Spacer(minLength: 8)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.fmSecondary)
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
            .accessibilityIdentifier(identifier)
        }
        .buttonStyle(.borderless)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .accessibilityIdentifier(identifier)
    }

    private func expandPrivacy(_ proxy: ScrollViewProxy) {
        privacyExpanded = true
        DispatchQueue.main.async {
            proxy.scrollTo("me-privacy", anchor: .top)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
            proxy.scrollTo("me-privacy", anchor: .top)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) {
            proxy.scrollTo("me-privacy", anchor: .top)
        }
    }

    private func wipeLocalAccountData() {
        resetLocalLogs()
        if let userId = auth.user?.id {
            UserDefaults.standard.removeObject(forKey: "aiDataConsent.\(userId)")
            UserDefaults.standard.removeObject(forKey: "aiDataConsentVersion.\(userId)")
        }
    }

    /// Deletes on-device meal and training logs. Meals cascade to their foods.
    /// A failed save rolls the context back. The account stays signed in.
    private func resetLocalLogs() {
        do {
            for meal in try modelContext.fetch(FetchDescriptor<Meal>()) {
                modelContext.delete(meal)
            }
            for log in try modelContext.fetch(FetchDescriptor<WorkoutLog>()) {
                modelContext.delete(log)
            }
            try modelContext.save()
            UserDefaults.standard.removeObject(forKey: "completedWorkoutDays")
        } catch {
            modelContext.rollback()
            viewModel.errorMessage = "Couldn't reset your logs. Try again."
        }
    }

    /// A failed fetch stays on the error alert. It does not open Export Complete.
    private func prepareExport() {
        do {
            exportError = nil
            exportCSV = try mealExportCSV()
        } catch {
            exportCSV = nil
            exportError = "Couldn't prepare your export. Try again."
        }
    }

    private func mealExportCSV() throws -> String {
        let descriptor = FetchDescriptor<Meal>(sortBy: [SortDescriptor(\.date, order: .forward)])
        let meals = try modelContext.fetch(descriptor)
        let rows = meals.map { meal in
            [
                Constants.dateFormatter.string(from: meal.date),
                meal.name,
                "\(meal.totalCalories)",
                "\(meal.totalProtein)",
                "\(meal.totalCarbs)",
                "\(meal.totalFats)",
            ]
        }
        return MealCSV.document(rows: rows)
    }
}

/// Disclosure label for the privacy paragraph. A List `Button` does not
/// publish `me-privacy-more` to XCTest. The id is on the text, and on a
/// UIKit label behind it, so one of them stays in the tree on Me.
private struct PrivacyMoreRow: View {
    var title: String
    var action: () -> Void

    var body: some View {
        Text(title)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.brandGreen)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture(perform: action)
            .accessibilityLabel(title)
            .accessibilityIdentifier("me-privacy-more")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction(.default, action)
            .background {
                PrivacyMoreAnchor(title: title)
            }
    }
}

/// Clear label with the same identifier. Created once so List updates do not
/// rebuild the accessibility node. It does not draw its own title.
private struct PrivacyMoreAnchor: UIViewRepresentable {
    var title: String

    func makeUIView(context: Context) -> UILabel {
        let label = UILabel()
        label.backgroundColor = .clear
        label.textColor = .clear
        label.font = .preferredFont(forTextStyle: .footnote)
        label.isUserInteractionEnabled = false
        label.isAccessibilityElement = true
        label.accessibilityIdentifier = "me-privacy-more"
        label.accessibilityTraits = .button
        return label
    }

    func updateUIView(_ label: UILabel, context: Context) {
        label.text = title
        label.textColor = .clear
        label.accessibilityLabel = title
        label.accessibilityIdentifier = "me-privacy-more"
        label.accessibilityTraits = .button
        label.isAccessibilityElement = true
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UILabel, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? 44, height: max(proposal.height ?? 44, 44))
    }
}

private struct SettingsHeaderID: ViewModifier {
    var identifier: String?

    init(_ identifier: String?) {
        self.identifier = identifier
    }

    @ViewBuilder
    func body(content: Content) -> some View {
        if let identifier {
            content.accessibilityIdentifier(identifier)
        } else {
            content
        }
    }
}

/// Settings row with icon
private struct SettingsRow: View {
    let icon: String
    let title: String
    let color: Color
    
    var body: some View {
        HStack {
            Image(systemName: icon)
                .font(.headline)
                .foregroundColor(color)
                .frame(width: 30)
            
            Text(title)
                .font(.body)
            
            Spacer()
            
            Image(systemName: "chevron.right")
                .font(.caption)
                .foregroundColor(.secondary)
        }
        .padding(.vertical, 8)
    }
}

#Preview {
    SettingsView()
        .environmentObject(AuthManager.shared)
        .environmentObject(PremiumManager.shared)
}

/// Sheet that turns a few body and activity details into daily targets.
struct DailyTargetsSheet: View {
    private enum Field: Hashable { case age, height, weight }
    @FocusState private var focusedField: Field?
    @Environment(\.dismiss) private var dismiss
    @State private var goal: DailyTargets.Goal = .maintain
    @State private var sex: DailyTargets.Sex = .male
    @State private var activity: DailyTargets.Activity = .moderate
    @State private var ageText = ""
    @State private var heightText = ""
    @State private var weightText = ""

    private func number(_ text: String) -> Double? {
        Double(text.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: "."))
    }

    private var preview: DailyTargets.Result? {
        guard let age = number(ageText), let height = number(heightText), let weight = number(weightText) else { return nil }
        return DailyTargets.compute(age: age, sex: sex, heightCm: height, weightKg: weight,
                                    activity: activity, goal: goal)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Goal", selection: $goal) {
                        ForEach(DailyTargets.Goal.allCases) { Text($0.title).tag($0) }
                    }
                    .frame(minHeight: 44)
                    Picker("Sex", selection: $sex) {
                        ForEach(DailyTargets.Sex.allCases) { Text($0.title).tag($0) }
                    }
                    .frame(minHeight: 44)
                }

                Section {
                    HStack {
                        Text("Age")
                        Spacer()
                        TextField("16 to 100", text: $ageText)
                            .keyboardType(.numberPad)
                            .multilineTextAlignment(.trailing)
                            .accessibilityIdentifier("targets-age")
                            .focused($focusedField, equals: .age)
                    }
                    .frame(minHeight: 44)
                    HStack {
                        Text("Height (cm)")
                        Spacer()
                        TextField("120 to 230", text: $heightText)
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.trailing)
                            .accessibilityIdentifier("targets-height")
                            .focused($focusedField, equals: .height)
                    }
                    .frame(minHeight: 44)
                    HStack {
                        Text("Weight (kg)")
                        Spacer()
                        TextField("35 to 300", text: $weightText)
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.trailing)
                            .accessibilityIdentifier("targets-weight")
                            .focused($focusedField, equals: .weight)
                    }
                    .frame(minHeight: 44)
                }

                Section("Activity level") {
                    Picker("Activity level", selection: $activity) {
                        ForEach(DailyTargets.Activity.allCases) { level in
                            Text("\(level.title): \(level.detail)").tag(level)
                        }
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                }

                Section("Your targets") {
                    if let preview {
                        Text("\(preview.kcal) calories")
                        Text("\(preview.protein) g protein, \(preview.carbs) g carbs, \(preview.fat) g fat")
                    } else {
                        Text("Enter your age, height and weight to see your targets.")
                            .foregroundStyle(.secondary)
                    }
                    Text("These are estimates, not medical advice. Talk to a health professional before big changes to how you eat.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }

                Section {
                    Button("Save targets") {
                        if let preview {
                            DailyTargets.save(preview)
                            dismiss()
                        }
                    }
                    .frame(minHeight: 44)
                    .disabled(preview == nil)
                    .accessibilityIdentifier("targets-save")

                    Button("Use default targets", role: .destructive) {
                        DailyTargets.reset()
                        dismiss()
                    }
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("targets-reset")
                }
            }
            .navigationTitle("Set your daily targets")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .frame(minHeight: 44)
                }
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Done") { focusedField = nil }
                        .accessibilityIdentifier("targets-keyboard-done")
                }
            }
        }
        .accessibilityIdentifier("targets-sheet")
    }
}