//! One running Quartz at a time. The first instance listens on a loopback TCP port and says where in
//! `<config dir>/instance.json` (`{"port": N, "token": "...", "pid": N}`); a second launch reads that
//! file, connects, hands over its arguments and exits. It works the same on Windows and elsewhere, needs
//! no named mutex, and a file left by a crashed instance is simply found dead (the connection is
//! refused) and replaced.
//!
//! The wire: the line `quartz-instance 1 <token>`, then the payload (one line of JSON, at most 64 KiB),
//! then the answer `ok` from the listener. The token is random per instance and only in the lock file,
//! which is in the user's own config folder: another account on the machine cannot use the port.
//! If two instances start in the very same moment both may come up; the one that wrote the lock file
//! last receives later launches.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::Arc;
use std::time::Duration;

pub const MAX_MESSAGE: usize = 64 * 1024;
const HEADER: &str = "quartz-instance 1";
const IO_TIMEOUT: Duration = Duration::from_secs(2);

pub fn lock_path(dir: &Path) -> PathBuf {
    dir.join("instance.json")
}

/// What is sent: header with the token, a newline, the payload, a newline.
pub fn encode(token: &str, payload: &str) -> Result<String, String> {
    if payload.contains('\n') || payload.contains('\r') {
        return Err("the message must be a single line".into());
    }
    if payload.len() > MAX_MESSAGE {
        return Err("the message is too long".into());
    }
    Ok(format!("{HEADER} {token}\n{payload}\n"))
}

/// The token and the payload of what `encode` made; an error for anything else.
pub fn decode(data: &str) -> Result<(String, String), String> {
    let mut lines = data.splitn(2, '\n');
    let head = lines.next().unwrap_or("");
    let rest = lines.next().ok_or("no message after the header")?;
    let token = head.strip_prefix(HEADER).and_then(|t| t.strip_prefix(' ')).ok_or("not a Quartz message")?;
    if token.is_empty() || token.contains(' ') {
        return Err("bad token".into());
    }
    let payload = rest.strip_suffix('\n').ok_or("the message is not complete")?;
    let payload = payload.strip_suffix('\r').unwrap_or(payload);
    if payload.contains('\n') {
        return Err("more than one line".into());
    }
    Ok((token.to_string(), payload.to_string()))
}

pub fn lock_json(port: u16, token: &str, pid: u32) -> String {
    format!("{{\"port\":{port},\"token\":\"{token}\",\"pid\":{pid}}}")
}

pub fn parse_lock(text: &str) -> Option<(u16, String)> {
    let doc: serde_json::Value = serde_json::from_str(text).ok()?;
    let port = u16::try_from(doc.get("port")?.as_u64()?).ok()?;
    let token = doc.get("token")?.as_str()?.to_string();
    (port != 0 && !token.is_empty()).then_some((port, token))
}

fn random_token() -> String {
    let state = RandomState::new();
    let mut out = String::new();
    for salt in 0..2u64 {
        let mut h = state.build_hasher();
        h.write_u64(salt);
        h.write_u32(std::process::id());
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out
}

/// Hands `payload` to the instance that is running (the one the lock file in `dir` names). True when it
/// took it; false when there is none (no file, a dead port, a wrong answer).
pub fn forward(dir: &Path, payload: &str) -> bool {
    let Ok(text) = std::fs::read_to_string(lock_path(dir)) else { return false };
    let Some((port, token)) = parse_lock(&text) else { return false };
    let Ok(message) = encode(&token, payload) else { return false };
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(800)) else { return false };
    let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
    if stream.write_all(message.as_bytes()).is_err() || stream.flush().is_err() {
        return false;
    }
    let mut answer = String::new();
    BufReader::new(stream).take(16).read_line(&mut answer).is_ok() && answer.trim() == "ok"
}

/// The listening side. Dropping it stops the thread and removes the lock file (if it is still ours).
pub struct Listener {
    pub messages: Receiver<String>,
    lock: PathBuf,
    token: String,
    port: u16,
    stop: Arc<AtomicBool>,
}

