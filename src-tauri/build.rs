fn main() {
    cc::Build::new()
        .file("platform/notifications.m")
        .flag("-fobjc-arc")
        .compile("native_notifications");
    println!("cargo:rustc-link-lib=framework=UserNotifications");
    println!("cargo:rerun-if-changed=platform/notifications.m");
    #[cfg(feature = "desktop-qa")]
    if std::env::var_os("CARGO_FEATURE_DESKTOP_QA").is_some() {
        cc::Build::new()
            .file("../tests/window-qa.m")
            .flag("-fobjc-arc")
            .compile("window_qa");
        println!("cargo:rustc-link-lib=framework=WebKit");
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rerun-if-changed=../tests/window-qa.m");
    }
    tauri_build::build()
}
