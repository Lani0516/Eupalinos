use super::activity::{parse, Event, Parsed};
use rusqlite::Connection;
use serde::Deserialize;
use std::io::{self, BufRead, BufReader, Read};

const LINE_LIMIT: u64 = 1024 * 1024;

// Expose just the remainder of one JSON line to serde, including its delimiter.
struct LineTail<'a, R> {
    reader: &'a mut R,
    ended: bool,
}
impl<R: BufRead> Read for LineTail<'_, R> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.ended || out.is_empty() {
            return Ok(0);
        }
        let buf = self.reader.fill_buf()?;
        let chunk = &buf[..buf.len().min(out.len())];
        let len = match chunk.iter().position(|&c| c == b'\n') {
            Some(index) => {
                self.ended = true;
                index + 1
            }
            None => chunk.len(),
        };
        out[..len].copy_from_slice(&chunk[..len]);
        self.reader.consume(len);
        Ok(len)
    }
}

// For oversized results (e.g. a screenshot) only decode the call IDs and status.
// Serde skips the potentially multi-megabyte output without allocating it.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Status {
    status: String,
}
#[derive(Default, Deserialize)]
#[serde(default)]
struct Part {
    id: String,
    #[serde(rename = "callID")]
    call_id: String,
    tool_use_id: String,
    status: String,
    state: Status,
    is_error: bool,
    exit_code: Option<i64>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
struct Message {
    content: Vec<Part>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
struct Completion {
    #[serde(rename = "type")]
    ty: String,
    subtype: String,
    item: Part,
    part: Part,
    message: Message,
    call_id: String,
}

fn large_result(provider: &str, reader: impl Read) -> Parsed {
    let mut result = Parsed::default();
    let Ok(e) = serde_json::from_reader::<_, Completion>(reader) else {
        return result;
    };
    let mut close = |id: String, failed: bool| {
        if !id.is_empty() {
            result.events.push(Event::ToolResult(
                id,
                if failed { "failed" } else { "done" },
            ));
        }
    };
    match (provider, e.ty.as_str()) {
        ("codex", "item.completed") => close(
            e.item.id,
            matches!(e.item.status.as_str(), "failed" | "declined")
                || e.item.exit_code.is_some_and(|c| c != 0),
        ),
        ("claude" | "cursor", "user") => {
            for part in e.message.content {
                close(part.tool_use_id, part.is_error);
            }
        }
        ("cursor", "tool_call") if e.subtype == "completed" => close(e.call_id, false),
        ("opencode", "tool_use")
            if matches!(e.part.state.status.as_str(), "completed" | "error") =>
        {
            close(
                if e.part.call_id.is_empty() {
                    e.part.id
                } else {
                    e.part.call_id
                },
                e.part.state.status == "error",
            );
        }
        _ => (),
    }
    result
}

pub(super) fn events(
    stdout: impl Read,
    provider: &str,
    db: &Connection,
    chat: &str,
    mut consume: impl FnMut(Parsed),
) {
    let mut reader = BufReader::new(stdout);
    let mut prefix = Vec::new();
    loop {
        prefix.clear();
        let Ok(n) = reader
            .by_ref()
            .take(LINE_LIMIT)
            .read_until(b'\n', &mut prefix)
        else {
            break;
        };
        if n == 0 {
            break;
        }
        if n as u64 == LINE_LIMIT && prefix.last() != Some(&b'\n') {
            let mut tail = LineTail {
                reader: &mut reader,
                ended: false,
            };
            let result = large_result(provider, prefix.as_slice().chain(BufReader::new(&mut tail)));
            // An invalid packet may stop the decoder before the delimiter.
            if io::copy(&mut tail, &mut io::sink()).is_err() {
                break;
            }
            consume(result);
        } else if let Ok(value) = serde_json::from_slice(&prefix) {
            crate::preferences::record_usage(db, chat, provider, &value);
            consume(parse(provider, &value));
        }
    }
}
