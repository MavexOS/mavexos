import { chromium, firefox } from "playwright";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";

const base = pathToFileURL(resolve("../dist/index.html")).href;
const url = base + "#fast,msh";
let failed = false;


// Builds a tiny repo with the native mavex-pkg (MAVEX_PKG_BIN or ../../mavex-pkg/target/release/mavex-pkg) and returns its dir, or null.
function nativeRepo() {
  const bin = process.env.MAVEX_PKG_BIN || resolve("../../mavex-pkg/target/release/mavex-pkg");
  if (!existsSync(bin)) return null;
  const d = mkdtempSync(resolve(tmpdir(), "mxrepo-"));
  mkdirSync(`${d}/src/usr/bin`, { recursive: true }); mkdirSync(`${d}/pub`);
  writeFileSync(`${d}/src/.MXAINFO`, "format = 1\nname = webpkg\nversion = 3.1\narch = wasm32\nabi = 1\n");
  writeFileSync(`${d}/src/usr/bin/webpkg`, "web-pkg-ok\n");
  execFileSync(bin, ["mxa", "pack", `${d}/src`, "-o", `${d}/pub/webpkg-3.1-wasm32.mxa`]);
  execFileSync(bin, ["mxa", "index", `${d}/pub`]);
  return `${d}/pub`;
}

const text = (p) => p.evaluate(() => document.getElementById("screen").innerText);

async function cmd(p, line) {
  await p.keyboard.type(line);
  await p.keyboard.press("Enter");
}

async function run(name, type) {
  const b = await type.launch();
  const p = await b.newPage();
  const errs = [];
  p.on("pageerror", (e) => errs.push(e.message));
  await p.goto(url);
  await p.waitForFunction(() => window.mavexReady, null, { timeout: 8000 });
  const fails = [];
  const expect = async (label, ok) => { if (!ok) fails.push(label); };

  let t = await text(p);
  await expect("boot log", t.includes("kernel starting") && t.includes("OK") && t.includes("first boot"));
  await expect("login banner", t.includes("mavex login: user"));
  await expect("prompt", t.includes("user@mavex:~$"));

  await cmd(p, "echo hello 'big  world' $USER");
  await cmd(p, "mkdir -p proj/src && cd proj/src && pwd");
  await cmd(p, "echo data > f.txt && cat f.txt | wc -c");
  await cmd(p, "cd ~ && ls");
  await cmd(p, "ls /bin | head -n 2");
  await cmd(p, "nosuchcmd");
  await cmd(p, "echo $?");
  t = await text(p);
  await expect("echo", t.includes("hello big  world user"));
  await expect("cd/pwd", t.includes("/home/user/proj/src"));
  await expect("pipe/redir", /\n5\n/.test(t));
  await expect("ls", t.includes("proj"));
  await expect("not found", t.includes("msh: nosuchcmd: command not found") && /\n127\n/.test(t));

  // history
  await p.keyboard.press("ArrowUp");
  await p.keyboard.press("ArrowUp");
  await p.keyboard.press("Enter");
  t = await text(p);
  await expect("history", (t.match(/\n127\n/g) || []).length >= 1);

  // tab completion
  await p.keyboard.type("ls pro");
  await p.keyboard.press("Tab");
  await p.keyboard.type("src");
  await p.keyboard.press("Enter");
  t = await text(p);
  await expect("tab complete", t.includes("ls proj/src") && t.includes("f.txt"));
  await p.keyboard.type("whoa");
  await p.keyboard.press("Tab");
  await p.keyboard.press("Enter");
  t = await text(p);
  await expect("tab command", t.includes("whoami") && t.split("whoami").length >= 2);

  // line editing
  await p.keyboard.type("echo abc");
  await p.keyboard.press("ArrowLeft");
  await p.keyboard.press("Backspace");
  await p.keyboard.press("Enter");
  t = await text(p);
  await expect("editing", /\nac\n/.test(t));

  // ctrl-c and ctrl-l
  await p.keyboard.type("garbage");
  await p.keyboard.press("Control+c");
  t = await text(p);
  await expect("ctrl-c", t.includes("garbage^C"));
  await cmd(p, "clear");
  t = await text(p);
  await expect("clear", !t.includes("hello big") && /user@mavex:~\$/.test(t));

  // exit & restart
  await cmd(p, "exit");
  t = await text(p);
  await expect("exit", t.includes("process completed"));
  await p.keyboard.press("Enter");
  await cmd(p, "echo back");
  t = await text(p);
  await expect("restart", /\nback\n/.test(t));

  // real uutils coreutils (wasm32-wasip1) on the WASI bridge
  await cmd(p, "cd /");
  await cmd(p, "ls");
  await cmd(p, "ls /etc | cat");
  await cmd(p, "seq 1 100000 | wc -l");
  await cmd(p, "yes | head -n 2");
  await cmd(p, "cd ~/proj && echo hi | tee uu.txt | tr a-z A-Z && cat uu.txt && ls -l uu.txt && ls -ld /etc/shadow");
  await cmd(p, "ls /nonexistent; echo rc=$?");
  t = await text(p);
  await expect("uutils ls columns", /bin\s+dev\s+etc\s+home\s+proc\s+root\s+run\s+sys\s+tmp\s+usr\s+var/.test(t) && !/bin\netc\nhome/.test(t));
  await expect("uutils pipe", t.includes("hostname") && /\n100000\n/.test(t));
  await expect("yes|head", /\ny\ny\n/.test(t));
  await expect("tee/tr/cat", t.includes("HI") && /\nhi\n/.test(t) && /-rw-r--r-- \d+ user user 3 /.test(t) && /-rw------- \d+ root root \d+ /.test(t));
  await expect("uutils error code", t.includes("ls: cannot access '/nonexistent'") && t.includes("rc=2"));

  // JS API
  const api = await p.evaluate(() => ({
    r: window.mavex.readFile("/home/user/proj/src/f.txt"),
    miss: window.mavex.readFile("/nope"),
  }));
  await expect("api", api.r === "data\n" && api.miss === -2);

  if (errs.length) fails.push("pageerror: " + errs.join("; "));
  console.log(`${fails.length ? "FAIL" : "PASS"} ${name}`, fails.length ? fails : "");
  if (fails.length) { failed = true; console.log((await text(p)).slice(-1500)); }
  await b.close();
}

