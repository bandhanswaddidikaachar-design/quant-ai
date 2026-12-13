# Quant Hands — Android Accessibility Service

Clean-room, **Apache-2.0** native Android bridge that lets Quanti act on a user's
phone under explicit, per-package consent. It contains **no GPL/AGPL code**, no
`proot`, and no `OpenMinis`; every line in
`QuantHandsAccessibilityService.kt` is original Quantrinity work.

Package: `in.quantrinity.quanti.hands`

## What it does

- Extends `android.accessibilityservice.AccessibilityService`.
- Enforces an **explicit `allowedPackages` allowlist**. A command is refused
  when the foreground package is outside the allowlist, and an empty allowlist
  refuses everything (fail-closed).
- Gestures via `GestureDescription` + `dispatchGesture`:
  `dispatchTap`, `dispatchLongPress`, `dispatchSwipe`.
- Global actions: `performBack`, `performHome`, `performRecents`.
- Text: `typeIntoFocusedNode(text)` using `ACTION_SET_TEXT` on the focused
  editable node.
- App launch: `dispatchOpenApp(packageName)` only for allowlisted packages.
- `captureAccessibilityTree(root)` returns a bounded JSON tree (`id`, `text`,
  `contentDesc`, `className`, `bounds`, `clickable`, `editable`, `isPassword`,
  `sensitive`).
- `dispatchCommand(kind, params)` is the single command entry point used by the
  relay bridge.

## Privacy rule (non-negotiable)

If a node `isPassword` **or** its text / `contentDescription` matches
OTP / PIN / CAPTCHA / verification-code / CVV patterns, the service:

1. sets `text = ""` and `contentDescription = ""` in the JSON payload,
2. flags the node `sensitive = true`,
3. enters `HANDOFF_WAITING_USER` via `enterHandoff(label)`, pausing all further
   commands until `resumeAfterHandoff()`.

Secret text is therefore never read out, logged, or transmitted. The user
completes the sensitive step themselves, then taps **Done — Resume Agent** in
the companion app.

## 1. Manifest registration

Add the service to `android/app/src/main/AndroidManifest.xml` inside
`<application>`:

```xml
<service
    android:name=".hands.QuantHandsAccessibilityService"
    android:exported="false"
    android:label="@string/quant_hands_service_label"
    android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE">
    <intent-filter>
        <action android:name="android.accessibilityservice.AccessibilityService" />
    </intent-filter>
    <meta-data
        android:name="android.accessibilityservice"
        android:resource="@xml/quant_hands_service_config" />
</service>
```

Add a label in `android/app/src/main/res/values/strings.xml`:

```xml
<string name="quant_hands_service_label">Quanti Hands</string>
```

## 2. Service configuration

Create `android/app/src/main/res/xml/quant_hands_service_config.xml`:

```xml
<?xml version="1.0" encoding="utf-8"?>
<accessibility-service xmlns:android="http://schemas.android.com/apk/res/android"
    android:accessibilityEventTypes="typeWindowStateChanged|typeWindowContentChanged"
    android:accessibilityFeedbackType="feedbackGeneric"
    android:accessibilityFlags="flagReportViewIds|flagRetrieveInteractiveWindows"
    android:canPerformGestures="true"
    android:canRetrieveWindowContent="true"
    android:notificationTimeout="100" />
```

`canPerformGestures` is required for `dispatchGesture`; without it every gesture
is rejected by the system.

## 3. Consent flow

1. The user pairs the phone in **Hands & Brain → Android Hands** with an explicit
   package allowlist (for example `in.quantrinity.quantmail`). The companion
   calls `configureAllowedPackages(...)`, which persists the set in
   `quant_hands_allowed_packages`.
2. The app calls `QuantHandsAccessibilityService.openSettings(context)`.
3. The user enables **Quanti Hands** under *Settings → Accessibility* and accepts
   the OS disclosure that the service can read screen content and perform
   gestures.
4. The service loads the allowlist in `onServiceConnected()`. Until an allowlist
   exists, it refuses every command.
5. Revoking the service in Accessibility settings immediately stops all actions.

## 4. Bridging commands from the relay

The companion (or a native module) owns the relay connection. Deliver a command
as JSON, for example:

```json
{ "kind": "tap", "params": { "x": 540, "y": 1180 } }
```

```kotlin
val outcome = service.dispatchCommand(kind, params)
// outcome.ok, outcome.message, outcome.toJson()
```

Set `service.handoffListener = { label -> showResumeCard(label) }` so a detected
password / OTP / CAPTCHA screen surfaces the **Done — Resume Agent** card.
On resume call `service.resumeAfterHandoff()`.

## 5. Expo integration

`apps/mobile` is an Expo SDK 52 managed app. Native accessibility services need
a development build, not Expo Go:

```bash
npx expo prebuild --platform android
# copy the .kt file into android/app/src/main/java/in/quantrinity/quanti/hands/
# register the manifest entry + res/xml config above, then:
npx expo run:android
```

A small Expo config plugin can copy the Kotlin file and inject the manifest
node during `prebuild`; the source in this directory is the canonical drop-in.

## 6. Compliance

- License: Apache-2.0 (header in the Kotlin source).
- No GPL/AGPL dependencies, no `proot`, no `OpenMinis`, no non-permissive
  binaries.
- Only Android platform APIs and `org.json` (platform) are used.
