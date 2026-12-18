//! MavexOS: real file owners and modes on wasi, from the kernel's `statx` import (std's wasi Metadata has none).
//! `ls` records the path it is about to describe with `set_path`, then `owner(md)` looks it up.
use std::cell::RefCell;
use std::collections::HashMap;
use std::fs::Metadata;
use std::path::Path;
use std::sync::Mutex;

#[link(wasm_import_module = "mavex")]
unsafe extern "C" {
    fn statx(p: *const u8, n: usize, out: *mut u32) -> i32;
}

thread_local! {
    static CURRENT: RefCell<Option<String>> = const { RefCell::new(None) };
}

/// Remembers the path the next `owner` call is about.
pub fn set_path(p: &Path) {
    CURRENT.with(|c| *c.borrow_mut() = Some(p.to_string_lossy().into_owned()));
}

/// (mode incl. file type bits, uid, gid) of the current path.
pub fn owner(_md: &Metadata) -> Option<(u32, u32, u32)> {
    let path = CURRENT.with(|c| c.borrow().clone())?;
    let mut o = [0u32; 6];
    let r = unsafe { statx(path.as_ptr(), path.len(), o.as_mut_ptr()) };
    if r < 0 {
        return None;
    }
    let ty = match o[3] {
        1 => 0o040_000,
        2 => 0o120_000,
        _ => 0o100_000,
    };
    Some(((o[0] & 0o7777) | ty, o[1], o[2]))
}

fn lookup(file: &str, id: u32) -> Option<String> {
    let text = std::fs::read_to_string(file).ok()?;
    text.lines().find_map(|l| {
        let mut f = l.split(':');
        let name = f.next()?;
        let _pw = f.next()?;
        (f.next()?.parse::<u32>().ok()? == id).then(|| name.to_string())
    })
}

fn cached(file: &'static str, id: u32) -> &'static str {
    static CACHE: Mutex<Option<HashMap<(&'static str, u32), &'static str>>> = Mutex::new(None);
    let mut g = CACHE.lock().unwrap();
    let m = g.get_or_insert_with(HashMap::new);
    m.entry((file, id)).or_insert_with(|| Box::leak(lookup(file, id).unwrap_or_else(|| id.to_string()).into_boxed_str()))
}

pub fn user_name(uid: u32) -> &'static str {
    cached("/etc/passwd", uid)
}

pub fn group_name(gid: u32) -> &'static str {
    cached("/etc/group", gid)
}
