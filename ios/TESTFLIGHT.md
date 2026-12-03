# Club Society for iPhone

The Xcode project is `ios/ClubSociety.xcodeproj`. The app uses the live Club Society Social member service at `clubsociety.app` and includes native venue search, Apple Maps, and saved places. It supports iOS 17 and later.

## Signing and upload

1. Open the project in Xcode 26 or later. Select the Club Society target and the owning Apple Developer team under Signing & Capabilities.
2. Confirm the bundle identifier in both App Store Connect and the project. The starter identifier is `com.paddleandpin.clubsociety`. Use the registered identifier if the existing app record uses a different one.
3. Increment the build number after any upload. Archive for a generic iOS device with signing enabled. In Xcode Organizer, validate the archive and upload it to App Store Connect.

GitHub Actions builds an unsigned archive on macOS when iOS source changes. It compiles the iPhone target and checks that the application, artwork, and privacy manifest are present. Apple distribution signing and provisioning are applied from the owner’s team.

## App Store Connect

- App name and platform are Club Society for iOS. Choose the Sports category and answer the age-rating questions for messaging, user content, and the optional adults-only dating feature.
- Privacy Policy URL is https://clubsociety.app/privacy.
- Support URL is https://clubsociety.app/contact.
- TestFlight feedback email is feedback@clubsocietyapp.com. Verify incoming delivery before sending invitations.
- Complete App Privacy and export-compliance questions from the signed build and the live service’s data flows. Review linked account and contact details, ZIP information, uploaded photos, direct messages, posts, reports, and optional dating data against Apple’s categories.
- Supply an active reviewer account through App Store Connect’s private review fields. Include the sign-in steps, where to find Report and Block member, and Settings → Delete account. Keep reviewer credentials out of source control.

## Beta description

Club Society by Paddle + Pin helps golf and pickleball players find games, events, and people nearby. Search for courts and courses by ZIP, open venue details in Apple Maps, and save favorite places on your iPhone.

## Native notifications

Enable Push Notifications on the Club Society App ID before signing. TestFlight uses the production APNs entitlement. Use a production APNs key scoped to `com.paddleandpin.clubsociety`, stored as the Cloudflare Pages secret `CLUB_SOCIETY_APNS_KEY` with `keyId`, `teamId`, and `privateKey` fields. Keep that key separate from temporary App Store Connect signing credentials.

On a signed TestFlight build, sign in and choose Message Center → Enable push notifications. With the app in the background, have a second account send a private message, reply to a post, and send a Play Partner request. Each notification should open Conversations or Connections as appropriate. Test disabling notifications on the receiving iPhone as well.

## What to test

On an iPhone, test sign-in, an event post with a photo, profile discovery, a message and report between test accounts, blocking and unblocking, and password-confirmed deletion of a disposable account. In Venues, test both sports with ZIP 30677, check distance and addresses, open a map, and verify a saved venue still shows its details after relaunch.
