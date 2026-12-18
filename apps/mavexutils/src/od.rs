//! `od`: octal/hex/decimal/char dump (own implementation; MavexOS had none).
//! Supports -A d|o|x|n, -t a|c|d|o|u|x with sizes, -b -c -d -o -s -x -i -l, -j, -N, -w, -v and "*" duplicate lines.
use std::io::{Read, Write};

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Char,
    Named,
    Signed,
    Unsigned,
    Octal,
    Hex,
}

#[derive(Clone, Copy)]
struct Fmt {
    kind: Kind,
    size: usize,
}

const NAMES: [&str; 33] = [
    "nul", "soh", "stx", "etx", "eot", "enq", "ack", "bel", "bs", "ht", "nl", "vt", "ff", "cr", "so", "si", "dle", "dc1", "dc2", "dc3", "dc4", "nak", "syn", "etb", "can", "em", "sub", "esc", "fs", "gs", "rs", "us", "sp",
];

fn parse_type(spec: &str) -> Result<Vec<Fmt>, String> {
    let mut out = Vec::new();
    let b = spec.as_bytes();
    let mut i = 0;
    while i < b.len() {
        let c = b[i] as char;
        i += 1;
        let kind = match c {
            'a' => Kind::Named,
            'c' => Kind::Char,
            'd' => Kind::Signed,
            'u' => Kind::Unsigned,
            'o' => Kind::Octal,
            'x' => Kind::Hex,
            _ => return Err(format!("invalid type string '{spec}'")),
        };
        let mut size = if matches!(kind, Kind::Char | Kind::Named) { 1 } else { 4 };
        if !matches!(kind, Kind::Char | Kind::Named) && i < b.len() {
            match b[i] as char {
                'C' => { size = 1; i += 1; }
                'S' => { size = 2; i += 1; }
                'I' => { size = 4; i += 1; }
                'L' => { size = 8; i += 1; }
                d if d.is_ascii_digit() => {
                    let st = i;
                    while i < b.len() && b[i].is_ascii_digit() {
                        i += 1;
                    }
                    size = spec[st..i].parse().unwrap_or(0);
                    if ![1, 2, 4, 8].contains(&size) {
                        return Err(format!("invalid type string '{spec}'"));
                    }
                }
                _ => {}
            }
        }
        out.push(Fmt { kind, size });
    }
    if out.is_empty() {
        return Err(format!("invalid type string '{spec}'"));
    }
    Ok(out)
}

fn width(f: Fmt) -> usize {
    match f.kind {
        Kind::Char | Kind::Named => 4,
        Kind::Octal => 1 + [3, 6, 11, 22][idx(f.size)],
        Kind::Hex => 1 + 2 * f.size,
        Kind::Unsigned => 1 + [3, 5, 10, 20][idx(f.size)],
        Kind::Signed => 1 + [4, 6, 11, 20][idx(f.size)],
    }
}

fn idx(size: usize) -> usize {
    match size {
        1 => 0,
        2 => 1,
        4 => 2,
        _ => 3,
    }
}

fn char_repr(b: u8, named: bool) -> String {
    if named {
        let b = b & 0x7f;
        return match b {
            0..=32 => NAMES[b as usize].to_string(),
            127 => "del".into(),
            _ => (b as char).to_string(),
        };
    }
    match b {
        0 => "\\0".into(),
        7 => "\\a".into(),
        8 => "\\b".into(),
        9 => "\\t".into(),
        10 => "\\n".into(),
        11 => "\\v".into(),
        12 => "\\f".into(),
        13 => "\\r".into(),
        0x20..=0x7e => (b as char).to_string(),
        _ => format!("{b:03o}"),
    }
}

fn unit(f: Fmt, bytes: &[u8]) -> String {
    let mut v: u64 = 0;
    for (i, b) in bytes.iter().enumerate() {
        v |= (*b as u64) << (8 * i);
    }
    match f.kind {
        Kind::Char => char_repr(bytes[0], false),
        Kind::Named => char_repr(bytes[0], true),
        Kind::Octal => format!("{v:0w$o}", w = [3, 6, 11, 22][idx(f.size)]),
        Kind::Hex => format!("{v:0w$x}", w = 2 * f.size),
        Kind::Unsigned => v.to_string(),
        Kind::Signed => {
            let bits = 8 * f.size as u32;
            let s = if bits == 64 { v as i64 } else { ((v << (64 - bits)) as i64) >> (64 - bits) };
            s.to_string()
        }
    }
}

