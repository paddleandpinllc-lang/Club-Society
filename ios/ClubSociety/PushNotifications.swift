import SwiftUI
import UIKit
import UserNotifications
import WebKit

@MainActor
final class ClubPushState: ObservableObject {
    static let shared = ClubPushState()

    struct InboxRoute: Equatable {
        let id = UUID()
        let section: String
    }

    @Published private(set) var inboxRoute: InboxRoute?
    private var deviceToken: String?
    private var registrationFailed = false
    private var registering = false

    let installation: String = {
        let defaults = UserDefaults.standard
        let key = "clubSocietyPushInstallation"
        if let existing = defaults.string(forKey: key) { return existing }
        let installation = UUID().uuidString.lowercased()
        defaults.set(installation, forKey: key)
        return installation
    }()

    func openInbox(_ section: String) {
        guard ["messages", "connections"].contains(section) else { return }
        inboxRoute = InboxRoute(section: section)
    }

    func consume(_ route: InboxRoute) {
        if inboxRoute == route { inboxRoute = nil }
    }

    func didRegister(_ data: Data) {
        deviceToken = data.map { String(format: "%02x", $0) }.joined()
        registrationFailed = false
        registering = false
    }

    func didFailRegistration() {
        registrationFailed = true
        registering = false
    }

    func authorization() async -> String {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral: return "allowed"
        case .denied: return "denied"
        default: return "prompt"
        }
    }

    func register(requestPermission: Bool) async throws -> String {
        let center = UNUserNotificationCenter.current()
        if requestPermission, await authorization() == "prompt" {
            let granted = try await center.requestAuthorization(options: [.alert, .sound])
            guard granted else { throw PushError.permission }
        }
        guard await authorization() == "allowed" else { throw PushError.permission }
        if let deviceToken { return deviceToken }
        if !registering {
            registrationFailed = false
            registering = true
            UIApplication.shared.registerForRemoteNotifications()
        }
        // Apple delivers the token through the application delegate.
        for _ in 0..<40 {
            if let deviceToken { return deviceToken }
            if registrationFailed { break }
            try await Task.sleep(for: .milliseconds(250))
        }
        registering = false
        throw PushError.registration
    }

    func clearDeliveredAlerts() {
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
    }

    private enum PushError: LocalizedError {
        case permission, registration

        var errorDescription: String? {
            switch self {
            case .permission: return "Allow Club Society notifications in iPhone Settings, then try again."
            case .registration: return "Apple Push couldn’t register this iPhone. Check your connection and try again."
            }
        }
    }
}

@MainActor
final class ClubAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        ClubPushState.shared.didRegister(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        ClubPushState.shared.didFailRegistration()
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification)
        async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        if let section = response.notification.request.content.userInfo["inbox"] as? String {
            ClubPushState.shared.openInbox(section)
        }
    }
}

@MainActor
final class ClubPushBridge: NSObject, WKScriptMessageHandlerWithReply {
    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
    ) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.protocol == "https",
              origin.host == ClubService.site.host, origin.port == 0 || origin.port == 443,
              let action = message.body as? String else {
            replyHandler(nil, "This page cannot manage Club Society notifications.")
            return
        }
        #if DEBUG
        replyHandler(nil, "Install a TestFlight build to test production push notifications.")
        #else
        Task { @MainActor in
            let push = ClubPushState.shared
            do {
                switch action {
                case "status":
                    replyHandler(["installation": push.installation, "authorization": await push.authorization()], nil)
                case "enable", "refresh":
                    let token = try await push.register(requestPermission: action == "enable")
                    replyHandler(["installation": push.installation, "deviceToken": token], nil)
                case "clear":
                    push.clearDeliveredAlerts()
                    replyHandler(["installation": push.installation], nil)
                default:
                    replyHandler(nil, "Unknown notification action.")
                }
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }
        #endif
    }
}
