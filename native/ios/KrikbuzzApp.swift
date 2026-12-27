import ActivityKit
import SwiftUI

@main struct KrikbuzzApp: App {
    var body: some Scene { WindowGroup { FollowView() } }
}
struct FollowView: View {
    @AppStorage("matchServer") private var server = "https://krikbuzz-live-9pm2.onrender.com"
    @State private var activity: Activity<MatchActivity>?
    @State private var details = ""
    @State private var working = false
    @State private var updates: Task<Void, Never>?
    @State private var pendingLink: URL?
    @State private var pushRegistered = false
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
        .task(id: phase == .active ? activity?.id : nil) {
            guard phase == .active, let current = activity else { return }
            await updateWhileOpen(current)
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
            let real = try await score(from: endpoint, matchId: target)
            let match = real.match
            guard !real.stale, match.state == "live", let state = content(from: real) else {
                details = "Choose a match that is live."
                return
            }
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
        pushRegistered = false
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
            guard !Task.isCancelled, self.activity?.id == activity.id else { return }
            pushRegistered = registration.pushConfigured
            details = registration.pushConfigured ? "Follow the score on the Lock Screen or Dynamic Island." : "Live Activity opened. Background updates require APNs configuration on this server."
        } catch {
            guard !Task.isCancelled, self.activity?.id == activity.id else { return }
            details = "Could not register background updates for this fixture."
        }
    }

    private func score(from origin: URL, matchId: String) async throws -> RealScore {
        let (data, response) = try await URLSession.shared.data(from: origin.appendingPathComponent("api/cricket/" + matchId))
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return try JSONDecoder().decode(RealScore.self, from: data)
    }

    private func content(from real: RealScore) -> MatchActivity.ContentState? {
        let match = real.match
        guard let team = match.teams.first(where: { $0.id == match.battingTeamId && !$0.score.isEmpty }) ??
                  match.teams.first(where: { !$0.score.isEmpty }) ?? match.teams.first else { return nil }
        let short = team.score.components(separatedBy: " (").first ?? team.score
        let note = match.teams.map { $0.code + ($0.score.isEmpty ? "" : " " + ($0.score.components(separatedBy: " (").first ?? $0.score)) }.joined(separator: " · ")
        return MatchActivity.ContentState(team: team.code, runs: 0, wickets: 0, overs: "", needed: nil,
            ballsLeft: 0, updated: real.at / 1000, result: match.state == "results" ? note : nil,
            displayScore: short.isEmpty ? "–" : short, matchNote: note)
    }

    @MainActor private func updateWhileOpen(_ current: Activity<MatchActivity>) async {
        guard let id = current.attributes.realMatchId,
              var origin = URLComponents(url: current.attributes.matchURL, resolvingAgainstBaseURL: false) else { return }
        origin.path = ""
        origin.query = nil
        origin.fragment = nil
        guard let url = origin.url else { return }
        while !Task.isCancelled, activity?.id == current.id {
            do { try await Task.sleep(for: .seconds(8)) } catch { return }
            guard !pushRegistered else { continue }
            guard let real = try? await score(from: url, matchId: id), !Task.isCancelled,
                  !pushRegistered, activity?.id == current.id, !real.stale, let state = content(from: real) else { continue }
            let update = ActivityContent(state: state, staleDate: Date().addingTimeInterval(90))
            if real.match.state == "results" {
                await current.end(update, dismissalPolicy: .after(Date().addingTimeInterval(600)))
                return
            }
            if state.updated >= current.content.state.updated {
                await current.update(update)
            }
        }
    }
}
