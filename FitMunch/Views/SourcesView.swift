import SwiftUI

struct SourcesView: View {
    var body: some View {
        List {
            Section("Estimates") {
                Text("Calorie, protein, and haul scores are estimates. They are not medical advice.")
            }
            Section("Where the numbers come from") {
                Text("Meal plans use your calorie and protein targets and common foods.")
                Text("Receipt scans read the photo and match items to nutrition estimates.")
                Text("Coach answers use the profile, logs, and plan saved on your account.")
            }
            Section("Report") {
                Text("If an answer looks wrong, use Report this answer on Coach, or email support@fitmunch.com.au.")
            }
        }
        .navigationTitle("Sources")
        .accessibilityIdentifier("sources-screen")
    }
}
