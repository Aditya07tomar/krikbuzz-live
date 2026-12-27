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
            var origin = URLComponents(url: base, resolvingAgainstBaseURL: false)!
            let selected = origin.queryItems?.first(where: { $0.name == "match" })?.value ?? "featured"
            let isDemo = origin.path == "/demo" || selected == "demo"
            origin.path = ""
            origin.query = nil
            origin.fragment = nil
            let endpoint = origin.url!
            let attributes: MatchActivity
            let state: MatchActivity.ContentState
            if isDemo {
                let (data, response) = try await URLSession.shared.data(from: endpoint.appendingPathComponent("api/matches/demo/snapshot"))
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
                let score = try JSONDecoder().decode(Snapshot.self, from: data).score
                state = MatchActivity.ContentState(team: score.team, runs: score.runs, wickets: score.wickets, overs: score.overs,
                    needed: score.needed, ballsLeft: score.ballsLeft, updated: Int(Date().timeIntervalSince1970), result: nil)
                attributes = MatchActivity(fixture: score.fixture, matchURL: endpoint.appendingPathComponent("demo"))
            } else {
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
                state = MatchActivity.ContentState(team: team.code, runs: 0, wickets: 0, overs: "", needed: nil,
                    ballsLeft: 0, updated: real.at / 1000, result: nil, displayScore: short.isEmpty ? "–" : short, matchNote: note)
                origin.queryItems = [URLQueryItem(name: "match", value: match.id)]
                attributes = MatchActivity(fixture: 0, matchURL: origin.url!, realMatchId: match.id)
            }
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
            let path = attributes.realMatchId == nil ? "api/matches/demo/activity" : "api/cricket/activity"
            var req = URLRequest(url: origin.url!.appendingPathComponent(path))
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            var payload: [String: Any] = ["token": token.map { String(format: "%02x", $0) }.joined()]
            if let match = attributes.realMatchId { payload["matchId"] = match }
            else { payload["fixture"] = attributes.fixture }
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
