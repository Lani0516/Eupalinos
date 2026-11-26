use crate::ServerResult as Result;
use base64::{engine::general_purpose::STANDARD, Engine};
use rmcp::model::{CallToolResult, ContentBlock};
use rustix::fs::{mkdirat, openat, unlinkat, AtFlags, Mode, OFlags};
use schemars::JsonSchema;
use serde::Deserialize;
use std::{
    ffi::OsString,
    fs::{self, File},
    io::Write,
    path::Path,
    process::Stdio,
    time::Duration,
};
use tokio::{process::Command, time::timeout};
use url::Url;

const MAX_PNG: u64 = 4 * 1024 * 1024;

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Preview {
    /// Path on the workspace preview server, including an optional query. Defaults to /.
    pub path: Option<String>,
    /// Viewport width in CSS pixels, 240–1920. Defaults to 1100.
    pub width: Option<u32>,
    /// Viewport height in CSS pixels, 160–1440. Defaults to 760.
    pub height: Option<u32>,
    /// Milliseconds to wait after the page loads, 0–5000. Defaults to 250.
    pub wait_ms: Option<u32>,
}

impl Preview {
    fn url(&self, port: u16) -> Result<Url> {
        let path = self.path.as_deref().unwrap_or("/");
        if !path.starts_with('/')
            || path.starts_with("//")
            || path.contains('\\')
            || path.chars().any(char::is_control)
        {
            return Err("Use a path on this workspace's preview server, such as /settings".into());
        }
        let base = Url::parse(&format!("http://127.0.0.1:{port}/"))?;
        let url = base.join(path)?;
        if url.origin() != base.origin() {
            return Err("Preview must stay on the workspace origin".into());
        }
        Ok(url)
    }
}

fn dimensions(width: u32, height: u32, delay: u32) -> Result<()> {
    if !(240..=1920).contains(&width) || !(160..=1440).contains(&height) || delay > 5000 {
        return Err("Expected width 240–1920, height 160–1440 and wait_ms 0–5000".into());
    }
    Ok(())
}

pub async fn web(root: &File, port: u16, options: Preview) -> Result<CallToolResult> {
    let url = options.url(port)?;
    let width = options.width.unwrap_or(1100);
    let height = options.height.unwrap_or(760);
    let delay = options.wait_ms.unwrap_or(250);
    dimensions(width, height, delay)?;
    let temp = tempfile::tempdir()?;
    let png = temp.path().join("preview.png");
    let mut cmd = Command::new(std::env::current_exe()?);
    cmd.args(["--workspace-tools", "--preview-worker", url.as_str()])
        .arg(&png)
        .args([width.to_string(), height.to_string(), delay.to_string()])
        .env_remove("CONDUCTOR_PRO_RUN_ACTION");
    capture(cmd, root, &png).await
}

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn workspace_preview(
        url: *const std::ffi::c_char,
        output: *const std::ffi::c_char,
        width: u32,
        height: u32,
        delay: u32,
    ) -> i32;
    fn workspace_window(group: i32, window_id: *mut u32) -> i32;
}

#[cfg(target_os = "macos")]
pub fn worker(args: &[OsString]) -> Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let [url, output, width, height, delay] = args else {
        return Err("Invalid preview arguments".into());
    };
    let url = Url::parse(url.to_str().ok_or("Invalid URL")?)?;
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Expected a loopback HTTP preview".into());
    }
    let (width, height, delay) = (
        width.to_str().ok_or("Invalid width")?.parse()?,
        height.to_str().ok_or("Invalid height")?.parse()?,
        delay.to_str().ok_or("Invalid delay")?.parse()?,
    );
    dimensions(width, height, delay)?;
    let url = CString::new(url.as_str())?;
    let output = CString::new(output.as_bytes())?;
    if unsafe { workspace_preview(url.as_ptr(), output.as_ptr(), width, height, delay) } != 0 {
        return Err("WebKit could not capture the preview".into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub async fn window(root: &File, group: i32) -> Result<CallToolResult> {
    let mut id = 0;
    match unsafe { workspace_window(group, &mut id) } {
        -1 => return Err("macOS Screen Recording permission is required to capture a native app window. Web previews work without it.".into()),
        0 if id != 0 => (),
        _ => return Err("The running action has no visible window yet. Launch the bundle executable in the foreground, or use capture_web_preview for a web server.".into()),
    }
    let temp = tempfile::tempdir()?;
    let png = temp.path().join("window.png");
    let mut cmd = Command::new("/usr/sbin/screencapture");
    cmd.args(["-x", "-o", "-t", "png", "-l"])
        .arg(id.to_string())
        .arg(&png);
    capture(cmd, root, &png).await
}

#[cfg(not(target_os = "macos"))]
pub fn worker(_: &[OsString]) -> Result<()> {
    Err("WebKit snapshots require macOS".into())
}
#[cfg(not(target_os = "macos"))]
pub async fn window(_: &File, _: i32) -> Result<CallToolResult> {
    Err("Native window capture requires macOS".into())
}

async fn capture(mut cmd: Command, root: &File, png: &Path) -> Result<CallToolResult> {
    let output = timeout(
        Duration::from_secs(22),
        cmd.kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output(),
    )
    .await??;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Screenshot failed ({}): {}", output.status, detail.trim()).into());
    }
    if fs::metadata(png)?.len() > MAX_PNG {
        return Err("PNG exceeds 4 MiB. Use a smaller viewport or resize the test window.".into());
    }
    let bytes = fs::read(png)?;
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("Capture returned an invalid PNG".into());
    }
    let path = save(root, &bytes)?;
    Ok(CallToolResult::success(vec![
        ContentBlock::text(path),
        ContentBlock::image(STANDARD.encode(bytes), "image/png"),
    ]))
}

fn save(root: &File, bytes: &[u8]) -> Result<String> {
    // Walk using directory descriptors so a symlink swap cannot redirect writes outside the root.
    let mut dir = root.try_clone()?;
    for name in [".context", "screenshots"] {
        let created = match mkdirat(&dir, name, Mode::RWXU) {
            Ok(()) => true,
            Err(rustix::io::Errno::EXIST) => false,
            Err(error) => return Err(error.into()),
        };
        dir = openat(
            &dir,
            name,
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        )?
        .into();
        if created && name == "screenshots" {
            // Match the desktop attachment convention in a tool-created directory. Preserve
            // the user's existing Git policy when the screenshots directory already exists.
            match write_new(&dir, ".gitignore", b"*\n") {
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
                result => result?,
            }
        }
    }
    let name = format!("{}.png", uuid::Uuid::new_v4());
    write_new(&dir, &name, bytes)?;
    Ok(format!(".context/screenshots/{name}"))
}

fn write_new(dir: &File, name: &str, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = File::from(openat(
        dir,
        name,
        OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY | OFlags::CLOEXEC,
        Mode::RUSR | Mode::WUSR,
    )?);
    if let Err(error) = file.write_all(bytes) {
        let _ = unlinkat(dir, name, AtFlags::empty());
        return Err(error);
    }
    Ok(())
}
