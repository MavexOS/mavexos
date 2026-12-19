//! Window surfaces: a tiny wrapper over the `mavex.gfx_*` imports and the `gfxdemo` program that exercises them.
//! A program draws RGBA pixels into its own memory, copies each finished frame in with `present`, and reads input with `poll`.

#[link(wasm_import_module = "mavex")]
unsafe extern "C" {
    fn gfx_create(w: u32, h: u32, p: *const u8, n: usize) -> i32;
    fn gfx_title(id: u32, p: *const u8, n: usize) -> i32;
    fn gfx_present(id: u32, p: *const u8, n: usize) -> i32;
    fn gfx_poll(id: u32, p: *mut u32, cap: u32, ms: u32) -> i32;
    fn gfx_destroy(id: u32) -> i32;
}

/// One input event: `kind` 1 key down, 2 key up, 3 mouse move, 4 mouse down, 5 mouse up, 6 close request, 7 wheel.
#[derive(Clone, Copy, Debug)]
pub struct Event {
    pub kind: u32,
    pub a: u32,
    pub b: u32,
    pub c: u32,
}

pub struct Surface {
    id: u32,
    pub w: u32,
    pub h: u32,
    /// RGBA pixels, row-major, `w * h * 4` bytes.
    pub pixels: Vec<u8>,
}

impl Surface {
    pub fn create(w: u32, h: u32, title: &str) -> Result<Surface, String> {
        let r = unsafe { gfx_create(w, h, title.as_ptr(), title.len()) };
        match r {
            r if r >= 0 => Ok(Surface { id: r as u32, w, h, pixels: vec![0; (w * h * 4) as usize] }),
            -38 => Err("no window system in this page".into()),
            -22 => Err("invalid surface size".into()),
            e => Err(format!("error {}", -e)),
        }
    }
    pub fn set_title(&self, title: &str) {
        unsafe { gfx_title(self.id, title.as_ptr(), title.len()) };
    }
    pub fn set(&mut self, x: u32, y: u32, rgb: [u8; 3]) {
        if x < self.w && y < self.h {
            let i = ((y * self.w + x) * 4) as usize;
            self.pixels[i..i + 4].copy_from_slice(&[rgb[0], rgb[1], rgb[2], 255]);
        }
    }
    pub fn present(&self) {
        unsafe { gfx_present(self.id, self.pixels.as_ptr(), self.pixels.len()) };
    }
    /// Waits up to `ms` milliseconds (0 = forever) for input; returns the queued events, empty on timeout.
    pub fn poll(&self, ms: u32) -> Vec<Event> {
        let mut buf = [0u32; 4 * 16];
        let n = unsafe { gfx_poll(self.id, buf.as_mut_ptr(), 16, ms) };
        if n <= 0 {
            return Vec::new();
        }
        (0..n as usize).map(|i| Event { kind: buf[i * 4], a: buf[i * 4 + 1], b: buf[i * 4 + 2], c: buf[i * 4 + 3] }).collect()
    }
}

impl Drop for Surface {
    fn drop(&mut self) {
        unsafe { gfx_destroy(self.id) };
    }
}

/// `gfxdemo [WxH]`: opens a window with a gradient, prints each input event, and quits on the close button or Escape.
pub fn gfxdemo(args: &[String]) -> i32 {
    let (w, h) = args
        .first()
        .and_then(|a| a.split_once('x'))
        .and_then(|(w, h)| Some((w.parse().ok()?, h.parse().ok()?)))
        .unwrap_or((160u32, 120u32));
    let mut s = match Surface::create(w, h, "gfxdemo") {
        Ok(s) => s,
        Err(e) => {
            eprintln!("gfxdemo: {e}");
            return 1;
        }
    };
    for y in 0..h {
        for x in 0..w {
            s.set(x, y, [(x * 255 / w) as u8, (y * 255 / h) as u8, 128]);
        }
    }
    s.present();
    println!("gfxdemo: window {w}x{h} open");
    loop {
        for e in s.poll(0) {
            match e.kind {
                1 => println!("key down code={} char={} mods={}", e.a, e.b, e.c),
                3 => {}
                4 => {
                    println!("mouse down x={} y={} button={}", e.a, e.b, e.c);
                    for dy in 0..8 {
                        for dx in 0..8 {
                            s.set(e.a + dx, e.b + dy, [255, 255, 255]);
                        }
                    }
                    s.present();
                }
                5 => println!("mouse up x={} y={}", e.a, e.b),
                6 => {
                    println!("close");
                    return 0;
                }
                7 => println!("wheel dy={}", e.c as i32),
                _ => {}
            }
            if e.kind == 1 && e.a == 27 {
                println!("escape");
                return 0;
            }
        }
    }
}
