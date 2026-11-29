use super::safe_file;
use serde::Serialize;
use std::{fs::File, io::Read, path::Path};

#[derive(Default, Serialize)]
pub(super) struct BranchRules {
    base: Option<String>,
    pub(super) prefixes: Vec<String>,
    #[serde(skip)]
    pub(super) guidance: String,
}

// Read only explicit conventions. A path or a checkout command in an
// unrelated README section is not evidence of a naming policy.
fn parse(text: &str) -> BranchRules {
    let mut rules = BranchRules::default();
    let mut branch_heading = None;
    let mut templates = Vec::new();
    for line in text.lines().map(str::trim) {
        let lower = line.trim_start_matches(['-', '*', ' ']).to_lowercase();
        let mentions_branches = lower.contains("branch") || line.contains("分支");
        let level = line.bytes().take_while(|b| *b == b'#').count();
        if (1..=6).contains(&level) && line[level..].starts_with(' ') {
            if branch_heading.is_some_and(|parent| level <= parent) {
                branch_heading = None;
            }
            if mentions_branches && branch_heading.is_none() {
                branch_heading = Some(level);
            }
        }
        if let Some((label, value)) = line.split_once([':', '：']) {
            let label = label
                .trim_matches([' ', '\t', '-', '*', '`', '#'])
                .to_lowercase();
            let value = value.trim_matches([' ', '\t', '*']);
            let value = value
                .strip_prefix('`')
                .and_then(|s| s.split_once('`'))
                .map_or(value, |(literal, _)| literal);
            if valid_literal(value) {
                match label.as_str() {
                    "branch prefix" | "new branch prefix" | "分支前綴" | "新分支前綴"
                        if !rules.prefixes.iter().any(|p| p == value) =>
                    {
                        rules.prefixes.push(value.into());
                    }
                    "base branch" | "default base branch" | "起始分支" | "預設起始分支"
                        if rules.base.is_none() =>
                    {
                        rules.base = Some(value.into());
                    }
                    _ => (),
                }
            }
        }
        let directive = mentions_branches
            && (lower.starts_with("branch ")
                || lower.starts_with("branches:")
                || lower.starts_with("use ")
                || lower.starts_with("name ")
                || lower.starts_with("prefix ")
                || lower.starts_with("all branch")
                || lower.starts_with("分支")
                || lower.starts_with("新分支"));
        if branch_heading.is_none() && !directive {
            continue;
        }
        if rules.guidance.len() + line.len() < 4096 {
            rules.guidance.push_str(line);
            rules.guidance.push('\n');
        }
        for word in line.split(|c: char| c.is_whitespace() || "`'\",;|():：、，。".contains(c))
        {
            let Some((prefix, slot)) = word.trim_end_matches('.').rsplit_once('/') else {
                continue;
            };
            if !matches!(
                slot,
                "" | "<slug>"
                    | "{slug}"
                    | "<topic>"
                    | "<name>"
                    | "<description>"
                    | "<short-description>"
                    | "*"
            ) || !valid_literal(prefix)
            {
                continue;
            }
            let prefix = format!("{prefix}/");
            if !templates.contains(&prefix) {
                templates.push(prefix);
            }
        }
    }
    if rules.prefixes.is_empty() {
        rules.prefixes = templates;
    }
    rules
}

fn valid_literal(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && !s.starts_with(['/', '.', '-'])
        && !s.contains("..")
        && !s.contains("//")
        && !s
            .split('/')
            .any(|part| part.starts_with('.') || part.ends_with(".lock"))
        && s.chars().all(|c| c.is_alphanumeric() || "/-_.".contains(c))
}

pub(super) fn read(dir: &Path) -> BranchRules {
    let mut rules = BranchRules::default();
    for name in [
        "AGENTS.md",
        "CONTRIBUTING.md",
        ".github/CONTRIBUTING.md",
        "README.md",
    ] {
        let Some(file) = safe_file(dir, name)
            .ok()
            .and_then(|path| File::open(path).ok())
        else {
            continue;
        };
        let mut bytes = Vec::new();
        if file.take(128 * 1024).read_to_end(&mut bytes).is_err() || bytes.contains(&0) {
            continue;
        }
        let found = parse(&String::from_utf8_lossy(&bytes));
        if rules.guidance.is_empty() {
            rules.guidance = found.guidance;
        }
        if rules.prefixes.is_empty() {
            rules.prefixes = found.prefixes;
        }
        if rules.base.is_none() {
            rules.base = found.base;
        }
        if rules.base.is_some() && !rules.prefixes.is_empty() {
            break;
        }
    }
    rules
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn project_guides_resolve_each_setting_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("project");
        fs::create_dir(&repo).unwrap();
        fs::write(repo.join("README.md"), "## Assets\nUse `images/*`.\nThe app supports branch templates such as `feature/<slug>`.\nBranch prefix: see the team handbook.\n").unwrap();
        assert!(read(&repo).prefixes.is_empty());
        fs::write(repo.join("CONTRIBUTING.md"), "## Branch naming\nUse `feature/<slug>` or `fix/<description>`.\n## Tests\nRun `tests/*`.\nBase branch: `develop`\n").unwrap();
        let rules = read(&repo);
        assert_eq!(rules.prefixes, ["feature/", "fix/"]);
        assert_eq!(rules.base.as_deref(), Some("develop"));
        fs::write(repo.join("AGENTS.md"), "- **分支前綴：** `team/`\n").unwrap();
        let rules = read(&repo);
        assert_eq!(rules.prefixes, ["team/"]);
        assert_eq!(rules.base.as_deref(), Some("develop"));
        fs::write(dir.path().join("outside"), "Branch prefix: private/").unwrap();
        fs::remove_file(repo.join("AGENTS.md")).unwrap();
        symlink(dir.path().join("outside"), repo.join("AGENTS.md")).unwrap();
        assert_eq!(read(&repo).prefixes, ["feature/", "fix/"]);
    }
}
