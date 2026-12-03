import SwiftUI
import UIKit
import WebKit

struct CommunityView: View {
    @StateObject private var browser = CommunityBrowser()
    @ObservedObject var push: ClubPushState
    let selected: Bool
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        NavigationStack {
            ZStack {
                CommunityWebView(browser: browser)
                if browser.failed {
                    ContentUnavailableView {
                        Label("Community is unavailable", systemImage: "wifi.exclamationmark")
                    } description: {
                        Text("Check your connection and try again. Saved venue details are still available.")
                    } actions: {
                        Button("Try again") { browser.retry() }
                            .buttonStyle(.borderedProminent)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(.background)
                }
            }
            .overlay(alignment: .top) {
                if browser.loading { ProgressView().accessibilityLabel("Loading Club Society") }
            }
            .task(id: selected ? push.inboxRoute : nil) {
                if selected, let route = push.inboxRoute {
                    browser.openInbox(route.section)
                    push.consume(route)
                }
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { browser.refreshPushStatus() }
            }
            .navigationTitle("Club Society")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if browser.canGoBack {
                        Button("Back", systemImage: "chevron.left") { browser.webView.goBack() }
                            .labelStyle(.iconOnly)
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu("Community options", systemImage: "ellipsis.circle") {
                        Button("Community home", systemImage: "house") { browser.home() }
                        Button("Reload", systemImage: "arrow.clockwise") { browser.retry() }
                        Link(destination: ClubService.contact) { Label("Support", systemImage: "envelope") }
                        Link(destination: ClubService.privacy) { Label("Privacy Policy", systemImage: "lock.shield") }
                    }
                }
            }
        }
    }
}

@MainActor
final class CommunityBrowser: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate {
    let webView: WKWebView
    @Published var loading = true
    @Published var failed = false
    @Published var canGoBack = false
    private var pendingInbox: String?

    override init() {
        let configuration = WKWebViewConfiguration()
        configuration.applicationNameForUserAgent = "ClubSocietyIOS/1.0"
        configuration.userContentController.addScriptMessageHandler(ClubPushBridge(), contentWorld: .page, name: "clubSocietyPush")
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        home()
    }

    func home() {
        webView.load(URLRequest(url: ClubService.communityURL))
    }

    func openInbox(_ section: String) {
        pendingInbox = section
        if !loading && !failed { deliverPendingInbox() }
    }

    func refreshPushStatus() {
        guard !loading && !failed else { return }
        webView.evaluateJavaScript("window.dispatchEvent(new Event('club-society-native-active'))")
    }

    private func deliverPendingInbox() {
        guard let section = pendingInbox else { return }
        pendingInbox = nil
        webView.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('club-society-native-inbox', { detail: section }))",
            arguments: ["section": section], in: nil, in: .page
        ) { _ in }
    }

    func retry() {
        failed = false
        if webView.url == nil { home() } else { webView.reload() }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        guard action.targetFrame?.isMainFrame ?? true else {
            return url.scheme == "https" || url.absoluteString == "about:blank" ? .allow : .cancel
        }
        if action.targetFrame != nil, url.scheme == "https", url.host == ClubService.site.host {
            return .allow
        }
        if action.navigationType == .linkActivated || action.targetFrame == nil,
           let scheme = url.scheme, ["https", "mailto", "tel"].contains(scheme) {
            let destination = scheme == "mailto" && url.absoluteString.hasPrefix("mailto:feedback@clubsociety.com")
                ? URL(string: url.absoluteString.replacingOccurrences(of: "feedback@clubsociety.com", with: ClubService.feedback)) ?? url
                : url
            if !UIApplication.shared.canOpenURL(destination), scheme == "mailto" {
                UIApplication.shared.open(ClubService.contact, options: [:], completionHandler: nil)
            } else {
                UIApplication.shared.open(destination, options: [:], completionHandler: nil)
            }
        }
        return .cancel
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        loading = true
        failed = false
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loading = false
        canGoBack = webView.canGoBack
        deliverPendingInbox()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showFailure(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showFailure(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        loading = false
        failed = true
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        guard let presenter = dialogPresenter(frame) else { completionHandler(); return }
        let alert = UIAlertController(title: "Club Society", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        presenter.present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard let presenter = dialogPresenter(frame) else { completionHandler(false); return }
        let alert = UIAlertController(title: "Club Society", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "Continue", style: .default) { _ in completionHandler(true) })
        presenter.present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        guard let presenter = dialogPresenter(frame) else { completionHandler(nil); return }
        let alert = UIAlertController(title: prompt, message: nil, preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "Continue", style: .default) { [weak alert] _ in
            completionHandler(alert?.textFields?.first?.text)
        })
        presenter.present(alert, animated: true)
    }

    private func dialogPresenter(_ frame: WKFrameInfo) -> UIViewController? {
        guard frame.isMainFrame, frame.securityOrigin.host == ClubService.site.host else { return nil }
        var presenter = webView.window?.rootViewController
        while let next = presenter?.presentedViewController { presenter = next }
        return presenter
    }

    private func showFailure(_ error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        loading = false
        failed = true
    }
}

struct CommunityWebView: UIViewRepresentable {
    let browser: CommunityBrowser

    func makeUIView(context: Context) -> WKWebView { browser.webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
