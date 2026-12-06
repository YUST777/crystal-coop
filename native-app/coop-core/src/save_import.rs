use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// Pure-Rust Snappy decompressor (bounds-checked, zero unsafe).
fn snappy_decompress(src: &[u8]) -> Option<Vec<u8>> {
    let mut i = 0usize;
    let mut ulen = 0usize;
    let mut shift = 0u32;
    while i < src.len() {
        let b = src[i];
        i += 1;
        if shift >= 32 {
            return None;
        }
        ulen |= ((b & 0x7f) as usize) << shift;
        if (b & 0x80) == 0 {
            break;
        }
        shift += 7;
    }
    if ulen > 32 * 1024 * 1024 {
        return None;
    }
    let mut out = Vec::with_capacity(ulen.min(1024 * 1024));
    while i < src.len() {
        let tag = src[i];
        i += 1;
        match tag & 0x03 {
            0 => {
                let l = (tag >> 2) as usize;
                let len = if l < 60 {
                    l + 1
                } else {
                    let extra = l - 59;
                    if i + extra > src.len() {
                        return None;
                    }
                    let mut v = 0usize;
                    for k in 0..extra {
                        v |= (src[i + k] as usize) << (k * 8);
                    }
                    i += extra;
                    v + 1
                };
                if i + len > src.len() {
                    return None;
                }
                out.extend_from_slice(&src[i..i + len]);
                i += len;
            }
            t => {
                let (len, offset) = match t {
                    1 => {
                        if i >= src.len() {
                            return None;
                        }
                        let len = (((tag >> 2) & 0x07) as usize) + 4;
                        let off = (((tag & 0xe0) as usize) << 3) | (src[i] as usize);
                        i += 1;
                        (len, off)
                    }
                    2 => {
                        if i + 2 > src.len() {
                            return None;
                        }
                        let len = ((tag >> 2) as usize) + 1;
                        let off = u16::from_le_bytes([src[i], src[i + 1]]) as usize;
                        i += 2;
                        (len, off)
                    }
                    _ => {
                        if i + 4 > src.len() {
                            return None;
                        }
                        let len = ((tag >> 2) as usize) + 1;
                        let off =
                            u32::from_le_bytes([src[i], src[i + 1], src[i + 2], src[i + 3]])
                                as usize;
                        i += 4;
                        (len, off)
                    }
                };
                if offset == 0 || offset > out.len() || out.len().saturating_add(len) > ulen + 64 {
                    return None;
                }
                for _ in 0..len {
                    let b = out[out.len() - offset];
                    out.push(b);
                }
            }
        }
    }
    Some(out)
}

fn read_varint(buf: &[u8], pos: &mut usize) -> Option<u64> {
    let mut val = 0u64;
    let mut shift = 0u32;
    while *pos < buf.len() {
        let b = buf[*pos];
        *pos += 1;
        if shift >= 64 {
            return None;
        }
        val |= ((b & 0x7f) as u64) << shift;
        if (b & 0x80) == 0 {
            return Some(val);
        }
        shift += 7;
    }
    None
}

fn decode_ls_string(raw: &[u8]) -> Option<String> {
    if raw.is_empty() {
        return Some(String::new());
    }
    match raw[0] {
        1 => Some(String::from_utf8_lossy(&raw[1..]).into_owned()),
        0 => {
            let bytes = &raw[1..];
            let units: Vec<u16> = bytes
                .chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect();
            Some(String::from_utf16_lossy(&units))
        }
        _ => None,
    }
}

fn is_tracker_key(k: &str) -> bool {
    let low = k.to_ascii_lowercase();
    low.starts_with("_gcl_")
        || low.starts_with("_ga")
        || low.starts_with("google_")
        || low.starts_with("ympb")
        || low.starts_with("yolla")
        || low.starts_with("_gespsk")
        || low.starts_with("id5")
        || low.starts_with("cto_")
        || low.starts_with("ix_")
        || low == "_pubcid"
        || low == "tnsapp"
        || low == "fw_last_room"
        || low == "ff2_last_room"
        || low == "fw_host_char"
}

