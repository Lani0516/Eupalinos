use std::{path::Path, process::Command};

#[test]
fn stdio_workspace_workflow() {
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/workflow.py");
    let status = Command::new("python3")
        .arg(script)
        .arg(env!("CARGO_BIN_EXE_conductor-pro-tools"))
        .status()
        .expect("launch stdio test driver");
    assert!(status.success(), "MCP workflow failed: {status}");
}
