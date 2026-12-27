import SwiftUI
import WidgetKit
import ActivityKit

@main struct ScoreBundle: WidgetBundle {
    var body: some Widget { ScoreWidget() }
}
struct ScoreWidget: Widget {
    let lime = Color(red: 0.8, green: 0.98, blue: 0.45)
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: MatchActivity.self) { context in
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text(context.state.team + "  " + context.state.score).font(.title2.bold()).monospacedDigit().foregroundStyle(lime)
                    Text(context.isStale ? "Last saved · " + context.state.summary : context.state.summary).font(.footnote)
                }
                Spacer()
                Text(Date(timeIntervalSince1970: TimeInterval(context.state.updated)), style: .time).font(.caption).foregroundStyle(.secondary)
            }
            .padding(16).activityBackgroundTint(Color(red: 0.09, green: 0.13, blue: 0.09))
            .widgetURL(context.attributes.matchURL)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { Text(context.state.team).foregroundStyle(lime) }
                DynamicIslandExpandedRegion(.trailing) { Text(context.state.score).bold().monospacedDigit() }
                DynamicIslandExpandedRegion(.bottom) { Text(context.isStale ? "Last saved score" : context.state.summary).font(.footnote) }
            } compactLeading: {
                Text(context.state.team).font(.caption2.bold()).foregroundStyle(lime)
            } compactTrailing: {
                Text(context.state.score).monospacedDigit().font(.caption.bold())
            } minimal: {
                Text(context.state.displayScore?.split(separator: "/").first.map(String.init) ?? "\(context.state.runs)").monospacedDigit().foregroundStyle(lime)
            }.widgetURL(context.attributes.matchURL)
        }
    }
}
