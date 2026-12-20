# DEPRECATED — `quant-ai/apps/mobile`

> **Status:** DEPRECATED (Wave 48A, 2026-12-20)
> **Superseded by:** the **`quanty-mobile`** repository, which is the **single official Quanty mobile repository** (Android + iOS).

## What this means

- Do **not** add features, screens, native modules, or releases in `quant-ai/apps/mobile`.
- All Quanty mobile work (React Native / Expo app shell, Android, iOS, native bridges, signing, store releases, and Quanti Hands mobile integration) lives in **`quanty-mobile`**.
- This directory is kept only as a read-only historical reference. **No files are deleted here yet**, in particular:

  - `apps/mobile/android-hands/QuantHandsAccessibilityService.kt`
  - `apps/mobile/android-hands/README.md`
  - `apps/mobile/App.tsx`, `apps/mobile/app.json`, `apps/mobile/src/**`

  The Android accessibility service implementation (`QuantHandsAccessibilityService.kt`) is read by the QuantHands companion/accessibility work (Agent 6) and must remain available until that migration is complete.

## Migration rule

Any change that would have landed in `quant-ai/apps/mobile` must be ported to `quanty-mobile` instead. When Agent 6 confirms `QuantHandsAccessibilityService.kt` has been migrated, this directory can be removed in a dedicated cleanup change.
