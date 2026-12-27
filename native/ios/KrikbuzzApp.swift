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
    @State private var pendingLink: URL?
    @Environment(\.scenePhase) private var phase

    struct RealScore: Decodable {
        struct Match: Decodable {
            struct Team: Decodable { let id: String; let code: String; let score: String }
            let id: String
            let state: String
            let battingTeamId: String
            let teams: [Team]
        }
        let match: Match
        let at: Int
        let stale: Bool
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
        .onOpenURL { link in
            guard link.scheme == "krikbuzz-score", link.host == "pin",
                  let raw = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "url" })?.value,
                  let target = URL(string: raw), target.scheme == "https", target.host != nil, target.user == nil,
                  let id = URLComponents(url: target, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "match" })?.value,
                  id.range(of: #"^espn-[0-9]+-[0-9]+$"#, options: .regularExpression) != nil else { return }
            pendingLink = target
            if phase == .active { Task { await openPending() } }
        }
        .onChange(of: phase) { _, next in
            if next == .active { Task { await openPending() } }
        }
        .task {
            if let previous = Activity<MatchActivity>.activities.first(where: { $0.activityState == .active || $0.activityState == .stale }) {
                activity = previous
                observe(previous)
            }
        }
    }

    @MainActor private func openPending() async {
        guard let target = pendingLink, !working else { return }
        pendingLink = nil
        if let previous = activity {
            if previous.attributes.matchURL == target { return }
            updates?.cancel()
            await previous.end(nil, dismissalPolicy: .immediate)
            activity = nil
        }
        server = target.absoluteString
        await follow()
    }

    @MainActor private func follow() async {
        guard !working else { return }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { details = "Enable Live Activities in Settings to follow the score."; return }
        guard let base = URL(string: server.trimmingCharacters(in: .whitespacesAndNewlines)), base.scheme == "https", base.host != nil else { details = "Enter an HTTPS match-server URL."; return }
        working = true
        defer { working = false }
        do {
            var origin = URLComponents(url: base, resolvingAgainstBaseURL: false)!
            let selected = origin.queryItems?.first(where: { $0.name == "match" })?.value ?? "featured"
            origin.path = ""
            origin.query = nil
            origin.fragment = nil
            let endpoint = origin.url!
            let target = selected.range(of: #"^espn-[0-9]+-[0-9]+$"#, options: .regularExpression) == nil ? "featured" : selected
            let (data, response) = try await URLSession.shared.data(from: endpoint.appendingPathComponent("api/cricket/" + target))
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
            let real = try JSONDecoder().decode(RealScore.self, from: data)
            let match = real.match
            guard !real.stale, match.state == "live",
                  let team = match.teams.first(where: { $0.id == match.battingTeamId && !$0.score.isEmpty }) ??
                  match.teams.first(where: { !$0.score.isEmpty }) ?? match.teams.first else {
                details = "Choose a match that is live."
                return
            }
            let short = team.score.components(separatedBy: " (").first ?? team.score
            let note = match.teams.map { $0.code + ($0.score.isEmpty ? "" : " " + ($0.score.components(separatedBy: " (").first ?? $0.score)) }.joined(separator: " · ")
            let state = MatchActivity.ContentState(team: team.code, runs: 0, wickets: 0, overs: "", needed: nil,
                ballsLeft: 0, updated: real.at / 1000, result: nil, displayScore: short.isEmpty ? "–" : short, matchNote: note)
            origin.queryItems = [URLQueryItem(name: "match", value: match.id)]
            let attributes = MatchActivity(fixture: 0, matchURL: origin.url!, realMatchId: match.id)
            let current = try Activity.request(attributes: attributes,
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
            var origin = URLComponents(url: activity.attributes.matchURL, resolvingAgainstBaseURL: false)!
            origin.path = ""
            origin.query = nil
            let attributes = activity.attributes
            guard let id = attributes.realMatchId else { return }
            let path = "api/cricket/activity"
            var req = URLRequest(url: origin.url!.appendingPathComponent(path))
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let payload = ["token": token.map { String(format: "%02x", $0) }.joined(), "matchId": id]
            req.httpBody = try JSONSerialization.data(withJSONObject: payload)
            let (data, response) = try await URLSession.shared.data(for: req)
            guard (response as? HTTPURLResponse)?.statusCode == 202 else { throw URLError(.badServerResponse) }
            let registration = try JSONDecoder().decode(Registration.self, from: data)
            details = registration.pushConfigured ? "Follow the score on the Lock Screen or Dynamic Island." : "Live Activity opened. Background updates require APNs configuration on this server."
        } catch {
            details = "Could not register background updates for this fixture."
        }
    }
}
