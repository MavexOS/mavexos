//! `usock`: local stream sockets (AF_UNIX-like) between MavexOS programs, and a tiny tool to try them.
//!   usock listen PATH [COUNT]   accept COUNT connections (default 1); print each line received and reply with it upper-cased
//!   usock send PATH TEXT        connect, send TEXT and a newline, print the reply
//! The `mavex.us_*` imports are the programming interface; see `Stream` and `Listener` below.

#[link(wasm_import_module = "mavex")]
unsafe extern "C" {
    fn us_listen(p: *const u8, n: usize) -> i32;
    fn us_connect(p: *const u8, n: usize) -> i32;
    fn us_accept(id: u32, ms: u32) -> i32;
    fn us_send(id: u32, p: *const u8, n: usize) -> i32;
    fn us_recv(id: u32, p: *mut u8, n: usize, ms: u32) -> i32;
    fn us_close(id: u32) -> i32;
}

fn err(code: i32) -> String {
    match -code {
        98 => "Address already in use".into(),
        111 => "Connection refused".into(),
        32 => "Broken pipe".into(),
        110 => "Timed out".into(),
        22 => "Invalid argument (use an absolute path)".into(),
        e => format!("error {e}"),
    }
}

pub struct Listener(u32);
pub struct Stream(u32);

impl Listener {
    pub fn bind(path: &str) -> Result<Listener, String> {
        let r = unsafe { us_listen(path.as_ptr(), path.len()) };
        if r < 0 { Err(err(r)) } else { Ok(Listener(r as u32)) }
    }
    /// Blocks until a client connects (`ms` = 0: forever).
    pub fn accept(&self, ms: u32) -> Result<Stream, String> {
        let r = unsafe { us_accept(self.0, ms) };
        if r < 0 { Err(err(r)) } else { Ok(Stream(r as u32)) }
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        unsafe { us_close(self.0) };
    }
}

impl Stream {
    pub fn connect(path: &str) -> Result<Stream, String> {
        let r = unsafe { us_connect(path.as_ptr(), path.len()) };
        if r < 0 { Err(err(r)) } else { Ok(Stream(r as u32)) }
    }
    pub fn send_all(&self, mut data: &[u8]) -> Result<(), String> {
        while !data.is_empty() {
            let r = unsafe { us_send(self.0, data.as_ptr(), data.len()) };
            if r < 0 {
                return Err(err(r));
            }
            data = &data[r as usize..];
        }
        Ok(())
    }
    /// Reads up to `buf.len()` bytes; Ok(0) means the peer closed. Blocks until data arrives.
    pub fn recv(&self, buf: &mut [u8]) -> Result<usize, String> {
        let r = unsafe { us_recv(self.0, buf.as_mut_ptr(), buf.len(), 0) };
        if r < 0 { Err(err(r)) } else { Ok(r as usize) }
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        unsafe { us_close(self.0) };
    }
}

pub fn usock(args: &[String]) -> i32 {
    match args.first().map(String::as_str) {
        Some("listen") if args.len() >= 2 => {
            let count: u32 = args.get(2).and_then(|c| c.parse().ok()).unwrap_or(1);
            let l = match Listener::bind(&args[1]) {
                Ok(l) => l,
                Err(e) => return fail(&e),
            };
            println!("listening on {}", args[1]);
            for _ in 0..count {
                let c = match l.accept(0) {
                    Ok(c) => c,
                    Err(e) => return fail(&e),
                };
                let mut line = Vec::new();
                let mut b = [0u8; 256];
                while !line.contains(&b'\n') {
                    match c.recv(&mut b) {
                        Ok(0) => break,
                        Ok(n) => line.extend_from_slice(&b[..n]),
                        Err(e) => return fail(&e),
                    }
                }
                let text = String::from_utf8_lossy(&line).trim_end().to_string();
                println!("got: {text}");
                let _ = c.send_all(format!("{}\n", text.to_uppercase()).as_bytes());
            }
            0
        }
        Some("send") if args.len() >= 3 => {
            let c = match Stream::connect(&args[1]) {
                Ok(c) => c,
                Err(e) => return fail(&e),
            };
            if let Err(e) = c.send_all(format!("{}\n", args[2..].join(" ")).as_bytes()) {
                return fail(&e);
            }
            let mut out = Vec::new();
            let mut b = [0u8; 256];
            loop {
                match c.recv(&mut b) {
                    Ok(0) => break,
                    Ok(n) => {
                        out.extend_from_slice(&b[..n]);
                        if out.contains(&b'\n') {
                            break;
                        }
                    }
                    Err(e) => return fail(&e),
                }
            }
            println!("reply: {}", String::from_utf8_lossy(&out).trim_end());
            0
        }
        _ => {
            eprintln!("usage: usock listen PATH [COUNT] | usock send PATH TEXT");
            2
        }
    }
}

fn fail(e: &str) -> i32 {
    eprintln!("usock: {e}");
    1
}
