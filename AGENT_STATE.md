# Conductor Pro for macOS — 0.2.0 release notes before the NAC rename

The settings, onboarding, repo-owner sidebar and composer follow the four screenshots supplied for this revision. Native menu zoom and language, GitHub CLI discovery/setup, read-only issues/PRs, and the previous Git/CLI/SSH workflows are integrated. Source and verification details are in README.md, docs/coverage.md and docs/performance.md.

This release used `release/Conductor Pro.app` and `release/Conductor-Pro-macOS-arm64.zip` for its Apple Silicon artifacts. Five native WKWebView screenshots are in .context/. Validation passed 37 desktop assertions across three launches, 8 Rust tests, 2 frontend checks, formatting, Clippy, ad-hoc signature verification and ZIP integrity. The QA build permits only the local identity and AI fixtures. The production bundle was measured in six short LaunchServices runs with an isolated, signed-out gh fixture.

Remaining tasks for this revision: None.
