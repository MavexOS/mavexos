//! `curl` for MavexOS: NOT real curl. A translator from common curl options to xh (HTTPie-style) arguments;
//! `xh` itself runs the request over the browser's fetch. See `translate` for the supported options.

pub const NOTE: &str = "curl (MavexOS shim over xh): not real curl, so only the common options work";

/// Translates curl arguments into xh arguments. `Err` carries a plain message for the user.
pub fn translate(args: &[String]) -> Result<Vec<String>, String> {
    let mut url: Option<String> = None;
    let mut method: Option<String> = None;
    let mut headers: Vec<String> = Vec::new();
    let mut data: Vec<String> = Vec::new();
    let mut stdin_body = false;
    let mut json = false;
    let mut forms: Vec<String> = Vec::new();
    let mut show_headers = false;
    let mut head_only = false;
    let mut verbose = false;
    let mut out: Option<String> = None;
    let mut remote_name = false;
    let mut auth: Option<String> = None;
    let mut timeout: Option<String> = None;
    let mut check = false;
    let mut get_mode = false;
    let mut i = 0;
    let need = |i: &mut usize, name: &str| -> Result<String, String> {
        *i += 1;
        args.get(*i).cloned().ok_or_else(|| format!("option {name} needs an argument"))
    };
    let mut flags_done = false;
    while i < args.len() {
        let a = args[i].as_str();
        if flags_done || !a.starts_with('-') || a == "-" {
            if url.is_some() {
                return Err("only one URL is supported".into());
            }
            url = Some(a.to_string());
            i += 1;
            continue;
        }
        // split "--opt=value" and clustered short flags like -sSL
        let (name, inline): (String, Option<String>) = if let Some(rest) = a.strip_prefix("--") {
            match rest.split_once('=') {
                Some((n, v)) => (format!("--{n}"), Some(v.to_string())),
                None => (a.to_string(), None),
            }
        } else if a.len() > 2 {
            // cluster: expand into separate short options; value-taking option must be last, value may be attached
            let chars: Vec<char> = a[1..].chars().collect();
            let takes = |c: char| "XHdFuAebmorw".contains(c);
            let mut expanded = Vec::new();
            let mut k = 0;
            while k < chars.len() {
                expanded.push(format!("-{}", chars[k]));
                if takes(chars[k]) {
                    if k + 1 < chars.len() {
                        expanded.push(chars[k + 1..].iter().collect());
                    }
                    break;
                }
                k += 1;
            }
            let mut rest: Vec<String> = args[..i].to_vec();
            rest.extend(expanded);
            rest.extend(args[i + 1..].iter().cloned());
            return translate(&rest);
        } else {
            (a.to_string(), None)
        };
        let val = |i: &mut usize| -> Result<String, String> {
            match &inline {
                Some(v) => Ok(v.clone()),
                None => need(i, &name),
            }
        };
        match name.as_str() {
            "--" => flags_done = true,
            "-s" | "--silent" | "-S" | "--show-error" | "--compressed" | "-k" | "--insecure" | "-#" | "--progress-bar" | "-g" | "--globoff" | "--no-keepalive" | "-4" | "--ipv4" | "-6" | "--ipv6" => {}
            "-L" | "--location" => {} // the browser follows redirects itself
            "-i" | "--include" => show_headers = true,
            "-I" | "--head" => {
                head_only = true;
                method.get_or_insert_with(|| "HEAD".into());
            }
            "-v" | "--verbose" => verbose = true,
            "-f" | "--fail" => check = true,
            "-G" | "--get" => get_mode = true,
            "-X" | "--request" => method = Some(val(&mut i)?.to_uppercase()),
            "-H" | "--header" => headers.push(val(&mut i)?),
            "-d" | "--data" | "--data-raw" | "--data-binary" | "--data-ascii" => {
                let v = val(&mut i)?;
                if name != "--data-raw" && v == "@-" {
                    stdin_body = true;
                } else if name != "--data-raw" && v.starts_with('@') {
                    data.push(std::fs::read_to_string(&v[1..]).map_err(|e| format!("{}: {}", &v[1..], e))?);
                } else {
                    data.push(v);
                }
            }
            "--data-urlencode" => {
                let v = val(&mut i)?;
                data.push(match v.split_once('=') {
                    Some((k, x)) if !k.is_empty() => format!("{}={}", k, pct(x)),
                    Some((_, x)) => pct(x),
                    None => pct(&v),
                });
            }
            "--json" => {
                json = true;
                data.push(val(&mut i)?);
            }
            "-F" | "--form" => forms.push(val(&mut i)?),
            "-u" | "--user" => auth = Some(val(&mut i)?),
            "-A" | "--user-agent" => headers.push(format!("User-Agent: {}", val(&mut i)?)),
            "-e" | "--referer" => headers.push(format!("Referer: {}", val(&mut i)?)),
            "-b" | "--cookie" => headers.push(format!("Cookie: {}", val(&mut i)?)),
            "-r" | "--range" => headers.push(format!("Range: bytes={}", val(&mut i)?)),
            "-o" | "--output" => out = Some(val(&mut i)?),
            "-O" | "--remote-name" => remote_name = true,
            "-m" | "--max-time" | "--connect-timeout" => timeout = Some(val(&mut i)?),
            "--url" => url = Some(val(&mut i)?),
            "-V" | "--version" => return Err(NOTE.into()),
            "-h" | "--help" => return Err(format!("{NOTE}\nsupported: -X -H -d --data-raw --data-binary --data-urlencode --json -F -u -A -e -b -r -o -O -i -I -v -f -G -m -s -S -L -k --compressed --url\nUnsupported curl features fail with a message; use `xh` directly for HTTPie syntax.")),
            other => return Err(format!("option {other} is not supported by this curl shim (try `xh --help`)")),
        }
        i += 1;
    }
    let mut url = url.ok_or("no URL given (try: curl https://example.com)")?;
    if get_mode && !data.is_empty() {
        url.push(if url.contains('?') { '&' } else { '?' });
        url.push_str(&data.join("&"));
        data.clear();
    }
    let mut x: Vec<String> = vec!["--ignore-stdin".into()];
    if stdin_body {
        x.clear();
    }
    if head_only {
        x.push("--print=h".into());
    } else if verbose {
        x.push("--verbose".into());
    } else if show_headers {
        x.push("--print=hb".into());
    } else {
        x.push("--print=b".into());
    }
    x.push("--pretty=none".into());
    if check {
        x.push("--check-status".into());
    }
    if let Some(t) = timeout {
        x.push(format!("--timeout={t}"));
    }
    if let Some(u) = auth {
        x.push("--auth".into());
        x.push(u);
    }
    if let Some(o) = out {
        x.push("--output".into());
        x.push(o);
    } else if remote_name {
        x.push("--download".into());
    }
    let has_ct = headers.iter().any(|h| h.to_lowercase().starts_with("content-type:"));
    let body_given = !data.is_empty() || stdin_body;
    if !forms.is_empty() {
        x.push("--multipart".into());
        if method.is_none() {
            method = Some("POST".into());
        }
    } else if body_given {
        if json {
            if !has_ct {
                headers.push("Content-Type: application/json".into());
            }
            if !headers.iter().any(|h| h.to_lowercase().starts_with("accept:")) {
                headers.push("Accept: application/json".into());
            }
        } else if !has_ct {
            headers.push("Content-Type: application/x-www-form-urlencoded".into());
        }
        if !data.is_empty() {
            x.push("--raw".into());
            x.push(data.join("&"));
        }
        if method.is_none() {
            method = Some("POST".into());
        }
    }
    if let Some(m) = method {
        x.push(m);
    }
    x.push(url);
    for h in headers {
        match h.split_once(':') {
            Some((k, v)) if v.trim().is_empty() => x.push(format!("{}:", k.trim()).replace(':', ";")),
            Some((k, v)) => x.push(format!("{}:{}", k.trim().replace(':', "\\:"), v.trim())),
            None => return Err(format!("bad header '{h}' (expected 'Name: value')")),
        }
    }
    for f in forms {
        match f.split_once('=') {
            Some((k, v)) if v.starts_with('@') => x.push(format!("{k}@{}", &v[1..])),
            Some((k, v)) => x.push(format!("{k}={v}")),
            None => return Err(format!("bad form field '{f}' (expected name=value)")),
        }
    }
    Ok(x)
}

