use crate::db::{self, err, Result};
use crate::remote::is_host;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

// Discover literal aliases without evaluating Match exec, ProxyCommand or any other
// directive. OpenSSH applies the full configuration when the user picks a host.
#[derive(Default)]
struct Catalog {
    visited: HashSet<PathBuf>,
    hosts: BTreeMap<String, Value>,
}

impl Catalog {
    fn read(&mut self, file: &Path, base: &Path, home: &Path, depth: u8) -> Result<()> {
        if depth > 16 || self.visited.len() >= 512 {
            return Err("Too many SSH configuration includes".into());
        }
        let meta = match fs::metadata(file) {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(err(e)),
        };
        if !meta.is_file() || !self.visited.insert(file.canonicalize().map_err(err)?) {
            return Ok(());
        }
        if meta.len() > 1024 * 1024 {
            return Err("SSH configuration file is too large".into());
        }
        let source = file
            .strip_prefix(base)
            .unwrap_or_else(|_| Path::new(file.file_name().unwrap_or_default()))
            .to_string_lossy();
        for line in fs::read_to_string(file).map_err(err)?.lines() {
            let Some((key, rest)) = line.trim_start().split_once([' ', '\t', '=']) else {
                continue;
            };
            if !key.eq_ignore_ascii_case("host") && !key.eq_ignore_ascii_case("include") {
                continue;
            }
            let rest = rest.trim_start();
            let rest = rest.strip_prefix('=').unwrap_or(rest);
            let words = shell_words::split(rest).map_err(err)?;
            if key.eq_ignore_ascii_case("host") {
                let excluded: Vec<_> = words
                    .iter()
                    .filter_map(|word| {
                        glob::Pattern::new(&word.strip_prefix('!')?.to_ascii_lowercase()).ok()
                    })
                    .collect();
                for alias in words.into_iter().filter(|word| is_host(word)) {
                    let lower = alias.to_ascii_lowercase();
                    if excluded.iter().any(|p| p.matches(&lower)) {
                        continue;
                    }
                    self.hosts
                        .entry(lower)
                        .or_insert_with(|| json!({"alias":alias, "source":source}));
                }
            } else {
                for pattern in words {
                    let path = match pattern.strip_prefix("~/") {
                        Some(tail) => home.join(tail),
                        None => base.join(pattern),
                    };
                    for included in glob::glob(&path.to_string_lossy()).map_err(err)? {
                        self.read(&included.map_err(err)?, base, home, depth + 1)?;
                    }
                }
            }
        }
        Ok(())
    }
}

pub fn hosts(db: &Connection) -> Result<Value> {
    let home = PathBuf::from(std::env::var_os("HOME").ok_or("Home directory unavailable")?);
    let base = home.join(".ssh");
    let mut catalog = Catalog::default();
    if let Some(file) = custom_file(db)? {
        catalog.read(&file, &base, &home, 0)?;
    } else {
        catalog.read(&base.join("config"), &base, &home, 0)?;
        let system = Path::new("/etc/ssh");
        catalog.read(&system.join("ssh_config"), system, &home, 0)?;
    }
    Ok(json!(catalog.hosts.into_values().collect::<Vec<_>>()))
}

pub fn custom_file(db: &Connection) -> Result<Option<PathBuf>> {
    let setting = db::setting(db, "ssh_config");
    if setting.is_empty() {
        return Ok(None);
    }
    let file = if let Some(path) = setting.strip_prefix("~/") {
        PathBuf::from(std::env::var_os("HOME").ok_or("Home directory unavailable")?).join(path)
    } else {
        PathBuf::from(setting)
    };
    if !file.is_absolute() || !file.is_file() {
        return Err("Choose an existing absolute OpenSSH config path".into());
    }
    Ok(Some(file))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn aliases_follow_includes_and_skip_patterns_duplicates_and_cycles() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().join(".ssh");
        fs::create_dir_all(base.join("conf d")).unwrap();
        fs::write(
            base.join("config"),
            "hOsT = alpha beta excluded *.test !excl* ?\nHostName example\nInclude \"conf d/*.conf\"",
        )
        .unwrap();
        fs::write(
            base.join("conf d/1.conf"),
            "HOST=Beta gamma # later\nInclude ~/.ssh/config",
        )
        .unwrap();
        let mut catalog = Catalog::default();
        catalog
            .read(&base.join("config"), &base, tmp.path(), 0)
            .unwrap();
        let hosts: Vec<_> = catalog.hosts.into_values().collect();
        assert_eq!(
            hosts,
            vec![
                json!({"alias":"alpha","source":"config"}),
                json!({"alias":"beta","source":"config"}),
                json!({"alias":"gamma","source":"conf d/1.conf"})
            ]
        );
    }
}
