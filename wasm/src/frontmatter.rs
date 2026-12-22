//! The canonical frontmatter block, over one framed byte buffer a wasm32 ABI
//! can carry. Every rule (each key once at its first position, raw spans
//! verbatim, the quoting and list style) is `engram_core::frontmatter_emit`'s,
//! the serializer the backend uses: this file only unpacks JS's input.
//!
//! The frame is a run of records, each `kind: u8`, then the key as
//! `len: u32 LE` + UTF-8 bytes, and for kinds 1 and 2 the text the same way:
//!
//! - `0` (ORDER): one entry of the doc's key order, repeats kept (the
//!   serializer dedupes, first position wins);
//! - `1` (VALUE): a good key's value as JSON;
//! - `2` (RAW): a degraded key's verbatim source span.
//!
//! A repeated VALUE or RAW key keeps its first text. Anything malformed (a
//! short record, an unknown kind, bytes that are not UTF-8) is refused.

use shared_core::frontmatter_emit::emit;
use std::collections::HashMap;

pub const ORDER: u8 = 0;
pub const VALUE: u8 = 1;
pub const RAW: u8 = 2;

struct Frame<'a> {
    rest: &'a [u8],
}

impl<'a> Frame<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        if self.rest.len() < n {
            return None;
        }
        let (head, tail) = self.rest.split_at(n);
        self.rest = tail;
        Some(head)
    }

    fn text(&mut self) -> Option<&'a str> {
        let len = u32::from_le_bytes(self.take(4)?.try_into().ok()?) as usize;
        core::str::from_utf8(self.take(len)?).ok()
    }
}

/// The block for a framed input, or None when the frame is malformed.
pub fn emit_framed(input: &[u8]) -> Option<String> {
    let mut frame = Frame { rest: input };
    let mut order = Vec::new();
    let mut values = HashMap::new();
    let mut raws = HashMap::new();
    while let Some(&[kind]) = frame.take(1) {
        let key = frame.text()?;
        match kind {
            ORDER => order.push(key),
            VALUE => {
                values.entry(key).or_insert(frame.text()?);
            }
            RAW => {
                raws.entry(key).or_insert(frame.text()?);
            }
            _ => return None,
        }
    }
    Some(emit(
        &order,
        |k| values.get(k).copied(),
        |k| raws.get(k).copied(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(out: &mut Vec<u8>, kind: u8, key: &str, text: Option<&str>) {
        out.push(kind);
        for s in std::iter::once(key).chain(text) {
            out.extend_from_slice(&(s.len() as u32).to_le_bytes());
            out.extend_from_slice(s.as_bytes());
        }
    }

    #[test]
    fn empty_frame_is_an_empty_block() {
        assert_eq!(emit_framed(&[]).as_deref(), Some(""));
    }

    #[test]
    fn dedupes_and_writes_a_dash_list() {
        let mut f = Vec::new();
        rec(&mut f, ORDER, "tags", None);
        rec(&mut f, ORDER, "done", None);
        rec(&mut f, ORDER, "tags", None);
        rec(&mut f, VALUE, "tags", Some(r#"["a","b"]"#));
        rec(&mut f, VALUE, "done", Some("true"));
        assert_eq!(
            emit_framed(&f).as_deref(),
            Some("tags:\n  - a\n  - b\ndone: true\n")
        );
    }

    #[test]
    fn a_raw_span_wins_over_a_value() {
        let mut f = Vec::new();
        rec(&mut f, ORDER, "k", None);
        rec(&mut f, VALUE, "k", Some("1"));
        rec(&mut f, RAW, "k", Some("k: [oops"));
        assert_eq!(emit_framed(&f).as_deref(), Some("k: [oops\n"));
    }

    #[test]
    fn refuses_a_malformed_frame() {
        let mut f = Vec::new();
        rec(&mut f, VALUE, "k", Some("1"));
        assert_eq!(emit_framed(&f[..f.len() - 1]), None, "short text");
        assert_eq!(emit_framed(&[9, 0, 0, 0, 0]), None, "unknown kind");
        assert_eq!(emit_framed(&[0, 1, 0, 0, 0, 0xff]), None, "not UTF-8");
        assert_eq!(emit_framed(&[0, 1, 0]), None, "short length");
    }
}
