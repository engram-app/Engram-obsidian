//! The thin wasm32 ABI over the pure core: fixed windows in linear memory,
//! numbers in and out. Everything Engram-specific lives in `lib.rs` and
//! `segment.rs`; this file is the only part that would not move to a NIF.
//! Sizes cross as `f64` (exact to 2^53), so JS never needs BigInt; -1 is the
//! error answer of every size function.

use crate::segment::{self, AAD_LEN, HASH_CHUNK, HASH_LEN, MAX_PARTS, OVERHEAD, UPLOAD_ID};
use crate::{BUF_LEN, OUT_LEN, base64_encode, fnv1a_base64};

static mut BUF: [u8; BUF_LEN] = [0; BUF_LEN];
static mut OUT: [u8; OUT_LEN] = [0; OUT_LEN];
/// Chunk hashes for `seg_digest`: one per 8 MiB of plaintext, so 10,000 of
/// them cover the largest file the part-size rule accepts (80 GB).
const HASHES_LEN: usize = HASH_LEN * MAX_PARTS as usize;
static mut HASHES: [u8; HASHES_LEN] = [0; HASHES_LEN];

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

/// Address of the base64 output window.
#[unsafe(no_mangle)]
pub extern "C" fn out_ptr() -> *const u8 {
    (&raw const OUT).cast()
}

/// Base64 of the first `len` window bytes into the output window;
/// returns the output length.
#[unsafe(no_mangle)]
pub extern "C" fn b64_encode(len: usize) -> usize {
    base64_encode(input(len), output())
}

// ── Attachment format v2 (engram_core::segment) ──

/// The format's constants, so JS holds no copy of them.
#[unsafe(no_mangle)]
pub extern "C" fn seg_overhead() -> u32 {
    OVERHEAD as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn seg_hash_chunk() -> u32 {
    HASH_CHUNK as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn seg_max_parts() -> u32 {
    MAX_PARTS
}

/// The part size a new upload of `size` bytes uses (the part-size rule).
#[unsafe(no_mangle)]
pub extern "C" fn seg_part_size_for(size: f64) -> f64 {
    segment::size_out(segment::size_in(size).map(segment::part_size_for))
}

/// Segment count of a `size`-byte file at `part_size`; -1 if refused (zero
/// part size, more than 10,000 segments, or an inexact number).
#[unsafe(no_mangle)]
pub extern "C" fn seg_count(size: f64, part_size: f64) -> f64 {
    segment::size_out(segment::layout(size, part_size).map(|l| u64::from(l.count())))
}

/// The whole sealed object's length.
#[unsafe(no_mangle)]
pub extern "C" fn seg_sealed_size(size: f64, part_size: f64) -> f64 {
    segment::size_out(segment::layout(size, part_size).map(|l| l.sealed_size()))
}

/// Plaintext bytes in segment `index`.
#[unsafe(no_mangle)]
pub extern "C" fn seg_plain_len(size: f64, part_size: f64, index: u32) -> f64 {
    segment::size_out(segment::layout(size, part_size).and_then(|l| l.plain_len(index)))
}

/// Sealed bytes in segment `index`.
#[unsafe(no_mangle)]
pub extern "C" fn seg_sealed_len(size: f64, part_size: f64, index: u32) -> f64 {
    segment::size_out(segment::layout(size, part_size).and_then(|l| l.sealed_len(index)))
}

/// Where segment `index` starts in the sealed object.
#[unsafe(no_mangle)]
pub extern "C" fn seg_sealed_offset(size: f64, part_size: f64, index: u32) -> f64 {
    segment::size_out(segment::layout(size, part_size).and_then(|l| l.sealed_offset(index)))
}

/// Segment `index` of `count`'s AAD into the output window, for the 16-byte
/// upload id at the start of the input window. Returns its length, or -1.
#[unsafe(no_mangle)]
pub extern "C" fn seg_aad(index: u32, count: u32) -> i32 {
    let mut id = [0u8; UPLOAD_ID];
    id.copy_from_slice(&input(UPLOAD_ID)[..UPLOAD_ID]);
    match segment::aad(&id, index, count) {
        Ok(a) => {
            output()[..AAD_LEN].copy_from_slice(&a);
            AAD_LEN as i32
        }
        Err(_) => -1,
    }
}

/// Address of the chunk-hash window (`HASH_LEN * MAX_PARTS` bytes).
#[unsafe(no_mangle)]
pub extern "C" fn hashes_ptr() -> *mut u8 {
    (&raw mut HASHES).cast()
}

/// The v2 plaintext digest of the first `n` chunk hashes in the hash window,
/// into the output window. Returns 32, or -1 past the window.
#[unsafe(no_mangle)]
pub extern "C" fn seg_digest(n: u32) -> i32 {
    // SAFETY: as in `input`.
    let hashes = unsafe { core::slice::from_raw_parts((&raw const HASHES).cast(), HASHES_LEN) };
    match segment::digest_of(hashes, n as usize) {
        Some(d) => {
            output()[..HASH_LEN].copy_from_slice(&d);
            HASH_LEN as i32
        }
        None => -1,
    }
}