pub fn listen(dir: &Path) -> Result<Listener, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("cannot create `{}`: {e}", dir.display()))?;
    let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|e| format!("cannot listen on the loopback: {e}"))?;
    let port = socket.local_addr().map_err(|e| e.to_string())?.port();
    let token = random_token();
    let lock = lock_path(dir);
    let tmp = dir.join("instance.json.tmp");
    std::fs::write(&tmp, lock_json(port, &token, std::process::id()))
        .and_then(|_| std::fs::rename(&tmp, &lock))
        .map_err(|e| format!("cannot write `{}`: {e}", lock.display()))?;
    let (tx, messages) = mpsc::channel();
    let stop = Arc::new(AtomicBool::new(false));
    let (stop_flag, expect) = (stop.clone(), token.clone());
    std::thread::Builder::new()
        .name("quartz-instance".into())
        .spawn(move || {
            for stream in socket.incoming() {
                if stop_flag.load(Ordering::SeqCst) {
                    return;
                }
                let Ok(mut stream) = stream else { continue };
                let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
                let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
                let mut data = String::new();
                // Two lines at most; the limit keeps a stray client from filling memory.
                let read = BufReader::new(&stream).take(MAX_MESSAGE as u64 + 256);
                let mut read = read;
                let mut buf = String::new();
                for _ in 0..2 {
                    buf.clear();
                    if read.read_line(&mut buf).unwrap_or(0) == 0 {
                        break;
                    }
                    data.push_str(&buf);
                }
                match decode(&data) {
                    Ok((token, payload)) if token == expect => {
                        if tx.send(payload).is_err() {
                            return;
                        }
                        let _ = stream.write_all(b"ok\n");
                    }
                    _ => {
                        let _ = stream.write_all(b"no\n");
                    }
                }
            }
        })
        .map_err(|e| format!("cannot start the listener thread: {e}"))?;
    Ok(Listener { messages, lock, token, port, stop })
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // Wake the accept call so the thread ends.
        let _ = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, self.port)), Duration::from_millis(200));
        let ours = std::fs::read_to_string(&self.lock).ok().and_then(|t| parse_lock(&t)).is_some_and(|(_, t)| t == self.token);
        if ours {
            let _ = std::fs::remove_file(&self.lock);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_decode_roundtrip() {
        let m = encode("abc123", r#"{"actions":[{"kind":"show"}]}"#).unwrap();
        assert_eq!(m, "quartz-instance 1 abc123\n{\"actions\":[{\"kind\":\"show\"}]}\n");
        assert_eq!(decode(&m).unwrap(), ("abc123".to_string(), r#"{"actions":[{"kind":"show"}]}"#.to_string()));
        assert_eq!(decode("quartz-instance 1 t\r\n{}\r\n").unwrap().1, "{}");
    }

    #[test]
    fn bad_messages() {
        assert!(encode("t", "two\nlines").is_err());
        assert!(encode("t", &"x".repeat(MAX_MESSAGE + 1)).is_err());
        assert!(decode("hello\n{}\n").is_err());
        assert!(decode("quartz-instance 1 \n{}\n").is_err());
        assert!(decode("quartz-instance 1 t\n{}").is_err(), "no end of line");
        assert!(decode("quartz-instance 1 t").is_err());
        assert!(decode("quartz-instance 2 t\n{}\n").is_err());
    }

    #[test]
    fn lock_file_text() {
        assert_eq!(parse_lock(&lock_json(4242, "tok", 7)), Some((4242, "tok".to_string())));
        assert_eq!(parse_lock("{}"), None);
        assert_eq!(parse_lock("garbage"), None);
        assert_eq!(parse_lock(r#"{"port":0,"token":"t"}"#), None);
        assert_eq!(parse_lock(r#"{"port":99999,"token":"t"}"#), None);
    }

    #[test]
    fn a_second_launch_reaches_the_first() {
        let dir = std::env::temp_dir().join(format!("quartz-instance-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(!forward(&dir, "{}"), "nobody listens yet");
        let l = listen(&dir).unwrap();
        assert!(forward(&dir, r#"{"actions":[{"kind":"capture"}]}"#));
        assert!(forward(&dir, r#"{"n":2}"#));
        assert_eq!(l.messages.recv_timeout(Duration::from_secs(2)).unwrap(), r#"{"actions":[{"kind":"capture"}]}"#);
        assert_eq!(l.messages.recv_timeout(Duration::from_secs(2)).unwrap(), r#"{"n":2}"#);
        // A wrong token is refused.
        let (port, _) = parse_lock(&std::fs::read_to_string(lock_path(&dir)).unwrap()).unwrap();
        let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        s.write_all(encode("wrong", "{}").unwrap().as_bytes()).unwrap();
        let mut answer = String::new();
        BufReader::new(s).read_line(&mut answer).unwrap();
        assert_eq!(answer.trim(), "no");
        assert!(l.messages.recv_timeout(Duration::from_millis(200)).is_err());
        drop(l);
        assert!(!lock_path(&dir).exists(), "the lock file goes with the instance");
        assert!(!forward(&dir, "{}"));
        // A stale file (nobody behind the port) is not an instance.
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(lock_path(&dir), lock_json(9, "dead", 1)).unwrap();
        assert!(!forward(&dir, "{}"));
        let l2 = listen(&dir).unwrap();
        assert!(forward(&dir, "{}"));
        drop(l2);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
