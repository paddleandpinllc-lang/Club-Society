import MapKit
import SwiftUI

enum ClubService {
    static let site = URL(string: "https://clubsociety.app")!
    static let communityURL = URL(string: "https://clubsociety.app/?app=1")!
    static let contact = site.appendingPathComponent("contact")
    static let privacy = site.appendingPathComponent("privacy")
    static let feedback = "feedback@clubsocietyapp.com"

    static func venues(sport: VenueSport, zip: String, miles: Int) async throws -> VenueResponse {
        var url = URLComponents(url: site.appendingPathComponent("api").appendingPathComponent(sport.endpoint), resolvingAgainstBaseURL: false)!
        url.queryItems = [URLQueryItem(name: "zip", value: zip), URLQueryItem(name: "miles", value: String(miles))]
        let (data, response) = try await URLSession.shared.data(from: url.url!)
        let result = try JSONDecoder().decode(VenueResponse.self, from: data)
        guard (response as? HTTPURLResponse)?.statusCode == 200, result.ok else {
            throw VenueSearchError(message: result.error ?? "The venue directory is temporarily unavailable.")
        }
        return result
    }
}

enum VenueSport: String, Codable, CaseIterable, Identifiable {
    case pickleball = "Pickleball"
    case golf = "Golf"

    var id: Self { self }
    var endpoint: String { self == .golf ? "golf-courses" : "pickleball-courts" }
    var icon: String { self == .golf ? "flag" : "figure.pickleball" }
}

struct VenueSearchError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

struct VenueResponse: Decodable {
    let ok: Bool
    let error: String?
    let locationLabel: String?
    let courts: [Venue]?
    let courses: [Venue]?
}

struct Venue: Codable, Identifiable {
    let id: String
    let name: String
    let address: String
    let lat: Double
    let lon: Double
    let miles: Double?
    let access: String?
    let phone: String?
    let website: String?
    let bookingUrl: String?
    let ratesUrl: String?
    let cost: String?

    var coordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: lat, longitude: lon) }

    var mapURL: URL? {
        var components = URLComponents(string: "https://maps.apple.com/")!
        components.queryItems = [
            URLQueryItem(name: "ll", value: "\(lat),\(lon)"),
            URLQueryItem(name: "q", value: name)
        ]
        return components.url
    }
}

struct SavedVenue: Codable, Identifiable {
    let sport: VenueSport
    let venue: Venue
    var id: String { "\(sport.rawValue):\(venue.id)" }
}

final class SavedVenues: ObservableObject {
    private let key = "clubSociety.savedVenues.v1"
    @Published private(set) var entries: [SavedVenue] = []

    init() {
        if let data = UserDefaults.standard.data(forKey: key),
           let saved = try? JSONDecoder().decode([SavedVenue].self, from: data) {
            entries = saved
        }
    }

    func contains(_ entry: SavedVenue) -> Bool { entries.contains { $0.id == entry.id } }

    func toggle(_ entry: SavedVenue) {
        if contains(entry) { entries.removeAll { $0.id == entry.id } }
        else { entries.insert(entry, at: 0) }
        if let data = try? JSONEncoder().encode(entries) { UserDefaults.standard.set(data, forKey: key) }
    }
}

struct VenuesView: View {
    @AppStorage("clubSociety.venueZip") private var zip = ""
    @State private var sport: VenueSport = .pickleball
    @State private var miles = 25
    @State private var results: [SavedVenue] = []
    @State private var location = ""
    @State private var status = ""
    @State private var searching = false
    @State private var searchTask: Task<Void, Never>?
    @FocusState private var zipFocused: Bool

