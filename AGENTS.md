# Eupalinos development

Preserve the existing vanilla JavaScript, Tauri and Rust architecture, theme
tokens and lazy loading. Keep attachment handling consistent between the new
workspace prompt and the follow-up composer. Verify keyboard, IME, focus, light
and dark themes when changing these controls.

## Useful checks

- `npm run ui` and `node --test tests/*.test.mjs`: frontend bundle and release checks.
- `npm run test:desktop -- --ui`: inline attachments, first-turn delivery, usage,
  model dragging and preview persistence in an isolated native WKWebView.
- `npm run test:desktop -- --models`: model catalogs, choices and preset ordering.
- `npm run test:desktop`: integrated workspace, chat, Git, terminal and SSH checks.
- `cargo test --manifest-path src-tauri/Cargo.toml`: Rust behavior tests.
- `npm run fmt:check` and `git diff --check`: formatting and whitespace.
