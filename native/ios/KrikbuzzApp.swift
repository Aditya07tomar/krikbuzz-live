import ActivityKit
import SwiftUI

@main struct KrikbuzzApp: App {
    var body: some Scene { WindowGroup { FollowView() } }
}
struct FollowView: View {
    @AppStorage("matchServer") private var server = ""
    @State private var activity: Activity<MatchActivity>?
    @State private var details = ""
    @State private var working = false
    @State private var updates: Task<Void, Never>?

    struct Snapshot: Decodable {
        struct Score: Decodable {
            let fixture: Int
            let team: String
            let runs: Int
            let wickets: Int
            let overs: String
            let needed: Int?
            let ballsLeft: Int
        }
        let score: Score
    }
    struct Registration: Decodable { let pushConfigured: Bool }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Krikbuzz Live").font(.largeTitle.bold()).foregroundStyle(Color(red: 0.8, green: 0.98, blue: 0.45))
            TextField("HTTPS match-server URL", text: $server)
                .textContentType(.URL).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                .textFieldStyle(.roundedBorder).accessibilityLabel("Match server")
            Button(activity == nil ? "Follow live score" : "Stop following") {
                Task {
                    if let activity {
                        updates?.cancel()
                        await activity.end(nil, dismissalPolicy: .immediate)
                        self.activity = nil
                        details = ""
                    } else {
                        await follow()
                    }
                }
            }.buttonStyle(.borderedProminent).disabled(working)
            if !details.isEmpty { Text(details).font(.callout).foregroundStyle(.secondary) }
            if let url = URL(string: server), url.scheme == "https", url.host != nil {
                Link("Open match centre", destination: url)
            }
            Spacer()
        }
        .padding(24)
        .padding(.top, 34)
        .background(Color(red: 0.07, green: 0.09, blue: 0.07).ignoresSafeArea())
        .preferredColorScheme(.dark)
        .task {
            if let previous = Activity<MatchActivity>.activities.first(where: { $0.activityState == .active || $0.activityState == .stale }) {
                activity = previous
                observe(previous)
            }
        }
    }

    @MainActor private func follow() async {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { details = "Enable Live Activities in Settings to follow the score."; return }
        guard let base = URL(string: server.trimmingCharacters(in: .whitespacesAndNewlines)), base.scheme == "https", base.host != nil else { details = "Enter an HTTPS match-server URL."; return }
        working = true
        defer { working = false }
        do {
            let (data, response) = try await URLSession.shared.data(from: base.appendingPathComponent("api/matches/demo/snapshot"))
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
            let score = try JSONDecoder().decode(Snapshot.self, from: data).score
            let state = MatchActivity.ContentState(team: score.team, runs: score.runs, wickets: score.wickets, overs: score.overs,
                needed: score.needed, ballsLeft: score.ballsLeft, updated: Int(Date().timeIntervalSince1970), result: nil)
            let current = try Activity.request(attributes: MatchActivity(fixture: score.fixture, matchURL: base),
                content: ActivityContent(state: state, staleDate: Date().addingTimeInterval(90)), pushType: .token)
            activity = current
            details = "Starting Live Activity…"
            observe(current)
        } catch {
            details = "Could not start the Live Activity. Check the match server and try again."
        }
    }

    @MainActor private func observe(_ activity: Activity<MatchActivity>) {
        updates?.cancel()
        updates = Task {
            await withTaskGroup(of: Void.self) { group in
                group.addTask { @MainActor in
                    for await token in activity.pushTokenUpdates {
                        if Task.isCancelled { break }
                        await register(token, for: activity)
                    }
                }
                group.addTask { @MainActor in
                    for await state in activity.activityStateUpdates {
                        if state == .ended || state == .dismissed {
                            self.activity = nil
                            details = "Fixture ended. Follow again for the next match."
                            updates?.cancel()
                            break
                        }
                    }
                }
                if let current = activity.pushToken { await register(current, for: activity) }
            }
        }
    }

    @MainActor private func register(_ token: Data, for activity: Activity<MatchActivity>) async {
        do {
            var req = URLRequest(url: activity.attributes.matchURL.appendingPathComponent("api/matches/demo/activity"))
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: [
                "fixture": activity.attributes.fixture,
                "token": token.map { String(format: "%02x", $0) }.joined()
            ])
            let (data, response) = try await URLSession.shared.data(for: req)
            guard (response as? HTTPURLResponse)?.statusCode == 202 else { throw URLError(.badServerResponse) }
            let registration = try JSONDecoder().decode(Registration.self, from: data)
            details = registration.pushConfigured ? "Follow the score on the Lock Screen or Dynamic Island." : "Live Activity opened. Background updates require APNs configuration on this server."
        } catch {
            details = "Could not register background updates for this fixture."
        }
    }
}
