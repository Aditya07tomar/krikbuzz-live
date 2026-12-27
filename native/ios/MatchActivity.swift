import ActivityKit
import Foundation

struct MatchActivity: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        let team: String
        let runs: Int
        let wickets: Int
        let overs: String
        let needed: Int?
        let ballsLeft: Int
        let updated: Int
        let result: String?
        var displayScore: String? = nil
        var matchNote: String? = nil

        var score: String { displayScore ?? "\(runs)/\(wickets)" }
        var summary: String { result ?? matchNote ?? needed.map { "Need \($0) from \(ballsLeft)" } ?? "\(overs) overs" }
    }
    let fixture: Int
    let matchURL: URL
    var realMatchId: String? = nil
}
