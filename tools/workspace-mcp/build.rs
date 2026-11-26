fn main() {
    #[cfg(target_os = "macos")]
    {
        cc::Build::new()
            .file("src/snapshot.m")
            .flag("-fobjc-arc")
            .compile("workspace_snapshot");
        for framework in ["AppKit", "WebKit", "CoreGraphics"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
        println!("cargo:rerun-if-changed=src/snapshot.m");
    }
}
