//! Optional access from a phone on the same network. Off by default, HTTPS only, and every
//! device is paired with a one-time code and then allowed by hand on this computer.
use crate::{agents, drivers, flow, store::*, vault};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{Read, Write},
    net::{IpAddr, TcpListener, TcpStream, UdpSocket},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{channel, Sender},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

const PAGE: &str = include_str!("../assets/remote.html");
struct Server {
    stop: Arc<AtomicBool>,
    addr: String,
    print: String,
}
struct Code {
    code: String,
    until: i64,
    tries: u8,
}
static SERVER: Mutex<Option<Server>> = Mutex::new(None);
static CODE: Mutex<Option<Code>> = Mutex::new(None);
static ASKS: Mutex<Option<HashMap<String, (String, Sender<bool>)>>> = Mutex::new(None);
static OPEN: AtomicUsize = AtomicUsize::new(0);

/// This computer's address on the local network. Nothing is sent to find it.
pub fn lan_ip() -> Option<IpAddr> {
    let s = UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("192.0.2.1:9").ok()?;
    s.local_addr().ok().map(|a| a.ip()).filter(|i| !i.is_loopback() && !i.is_unspecified())
}
/// A certificate made on this computer. Its private key is kept in the system's credential store.
fn identity(ip: &str) -> Res<(Vec<u8>, Vec<u8>)> {
    let f = core().data.join("remote-cert.json");
    if let (Ok(v), Some(k)) = (read_json(&f), secret_get("remote-key")) {
        use base64::Engine;
        if st(&v, "ip") == ip && v["until"].as_i64().unwrap_or(0) > now() + 86_400_000 {
            if let (Ok(c), Ok(k)) = (B64.decode(st(&v, "cert")), B64.decode(k)) {
                // A key that belongs to another certificate, say after the data folder was replaced, is made anew.
                if rcgen::KeyPair::try_from(&k[..]).is_ok_and(|p| B64.encode(p.public_key_raw()) == st(&v, "key")) {
                    return Ok((c, k));
                }
            }
        }
    }
    use base64::Engine;
    use chrono::{Datelike, Local};
    let e = |e: rcgen::Error| e.to_string();
    let mut p = rcgen::CertificateParams::new(vec![ip.to_string(), "localhost".into()]).map_err(e)?;
    let d = Local::now().date_naive() - chrono::Duration::days(1);
    let end = d + chrono::Duration::days(390);
    p.not_before = rcgen::date_time_ymd(d.year(), d.month() as u8, d.day() as u8);
    p.not_after = rcgen::date_time_ymd(end.year(), end.month() as u8, end.day() as u8);
    p.distinguished_name.push(rcgen::DnType::CommonName, "Switchyard on this computer");
    let key = rcgen::KeyPair::generate().map_err(e)?;
    let cert = p.self_signed(&key).map_err(e)?;
    let (c, k) = (cert.der().to_vec(), key.serialize_der());
    secret_set("remote-key", &B64.encode(&k))?;
    write_json(&f, &json!({ "ip": ip, "until": now() + 389 * 86_400_000, "cert": B64.encode(&c), "key": B64.encode(key.public_key_raw()) }))?;
    Ok((c, k))
}
fn devices() -> Vec<Value> {
    with_json("devices.json", json!([]), |v| v.as_array().cloned().unwrap_or_default()).unwrap_or_default()
}
pub fn status() -> Value {
    let s = SERVER.lock().unwrap();
    let d: Vec<Value> = devices().into_iter().map(|d| json!({ "id": d["id"], "name": d["name"], "added": d["added"], "seen": d["seen"] })).collect();
    let asks: Vec<Value> = ASKS.lock().unwrap().iter().flatten().map(|(id, a)| json!({ "id": id, "name": a.0 })).collect();
    json!({ "on": s.is_some(), "address": s.as_ref().map(|s| &s.addr), "print": s.as_ref().map(|s| &s.print), "devices": d, "asks": asks })
}
#[allow(deprecated)] // The classic key exchange is enough for a phone on the same network.
pub fn start() -> Res {
    if SERVER.lock().unwrap().is_some() {
        return Ok(status());
    }
    let port = core().get("/remote/port").as_u64().filter(|p| (1024..65536).contains(p)).unwrap_or(4747) as u16;
    // Automated tests stay on this computer, so they never open a port to the network.
    let quiet = std::env::var_os("SWITCHYARD_QUIET").is_some();
    let ip = if quiet { "127.0.0.1".into() } else { lan_ip().ok_or("This computer is not on a network")?.to_string() };
    let (cert, key) = identity(&ip)?;
    let print = hex(ring::digest::digest(&ring::digest::SHA256, &cert).as_ref());
    let cfg = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .with_no_client_auth()
        .with_single_cert(vec![CertificateDer::from(cert)], PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key)))
        .map_err(|e| e.to_string())?;
    let l = TcpListener::bind((if quiet { "127.0.0.1" } else { "0.0.0.0" }, port)).map_err(|e| format!("Port {port} can't be used: {e}"))?;
    let (cfg, stop) = (Arc::new(cfg), Arc::new(AtomicBool::new(false)));
    *SERVER.lock().unwrap() = Some(Server { stop: stop.clone(), addr: format!("https://{ip}:{port}"), print });
    std::thread::spawn(move || {
        for s in l.incoming() {
            if stop.load(Ordering::SeqCst) {
                return;
            }
            let Ok(s) = s else { continue };
            let Ok(a) = s.peer_addr() else { continue };
            if !local(a.ip()) || OPEN.load(Ordering::SeqCst) >= 32 {
                continue;
            }
            OPEN.fetch_add(1, Ordering::SeqCst);
            let cfg = cfg.clone();
            std::thread::spawn(move || {
                let _ = serve(s, cfg, a.ip());
                OPEN.fetch_sub(1, Ordering::SeqCst);
            });
        }
    });
    core().emit("remote", json!({}));
    Ok(status())
}
/// Only private network addresses are answered, even if a router forwards the port.
fn local(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => a.is_private() || a.is_loopback() || a.is_link_local(),
        IpAddr::V6(a) => a.is_loopback() || (a.segments()[0] & 0xfe00) == 0xfc00 || (a.segments()[0] & 0xffc0) == 0xfe80,
    }
}
pub fn stop() {
    if let Some(s) = SERVER.lock().unwrap().take() {
        s.stop.store(true, Ordering::SeqCst);
        // Wakes the listener so it can end.
        if let Some(p) = s.addr.rsplit(':').next().and_then(|p| p.parse::<u16>().ok()) {
            let _ = TcpStream::connect_timeout(&([127, 0, 0, 1], p).into(), Duration::from_millis(300));
        }
    }
    *CODE.lock().unwrap() = None;
    core().bump();
    core().emit("remote", json!({}));
}
pub fn pair_code() -> Res {
    let addr = SERVER.lock().unwrap().as_ref().map(|s| s.addr.clone()).ok_or("Turn remote access on first")?;
    let code = rand_hex(5).to_uppercase();
    *CODE.lock().unwrap() = Some(Code { code: code.clone(), until: now() + 300_000, tries: 0 });
    let url = format!("{addr}/#pair={code}");
    let svg = qrcode::QrCode::new(url.as_bytes()).map_err(|e| e.to_string())?.render::<qrcode::render::svg::Color>().min_dimensions(220, 220).quiet_zone(true).build();
    Ok(json!({ "code": code, "url": url, "svg": svg, "until": now() + 300_000 }))
}
pub fn allow(id: &str, ok: bool) -> Res<()> {
    let a = ASKS.lock().unwrap().as_mut().and_then(|m| m.remove(id)).ok_or("That request has expired")?;
    a.1.send(ok).map_err(|_| "That request has expired".into())
}
pub fn revoke(id: &str) -> Res<()> {
    with_json("devices.json", json!([]), |v| v.as_array_mut().unwrap().retain(|d| st(d, "id") != id))?;
    core().emit("remote", json!({}));
    Ok(())
}
fn pair(b: &Value) -> Res {
    {
        let mut g = CODE.lock().unwrap();
        let c = g.as_mut().filter(|c| c.until > now()).ok_or("This code has expired. Make a new one on the computer.")?;
        c.tries += 1;
        let right = same(&sha(st(b, "code").trim()), &sha(&c.code));
        if !right {
            if c.tries >= 5 {
                *g = None;
            }
            return Err("That code is not right".into());
        }
        *g = None; // one use
    }
    let name = clip(&vault::clean_name(st(b, "name")), 40);
    let (id, (tx, rx)) = (rand_hex(6), channel());
    ASKS.lock().unwrap().get_or_insert_with(HashMap::new).insert(id.clone(), (name.clone(), tx));
    core().emit("remote", json!({ "ask": { "id": id, "name": name } }));
    notify("ask", "A phone wants to connect", &name, "remote", false);
    let ok = rx.recv_timeout(Duration::from_secs(90)).unwrap_or(false);
    ASKS.lock().unwrap().as_mut().map(|m| m.remove(&id));
    core().emit("remote", json!({}));
    if !ok {
        return Err("The computer did not allow this".into());
    }
    let token = rand_hex(32);
    with_json("devices.json", json!([]), |v| v.as_array_mut().unwrap().push(json!({ "id": id, "name": name, "hash": sha(&token), "added": now(), "seen": now() })))?;
    core().emit("remote", json!({}));
    Ok(json!({ "token": token }))
}
fn device(token: &str) -> Option<String> {
    let h = sha(token);
    let d = devices().into_iter().find(|d| same(st(d, "hash"), &h))?;
    if now() - d["seen"].as_i64().unwrap_or(0) > 60_000 {
        let _ = with_json("devices.json", json!([]), |v| {
            if let Some(x) = v.as_array_mut().unwrap().iter_mut().find(|x| x["id"] == d["id"]) {
                x["seen"] = json!(now());
            }
        });
    }
    Some(st(&d, "name").into())
}

