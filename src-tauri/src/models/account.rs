//! Only the active CLI's plan and quota windows cross the WebView bridge.
use super::{discovery, metadata_command};
use crate::db::{self, Result};
use rusqlite::Connection;
use serde::Serialize;
use serde_json::{json, Value};
use std::{io::BufRead, path::Path, process::ChildStdin};

#[derive(Default, Serialize)]
pub(crate) struct AccountUsage {
    auth: Option<&'static str>,
    plan: Option<String>,
    // None means the lookup failed. An empty snapshot explicitly supersedes old chat quotas.
    windows: Option<Vec<Window>>,
}

#[derive(Debug, PartialEq, Serialize)]
struct Window {
    minutes: i64,
    used: f64,
}
impl Window {
    fn new(minutes: i64, percent: &Value) -> Option<Self> {
        let used = percent.as_f64()?;
        (minutes > 0 && (0.0..=100.0).contains(&used)).then_some(Self { minutes, used })
    }
}

fn plan_name(plan: &Value) -> Option<String> {
    let name = plan.as_str()?.trim();
    if name.is_empty()
        || matches!(name, "unknown" | "none")
        || name.len() > 64
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || " _-+×.".contains(c))
    {
        return None;
    }
    let name = name.replace('_', " ");
    let mut chars = name.chars();
    Some(chars.next()?.to_uppercase().collect::<String>() + chars.as_str())
}

// Match codex-rs/tui/src/subscription.rs, the labels used by the Codex /status view.
fn codex_plan(plan: &Value) -> Option<String> {
    Some(
        match plan.as_str()? {
            "pro" => "Pro 200",
            "prolite" => "Pro 100",
            "promax" => "Pro 500",
            "team" | "self_serve_business_usage_based" => "Business",
            "self_serve_business_prolite" => "Business Premium",
            "business" | "ent26" | "enterprise" | "enterprise_cbp_usage_based" => "Enterprise",
            "enterprise_cbp_automation" => "Enterprise (Automation)",
            "edu_plus" => "Edu Plus",
            "edu_pro" => "Edu Pro",
            "sci" => "Academic Researchers",
            "sci_plus" => "Academic Researchers Plus",
            _ => return plan_name(plan),
        }
        .into(),
    )
}

fn codex_snapshot(account: &Value, limits: &Value) -> AccountUsage {
    let auth = match account["type"].as_str() {
        Some("chatgpt") => "ChatGPT",
        Some("apiKey") => "API key",
        Some("amazonBedrock") => "Amazon Bedrock",
        Some("gcp") => "Google Cloud",
        _ => {
            return AccountUsage {
                windows: Some(vec![]),
                ..Default::default()
            }
        }
    };
    if auth != "ChatGPT" {
        return AccountUsage {
            auth: Some(auth),
            plan: None,
            windows: Some(vec![]),
        };
    }
    let bucket = limits["rateLimitsByLimitId"]
        .get("codex")
        .filter(|v| v.is_object())
        .unwrap_or(&limits["rateLimits"]);
    let windows = bucket.as_object().map(|_| {
        let mut windows = Vec::new();
        for key in ["primary", "secondary"] {
            let w = &bucket[key];
            if let Some(win) = w["windowDurationMins"]
                .as_i64()
                .and_then(|m| Window::new(m, &w["usedPercent"]))
            {
                if !windows.iter().any(|v: &Window| v.minutes == win.minutes) {
                    windows.push(win);
                }
            }
        }
        windows.sort_by_key(|w| w.minutes);
        windows
    });
    AccountUsage {
        auth: Some(auth),
        plan: codex_plan(&account["planType"]).or_else(|| codex_plan(&bucket["planType"])),
        windows,
    }
}

fn codex(mut stdin: ChildStdin, out: &mut dyn BufRead) -> Result<AccountUsage> {
    discovery::initialize_codex(&mut stdin, out)?;
    let reply = discovery::rpc(
        &mut stdin,
        out,
        2,
        "account/read",
        json!({"refreshToken":false}),
    )?;
    let account = &reply["account"];
    let limits = if account["type"] == "chatgpt" {
        discovery::rpc(&mut stdin, out, 3, "account/rateLimits/read", Value::Null)
            .unwrap_or_default()
    } else {
        Value::Null
    };
    Ok(codex_snapshot(account, &limits))
}

fn claude_snapshot(account: &Value, usage: &Value) -> AccountUsage {
    let other_auth = match account["apiProvider"].as_str() {
        Some("bedrock") => Some("Amazon Bedrock"),
        Some("vertex") => Some("Google Vertex AI"),
        Some("foundry") => Some("Microsoft Foundry"),
        Some(other) if other != "firstParty" => Some("Gateway"),
        _ if account["apiKeySource"]
            .as_str()
            .is_some_and(|s| !matches!(s, "" | "none")) =>
        {
            Some("API key")
        }
        _ => None,
    };
    if let Some(auth) = other_auth {
        return AccountUsage {
            auth: Some(auth),
            plan: None,
            windows: Some(vec![]),
        };
    }
    let plan =
        plan_name(&usage["subscription_type"]).or_else(|| plan_name(&account["subscriptionType"]));
    let auth = (plan.is_some()
        || account["tokenSource"]
            .as_str()
            .is_some_and(|s| !matches!(s, "" | "none")))
    .then_some("Claude");
    let rates = &usage["rate_limits"];
    let windows = if usage["rate_limits_available"] == false {
        Some(vec![])
    } else {
        rates.as_object().map(|_| {
            [("five_hour", 300), ("seven_day", 10080)]
                .into_iter()
                .filter_map(|(key, minutes)| {
                    Window::new(minutes, &rates[key]["utilization_precise"])
                        .or_else(|| Window::new(minutes, &rates[key]["utilization"]))
                })
                .collect()
        })
    };
    AccountUsage {
        auth,
        plan,
        windows,
    }
}