fn pct(s: &str) -> String {
    let mut o = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            o.push(b as char);
        } else {
            o.push_str(&format!("%{:02X}", b));
        }
    }
    o
}

#[cfg(test)]
mod tests {
    use super::*;
    fn t(a: &[&str]) -> Vec<String> {
        translate(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>()).unwrap()
    }
    #[test]
    fn plain_get() {
        assert_eq!(t(&["https://x.test/"]), ["--ignore-stdin", "--print=b", "--pretty=none", "https://x.test/"]);
    }
    #[test]
    fn post_json_headers() {
        let r = t(&["-sS", "-X", "POST", "-H", "X-A: b", "-d", "{\"a\":1}", "https://x.test"]);
        assert!(r.contains(&"POST".to_string()) && r.contains(&"--raw".to_string()) && r.contains(&"X-A:b".to_string()));
        assert!(r.contains(&"Content-Type:application/x-www-form-urlencoded".to_string()));
    }
    #[test]
    fn clusters_and_attached_values() {
        let r = t(&["-sLo", "out.txt", "-HX-B:1", "https://x.test"]);
        assert!(r.windows(2).any(|w| w == ["--output", "out.txt"]) && r.contains(&"X-B:1".to_string()));
    }
    #[test]
    fn head_include_user_form_get() {
        assert!(t(&["-I", "u"]).contains(&"--print=h".to_string()) && t(&["-I", "u"]).contains(&"HEAD".to_string()));
        assert!(t(&["-i", "u"]).contains(&"--print=hb".to_string()));
        assert!(t(&["-u", "a:b", "u"]).windows(2).any(|w| w == ["--auth", "a:b"]));
        let f = t(&["-F", "a=b", "-F", "f=@/tmp/x", "u"]);
        assert!(f.contains(&"--multipart".to_string()) && f.contains(&"a=b".to_string()) && f.contains(&"f@/tmp/x".to_string()));
        assert!(t(&["-G", "-d", "a=1", "http://u"]).contains(&"http://u?a=1".to_string()));
    }
    #[test]
    fn unsupported_and_missing() {
        assert!(translate(&["--cert".into(), "x".into(), "u".into()]).is_err());
        assert!(translate(&[]).is_err());
    }
}
