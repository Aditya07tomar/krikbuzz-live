import AppKit

struct Score: Decodable {
    let team: String
    let runs: Int
    let wickets: Int
    let overs: String
    let runRate: Double?
    let needed: Int?
    let ballsLeft: Int
    let active: [String]
}
struct RealFixture: Decodable {
    struct Match: Decodable {
        struct Team: Decodable { let id: String; let name: String; let code: String; let score: String }
        let teams: [Team]
        let state: String
        let detail: String
        let battingTeamId: String
    }
    let match: Match
    let stale: Bool
}
struct Snapshot: Decodable { let seq: Int; let score: Score }
struct Event: Decodable { let type: String; let seq: Int?; let nextScore: Score?; let batter: String?; let bowler: String?; let event: String? }

@MainActor final class ScoreApp: NSObject, NSApplicationDelegate {
    let preferences = UserDefaults.standard
    let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 260, height: 54), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    let bar = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    let headline = NSButton(title: "Connecting…", target: nil, action: nil)
    let detail = NSTextField(wrappingLabelWithString: "")
    let opacity = NSSlider(value: 0.94, minValue: 0.55, maxValue: 1, target: nil, action: nil)
    let body = NSStackView()
    var socket: URLSessionWebSocketTask?
    var loop: Task<Void, Never>?
    var score: Score?
    var real: RealFixture?
    var tracking = "featured"
    var seq = 0
    var expanded = false
    var connected = false
    var lastBall = ""
    var configuredURL: URL {
        let defaultServer = URL(string: "https://krikbuzz-live-9pm2.onrender.com")!
        let value = preferences.string(forKey: "server") ?? ProcessInfo.processInfo.environment["KRIKBUZZ_URL"]
        guard let value, let url = URL(string: value), url.host != nil else { return defaultServer }
        return url
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.isMovableByWindowBackground = true
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.setFrameAutosaveName("krikbuzz-score-panel")
        bar.button?.title = "Krikbuzz"
        let menu = NSMenu()
        menu.addItem(withTitle: "Pin or hide score", action: #selector(toggle(_:)), keyEquivalent: "")
        menu.addItem(withTitle: "Match server…", action: #selector(editServer(_:)), keyEquivalent: "")
        menu.addItem(withTitle: "Open match", action: #selector(openMatch(_:)), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Krikbuzz", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        menu.items.dropLast().forEach { $0.target = self }
        bar.menu = menu
        headline.target = self
        headline.action = #selector(expand(_:))
        headline.isBordered = false
        headline.font = .monospacedDigitSystemFont(ofSize: 16, weight: .semibold)
        detail.maximumNumberOfLines = 0
        detail.textColor = NSColor(calibratedWhite: 0.9, alpha: 1)
        opacity.doubleValue = preferences.object(forKey: "opacity") as? Double ?? 0.94
        opacity.target = self
        opacity.action = #selector(changeAppearance(_:))
        opacity.setAccessibilityLabel("Background opacity")

        let theme = NSPopUpButton()
        theme.addItems(withTitles: ["Solid", "Glass", "High contrast"])
        theme.selectItem(at: preferences.integer(forKey: "theme"))
        theme.target = self
        theme.action = #selector(themeChanged(_:))
        let hide = NSButton(title: "Unpin", target: self, action: #selector(toggle(_:)))
        let open = NSButton(title: "Match ↗", target: self, action: #selector(openMatch(_:)))
        let options = NSStackView(views: [theme, hide, open])
        body.orientation = .vertical
        body.alignment = .leading
        body.spacing = 7
        [headline, detail, opacity, options].forEach { body.addArrangedSubview($0) }
        body.translatesAutoresizingMaskIntoConstraints = false
        let background = NSView()
        background.wantsLayer = true
        background.layer?.cornerRadius = 13
        background.layer?.borderWidth = 1
        background.layer?.borderColor = NSColor(calibratedRed: 0.35, green: 0.44, blue: 0.32, alpha: 1).cgColor
        background.addSubview(body)
        panel.contentView = background
        NSLayoutConstraint.activate([
            body.leadingAnchor.constraint(equalTo: background.leadingAnchor, constant: 14),
            body.trailingAnchor.constraint(equalTo: background.trailingAnchor, constant: -14),
            body.topAnchor.constraint(equalTo: background.topAnchor, constant: 12),
            opacity.widthAnchor.constraint(equalToConstant: 160)
        ])
        if !panel.setFrameUsingName("krikbuzz-score-panel"), let bounds = NSScreen.main?.visibleFrame {
            panel.setFrameOrigin(NSPoint(x: bounds.maxX - 278, y: bounds.maxY - 72))
        }
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(wake(_:)), name: NSWorkspace.didWakeNotification, object: nil)
        redraw()
        pin()
    }
    func application(_ application: NSApplication, open urls: [URL]) {
        guard let link = urls.first, link.scheme == "krikbuzz-score", link.host == "pin",
              let raw = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "url" })?.value,
              let target = URL(string: raw), target.user == nil, target.host != nil,
              target.scheme == "https" || (target.scheme == "http" && ["127.0.0.1", "localhost"].contains(target.host)),
              let selection = URLComponents(url: target, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "match" })?.value,
              selection.range(of: #"^espn-[0-9]+-[0-9]+$"#, options: .regularExpression) != nil
        else { return }
        preferences.set(target.absoluteString, forKey: "server")
        seq = 0
        real = nil
        score = nil
        stop()
        pin()
    }

    @objc func changeAppearance(_ sender: Any?) {
        preferences.set(opacity.doubleValue, forKey: "opacity")
        let colors = [(0.09, 0.13, 0.09), (0.21, 0.28, 0.23), (0.0, 0.0, 0.0)]
        let value = colors[min(max(preferences.integer(forKey: "theme"), 0), 2)]
        panel.contentView?.layer?.backgroundColor = NSColor(calibratedRed: value.0, green: value.1, blue: value.2, alpha: opacity.doubleValue).cgColor
    }
    @objc func themeChanged(_ sender: NSPopUpButton) {
        preferences.set(sender.indexOfSelectedItem, forKey: "theme")
        changeAppearance(sender)
    }
    @objc func openMatch(_ sender: Any?) { NSWorkspace.shared.open(configuredURL) }
    @objc func editServer(_ sender: Any?) {
        NSApp.activate(ignoringOtherApps: true)
        let dialog = NSAlert()
        dialog.messageText = "Match server"
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
        field.stringValue = configuredURL.absoluteString
        dialog.accessoryView = field
        dialog.addButton(withTitle: "Save")
        dialog.addButton(withTitle: "Cancel")
        if dialog.runModal() == .alertFirstButtonReturn, let url = URL(string: field.stringValue), let scheme = url.scheme, ["http", "https"].contains(scheme), url.host != nil {
            preferences.set(url.absoluteString, forKey: "server")
            seq = 0
            score = nil
            real = nil
            stop()
            pin()
        }
    }
    @objc func wake(_ sender: Notification) {
        if panel.isVisible { stop(); pin() }
    }
    @objc func toggle(_ sender: Any?) {
        if panel.isVisible { panel.orderOut(nil); stop() } else { pin() }
    }
    @objc func expand(_ sender: Any?) {
        expanded.toggle()
        redraw()
    }
    func redraw() {
        let display = score.map { "\($0.team)  \($0.runs)/\($0.wickets)  ·  \($0.overs) ov" } ?? "Connecting…"
        headline.title = display + (connected ? "  •" : "  ◌")
        headline.contentTintColor = NSColor(calibratedRed: 0.80, green: 0.98, blue: 0.48, alpha: 1)
        if let real {
            let match = real.match
            let lead = match.teams.first(where: { $0.id == match.battingTeamId && !$0.score.isEmpty })
                ?? match.teams.first(where: { !$0.score.isEmpty })
            let compact = lead.map { $0.code + "  " + ($0.score.components(separatedBy: " (").first ?? $0.score) }
                ?? match.teams.map(\.code).joined(separator: " · ")
            let status = !connected || real.stale ? "  ◌" : match.state == "live" ? "  •" : ""
            headline.title = compact + status
            detail.stringValue = match.teams.map { $0.name + ($0.score.isEmpty ? "" : "  " + $0.score) }.joined(separator: "\n") + "\n" + match.detail
        } else if let s = score {
            let rate = s.runRate.map { String(format: "%.2f", $0) } ?? "–"
            let chase = s.needed.map { " · Need \($0) from \(s.ballsLeft)" } ?? ""
            detail.stringValue = "RR \(rate)\(chase)\n" + s.active.joined(separator: " · ") + "\n" + lastBall
        }
        body.arrangedSubviews.dropFirst().forEach { $0.isHidden = !expanded }
        let old = panel.frame
        let desired = NSSize(width: expanded ? 350 : 260, height: expanded ? 175 : 54)
        if old.size != desired {
            let bounds = (panel.screen ?? NSScreen.main)?.visibleFrame ?? old
            let x = old.midX > bounds.midX ? old.maxX - desired.width : old.minX
            let y = old.midY > bounds.midY ? old.maxY - desired.height : old.minY
            let origin = NSPoint(x: max(bounds.minX, min(x, bounds.maxX - desired.width)),
                                 y: max(bounds.minY, min(y, bounds.maxY - desired.height)))
            panel.setFrame(NSRect(origin: origin, size: desired), display: true)
        }
        changeAppearance(nil)
    }
    func stop() {
        loop?.cancel()
        loop = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        connected = false
    }
    func pin() {
        panel.orderFrontRegardless()
        redraw()
        guard loop == nil else { return }
        loop = Task {
            while !Task.isCancelled {
                do { try await followMatch() }
                catch {
                    if Task.isCancelled { break }
                    connected = false
                    redraw()
                    try? await Task.sleep(for: .seconds(1.25))
                }
            }
        }
    }
    func followMatch() async throws {
        var components = URLComponents(url: configuredURL, resolvingAgainstBaseURL: false)!
        let id = components.queryItems?.first(where: { $0.name == "match" })?.value
        if let id, id.range(of: #"^espn-[0-9]+-[0-9]+$"#, options: .regularExpression) != nil {
            tracking = id
        } else {
            tracking = "featured"
        }
        components.query = nil
        components.fragment = nil
        if components.path == "/demo" { components.path = "" }
        let base = components.url!
        if tracking == "demo" {
            try await stream(base)
            return
        }
        let url = base.appendingPathComponent("api/cricket/" + tracking)
        let (data, response) = try await URLSession.shared.data(from: url)
        try Task.checkCancellation()
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        real = try JSONDecoder().decode(RealFixture.self, from: data)
        connected = true
        redraw()
        try await Task.sleep(for: .seconds(3))
    }
    func stream(_ base: URL) async throws {
        if seq == 0 {
            let (data, _) = try await URLSession.shared.data(from: base.appendingPathComponent("api/matches/demo/snapshot"))
            let snapshot = try JSONDecoder().decode(Snapshot.self, from: data)
            try Task.checkCancellation()
            seq = snapshot.seq
            score = snapshot.score
            redraw()
        }
        var endpoint = URLComponents(url: base.appendingPathComponent("ws"), resolvingAgainstBaseURL: false)!
        endpoint.scheme = base.scheme == "https" ? "wss" : "ws"
        endpoint.queryItems = [URLQueryItem(name: "matchId", value: "demo"), URLQueryItem(name: "since", value: String(seq))]
        let ws = URLSession.shared.webSocketTask(with: endpoint.url!)
        socket = ws
        ws.resume()
        defer { ws.cancel(with: .goingAway, reason: nil) }
        while !Task.isCancelled {
            let message = try await ws.receive()
            try Task.checkCancellation()
            guard case let .string(text) = message, let event = try? JSONDecoder().decode(Event.self, from: Data(text.utf8)) else { continue }
            if event.type == "ready" {
                if let watermark = event.seq, watermark < seq { seq = 0; throw URLError(.cannotDecodeContentData) }
                connected = true
            }
            if event.type == "ball", let latest = event.seq, latest > seq, let next = event.nextScore {
                guard latest == seq + 1 else { throw URLError(.cannotDecodeContentData) }
                seq = latest
                score = next
                lastBall = [event.event, event.batter, event.bowler].compactMap { $0 }.joined(separator: " · ")
            }
            redraw()
        }
    }
}

let app = NSApplication.shared
let delegate = ScoreApp()
app.delegate = delegate
app.run()
