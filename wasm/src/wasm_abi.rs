//! The thin wasm32 ABI over the pure core: fixed windows in linear memory,
//! numbers in and out. Everything Engram-specific lives in `lib.rs`; this
//! file is the only part that would not move to a NIF. The attachment
//! segment ABI (`in_ptr`, `out_ptr`, `hashes_ptr`, `data_ptr`, `seg_*`,
//! `v3_*`, `rd_*`) is `engram_wasm`'s, linked in from the backend, so no
//! export here may take one of its names.

use crate::{BUF_LEN, OUT_LEN, base64_encode, fnv1a_base64};

static mut BUF: [u8; BUF_LEN] = [0; BUF_LEN];
static mut OUT: [u8; OUT_LEN] = [0; OUT_LEN];

fn input(len: usize) -> &'static [u8] {
    // SAFETY: single-threaded wasm; JS writes the window only between
    // calls, so nothing aliases this shared borrow while it lives.
    unsafe { core::slice::from_raw_parts((&raw const BUF).cast(), len.min(BUF_LEN)) }
}

fn output() -> &'static mut [u8] {
    // SAFETY: as in `input`; OUT is only ever borrowed by one export at a time.
    unsafe { core::slice::from_raw_parts_mut((&raw mut OUT).cast(), OUT_LEN) }
}

/// Address of the input window inside linear memory.
#[unsafe(no_mangle)]
pub extern "C" fn buf_ptr() -> *mut u8 {
    (&raw mut BUF).cast()
}

/// Continue hash `h` over the first `len` bytes of the window
/// (clamped to the window, so a bad `len` cannot read out of bounds).
#[unsafe(no_mangle)]
pub extern "C" fn fnv1a_b64(h: u32, len: usize) -> u32 {
    fnv1a_base64(h, input(len))
}

/// Address of the base64 output window (`out_ptr` is engram_wasm's).
#[unsafe(no_mangle)]
pub extern "C" fn b64_out_ptr() -> *const u8 {
    (&raw const OUT).cast()
}

/// Base64 of the first `len` window bytes into the output window;
/// returns the output length.
#[unsafe(no_mangle)]
pub extern "C" fn b64_encode(len: usize) -> usize {
    base64_encode(input(len), output())
}

thread_local! {
    /// `fm_emit`'s framed input (`frontmatter.rs`), sized by `fm_in_ptr`.
    static FM_IN: core::cell::RefCell<Vec<u8>> = const { core::cell::RefCell::new(Vec::new()) };
    /// The last block `fm_emit` wrote.
    static FM_OUT: core::cell::RefCell<String> = const { core::cell::RefCell::new(String::new()) };
}

/// Frontmatter input past this is refused (a block that size is not a
/// properties block, and linear memory never shrinks).
const FM_MAX: usize = 64 * 1024 * 1024;

/// Room for a `len`-byte framed input; returns its address, or null past
/// `FM_MAX`. May grow memory, so JS rebuilds its views after it.
#[unsafe(no_mangle)]
pub extern "C" fn fm_in_ptr(len: u32) -> *mut u8 {
    let len = len as usize;
    if len > FM_MAX {
        return core::ptr::null_mut();
    }
    FM_IN.with(|b| {
        let mut b = b.borrow_mut();
        b.clear();
        b.resize(len, 0);
        b.as_mut_ptr()
    })
}

/// The canonical block for the first `len` input bytes, kept for
/// `fm_out_ptr`; returns its byte length, or -1 for a malformed frame.
#[unsafe(no_mangle)]
pub extern "C" fn fm_emit(len: u32) -> f64 {
    let block = FM_IN.with(|b| {
        let b = b.borrow();
        b.get(..len as usize)
            .and_then(crate::frontmatter::emit_framed)
    });
    match block {
        Some(s) => FM_OUT.with(|o| {
            let n = s.len() as f64;
            *o.borrow_mut() = s;
            n
        }),
        None => -1.0,
    }
}

/// Where the last `fm_emit` block starts.
#[unsafe(no_mangle)]
pub extern "C" fn fm_out_ptr() -> *const u8 {
    FM_OUT.with(|o| o.borrow().as_ptr())
}