    var body: some View {
        List {
            Section {
                Picker("Sport", selection: $sport) {
                    ForEach(VenueSport.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .listRowSeparator(.hidden)
                TextField("U.S. ZIP code", text: $zip)
                    .keyboardType(.asciiCapableNumberPad)
                    .textContentType(.postalCode)
                    .focused($zipFocused)
                Picker("Search radius", selection: $miles) {
                    ForEach([5, 10, 25, 50, 100, 250], id: \.self) { Text("\($0) miles").tag($0) }
                }
                Button {
                    zipFocused = false
                    search()
                } label: {
                    Label("Find \(sport == .golf ? "courses" : "courts")", systemImage: "magnifyingglass")
                }
            } footer: {
                Text("Search from the center of any five-digit U.S. ZIP code.")
            }
            if searching {
                Section { ProgressView("Searching nearby venues") }
            }
            if !status.isEmpty {
                Section { Text(status).font(.subheadline) }
            }
            if !results.isEmpty {
                Section(location.isEmpty ? "Nearby venues" : location) {
                    ForEach(results) { entry in
                        NavigationLink { VenueDetail(entry: entry) } label: {
                            VenueRow(entry: entry, showDistance: true)
                        }
                    }
                }
            }
        }
        .navigationTitle("Find a place to play")
        .onChange(of: sport) { _, _ in resetSearch() }
        .onChange(of: miles) { _, _ in resetSearch() }
        .onChange(of: zip) { _, _ in resetSearch() }
    }

    private func resetSearch() {
        searchTask?.cancel()
        results = []
        location = ""
        status = ""
        searching = false
    }

    private func search() {
        resetSearch()
        let requestedZip = zip.trimmingCharacters(in: .whitespacesAndNewlines)
        guard requestedZip.utf8.count == 5, requestedZip.utf8.allSatisfy({ (48...57).contains($0) }) else {
            status = "Enter a five-digit U.S. ZIP code."
            return
        }
        let requestedSport = sport
        let requestedMiles = miles
        searching = true
        searchTask = Task {
            do {
                let response = try await ClubService.venues(sport: requestedSport, zip: requestedZip, miles: requestedMiles)
                guard !Task.isCancelled else { return }
                let venues = requestedSport == .golf ? response.courses : response.courts
                results = (venues ?? []).map { SavedVenue(sport: requestedSport, venue: $0) }
                location = response.locationLabel ?? requestedZip
                if results.isEmpty { status = "No listed venues within \(requestedMiles) miles. Try a wider search." }
            } catch {
                guard !Task.isCancelled else { return }
                status = error is VenueSearchError ? error.localizedDescription : "The venue directory is unavailable. Try again when connected."
            }
            searching = false
        }
    }
}

struct SavedVenuesView: View {
    @EnvironmentObject private var saved: SavedVenues

    var body: some View {
        Group {
            if saved.entries.isEmpty {
                ContentUnavailableView("No saved places", systemImage: "bookmark", description: Text("Find a court or course and save it for later."))
            } else {
                List(saved.entries) { entry in
                    NavigationLink { VenueDetail(entry: entry) } label: {
                        VenueRow(entry: entry, showDistance: false)
                    }
                }
            }
        }
        .navigationTitle("Saved places")
    }
}

struct VenueRow: View {
    let entry: SavedVenue
    let showDistance: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: entry.sport.icon)
                .foregroundStyle(.tint)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(entry.venue.name).font(.headline)
                Text(entry.venue.address).font(.subheadline).foregroundStyle(.secondary)
                if showDistance, let distance = entry.venue.miles {
                    Text("\(distance, format: .number.precision(.fractionLength(1))) miles").font(.caption)
                }
            }
        }
    }
}

struct VenueDetail: View {
    @EnvironmentObject private var saved: SavedVenues
    let entry: SavedVenue

    var body: some View {
        List {
            Section {
                Map(initialPosition: .region(MKCoordinateRegion(center: entry.venue.coordinate, latitudinalMeters: 1700, longitudinalMeters: 1700))) {
                    Marker(entry.venue.name, coordinate: entry.venue.coordinate)
                }
                .frame(height: 230)
                Text(entry.venue.address)
                if let url = entry.venue.mapURL { Link("Open in Apple Maps", destination: url) }
            }
            Section("Visit") {
                if let access = entry.venue.access, !access.isEmpty { LabeledContent("Access", value: access) }
                if let cost = entry.venue.cost, !cost.isEmpty { LabeledContent("Cost", value: cost) }
                if let phone = entry.venue.phone,
                   let url = URL(string: "tel:" + phone.filter({ $0.isASCII && ($0.isNumber || $0 == "+") })),
                   url.absoluteString != "tel:" {
                    Link("Call venue", destination: url)
                }
                venueLink("Tee times", entry.venue.bookingUrl)
                venueLink("Rates", entry.venue.ratesUrl)
                venueLink("Venue website", entry.venue.website)
            }
        }
        .navigationTitle(entry.venue.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button(saved.contains(entry) ? "Remove saved place" : "Save place", systemImage: saved.contains(entry) ? "bookmark.fill" : "bookmark") {
                    saved.toggle(entry)
                }
                .labelStyle(.iconOnly)
            }
        }
    }

    @ViewBuilder
    private func venueLink(_ label: String, _ value: String?) -> some View {
        if let value, let url = URL(string: value), ["https", "http"].contains(url.scheme ?? ""), url.host != nil {
            Link(label, destination: url)
        }
    }
}
