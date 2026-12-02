import SwiftUI

@main
struct ClubSocietyApp: App {
    @StateObject private var savedVenues = SavedVenues()

    var body: some Scene {
        WindowGroup {
            TabView {
                CommunityView()
                    .tabItem { Label("Community", systemImage: "person.2") }
                NavigationStack { VenuesView() }
                    .tabItem { Label("Venues", systemImage: "map") }
                NavigationStack { SavedVenuesView() }
                    .tabItem { Label("Saved", systemImage: "bookmark") }
            }
            .tint(Color(red: 0.07, green: 0.27, blue: 0.22))
            .environmentObject(savedVenues)
        }
    }
}