async function runBrush(name, type) {
  const b = await type.launch();
  const p = await b.newPage();
  const errs = [];
  p.on("pageerror", (e) => errs.push(e.message));
  await p.goto(base + "#fast");
  await p.waitForFunction(() => window.mavexReady, null, { timeout: 8000 });
  const fails = [];
  for (const l of ["id", "mavex-backup; echo bk-rc-$?", "cat /etc/shadow", "sudo id", "ip link add d0 type dummy", "sudo ip link add d0 type dummy", "sudo ip addr add 10.1.2.3/24 dev d0", "sudo ip link set d0 up", "crabfetch --module-override localip", "wg selftest", "sudo mkdir -p /etc/wireguard", "printf '[Interface]\\nPrivateKey = YAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=\\nAddress = 10.9.0.2/24\\n[Peer]\\nPublicKey = xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=\\nAllowedIPs = 10.9.0.0/24\\nEndpoint = 192.0.2.1:51820\\n' | sudo tee /etc/wireguard/wg0.conf", "sudo wg-quick up wg0", "wg show", "crabfetch --module-override localip", "ip -br addr", "ip route", "sudo -i", "id -u", "exit", "uname -r", "hostname", "history", "su", "echo a | tr a b"]) await cmd(p, l);
  await new Promise((r) => setTimeout(r, 500));
  // blocking behaviour (Asyncify): sleep, tty stdin, Ctrl-C, concurrent pipeline
  const ty = async (l) => { await p.keyboard.type(l); await p.keyboard.press("Enter"); };
  await ty("sleep 1; echo woke");
  await new Promise((r) => setTimeout(r, 300));
  const early = await text(p);
  await new Promise((r) => setTimeout(r, 1500));
  const late = await text(p);
  if (early.includes("\nwoke") || !late.includes("\nwoke")) fails.push("sleep blocks without freezing");
  await ty("cat");
  await new Promise((r) => setTimeout(r, 300));
  await ty("typed-input-line");
  await new Promise((r) => setTimeout(r, 300));
  await p.keyboard.press("Control+d");
  await new Promise((r) => setTimeout(r, 500));
  await ty("sleep 100");
  await new Promise((r) => setTimeout(r, 400));
  await p.keyboard.press("Control+c");
  await new Promise((r) => setTimeout(r, 400));
  await ty("echo after-ctrl-c");
  await ty("(sleep 0.3; echo slow-a) | cat");
  await new Promise((r) => setTimeout(r, 1200));
  await ty("echo hello world > /tmp/sa; echo hallo world > /tmp/sb");
  await new Promise((r) => setTimeout(r, 400));
  await ty("sed s/world/SEDOK/ /tmp/sa");
  await new Promise((r) => setTimeout(r, 1200));
  await ty("diff /tmp/sa /tmp/sb");
  await new Promise((r) => setTimeout(r, 1500));
  await ty("mkdir -p /tmp/tt/d; echo tarok > /tmp/tt/d/f; cd /tmp; tar czf tt.tgz tt; mkdir tx; cd tx; tar xzf ../tt.tgz; cd /tmp");
  await new Promise((r) => setTimeout(r, 3500));
  await ty("mkdir -p /tmp/pk/usr/bin && printf 'format = 1\\nname = pk\\nversion = 1.0\\narch = wasm32\\nabi = 1\\n' > /tmp/pk/.MXAINFO && echo mxa-ok > /tmp/pk/usr/bin/pkhello && mxa pack /tmp/pk -o /tmp/pk.mxa && mxa keygen /tmp/dk && mxa sign /tmp/pk.mxa --key /tmp/dk.key && mxa verify /tmp/pk.mxa && sudo mpkg trust /tmp/dk.pub && sudo mpkg install /tmp/pk.mxa && cat /usr/bin/pkhello && mpkg check && sudo mpkg remove pk && echo pk-done");
  await new Promise((r) => setTimeout(r, 4000));
  await ty("head -c 40 /dev/urandom | wc -c | sed s/^/rnd-/; head -c 7 /dev/random | wc -c | sed s/^/rnd2-/; head -c 16 /dev/urandom > /tmp/r1; head -c 16 /dev/urandom > /tmp/r2; cmp -s /tmp/r1 /tmp/r2 || echo urandom-differs; echo x > /dev/urandom && echo urandom-write-ok; head -c 6 /dev/zero | tr '\\0' z | sed s/^/zero-/; echo; head -c 100000 /dev/zero | wc -c | sed s/^/zerocount-/; echo hi | od -c; echo hi | od -An -tx1; od -An -N3 -tu1 /dev/zero; echo od-done; echo h1data > /tmp/h1; ln /tmp/h1 /tmp/h2 && rm /tmp/h1 && cat /tmp/h2; ln /tmp/h2 /tmp/h2 2>/dev/null || echo ln-exists-ok; { echo viafd3 >&3; } 3>/tmp/dup3; cat /tmp/dup3; echo link-done; usock listen /tmp/t.sock 1 & sleep 1; usock send /tmp/t.sock hello there; wait; usock send /tmp/none.sock x; echo us-done");
  await new Promise((r) => setTimeout(r, 2500));
  await ty("mpkg --version | head -c 20; mpkg -h | grep -c 'search the cached indexes' | sed s/^/mpkg-help-/; mkdir -p /tmp/rp/s/usr/bin /tmp/rp/pub && printf 'format = 1\\nname = rpkg\\nversion = 2.0\\narch = wasm32\\nabi = 1\\n' > /tmp/rp/s/.MXAINFO && echo repo-pkg-ok > /tmp/rp/s/usr/bin/rpkg && mxa pack /tmp/rp/s -o /tmp/rp/pub/rpkg-2.0-wasm32.mxa && mxa index /tmp/rp/pub && echo 'main = file:///tmp/rp/pub' | sudo tee /etc/mxa/repos.list && sudo mpkg update && mpkg search rpk && sudo mpkg install rpkg && cat /usr/bin/rpkg && sudo mpkg remove rpkg && echo repo-done");
  await new Promise((r) => setTimeout(r, 5000));
  const webRepo = nativeRepo();
  if (webRepo) {
    await p.evaluate(() => { globalThis.__mfRepo = globalThis.mavexFetch; });
    await p.exposeFunction("repoFile", (name) => { const f = `${webRepo}/${name}`; return existsSync(f) ? [...readFileSync(f)] : null; });
    await p.evaluate(() => { globalThis.mavexFetch = async (r) => { const m = /^https:\/\/repo\.test\/r\/(.+)$/.exec(r.url); const b = m ? await globalThis.repoFile(m[1]) : null; return b ? { kind: 0, status: 200, headers: "content-type: application/octet-stream\n", body: new Uint8Array(b) } : { kind: 0, status: 404, headers: "", body: new Uint8Array(0) }; }; });
    await ty("echo 'web = https://repo.test/r' | sudo tee /etc/mxa/repos.list && sudo mpkg update && mpkg search webp && sudo mpkg install webpkg && cat /usr/bin/webpkg && sudo mpkg remove webpkg && echo web-done");
    await new Promise((r) => setTimeout(r, 6000));
    await p.evaluate(() => { globalThis.mavexFetch = globalThis.__mfRepo; });
  }
  await ty("cat <<EOF >> hd.txt");
  await ty("heredoc-ok");
  await ty("EOF");
  await ty("cat hd.txt");
  await new Promise((r) => setTimeout(r, 1500));
  await ty("alias ed=nano; ed kn.txt");
  await new Promise((r) => setTimeout(r, 2500));
  await p.keyboard.type("kibi-ok");
  await p.keyboard.press("Control+s");
  await new Promise((r) => setTimeout(r, 500));
  await p.keyboard.press("Control+BracketRight");
  await new Promise((r) => setTimeout(r, 800));
  await ty("cat kn.txt; echo; ls /etc/mavex");
  await new Promise((r) => setTimeout(r, 1500));
  await p.evaluate(() => { globalThis.__realFetch = globalThis.mavexFetch; globalThis.mavexFetch = async (r) => r.url.endsWith("/nope") ? { kind: 2, note: "mock" } : { kind: 0, status: 200, headers: "content-type: text/plain\ncontent-length: 11\n", body: new TextEncoder().encode("wget-body-ok") }; });
  await ty("wget -q -O wg.txt http://example.test/f; cat wg.txt; echo; wget -q http://example.test/nope; echo wget-rc-$?");
  await new Promise((r) => setTimeout(r, 4000));
  await p.evaluate(() => { globalThis.__mfX = globalThis.mavexFetch; globalThis.mavexFetch = async (r) => ({ kind: 0, status: 200, headers: "content-type: text/plain\n", body: new TextEncoder().encode("xh-" + r.method + "-" + r.url + "-" + new TextDecoder().decode(r.body || new Uint8Array()) + "-" + r.headers.includes("x-t: 1")) }); });
  await ty("curl -sS -X PUT -H 'X-T: 1' -d a=b http://example.test/c; echo; curl -i http://example.test/h | head -n 1; xh --ignore-stdin --print=b --pretty=none http://example.test/x; echo; curl --cert x http://u 2>&1 | head -n 1");
  await new Promise((r) => setTimeout(r, 9000));
  await p.evaluate(() => { globalThis.mavexFetch = globalThis.__mfX; });
  // dig -> 127.0.0.1:53 (mavex-resolved, started by init) -> the page's DNS layer, mocked here to answer 1.2.3.4
  await p.evaluate(() => { globalThis.__mfDns = globalThis.mavexFetch; globalThis.mavexFetch = async (r) => { if (r.method !== "DNS") return { kind: 1, note: "x" }; const q = new Uint8Array(r.body), a = new Uint8Array(q.length + 16); a.set(q); a[2] |= 0x80; a[3] |= 0x80; a[7] = 1; a.set([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 1, 2, 3, 4], q.length); return { kind: 0, status: 200, headers: "", body: a, note: "mock" }; }; });
  await ty("dig +short example.test; dig example.test | grep -c 'status: NOERROR' | sed s/^/dig-status-/; dig @9.9.9.9 example.test; cat /etc/resolv.conf | grep -c 127.0.0.1 | sed s/^/resolvconf-/");
  await new Promise((r) => setTimeout(r, 3500));
  await p.evaluate(() => { globalThis.mavexFetch = globalThis.__mfDns; });
  const doh = await p.evaluate(async () => {
    const seen = [], rf = window.fetch;
    window.fetch = async (u, o) => { seen.push(new URL(u).host + ":" + o.body.length); return seen.length < 2 ? new Response("x", { status: 503 }) : new Response(new Uint8Array([9, 9]), { status: 200 }); };
    const r = await globalThis.mavexDns(new Uint8Array([1, 2, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 3, 119, 119, 119, 0, 0, 1, 0, 1]));
    window.fetch = rf;
    return JSON.stringify([r.kind, r.note, seen]);
  });
  if (doh !== '[0,"dns.google",["cloudflare-dns.com:128","dns.google:128"]]') fails.push("doh failover+padding " + doh);
  const tmo = await p.evaluate(async () => {
    const rf = window.fetch, t0 = performance.now();
    window.fetch = (u, o) => new Promise((_, rej) => o.signal.addEventListener("abort", () => rej(new Error("aborted"))));
    const r = await globalThis.__realFetch({ method: "HEAD", url: "https://hang.test/", headers: "x-mavex-timeout: 1\n", body: null });
    window.fetch = rf;
    return JSON.stringify([r.kind, performance.now() - t0 < 5000]);
  });
  if (tmo !== "[1,true]") fails.push("per-request timeout " + tmo);
  const wgt = await p.evaluate(async () => {
    const old = sys.readFile("/etc/mavex/network");
    sys.writeFile("/etc/mavex/network", "transport = wireguard\n");
    const a = await globalThis.__realFetch({ method: "GET", url: "https://x.test/", headers: "", body: null }), b = await globalThis.mavexDns(new Uint8Array(12));
    sys.writeFile("/etc/mavex/network", "transport = nope\n");
    const c = await globalThis.__realFetch({ method: "GET", url: "https://x.test/", headers: "", body: null });
    sys.writeFile("/etc/mavex/network", old);
    return JSON.stringify([a.kind, /not implemented/.test(a.note), b.kind, /unknown transport/.test(c.note)]);
  });
  if (wgt !== "[1,true,1,true]") fails.push("transport seam " + wgt);
  await ty("ping -i 0 -c 2 example.test; test -f ~/.bashrc && echo bashrc-ok; grep -c doh /etc/mavex/network | sed s/^/netconf-/");
  await new Promise((r) => setTimeout(r, 2500));
  await p.evaluate(() => { globalThis.__mock = globalThis.mavexFetch; globalThis.mavexFetch = (r) => { globalThis.__sig = r.signal; return new Promise(() => {}); }; });
  await ty("ping hang.test");
  await new Promise((r) => setTimeout(r, 900));
  await p.keyboard.press("Control+c");
  await new Promise((r) => setTimeout(r, 700));
  if (!(await p.evaluate(() => { const a = !!(globalThis.__sig && globalThis.__sig.aborted); globalThis.mavexFetch = globalThis.__mock; return a; }))) fails.push("fetch not aborted when its process is killed");
  await ty("echo p q r | awk '{print $2 NF}'");
  await new Promise((r) => setTimeout(r, 2500));
  await ty("find tx -name f | xargs cat");
  await new Promise((r) => setTimeout(r, 3500));
  await new Promise((r) => setTimeout(r, 1200));
  await ty("systemctl is-active mavex-heartbeat; systemctl stop mavex-heartbeat; systemctl is-active mavex-heartbeat; systemctl start mavex-heartbeat; systemctl is-active mavex-heartbeat; journalctl -u mavex-heartbeat --no-pager | tail -n 3; journalctl --no-pager | head -n 8; systemctl list-units | head -n 6; cat /proc/1/comm");
  await new Promise((r) => setTimeout(r, 4000));
  await ty("crabfetch");
  await new Promise((r) => setTimeout(r, 2500));
  const alt = () => p.evaluate(() => ({ shown: getComputedStyle(document.getElementById("alt")).display !== "none", scr: getComputedStyle(document.getElementById("screen")).display !== "none", text: document.getElementById("alt").innerText }));
  await ty("htop");
  await new Promise((r) => setTimeout(r, 2500));
  let a = await alt();
  if (!a.shown || a.scr) fails.push("htop enters alternate screen");
  for (const w of ["CPU[", "Mem[", "Tasks:", "Command", "init", "brush", "F10Quit"]) if (!a.text.includes(w)) fails.push("htop shows " + w);
  await p.keyboard.press("ArrowDown"); await p.keyboard.press("F6");
  await new Promise((r) => setTimeout(r, 400));
  await p.keyboard.press("F1"); await new Promise((r) => setTimeout(r, 500));
  a = await alt();
  if (!a.text.includes("htop (MavexOS own implementation)")) fails.push("htop F1 help");
  await p.keyboard.press("x"); await p.keyboard.press("F3"); await p.keyboard.type("init"); await new Promise((r) => setTimeout(r, 500));
  a = await alt();
  if (!a.text.includes("Search: init")) fails.push("htop F3 search");
  await p.keyboard.press("Enter"); await new Promise((r) => setTimeout(r, 300));
  await p.keyboard.press("q");
  await new Promise((r) => setTimeout(r, 800));
  a = await alt();
  if (a.shown || !a.scr) fails.push("htop quit restores terminal");
  await ty("top");
  await new Promise((r) => setTimeout(r, 2500));
  a = await alt();
  for (const w of ["top - ", "Tasks:", "%Cpu(s)", "MiB Mem", "PID USER", "COMMAND"]) if (!a.text.includes(w)) fails.push("top shows " + w);
  await p.keyboard.press("q");
  await new Promise((r) => setTimeout(r, 800));
  await ty("top -b -n 1 | head -n 3; echo top-done");
  await new Promise((r) => setTimeout(r, 1500));
  const w = (ms) => new Promise((r) => setTimeout(r, ms));
  await ty("sleep 30 &"); await w(600);
  await ty("jobs; echo jc-listed"); await w(600);
  await ty("kill %1"); await w(600);
  await ty("jobs; echo jc-killed"); await w(600);
  await ty("sleep 30"); await w(600);
  await p.keyboard.press("Control+z"); await w(900);
  await ty("jobs; echo jc-stopped"); await w(600);
  await ty("kill -9 %1; kill -CONT %1; echo jc-pid=$$"); await w(1000);
  const jt = await text(p);
  if (!/Running\s+sleep 30\s+jc-listed/.test(jt.replace(/\n/g, " "))) fails.push("bg job listed Running");
  if (!/Stopped\s+sleep 30/.test(jt)) fails.push("ctrl-z stops foreground job");
  if (!/\njc-pid=\d+\n/.test(jt)) fails.push("$$ expands");
  if (/Running\s+sleep 30\s*\n\s*jc-killed/.test(jt)) fails.push("kill %1 ends bg job");
  await ty("stty -echo"); await w(500);
  await ty("read tx"); await w(500);
  await ty("hidden-pw-text"); await w(500);
  await ty("stty echo; echo tty-got=$tx; stty size; tty"); await w(1000);
  const st = await text(p);
  if (!st.includes("tty-got=hidden-pw-text")) fails.push("stty -echo input still read");
  if (/\nhidden-pw-text\n/.test(st)) fails.push("stty -echo hides typed text");
  if (!/\n\d+ \d+\n\/dev\/tty1\n/.test(st)) fails.push("stty size and tty");
  await ty("seq 1 200 | less"); await w(1200);
  a = await alt();
  if (!a.shown || !/(^|\n)1 *\n2 *\n3 *\n/.test(a.text) || !/lines 1-/.test(a.text)) fails.push("less (piped) shows first page: " + JSON.stringify(a.text.slice(0, 120)));
  await p.keyboard.press("G"); await w(500);
  a = await alt();
  if (!/\n200 *\n/.test(a.text) || !/\(END\)/.test(a.text)) fails.push("less G goes to end");
  await p.keyboard.type("/150"); await p.keyboard.press("Enter"); await w(500); await p.keyboard.press("q"); await w(800);
  a = await alt();
  if (a.shown) fails.push("less q exits alt screen");
  await ty("man ls | head -3"); await w(1500);
  await ty("cd /tmp && edit e.txt"); await w(1500);
  await p.keyboard.type("hello editor"); await p.keyboard.press("Enter"); await p.keyboard.type("line two"); await p.keyboard.press("Control+s"); await w(500); await p.keyboard.press("Control+q"); await w(1000);
  await ty("cat e.txt; cd /home/user"); await w(800);
  const ed = await text(p);
  if (!/\nhello editor\nline two\n/.test(ed)) fails.push("edit saves file: " + JSON.stringify(ed.slice(-300)));
  if (!/No manual entry|LS|ls /.test(ed)) fails.push("man shows something");
  await ty("ln -s /tmp /home/user/lnk; realpath lnk/../x; realpath -m /a/b/../c; readlink -f lnk; readlink lnk; realpath -e /nonexistent; echo rc=$?"); await w(1200);
  await ty("passwd user"); await w(600); await ty("hunter2"); await w(300); await ty("hunter2"); await w(800);
  await ty("echo '%sudo ALL=(ALL) ALL' > /etc/sudoers; su user"); await w(1500);
  await ty("sudo id"); await w(800); await ty("wrong"); await w(1500); await ty("hunter2"); await w(1500);
  await ty("exit"); await w(800);
  await ty("echo '%sudo ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers; echo restored"); await w(800);
  const pw = await text(p);
  if (!/\n\/x\n\/a\/c\n\/tmp\n\/tmp\n/.test(pw) || !/realpath: \/nonexistent: No such file/.test(pw) || !/rc=1/.test(pw)) fails.push("realpath/readlink: " + JSON.stringify(pw.slice(-900)));
  if (!/password updated successfully/.test(pw) || !/\[sudo\] password for user: /.test(pw) || !/Sorry, try again\./.test(pw) || !/uid=0\(root\)/.test(pw.slice(pw.lastIndexOf("Sorry, try again."))) || /hunter2\n/.test(pw.replace(/passwd user\n/, "")) && /\nhunter2/.test(pw)) fails.push("passwd + sudo prompt: " + JSON.stringify(pw.slice(-900)));
  await ty("trap 'echo got-usr1' USR1; kill -USR1 $$; trap 'echo got-int' INT; echo bg-started"); await w(1200);
  await ty("sleep 31"); await w(600); await p.keyboard.press("Control+z"); await w(900);
  await ty("bg; echo bgdone"); await w(800);
  const tr = await text(p);
  if (!/\ngot-usr1\n/.test(tr)) fails.push("trap on real signal USR1: " + JSON.stringify(tr.slice(-600)));
  if (!/\[\d+\]\+? sleep 30 & sleep 31 &/.test(tr) && !/\[\d+\]\+? .*sleep.* &\n/.test(tr)) fails.push("bg prints job line: " + JSON.stringify(tr.slice(-600)));
  await ty("pkill sleep; trap - INT USR1"); await w(800);
  await ty("sleep 77 & sleep 78 &"); await w(600);
  await ty("ps | head -3; pgrep -x sleep | wc -l; pkill -f 'sleep 77'; sleep 0.5; pgrep -f 'sleep 77' || echo gone77; echo hi > in.txt; nohup echo nohup-ok; cat nohup.out; pkill sleep"); await w(2500);
  const ps = await text(p);
  if (!/PID TTY\s+TIME CMD/.test(ps) || !/\n\d+\n/.test(ps) || !/\ngone77\n/.test(ps) || !/nohup: ignoring input and appending output to 'nohup.out'/.test(ps) || !/\nnohup-ok\n/.test(ps)) fails.push("ps/pgrep/pkill/nohup: " + JSON.stringify(ps.slice(-500)));
  await p.keyboard.type("echo tabtest /tm"); await p.keyboard.press("Tab"); await w(500); await p.keyboard.press("Enter"); await w(800);
  await p.keyboard.type("echo zzz"); await p.keyboard.press("Control+r"); await p.keyboard.type("tabt"); await w(300); await p.keyboard.press("Enter"); await w(800);
  await p.keyboard.type("echo $PW"); await p.keyboard.press("Tab"); await w(500); await p.keyboard.press("Enter"); await w(800);
  const lt = await text(p);
  if ((lt.match(/\ntabtest \/tmp\/\n/g) || []).length !== 2) fails.push("tab completes path; ctrl-r runs history match");
  await ty("printf '\\033[?1049h\\033[?1000h\\033[?1006h\\033[?2004h\\033[5;5H'; cat -v; printf '\\033[?1049l'"); await w(1200);
  const ab = await p.locator("#alt").boundingBox() || (console.log("DBG", JSON.stringify((await text(p)).slice(-700))), {x:0,y:0});
  await p.mouse.click(ab.x + 100, ab.y + 60); await w(400);
  await p.keyboard.press("Enter"); await w(500);
  a = await alt();
  if (!/\^\[\[<0;\d+;\d+M/.test(a.text)) fails.push("mouse click reported in SGR mode: " + JSON.stringify(a.text.slice(0, 200)));
  await p.keyboard.press("Control+d"); await w(800);
  await p.keyboard.press("Control+Alt+t"); await w(2500);
  await ty("echo second-tab; tty"); await w(800);
  const t2 = await p.evaluate(() => [...document.querySelectorAll(".term")].map((t) => ({ on: t.classList.contains("on"), text: t.innerText })));
  if (t2.length !== 2 || !t2[1].on || t2[0].on) fails.push("new tab created and focused");
  if (!/\nsecond-tab\n\/dev\/tty2\n/.test(t2[1].text)) fails.push("second tab runs its own shell and tty");
  if (t2[0].text.includes("second-tab")) fails.push("tab output isolated");
  await ty("sleep 30 &"); await w(500);
  await p.keyboard.press("Alt+1"); await w(500);
  await ty("jobs; echo tab1-jobs-done"); await w(800);
  const t3 = await p.evaluate(() => [...document.querySelectorAll(".term")].map((t) => t.innerText));
  if (/sleep 30/.test(t3[0].split("tab1-jobs-done").slice(-2)[0].split("jobs; echo tab1")[1] || "")) fails.push("bg job leaked across tabs");
  await p.keyboard.press("Alt+2"); await w(300);
  await ty("exit"); await w(1500);
  const t4 = await p.evaluate(() => ({ n: document.querySelectorAll(".term").length, on: document.querySelector(".term.on").id }));
  if (t4.n !== 1 || t4.on !== "term0") fails.push("exit closes tab");
  if (!/\n\/home\/user\n/.test(lt.slice(lt.lastIndexOf("tabtest")))) fails.push("tab completes variable");
  const t = await text(p);
  if (!t.includes("top-done") || !t.includes("Tasks:")) fails.push("top -b batch mode and shell survives");
  if (!t.includes("heartbeat: system is alive")) fails.push("journal captures service output");
  if (!t.includes("Reached target") && !t.includes("Started MavexOS heartbeat")) fails.push("journal has init messages");
  if (!/\nactive\ninactive\nactive\n/.test(t.replace(/\n+/g, "\n"))) fails.push("systemctl start/stop cycle");
  if (!/Shell > brush/.test(t)) fails.push("crabfetch finds shell via /proc/self ppid");
  if (!t.includes("mavex-init")) fails.push("crabfetch names init system");
  if (!/Disk \(\/\) > [0-9.]+ [KMG]?B used of [0-9.]+ [KMG]B/.test(t)) fails.push("crabfetch disk space");
  if (!/Host > \S.* on \S/.test(t)) fails.push("crabfetch host from browser info");
  if (!/Display \(Browser Viewport\) > \d+x\d+/.test(t)) fails.push("crabfetch display");
  if (!/Terminal > mavex-terminal/.test(t)) fails.push("crabfetch terminal");
  if (!/Shell > brush 0\.5\.0/.test(t)) fails.push("crabfetch brush version");
  if ((t.match(/Locale >/g) || []).length !== 1) fails.push("single locale line");
  if (!/typed-input-line\ntyped-input-line\n/.test(t)) fails.push("cat reads tty");
  if (!t.includes("^C") || !t.includes("\nafter-ctrl-c\n")) fails.push("ctrl-c");
  if (!t.includes("\nslow-a\n")) fails.push("pipeline with sleep");
  if (!t.includes("hello SEDOK")) fails.push("sed");
  if (!t.includes("\nq3\n")) fails.push("awk");
  if (!t.includes("\nheredoc-ok\n")) fails.push("heredoc");
  if (!t.includes("\nkibi-ok")) fails.push("kibi (quit via ctrl+] remap, started through an alias)");
  if (!/\bkeys\b/.test(t)) fails.push("etc/mavex/keys missing");
  if (!t.includes("\nwget-body-ok")) fails.push("wget body");
  if (!t.includes("\n1.2.3.4\n")) fails.push("dig +short through mavex-resolved");
  if (!t.includes("dig-status-1")) fails.push("dig full output");
  if (!t.includes("cannot query 9.9.9.9")) fails.push("dig must refuse non-local servers plainly");
  if (!t.includes("resolvconf-1")) fails.push("/etc/resolv.conf");
  if (!t.includes("only root may back up") || !t.includes("bk-rc-1")) fails.push("mavex-backup must refuse non-root");
  if (!t.includes("reply from example.test: seq=2") || !t.includes("2 sent, 2 answered")) fails.push("ping");
  if (!t.includes("\nbashrc-ok")) fails.push("bashrc");
  if (!/\nnetconf-[1-9]/.test(t)) fails.push("network conf file");
  if (!/wget-rc-[1-9]/.test(t)) fails.push("wget cors error exit");
  if (!t.includes("signature ok, key") || !t.includes("installed pk 1.0 [signed]") || !t.includes("\nmxa-ok\n") || !t.includes("removed pk (1 files)") || !t.includes("pk-done")) fails.push("mxa pack/sign/verify + mpkg install/check/remove");
  if (!t.includes("xh-PUT-http://example.test/c-a=b-true")) fails.push("curl shim -> xh -> fetch (method, header, body)");
  if (!t.includes("HTTP/1.1 200")) fails.push("curl -i prints status line");
  if (!t.includes("xh-GET-http://example.test/x-") ) fails.push("xh direct GET");
  if (!t.includes("option --cert is not supported")) fails.push("curl unsupported option message");
  if (!/\nrnd-40\n/.test(t) || !/\nrnd2-7\n/.test(t) || !t.includes("urandom-differs") || !t.includes("urandom-write-ok")) fails.push("/dev/random and /dev/urandom");
  if (!t.includes("zero-zzzzzz") || !/\nzerocount-100000\n/.test(t)) fails.push("/dev/zero");
  if (!t.includes("0000000   h   i  \\n") || !t.includes("0000003") || !t.includes("\n 68 69 0a\n") || !t.includes("\n   0   0   0\n") || !t.includes("od-done")) fails.push("od");
  if (!t.includes("\nh1data\n") || !t.includes("ln-exists-ok") || !t.includes("\nviafd3\n") || !t.includes("link-done")) fails.push("hard links + fd redirection");
  if (!t.includes("listening on /tmp/t.sock") || !t.includes("got: hello there") || !t.includes("reply: HELLO THERE") || !t.includes("usock: Connection refused") || !t.includes("us-done")) fails.push("local stream sockets");
  if (!t.includes("mpkg (mavex-pkg") || !t.includes("mpkg-help-1") || !t.includes("main: 1 packages (unsigned index)") || !t.includes("rpkg 2.0 (main)") || !t.includes("installed rpkg 2.0 [unsigned] from main") || !t.includes("\nrepo-pkg-ok\n") || !t.includes("repo-done")) fails.push("mpkg --version/-h + mxa index + mpkg update/search/install-by-name from a file:// repo");
  if (webRepo && (!t.includes("web: 1 packages (unsigned index)") || !t.includes("webpkg 3.1 (web)") || !t.includes("installed webpkg 3.1 [unsigned] from web") || !t.includes("\nweb-pkg-ok\n") || !t.includes("web-done"))) fails.push("mpkg update/search/install from an https repo via fetch");
  if (!t.includes("\ntarok\n")) fails.push("tar roundtrip + find | xargs");
  if (!t.includes("< hello world") || !t.includes("> hallo world")) fails.push("diff");
  const need = [["id", "uid=1000(user) gid=1000(user) groups=1000(user),27(sudo)"], ["shadow denied", "cat: /etc/shadow: Permission denied"], ["sudo", "uid=0(root)"], ["crabfetch localip", "Local IP (d0) > 10.1.2.3"], ["wg selftest", "boringtun OK"], ["wg show", "interface: wg0"], ["wg peer", "allowed ips: 10.9.0.0/24"], ["wg localip", "Local IP (wg0) > 10.9.0.2"], ["ip denied", "RTNETLINK answers: Operation not permitted"], ["ip addr", "d0               UNKNOWN"], ["ip route", "10.1.2.0/24 dev d0 proto kernel scope link src 10.1.2.3"], ["sudo -i", "root@mavex:~#"], ["uname", "\n0.0.50\n"], ["hostname", "\nmavex\n"], ["history", "  1  id"], ["su", "root@mavex:/home/user#"], ["pipe", "\nb\n"]];
  for (const [k, v] of need) if (!t.includes(v)) fails.push(k);
  if (process.env.DEBUG_NEED && fails.length) { const i = t.indexOf("wg selftest"); console.log("DEBUG around wg selftest:\n" + (i < 0 ? "(command not on screen) tail=" + t.slice(-600) : t.slice(i - 100, i + 500))); }
  // window surfaces (gfx_*): draw, click, keys, close
  await ty("gfxdemo 64x48 > /tmp/gfx.out &");
  await w(2500);
  const pix = (x, y) => p.evaluate(([x, y]) => { const c = document.querySelector(".mxwin canvas"); return c ? [...c.getContext("2d").getImageData(x, y, 1, 1).data] : null; }, [x, y]);
  const g0 = await pix(63, 0), g1 = await pix(0, 47);
  if (!g0 || Math.abs(g0[0] - 251) > 2 || g0[1] !== 0 || g0[2] !== 128 || g0[3] !== 255 || !g1 || g1[0] !== 0 || Math.abs(g1[1] - 250) > 3) fails.push("gfx window shows the drawn gradient " + JSON.stringify([g0, g1]));
  await p.click(".mxwin canvas", { position: { x: 10, y: 10 } });
  await w(800);
  const hit = await pix(12, 12);
  if (!hit || hit[0] !== 255 || hit[1] !== 255 || hit[2] !== 255) fails.push("gfx redraw after a click " + JSON.stringify(hit));
  await p.keyboard.press("a");
  await w(500);
  await p.keyboard.press("Escape");
  await w(1500);
  if ((await p.evaluate(() => document.querySelectorAll(".mxwin").length)) !== 0) fails.push("gfx window closes when the program exits");
  await p.evaluate(() => document.getElementById("sink").focus());
  await ty("cat /tmp/gfx.out"); await w(800);
  const gt = await text(p);
  for (const need of ["gfxdemo: window 64x48 open", "mouse down x=10 y=10 button=0", "key down code=65 char=97 mods=0", "escape"]) if (!gt.includes(need)) fails.push("gfx event: " + need);
  await ty("seq 1 7000"); await w(3000);
  const sb = await p.evaluate(() => document.getElementById("out").textContent.split("\n").length);
  if (sb > 5200) fails.push("scrollback capped");
  if (errs.length) fails.push("pageerror: " + errs.join("; "));
  console.log(`${fails.length ? "FAIL" : "PASS"} ${name} (brush)`, fails.length ? fails : "");
  if (fails.length) { failed = true; console.log(t.slice(-5000)); }
  await b.close();
}

async function runPersist(name, type) {
  const b = await type.launch();
  const p = await b.newPage();
  const errs = [];
  p.on("pageerror", (e) => errs.push(e.message));
  const fails = [];
  const boot = async () => { await p.goto(base + "#fast"); await p.waitForFunction(() => window.mavexReady, null, { timeout: 10000 }); };
  const ty = async (l) => { await p.keyboard.type(l); await p.keyboard.press("Enter"); };
  const w = (ms) => new Promise((r) => setTimeout(r, ms));
  await boot();
  await ty("echo keepme > ~/keep.txt && mkdir -p ~/d/e && chmod 600 ~/keep.txt && ln -s keep.txt ~/lnk && echo hi > /tmp/gone");
  await ty("printf 'bin\\x00\\xff\\x01' > ~/bin.dat");
  await w(3500);
  await p.reload();
  await p.waitForFunction(() => window.mavexReady, null, { timeout: 10000 });
  await ty("cat ~/keep.txt; stat ~/keep.txt | grep Access; ls -d ~/d/e; readlink ~/lnk; wc -c < ~/bin.dat; cat /tmp/gone; ls /etc/passwd");
  await w(800);
  let t = await text(p);
  if (!t.includes("restored")) fails.push("restore message");
  if (!t.includes("keepme")) fails.push("file persisted");
  if (!t.includes("(0600/")) fails.push("mode persisted");
  if (!t.includes("/home/user/d/e")) fails.push("dir persisted");
  if (!t.includes("keep.txt\n")) fails.push("symlink persisted");
  if (!/\n6\n/.test(t)) fails.push("binary persisted");
  if (!t.includes("cat: /tmp/gone")) fails.push("tmp not persisted");
  await ty("rm ~/keep.txt");
  await w(3500);
  await p.reload();
  await p.waitForFunction(() => window.mavexReady, null, { timeout: 10000 });
  await ty("cat ~/keep.txt");
  await w(500);
  t = await text(p);
  if (!t.includes("cat: /home/user/keep.txt")) fails.push("delete persisted");
  if (errs.length) fails.push("pageerror: " + errs.join("; "));
  console.log(`${fails.length ? "FAIL" : "PASS"} ${name} (persist)`, fails.length ? fails : "");
  if (fails.length) { failed = true; console.log(t.slice(-2000)); }
  await b.close();
}

async function runInit(name, type) {
  const b = await type.launch();
  const p = await b.newPage();
  const errs = [];
  p.on("pageerror", (e) => errs.push(e.message));
  const fails = [];
  const ty = async (l) => { await p.keyboard.type(l); await p.keyboard.press("Enter"); };
  const w = (ms) => new Promise((r) => setTimeout(r, ms));
  await p.goto(base + "#fast");
  await p.waitForFunction(() => window.mavexReady, null, { timeout: 10000 });
  await ty("printf '[Service]\\nType=oneshot\\nUser=user\\nExecStart=/bin/brush -c \"id -un > /tmp/svcuser\"\\n' | sudo tee /etc/systemd/system/whoami.service > /dev/null");
  await ty("sudo systemctl start whoami; sleep 1; cat /tmp/svcuser; rm /tmp/svcuser");
  await w(3000);
  await ty("printf '[Timer]\\nOnActiveSec=1s\\nUnit=whoami.service\\n' | sudo tee /etc/systemd/system/t1.timer > /dev/null; sudo systemctl start t1.timer; sleep 3; sudo systemctl list-timers; echo TIMER; cat /tmp/svcuser");
  await w(6000);
  await ty("echo rebooted > ~/rb; reboot");
  await w(1500);
  const pre = await text(p);
  await ty("sudo reboot");
  await w(6000);
  await p.waitForFunction(() => window.mavexReady, null, { timeout: 10000 });
  await ty("cat ~/rb");
  await w(800);
  const t = pre + (await text(p));
  if (!t.includes("\nuser\n")) fails.push("User= service ran as user");
  if (!t.includes("t1.timer") || !t.includes("whoami.service")) fails.push("list-timers");
  if (!/TIMER\nuser\n/.test(t)) fails.push("timer triggered service");
  if (!t.includes("Access denied")) fails.push("reboot denied for non-root");
  if (!/\nrebooted\n/.test(t)) fails.push("reboot kept ~ after reload");
  if (errs.length) fails.push("pageerror: " + errs.join("; "));
  console.log(`${fails.length ? "FAIL" : "PASS"} ${name} (init)`, fails.length ? fails : "");
  if (fails.length) { failed = true; console.log(t.slice(-2500)); }
  await b.close();
}

for (const [name, type] of [["chromium", chromium], ["firefox", firefox]]) { await run(name, type); await runBrush(name, type); await runPersist(name, type); await runInit(name, type); }
process.exit(failed ? 1 : 0);