fn claude(mut stdin: ChildStdin, out: &mut dyn BufRead) -> Result<AccountUsage> {
    discovery::send_claude(&mut stdin, "account", json!({"subtype":"initialize"}))?;
    let init = discovery::claude_reply(out, "account")?;
    // Older CLIs can still identify the account in initialize, even without get_usage.
    let sent = discovery::send_claude(
        &mut stdin,
        "limits",
        json!({"subtype":"get_usage","skip_behaviors":true}),
    );
    drop(stdin);
    let usage = sent
        .and_then(|_| discovery::claude_reply(out, "limits"))
        .unwrap_or_default();
    Ok(claude_snapshot(&init["account"], &usage))
}

pub(crate) fn read(db: &Connection, dir: &Path, chat: &str) -> Result<AccountUsage> {
    let (root, provider, _) = db::chat(db, chat)?;
    let exchange = match provider.as_str() {
        "codex" => codex,
        "claude" => claude,
        _ => return Ok(AccountUsage::default()),
    };
    let (cmd, cwd) = metadata_command(db, dir, &provider, Some(&root))?;
    discovery::with_metadata(&provider, cmd, &cwd, None, exchange)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_uses_the_account_bucket_and_actual_durations() {
        let account = json!({"type":"chatgpt","planType":"pro","email":"private@example.test"});
        let week = json!({"windowDurationMins":10080,"usedPercent":60});
        let five = json!({"windowDurationMins":300,"usedPercent":0});
        let result = |primary: Value, secondary: Value| {
            json!(codex_snapshot(
                &account,
                &json!({
                    "rateLimits": {"primary":five},
                    "rateLimitsByLimitId":{"codex":{"primary":primary,"secondary":secondary}}
                })
            ))
        };
        let weekly = json!([{"minutes":10080,"used":60.0}]);
        assert_eq!(
            result(week.clone(), Value::Null),
            json!({"plan":"Pro 200","auth":"ChatGPT","windows":weekly})
        );
        assert_eq!(result(Value::Null, week.clone())["windows"], weekly);
        assert_eq!(result(week.clone(), week.clone())["windows"], weekly);
        assert_eq!(
            result(week, five.clone())["windows"],
            json!([{"minutes":300,"used":0.0},{"minutes":10080,"used":60.0}])
        );
        assert_eq!(result(Value::Null, Value::Null)["windows"], json!([]));
        assert!(codex_snapshot(&account, &Value::Null).windows.is_none());
        for (id, label) in [
            ("prolite", "Pro 100"),
            ("promax", "Pro 500"),
            ("plus", "Plus"),
        ] {
            assert_eq!(codex_plan(&json!(id)).as_deref(), Some(label));
        }
        for signed_out in [Value::Null, json!({"type":"apiKey","planType":"pro"})] {
            let snapshot = codex_snapshot(&signed_out, &Value::Null);
            assert!(snapshot.plan.is_none());
            assert_eq!(snapshot.windows, Some(vec![]));
        }
    }

    #[test]
    fn claude_distinguishes_missing_windows_zero_usage_and_unavailable_telemetry() {
        let account = json!({"apiProvider":"firstParty","subscriptionType":"max","email":"private@example.test"});
        let result = |plan: &str, five: Value| {
            json!(claude_snapshot(
                &account,
                &json!({
                    "subscription_type":plan,"rate_limits_available":true,"rate_limits":{
                        "five_hour":five,"seven_day":{"utilization":36,"utilization_precise":35.8},
                        "seven_day_opus":{"utilization":81}
                    }
                })
            ))
        };
        assert_eq!(
            result("max", json!({"utilization":0})),
            json!({"auth":"Claude","plan":"Max","windows":[{"minutes":300,"used":0.0},{"minutes":10080,"used":35.8}]})
        );
        assert_eq!(
            result("ultra", Value::Null),
            json!({"auth":"Claude","plan":"Ultra","windows":[{"minutes":10080,"used":35.8}]})
        );
        assert_eq!(
            result("ultra", json!({"utilization":12}))["windows"][0]["minutes"],
            300
        );
        let older = claude_snapshot(&account, &Value::Null);
        assert_eq!(older.plan.as_deref(), Some("Max"));
        assert!(older.windows.is_none());
        for account in [
            json!({"tokenSource":"none"}),
            json!({"apiKeySource":"user","subscriptionType":"max"}),
            json!({"apiProvider":"bedrock"}),
        ] {
            let snapshot = claude_snapshot(&account, &json!({"rate_limits_available":false}));
            assert!(snapshot.plan.is_none());
            assert_eq!(snapshot.windows, Some(vec![]));
        }
    }

    #[test]
    #[ignore = "reads account metadata from the installed CLIs"]
    fn installed_account_metadata() {
        let dir = tempfile::tempdir().unwrap();
        for provider in ["codex", "claude"] {
            let exchange = if provider == "codex" { codex } else { claude };
            let cmd = std::process::Command::new(provider);
            let data = discovery::with_metadata(provider, cmd, dir.path(), None, exchange).unwrap();
            println!("{provider} {}", json!(data));
        }
    }
}