fn match_target_origin<'a>(raw_origin: &str, allowed_hosts: &[&str]) -> Option<String> {
    // Strip Chromium storage partitioning suffix (e.g. "https://games.htmlgames.com^0https://puzzle-games.com")
    let primary = raw_origin.split('^').next().unwrap_or(raw_origin);
    let host_part = primary
        .strip_prefix("https://")
        .or_else(|| primary.strip_prefix("http://"))?;
    let host = host_part.split(['/', ':']).next()?.to_ascii_lowercase();
    if allowed_hosts
        .iter()
        .any(|h| host == *h || host.ends_with(&format!(".{h}")))
    {
        Some(primary.to_string())
    } else {
        None
    }
}

fn record_kv(
    ukey: &[u8],
    seq: u64,
    is_put: bool,
    val: &[u8],
    allowed_hosts: &[&str],
    out: &mut BTreeMap<(String, String), (u64, Option<String>)>,
) {
    if !ukey.starts_with(b"_") {
        return;
    }
    let Some(nul) = ukey[1..].iter().position(|&b| b == 0) else {
        return;
    };
    let origin_bytes = &ukey[1..1 + nul];
    let key_bytes = &ukey[2 + nul..];
    let Ok(raw_origin) = std::str::from_utf8(origin_bytes) else {
        return;
    };
    let Some(origin) = match_target_origin(raw_origin, allowed_hosts) else {
        return;
    };
    let Some(key) = decode_ls_string(key_bytes) else {
        return;
    };
    if key.is_empty() || is_tracker_key(&key) {
        return;
    }
    let decoded_val = if is_put {
        decode_ls_string(val)
    } else {
        None
    };

    let map_key = (origin, key);
    match out.get(&map_key) {
        Some((prev_seq, _)) if *prev_seq >= seq => {}
        _ => {
            out.insert(map_key, (seq, decoded_val));
        }
    }
}

fn iter_ldb_block<F: FnMut(&[u8], &[u8])>(blk: &[u8], mut f: F) {
    if blk.len() < 4 {
        return;
    }
    let num_restarts = u32::from_le_bytes([
        blk[blk.len() - 4],
        blk[blk.len() - 3],
        blk[blk.len() - 2],
        blk[blk.len() - 1],
    ]) as usize;
    let footer_bytes = 4usize.saturating_add(num_restarts.saturating_mul(4));
    if footer_bytes > blk.len() {
        return;
    }
    let limit = blk.len() - footer_bytes;
    let mut pos = 0usize;
    let mut prev_key: Vec<u8> = Vec::new();
    while pos < limit {
        let Some(shared) = read_varint(blk, &mut pos).map(|v| v as usize) else {
            break;
        };
        let Some(non_shared) = read_varint(blk, &mut pos).map(|v| v as usize) else {
            break;
        };
        let Some(vlen) = read_varint(blk, &mut pos).map(|v| v as usize) else {
            break;
        };
        if shared > prev_key.len() || pos + non_shared + vlen > limit {
            break;
        }
        let mut key = Vec::with_capacity(shared + non_shared);
        key.extend_from_slice(&prev_key[..shared]);
        key.extend_from_slice(&blk[pos..pos + non_shared]);
        pos += non_shared;
        let val = &blk[pos..pos + vlen];
        pos += vlen;
        f(&key, val);
        prev_key = key;
    }
}

