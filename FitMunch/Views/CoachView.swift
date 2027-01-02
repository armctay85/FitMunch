import SwiftUI
import UIKit

/// AI Coach chat. Same brain as the web app, grounded in the user's account.
struct CoachView: View {
    @EnvironmentObject private var auth: AuthManager
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var messages: [ChatMessage] = []
    @State private var input = ""
    @State private var intent = "general"
    @State private var isSending = false
    @State private var isTyping = false
    @State private var remaining: Int?
    @State private var showPaywall = false
    @State private var freeLimitHits = 0
    @State private var showConsent = false
    @State private var consentNote: String?
    @ObservedObject private var consent = AIDataConsent.shared

    private let intents: [(id: String, label: String)] = [
        ("general", "General"),
        ("nutrition", "Nutrition"),
        ("workout", "Training"),
        ("progress", "Progress"),
    ]

    struct ChatMessage: Identifiable, Equatable {
        let id = UUID()
        let role: String
        var content: String
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                OfflineNotice()
                    .padding(.horizontal, Theme.Spacing.four)
                    .padding(.top, Theme.Spacing.two)

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: Theme.Spacing.two) {
                        ForEach(intents, id: \.id) { item in
                            Button {
                                intent = item.id
                            } label: {
                                Text(item.label)
                                    .font(.footnote.weight(.semibold))
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.8)
                                    .padding(.horizontal, 12)
                                    .frame(height: 32)
                                    .background(intent == item.id ? Theme.buttonFill : Color(.secondarySystemBackground))
                                    .foregroundStyle(intent == item.id ? Color.white : Color.primary)
                                    .clipShape(Capsule())
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                            .accessibilityAddTraits(intent == item.id ? .isSelected : [])
                        }
                    }
                    .padding(.horizontal)
                    .padding(.vertical, Theme.Spacing.two)
                }
                .sensoryFeedback(.selection, trigger: intent)

                HealthDisclaimer()
                    .padding(.horizontal, Theme.Spacing.four)
                    .padding(.top, Theme.Spacing.two)

                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(spacing: 10) {
                            if messages.isEmpty {
                                emptyState
                            }
                            ForEach(messages) { message in
                                bubble(message)
                                    .id(message.id)
                            }
                            if isTyping {
                                typingBubble
                                    .id("coach-typing-row")
                            }
                        }
                        .padding()
                    }
                    .scrollClearsTabBar()
                    .onChange(of: messages) { _, newValue in
                        guard !ScreenshotLaunch.isActive, let last = newValue.last else { return }
                        if reduceMotion {
                            proxy.scrollTo(last.id, anchor: .bottom)
                        } else {
                            withAnimation { proxy.scrollTo(last.id, anchor: .bottom) }
                        }
                    }
                    .onChange(of: isTyping) { _, typing in
                        guard typing, !ScreenshotLaunch.isActive else { return }
                        if reduceMotion {
                            proxy.scrollTo("coach-typing-row", anchor: .bottom)
                        } else {
                            withAnimation { proxy.scrollTo("coach-typing-row", anchor: .bottom) }
                        }
                    }
                }

                if consentNote != nil || consent.isDenied(auth.user?.id) {
                    blockedCard
                }

                HStack(spacing: 10) {
                    TextField("Ask your coach anything…", text: $input, axis: .vertical)
                        .lineLimit(1...4)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(Color(.secondarySystemBackground))
                        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                        .onSubmit(send)
                        .accessibilityIdentifier("coach-input")
                    Button(action: send) {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.system(size: 28))
                            .symbolRenderingMode(.hierarchical)
                            .foregroundStyle(input.trimmingCharacters(in: .whitespaces).isEmpty || isSending ? Color.secondary : Theme.brandGreen)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .disabled(input.trimmingCharacters(in: .whitespaces).isEmpty || isSending)
                    .accessibilityLabel("Send")
                    .accessibilityIdentifier("coach-send")
                }
                .padding(.horizontal)
                .padding(.vertical, Theme.Spacing.two)
                .background(Theme.surface)
                // The blocked card sits above this row. On a 6.5" phone the
                // scroll view must give way, or the field is compressed out of
                // the accessibility tree and the clearance test cannot see it.
                .layoutPriority(1)
            }
            .background(Theme.surface)
            .floatingTabBarInset()
            .navigationTitle("Coach")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let remaining {
                    ToolbarItem(placement: .topBarTrailing) {
                        Text("\(remaining) left")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                }
            }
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
                            send()
                        }
                    },
                    onNotNow: {
                        showConsent = false
                        input = ""
                        consent.deny(userId: auth.user?.id)
                        consentNote = AIConsentCopy.coachBlocked
                    }
                )
            }
            .onAppear {
                syncConsentNote()
                if ScreenshotLaunch.isActive && messages.isEmpty {
                    messages = ScreenshotLaunch.coachMessages()
                }
                if AuditLaunch.isCoachLoading && messages.isEmpty {
                    messages = [
                        ChatMessage(role: "user", content: "What should I eat tonight?"),
                        ChatMessage(role: "assistant", content: "…"),
                    ]
                    isSending = true
                }
            }
            .onChange(of: consent.revision) { _, _ in
                syncConsentNote()
            }
        }
    }

    private func syncConsentNote() {
        if consent.isDenied(auth.user?.id) {
            consentNote = AIConsentCopy.coachBlocked
        } else {
            consentNote = nil
        }
    }

    private var blockedCard: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.three) {
            Text(AIConsentCopy.coachBlocked)
                .font(.subheadline)
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("coach-consent-blocked")
            Button("Allow in Privacy", action: openPrivacy)
                .buttonStyle(PrimaryButtonStyle())
                .accessibilityIdentifier("coach-open-privacy")
                .accessibilityAction(.default, openPrivacy)
        }
        .padding(Theme.Spacing.four)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large, style: .continuous))
        .padding(.horizontal, Theme.Spacing.four)
        .padding(.bottom, Theme.Spacing.two)
    }

    private func openPrivacy() {
        DispatchQueue.main.async {
            NotificationCenter.default.post(name: .fitMunchOpenPrivacy, object: nil)
        }
    }

    private var emptyState: some View {
        ContentUnavailableView {
            VStack(spacing: Theme.Spacing.three) {
                Image(systemName: "sparkles")
                    .font(.system(size: 44))
                    .symbolRenderingMode(.hierarchical)
                    .foregroundStyle(Theme.brandGreen)
                Text("Your AI training partner")
                    .font(.headline)
            }
        } description: {
            Text("It knows your goals and your logs. Try one of these:")
        } actions: {
            VStack(spacing: Theme.Spacing.two) {
                starter("What should I eat tonight to hit my protein target?")
                starter("Build me a high-protein week for my macros")
                starter("I keep snacking at 9pm. How do I stop?")
            }
        }
        .padding(.top, Theme.Spacing.four)
    }

    private func starter(_ text: String) -> some View {
        suggestionChip(text)
    }

    private func suggestionChip(_ text: String) -> some View {
        Button {
            input = text
            send()
        } label: {
            Text(text)
                .font(.footnote.weight(.semibold))
                .multilineTextAlignment(.leading)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
                .background(Theme.brandGreenSoft)
                .foregroundStyle(.primary)
                .clipShape(Capsule())
                .opacity(consent.isDenied(auth.user?.id) ? 0.45 : 1)
        }
        .accessibilityIdentifier("coach-suggestion")
    }

    private var typingBubble: some View {
        HStack {
            TypingDots()
                .padding(.horizontal, 14)
                .padding(.vertical, 14)
                .background(Color(.secondarySystemBackground))
                .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large, style: .continuous))
            Spacer(minLength: 40)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Coach is typing")
        .accessibilityIdentifier("coach-typing")
    }

    private func bubble(_ message: ChatMessage) -> some View {
        HStack {
            if message.role == "user" { Spacer(minLength: 40) }
            VStack(alignment: message.role == "user" ? .trailing : .leading, spacing: 4) {
                Text(message.content)
                    .font(.subheadline)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(message.role == "user" ? Theme.buttonFill : Color(.secondarySystemBackground))
                    .foregroundStyle(message.role == "user" ? Color.white : Color.primary)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large, style: .continuous))
                if message.role != "user" {
                    Button("Report this answer") {
                        if let url = URL(string: "mailto:support@fitmunch.com.au?subject=Report%20this%20answer") {
                            UIApplication.shared.open(url)
                        }
                    }
                    .font(.footnote)
                    .accessibilityIdentifier("coach-report-answer")
                }
            }
            if message.role != "user" { Spacer(minLength: 40) }
        }
    }

    private func send() {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !isSending else { return }
        if consent.needsPrompt(auth.user?.id) {
            showConsent = true
            return
        }
        if consent.isDenied(auth.user?.id) {
            input = ""
            consentNote = AIConsentCopy.coachBlocked
            return
        }
        consentNote = nil
        input = ""
        messages.append(ChatMessage(role: "user", content: text))
        isSending = true
        isTyping = true

        let history = messages.suffix(12).map { ["role": $0.role, "content": $0.content] }

        Task {
            defer {
                isSending = false
                isTyping = false
            }
            do {
                let res = try await APIClient.request(
                    "/ai/chat",
                    method: "POST",
                    body: ["intent": intent, "messages": Array(history)],
                    as: ChatResponse.self
                )
                if res.success, let reply = res.reply {
                    messages.append(ChatMessage(role: "assistant", content: reply))
                    remaining = res.remaining
                } else if res.upgrade == true {
                    freeLimitHits += 1
                    messages.append(ChatMessage(role: "assistant",
                        content: res.error ?? "You've used this month's free AI actions."))
                    showPaywall = true
                } else {
                    messages.append(ChatMessage(role: "assistant",
                        content: res.error ?? "That didn't work. Try again in a moment."))
                }
            } catch {
                let apiError = error as? APIError
                messages.append(ChatMessage(role: "assistant",
                    content: apiError?.errorDescription ?? "Network hiccup. Try again."))
                if case .server(let text)? = apiError, text.lowercased().contains("upgrade") {
                    freeLimitHits += 1
                    showPaywall = true
                }
            }
        }
    }
}

/// Three dots while the coach reply is in flight. Still when Reduce Motion is on.
private struct TypingDots: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 0.35, paused: reduceMotion)) { context in
            let tick = Int(context.date.timeIntervalSinceReferenceDate / 0.35) % 3
            HStack(spacing: 5) {
                ForEach(0..<3, id: \.self) { index in
                    Circle()
                        .fill(Color.secondary)
                        .frame(width: 7, height: 7)
                        .opacity(reduceMotion || tick == index ? 1 : 0.35)
                }
            }
        }
        .accessibilityHidden(true)
    }
}

#Preview {
    CoachView()
        .environmentObject(AuthManager.shared)
}