fn serve(s: TcpStream, cfg: Arc<rustls::ServerConfig>, _ip: IpAddr) -> Res<()> {
    let e = |e: std::io::Error| e.to_string();
    s.set_read_timeout(Some(Duration::from_secs(10))).map_err(e)?;
    s.set_write_timeout(Some(Duration::from_secs(20))).map_err(e)?;
    let c = rustls::ServerConnection::new(cfg).map_err(|e| e.to_string())?;
    let mut t = rustls::StreamOwned::new(c, s);
    let (mut b, mut k) = (Vec::new(), [0u8; 4096]);
    let began = Instant::now();
    let head = loop {
        let n = t.read(&mut k).map_err(e)?;
        if n == 0 || b.len() > 16_384 || began.elapsed() > Duration::from_secs(15) {
            return Err("bad request".into());
        }
        b.extend_from_slice(&k[..n]);
        if let Some(i) = b.windows(4).position(|w| w == b"\r\n\r\n") {
            break i;
        }
    };
    let h = String::from_utf8_lossy(&b[..head]).to_string();
    let mut lines = h.lines();
    let mut first = lines.next().unwrap_or("").split(' ');
    let (method, url) = (first.next().unwrap_or("").to_string(), first.next().unwrap_or("/").to_string());
    let hd: HashMap<String, String> = lines.filter_map(|l| l.split_once(':')).map(|(a, b)| (a.trim().to_lowercase(), b.trim().to_string())).collect();
    let len = hd.get("content-length").and_then(|l| l.parse::<usize>().ok()).unwrap_or(0);
    let mut body = b[head + 4..].to_vec();
    if len > 300_000 {
        return reply(&mut t, 413, "application/json", "{}");
    }
    while body.len() < len {
        let n = t.read(&mut k).map_err(e)?;
        if n == 0 || began.elapsed() > Duration::from_secs(30) {
            return Err("cut off".into());
        }
        body.extend_from_slice(&k[..n]);
    }
    if method == "GET" && !url.starts_with("/api/") {
        return if url == "/" { reply(&mut t, 200, "text/html; charset=utf-8", PAGE) } else { reply(&mut t, 404, "text/plain", "Not found") };
    }
    if method != "POST" {
        return reply(&mut t, 405, "application/json", "{}");
    }
    let v: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    let r = if url == "/api/pair" {
        pair(&v)
    } else {
        match hd.get("authorization").and_then(|a| a.strip_prefix("Bearer ")).and_then(device) {
            Some(d) => api(&url, &v, &d),
            None => {
                std::thread::sleep(Duration::from_millis(400));
                return reply(&mut t, 401, "application/json", "{\"error\":\"Pair this phone again\"}");
            }
        }
    };
    match r {
        Ok(v) => reply(&mut t, 200, "application/json", &v.to_string()),
        Err(e) => reply(&mut t, 400, "application/json", &json!({ "error": e }).to_string()),
    }
}
fn reply(t: &mut impl Write, code: u16, kind: &str, body: &str) -> Res<()> {
    let csp = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    write!(t, "HTTP/1.1 {code} X\r\ncontent-type: {kind}\r\ncontent-length: {}\r\ncontent-security-policy: {csp}\r\nx-content-type-options: nosniff\r\nreferrer-policy: no-referrer\r\ncache-control: no-store\r\nconnection: close\r\n\r\n{body}", body.len()).and_then(|_| t.flush()).map_err(|e| e.to_string())
}
/// Everything a phone can do. There is no terminal, file, settings or delete access here.
fn api(url: &str, v: &Value, who: &str) -> Res {
    let chat = || -> Res<Arc<agents::Chat>> {
        let p = need(v, "p")?;
        if vault::kind(p) != "chat" {
            return Err("Not a chat".into());
        }
        agents::get(p)
    };
    let wait = || {
        let since = v["since"].as_u64().unwrap_or(0);
        let mut left = 25;
        // Short slices, so a removed device or a stopped server is noticed.
        while left > 0 && SERVER.lock().unwrap().is_some() && core().wait_rev(since, 1000) <= since {
            left -= 1;
        }
        core().rev()
    };
    match url {
        "/api/state" => {
            let rev = wait();
            let inbox = with_json("inbox.json", json!([]), |v| v.as_array().map(|a| a.iter().take(30).cloned().collect::<Vec<_>>())).ok().flatten();
            let chats: Vec<Value> = agents::list().into_iter().take(80).map(|c| json!({ "p": c["p"], "provider": c["provider"], "status": c["status"], "state": c["state"], "peek": c["peek"], "pending": c["pending"], "last": c["last"] })).collect();
            Ok(json!({ "rev": rev, "chats": chats, "approvals": flow::waiting(), "inbox": inbox }))
        }
        "/api/chat" => {
            let c = chat()?;
            let rev = wait();
            let m = c.messages();
            let cut = |m: &Value| json!({ "id": m["id"], "role": m["role"], "name": m["name"], "text": if st(m, "role") == "event" { Some(st(m, "text").to_string()) } else { agents::say(m).map(|t| clip(&t, 12_000)) }, "error": m["error"], "ts": m["ts"], "tools": m["blocks"].as_array().map(|b| b.iter().filter(|b| b["t"] == "tool").count()), "files": m["files"] });
            let l = c.live_value();
            Ok(json!({ "rev": rev, "title": c.title(), "provider": c.m("provider"), "mode": c.mode(), "messages": m[m.len().saturating_sub(40)..].iter().map(cut).collect::<Vec<_>>(), "status": l["status"], "pending": l["pending"], "now": c.writing() }))
        }
        "/api/send" => {
            let c = chat()?;
            if c.mode() == "full" {
                return Err("This chat has full access, so it only takes messages on the computer.".into());
            }
            c.send(agents::Prompt { text: need(v, "text")?.into(), from: who.into(), ..Default::default() }).map(|_| json!({}))
        }
        "/api/stop" => { chat()?.stop(); Ok(json!({})) }
        "/api/answer" => {
            // “Always” is a lasting choice, so it can only be made on the computer.
            chat()?.answer(need(v, "id")?, json!({ "ok": v["ok"] == true, "text": v["text"], "answers": v["answers"] })).map(|_| json!({}))
        }
        "/api/new" => {
            let t = need(v, "text")?;
            let p = agents::new_chat("", &clip(t.lines().next().unwrap_or("From my phone"), 48), &json!({ "permission": "ask", "provider": st(v, "provider") }))?;
            agents::get(&p)?.send(agents::Prompt { text: t.into(), from: who.into(), ..Default::default() })?;
            Ok(json!({ "p": p }))
        }
        "/api/providers" => Ok(json!(drivers::detect().into_iter().filter(|p| p["ready"] == true).map(|p| json!({ "id": p["id"], "name": p["name"] })).collect::<Vec<_>>())),
        "/api/approve" => flow::approve(need(v, "flow")?, need(v, "node")?, v["ok"] == true).map(|_| json!({})),
        "/api/note" => vault::create("", need(v, "title")?, ".md", st(v, "text")).map(|p| json!({ "p": p })),
        _ => Err("Unknown request".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_private_addresses() {
        for ok in ["192.168.1.5", "10.0.0.2", "172.16.3.1", "127.0.0.1", "fe80::1", "fd00::1"] {
            assert!(local(ok.parse().unwrap()), "{ok}");
        }
        for no in ["8.8.8.8", "172.32.0.1", "2001:db8::1"] {
            assert!(!local(no.parse().unwrap()), "{no}");
        }
    }
}
