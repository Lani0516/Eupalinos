use rustix::process::{kill_process_group, waitid, Pid, Signal, WaitId, WaitIdOptions};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    fs::File,
    io,
    os::{
        fd::OwnedFd,
        unix::{net::UnixStream, process::CommandExt, process::ExitStatusExt},
    },
    path::Path,
    process::{Child, Command, ExitStatus, Stdio},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{io::AsyncReadExt, task::JoinHandle, time};

const LOG_LIMIT: usize = 32 * 1024;

#[derive(Default)]
struct Log {
    bytes: VecDeque<u8>,
    total: u64,
}

impl Log {
    fn append(&mut self, chunk: &[u8]) {
        self.total += chunk.len() as u64;
        let excess = (self.bytes.len() + chunk.len()).saturating_sub(LOG_LIMIT);
        self.bytes.drain(..excess);
        self.bytes.extend(chunk);
    }
}

pub struct Run {
    child: Option<Child>,
    status: Option<ExitStatus>,
    log: Arc<Mutex<Log>>,
    reader: Option<JoinHandle<()>>,
    lease: Option<File>,
}

impl Run {
    pub fn start(
        root: &Path,
        action: &str,
        port: Option<u16>,
        environment: &[(String, String)],
        lease: Option<File>,
    ) -> io::Result<Self> {
        // A shared writer preserves the ordering of stdout/stderr and keeps both out of MCP stdout.
        let (input, output) = UnixStream::pair()?;
        input.set_nonblocking(true)?;
        let mut input = tokio::net::UnixStream::from_std(input)?;
        let mut command = Command::new("/bin/zsh");
        command
            .args(["-lc", action])
            .current_dir(root)
            .envs(environment.iter().map(|(k, v)| (k, v)))
            .env("CONDUCTOR_WORKSPACE_PATH", root)
            .env_remove("CONDUCTOR_PORT")
            .env_remove("CONDUCTOR_PRO_RUN_ACTION")
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::from(OwnedFd::from(output.try_clone()?)))
            .stderr(Stdio::from(OwnedFd::from(output)));
        if let Some(port) = port {
            command.env("CONDUCTOR_PORT", port.to_string());
        }
        let child = command.spawn()?;
        let log = Arc::new(Mutex::new(Log::default()));
        let sink = Arc::clone(&log);
        let reader = tokio::spawn(async move {
            let mut chunk = [0; 4096];
            while let Ok(count) = input.read(&mut chunk).await {
                if count == 0 {
                    break;
                }
                sink.lock().unwrap().append(&chunk[..count]);
            }
        });
        Ok(Self {
            child: Some(child),
            status: None,
            log,
            reader: Some(reader),
            lease,
        })
    }

    pub fn group(&self) -> Option<Pid> {
        self.child
            .as_ref()
            .and_then(|c| Pid::from_raw(c.id() as i32))
    }

    pub fn watch_exit(&self, runs: &Arc<tokio::sync::Mutex<Option<Self>>>) {
        let Some(pid) = self.group() else { return };
        let runs = Arc::downgrade(runs);
        // Wait without polling or reaping. An idle MCP client must release the repository
        // lock when its foreground action exits, even if it never calls read_run again.
        tokio::spawn(async move {
            let exited = tokio::task::spawn_blocking(move || loop {
                match waitid(
                    WaitId::Pid(pid),
                    WaitIdOptions::EXITED | WaitIdOptions::NOWAIT,
                ) {
                    Err(rustix::io::Errno::INTR) => continue,
                    result => break matches!(result, Ok(Some(_))),
                }
            })
            .await;
            if !matches!(exited, Ok(true)) {
                return;
            }
            if let Some(runs) = runs.upgrade() {
                let mut slot = runs.lock().await;
                if let Some(run) = slot.as_mut().filter(|r| r.group() == Some(pid)) {
                    let _ = run.refresh().await;
                }
            }
        });
    }

    fn exited(&self) -> io::Result<bool> {
        let Some(group) = self.group() else {
            return Ok(true);
        };
        // Keep the leader waitable until its process group has been cleaned up. Its PID cannot
        // be reused for an unrelated process group between this check and kill_process_group.
        let options = WaitIdOptions::EXITED | WaitIdOptions::NOHANG | WaitIdOptions::NOWAIT;
        Ok(waitid(WaitId::Pid(group), options)?.is_some())
    }

    fn reap(&mut self) -> io::Result<()> {
        if let Some(group) = self.group() {
            if let Err(error) = kill_process_group(group, Signal::KILL) {
                // Darwin returns EPERM if the only remaining member is the zombie leader.
                let exited_group = error == rustix::io::Errno::PERM && self.exited()?;
                if error != rustix::io::Errno::SRCH && !exited_group {
                    return Err(error.into());
                }
            }
            self.status = Some(self.child.as_mut().unwrap().wait()?);
            self.child = None;
            self.lease = None;
        }
        Ok(())
    }

    async fn finish(&mut self) -> io::Result<()> {
        self.reap()?;
        if let Some(mut reader) = self.reader.take() {
            // A script may have detached a process which still has the output fd open.
            if time::timeout(Duration::from_millis(300), &mut reader)
                .await
                .is_err()
            {
                reader.abort();
            }
        }
        Ok(())
    }

    pub async fn refresh(&mut self) -> io::Result<()> {
        if self.child.is_some() && self.exited()? {
            self.finish().await?;
        }
        Ok(())
    }

    pub async fn stop(&mut self) -> io::Result<()> {
        if let Some(group) = self.group() {
            let _ = kill_process_group(group, Signal::TERM);
            for _ in 0..10 {
                if self.exited()? {
                    break;
                }
                time::sleep(Duration::from_millis(40)).await;
            }
        }
        self.finish().await
    }

    pub fn report(&self) -> Value {
        let mut log = self.log.lock().unwrap();
        json!({
            "state": if self.child.is_some() { "running" } else { "exited" },
            "exitCode": self.status.and_then(|s| s.code()),
            "signal": self.status.and_then(|s| s.signal()),
            "omittedBytes": log.total - log.bytes.len() as u64,
            "output": String::from_utf8_lossy(log.bytes.make_contiguous())
        })
    }
}

impl Drop for Run {
    fn drop(&mut self) {
        let _ = self.reap();
        if let Some(reader) = &self.reader {
            reader.abort();
        }
    }
}