fn parse_ldb(
    raw: &[u8],
    allowed_hosts: &[&str],
    out: &mut BTreeMap<(String, String), (u64, Option<String>)>,
) {
    const MAGIC: [u8; 8] = [0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb];
    if raw.len() < 48 || raw[raw.len() - 8..] != MAGIC {
        return;
    }
    let footer = &raw[raw.len() - 48..];
    let mut fp = 0usize;
    let _ = read_varint(footer, &mut fp); // metaindex offset
    let _ = read_varint(footer, &mut fp); // metaindex size
    let Some(idx_off) = read_varint(footer, &mut fp).map(|v| v as usize) else {
        return;
    };
    let Some(idx_sz) = read_varint(footer, &mut fp).map(|v| v as usize) else {
        return;
    };

    let read_block = |off: usize, sz: usize| -> Option<Vec<u8>> {
        if off.checked_add(sz)?.checked_add(1)? > raw.len() {
            return None;
        }
        let slice = &raw[off..off + sz];
        match raw[off + sz] {
            0 => Some(slice.to_vec()),
            1 => snappy_decompress(slice),
            _ => None,
        }
    };

    let Some(idx_blk) = read_block(idx_off, idx_sz) else {
        return;
    };

    iter_ldb_block(&idx_blk, |_, handle| {
        let mut hp = 0usize;
        let Some(boff) = read_varint(handle, &mut hp).map(|v| v as usize) else {
            return;
        };
        let Some(bsz) = read_varint(handle, &mut hp).map(|v| v as usize) else {
            return;
        };
        let Some(dblk) = read_block(boff, bsz) else {
            return;
        };
        iter_ldb_block(&dblk, |ikey, val| {
            if ikey.len() < 8 {
                return;
            }
            let ukey = &ikey[..ikey.len() - 8];
            let tag = u64::from_le_bytes([
                ikey[ikey.len() - 8],
                ikey[ikey.len() - 7],
                ikey[ikey.len() - 6],
                ikey[ikey.len() - 5],
                ikey[ikey.len() - 4],
                ikey[ikey.len() - 3],
                ikey[ikey.len() - 2],
                ikey[ikey.len() - 1],
            ]);
            let vtype = (tag & 0xff) as u8;
            let seq = tag >> 8;
            record_kv(ukey, seq, vtype == 1, val, allowed_hosts, out);
        });
    });
}

fn parse_wal_batch(
    batch: &[u8],
    allowed_hosts: &[&str],
    out: &mut BTreeMap<(String, String), (u64, Option<String>)>,
) {
    if batch.len() < 12 {
        return;
    }
    let mut seq = u64::from_le_bytes([
        batch[0], batch[1], batch[2], batch[3], batch[4], batch[5], batch[6], batch[7],
    ]);
    let count = u32::from_le_bytes([batch[8], batch[9], batch[10], batch[11]]);
    let mut pos = 12usize;
    for _ in 0..count {
        if pos >= batch.len() {
            break;
        }
        let tag = batch[pos];
        pos += 1;
        let Some(klen) = read_varint(batch, &mut pos).map(|v| v as usize) else {
            break;
        };
        if pos + klen > batch.len() {
            break;
        }
        let ukey = &batch[pos..pos + klen];
        pos += klen;
        if tag == 1 {
            let Some(vlen) = read_varint(batch, &mut pos).map(|v| v as usize) else {
                break;
            };
            if pos + vlen > batch.len() {
                break;
            }
            let val = &batch[pos..pos + vlen];
            pos += vlen;
            record_kv(ukey, seq, true, val, allowed_hosts, out);
        } else if tag == 0 {
            record_kv(ukey, seq, false, &[], allowed_hosts, out);
        } else {
            break;
        }
        seq = seq.saturating_add(1);
    }
}

fn parse_wal(
    raw: &[u8],
    allowed_hosts: &[&str],
    out: &mut BTreeMap<(String, String), (u64, Option<String>)>,
) {
    const BLOCK_SIZE: usize = 32768;
    let mut offset = 0usize;
    let mut frag: Vec<u8> = Vec::new();
    while offset < raw.len() {
        let block_end = (offset + BLOCK_SIZE).min(raw.len());
        let mut pos = offset;
        while pos + 7 <= block_end {
            let len = u16::from_le_bytes([raw[pos + 4], raw[pos + 5]]) as usize;
            let rec_type = raw[pos + 6];
            pos += 7;
            if rec_type == 0 || pos + len > block_end {
                break;
            }
            let payload = &raw[pos..pos + len];
            pos += len;
            match rec_type {
                1 => {
                    frag.clear();
                    parse_wal_batch(payload, allowed_hosts, out);
                }
                2 => {
                    frag.clear();
                    frag.extend_from_slice(payload);
                }
                3 => {
                    frag.extend_from_slice(payload);
                }
                4 => {
                    frag.extend_from_slice(payload);
                    parse_wal_batch(&frag, allowed_hosts, out);
                    frag.clear();
                }
                _ => break,
            }
        }
        offset += BLOCK_SIZE;
    }
}

