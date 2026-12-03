import SwiftUI

@main
struct ClubSocietyApp: App {
    @UIApplicationDelegateAdaptor(ClubAppDelegate.self) private var appDelegate
    @StateObject private var savedVenues = SavedVenues()
    @StateObject private var push = ClubPushState.shared
    @State private var tab = AppTab.community

    private enum AppTab: Hashable { case community, venues, saved }

    var body: some Scene {
        WindowGroup {
            TabView(selection: $tab) {
                CommunityView(push: push, selected: tab == .community)
                    .tag(AppTab.community)
                    .tabItem { Label("Community", systemImage: "person.2") }
                NavigationStack { VenuesView() }
                    .tag(AppTab.venues)
                    .tabItem { Label("Venues", systemImage: "map") }
                NavigationStack { SavedVenuesView() }
                    .tag(AppTab.saved)
                    .tabItem { Label("Saved", systemImage: "bookmark") }
            }
            .tint(Color(red: 0.07, green: 0.27, blue: 0.22))
            .environmentObject(savedVenues)
            .onChange(of: push.inboxRoute, initial: true) { _, route in
                if route != nil { tab = .community }
            }
        }
    }
}