fn addr(radix: char, a: u64) -> String {
    match radix {
        'd' => format!("{a:07}"),
        'x' => format!("{a:06x}"),
        'n' => String::new(),
        _ => format!("{a:07o}"),
    }
}

pub fn od(args: &[String]) -> i32 {
    let mut radix = 'o';
    let mut fmts: Vec<Fmt> = Vec::new();
    let mut skip = 0u64;
    let mut limit: Option<u64> = None;
    let mut w = 16usize;
    let mut verbose = false;
    let mut files: Vec<String> = Vec::new();
    let mut i = 0;
    let fail = |m: String| {
        eprintln!("od: {m}");
        1
    };
    let num = |s: &str| -> Option<u64> {
        let (t, mul) = match s.as_bytes().last() {
            Some(b'b') => (&s[..s.len() - 1], 512),
            Some(b'k') | Some(b'K') => (&s[..s.len() - 1], 1024),
            Some(b'm') | Some(b'M') => (&s[..s.len() - 1], 1 << 20),
            _ => (s, 1),
        };
        let v = if let Some(h) = t.strip_prefix("0x") { u64::from_str_radix(h, 16).ok() } else if t.len() > 1 && t.starts_with('0') { u64::from_str_radix(&t[1..], 8).ok() } else { t.parse().ok() };
        v.map(|v| v * mul)
    };
    while i < args.len() {
        let a = args[i].as_str();
        i += 1;
        if a == "--" {
            files.extend(args[i..].iter().cloned());
            break;
        }
        if a == "-" || !a.starts_with('-') {
            files.push(a.to_string());
            continue;
        }
        if let Some(long) = a.strip_prefix("--") {
            let (k, v) = match long.split_once('=') {
                Some((k, v)) => (k, Some(v.to_string())),
                None => (long, None),
            };
            let mut val = |name: &str| -> Result<String, String> {
                match v.clone() {
                    Some(x) => Ok(x),
                    None if i < args.len() => {
                        i += 1;
                        Ok(args[i - 1].clone())
                    }
                    None => Err(format!("option '--{name}' requires an argument")),
                }
            };
            let r: Result<(), String> = (|| {
                match k {
                    "address-radix" => radix = val(k)?.chars().next().unwrap_or('o'),
                    "format" => fmts.extend(parse_type(&val(k)?)?),
                    "skip-bytes" => skip = num(&val(k)?).ok_or("invalid skip")?,
                    "read-bytes" => limit = Some(num(&val(k)?).ok_or("invalid length")?),
                    "width" => w = v.as_deref().and_then(|s| s.parse().ok()).unwrap_or(32),
                    "output-duplicates" => verbose = true,
                    _ => return Err(format!("unrecognized option '--{k}'")),
                }
                Ok(())
            })();
            if let Err(e) = r {
                return fail(e);
            }
            continue;
        }
        // short option cluster
        let cl: Vec<char> = a[1..].chars().collect();
        let mut j = 0;
        while j < cl.len() {
            let c = cl[j];
            j += 1;
            let rest: String = cl[j..].iter().collect();
            let mut arg = |j: &mut usize| -> Option<String> {
                if !rest.is_empty() {
                    *j = cl.len();
                    Some(rest.clone())
                } else if i < args.len() {
                    i += 1;
                    Some(args[i - 1].clone())
                } else {
                    None
                }
            };
            match c {
                'A' => match arg(&mut j) {
                    Some(v) if matches!(v.as_str(), "d" | "o" | "x" | "n") => radix = v.chars().next().unwrap(),
                    _ => return fail("invalid output address radix (must be one of [doxn])".into()),
                },
                't' => match arg(&mut j).map(|v| parse_type(&v)) {
                    Some(Ok(f)) => fmts.extend(f),
                    Some(Err(e)) => return fail(e),
                    None => return fail("option requires an argument -- 't'".into()),
                },
                'j' => match arg(&mut j).and_then(|v| num(&v)) {
                    Some(v) => skip = v,
                    None => return fail("invalid skip argument".into()),
                },
                'N' => match arg(&mut j).and_then(|v| num(&v)) {
                    Some(v) => limit = Some(v),
                    None => return fail("invalid length argument".into()),
                },
                'w' => {
                    w = if rest.is_empty() { 32 } else { rest.parse().unwrap_or(16) };
                    j = cl.len();
                }
                'v' => verbose = true,
                'b' => fmts.push(Fmt { kind: Kind::Octal, size: 1 }),
                'c' => fmts.push(Fmt { kind: Kind::Char, size: 1 }),
                'd' => fmts.push(Fmt { kind: Kind::Unsigned, size: 2 }),
                'o' => fmts.push(Fmt { kind: Kind::Octal, size: 2 }),
                's' => fmts.push(Fmt { kind: Kind::Signed, size: 2 }),
                'x' => fmts.push(Fmt { kind: Kind::Hex, size: 2 }),
                'i' => fmts.push(Fmt { kind: Kind::Signed, size: 4 }),
                'l' => fmts.push(Fmt { kind: Kind::Signed, size: 8 }),
                _ => return fail(format!("invalid option -- '{c}'")),
            }
        }
    }
    if fmts.is_empty() {
        fmts.push(Fmt { kind: Kind::Octal, size: 2 });
    }
    let maxsize = fmts.iter().map(|f| f.size).max().unwrap_or(1);
    if w == 0 || w % maxsize != 0 {
        w = w.div_ceil(maxsize.max(1)).max(1) * maxsize;
    }

    // every format on a line is padded to the same overall width (GNU od behaviour)
    let total = fmts.iter().map(|f| width(*f) * (w / f.size)).max().unwrap_or(0);
    let cols: Vec<usize> = fmts.iter().map(|f| if total % (w / f.size) == 0 { total / (w / f.size) } else { width(*f) }).collect();

    // gather input
    let mut data = Vec::new();
    let mut rc = 0;
    if files.is_empty() {
        files.push("-".into());
    }
    let budget = limit.map(|l| skip + l); // stop reading there, so endless files like /dev/zero work with -N
    for f in &files {
        let room = budget.map(|b| b.saturating_sub(data.len() as u64)).unwrap_or(u64::MAX);
        if room == 0 {
            break;
        }
        let r = if f == "-" { std::io::stdin().lock().take(room).read_to_end(&mut data).map(|_| ()) } else { std::fs::File::open(f).and_then(|h| h.take(room).read_to_end(&mut data)).map(|_| ()) };
        if let Err(e) = r {
            let m = e.to_string();
            let m = m.split(" (os error").next().unwrap_or(&m).to_string();
            eprintln!("od: {f}: {m}");
            rc = 1;
        }
    }
    if skip as usize > data.len() && !files.is_empty() {
        eprintln!("od: cannot skip past end of combined input");
        return 1;
    }
    let skip = skip as usize;
    let mut data = data.split_off(skip);
    if let Some(l) = limit {
        data.truncate(l as usize);
    }

    let out = std::io::stdout();
    let mut o = std::io::BufWriter::new(out.lock());
    let mut prev: Option<&[u8]> = None;
    let mut starred = false;
    let mut off = skip as u64;
    for chunk in data.chunks(w) {
        if !verbose && prev == Some(chunk) && chunk.len() == w {
            if !starred {
                if writeln!(o, "*").is_err() {
                    return rc;
                }
                starred = true;
            }
            off += chunk.len() as u64;
            continue;
        }
        starred = false;
        prev = Some(chunk);
        for (n, f) in fmts.iter().enumerate() {
            let mut line = if n == 0 { addr(radix, off) } else { " ".repeat(addr(radix, off).len()) };
            let units = chunk.len().div_ceil(f.size);
            for u in 0..units {
                let s = u * f.size;
                let mut buf = [0u8; 8];
                let e = (s + f.size).min(chunk.len());
                buf[..e - s].copy_from_slice(&chunk[s..e]);
                let text = unit(*f, &buf[..f.size]);
                line.push_str(&format!("{text:>w$}", w = cols[n]));
            }
            if writeln!(o, "{line}").is_err() {
                return rc;
            }
        }
        off += chunk.len() as u64;
    }
    if radix != 'n' && !(rc != 0 && data.is_empty()) {
        let _ = writeln!(o, "{}", addr(radix, skip as u64 + data.len() as u64));
    }
    let _ = o.flush();
    rc
}