fn collect_profile_leveldb_dirs(base: &Path, out: &mut Vec<(SystemTime, PathBuf)>) {
    let direct = base.join("Local Storage").join("leveldb");
    if direct.is_dir() {
        let mtime = fs::metadata(&direct)
            .and_then(|m| m.modified())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        out.push((mtime, direct));
    }
    let Ok(entries) = fs::read_dir(base) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path().join("Local Storage").join("leveldb");
        if p.is_dir() {
            let mtime = fs::metadata(&p)
                .and_then(|m| m.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH);
            out.push((mtime, p));
        }
    }
}

fn discover_leveldb_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<(SystemTime, PathBuf)> = Vec::new();

    #[cfg(target_os = "linux")]
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        let cfg = home.join(".config");
        for rel in [
            "BraveSoftware/Brave-Origin",
            "BraveSoftware/Brave-Browser",
            "BraveSoftware/Brave-Browser-Beta",
            "BraveSoftware/Brave-Browser-Nightly",
            "google-chrome",
            "chromium",
            "microsoft-edge",
            "vivaldi",
            "opera",
        ] {
            collect_profile_leveldb_dirs(&cfg.join(rel), &mut dirs);
        }
        // Flatpak Chromium/Brave browsers
        if let Ok(apps) = fs::read_dir(home.join(".var/app")) {
            for app in apps.flatten() {
                let app_cfg = app.path().join("config");
                if let Ok(vendors) = fs::read_dir(&app_cfg) {
                    for v in vendors.flatten() {
                        collect_profile_leveldb_dirs(&v.path(), &mut dirs);
                        if let Ok(sub) = fs::read_dir(v.path()) {
                            for s in sub.flatten() {
                                collect_profile_leveldb_dirs(&s.path(), &mut dirs);
                            }
                        }
                    }
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            for rel in [
                "BraveSoftware\\Brave-Origin\\User Data",
                "BraveSoftware\\Brave-Browser\\User Data",
                "BraveSoftware\\Brave-Browser-Beta\\User Data",
                "Google\\Chrome\\User Data",
                "Microsoft\\Edge\\User Data",
                "Chromium\\User Data",
                "Vivaldi\\User Data",
            ] {
                collect_profile_leveldb_dirs(&local.join(rel), &mut dirs);
            }
        }
        if let Some(roaming) = std::env::var_os("APPDATA").map(PathBuf::from) {
            collect_profile_leveldb_dirs(&roaming.join("Opera Software\\Opera Stable"), &mut dirs);
            collect_profile_leveldb_dirs(
                &roaming.join("Opera Software\\Opera GX Stable"),
                &mut dirs,
            );
        }
    }

    // Newest modified browser profiles first
    dirs.sort_by(|a, b| b.0.cmp(&a.0));
    dirs.into_iter().map(|(_, p)| p).collect()
}

/// Scans installed desktop browsers (read-only) strictly for the specified game origin hosts
/// and returns `{ origin -> { key -> value } }`. Never reads cookies, passwords, or non-game origins.
pub fn scan_browser_saves(allowed_hosts: &[&str]) -> BTreeMap<String, BTreeMap<String, String>> {
    let mut merged: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();

    for dir in discover_leveldb_dirs() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        let mut profile_kv: BTreeMap<(String, String), (u64, Option<String>)> = BTreeMap::new();
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
                continue;
            };
            if ext != "ldb" && ext != "log" {
                continue;
            }
            let Ok(raw) = fs::read(&path) else {
                continue;
            };
            if ext == "ldb" {
                parse_ldb(&raw, allowed_hosts, &mut profile_kv);
            } else {
                parse_wal(&raw, allowed_hosts, &mut profile_kv);
            }
        }
        for ((origin, key), (_seq, maybe_val)) in profile_kv {
            if let Some(val) = maybe_val {
                let entry = merged.entry(origin).or_default();
                // Profiles are ordered newest-first; keep newest profile's value for each key
                entry.entry(key).or_insert(val);
            }
        }
    }

    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_local_browsers_safely() {
        let saves = scan_browser_saves(&["friv.com", "htmlgames.com", "puzzle-games.com"]);
        let total: usize = saves.values().map(|m| m.len()).sum();
        println!("Origins found: {}, total keys: {}", saves.len(), total);
        for (orig, kv) in &saves {
            println!("  {} -> {} keys", orig, kv.len());
            for k in kv.keys().take(5) {
                println!("    - {}", k);
            }
        }
    }
}
