//! Finding the service and talking to it: `GET …/ping` and `POST …/handshake` before a verb, the wait for a service that is still starting (the lock file of the run directory says whether its process lives), and one call of the HTTP API `/v1` on the unix socket.
//! The service words every refusal; the client prints what it is given.

use crate::config::Project;
use crate::http;
use crate::node;
use serde_json::{json, Map, Value};
use std::fs;
use std::thread::sleep;
use std::time::{Duration, Instant};

/// The protocol this client is written against: the one number it carries of its own identity. The rest of the identity a handshake takes (the graphs, the stored shape, the operations) comes from the Node bundle beside this binary (`facts`).
pub const PROTOCOL: u64 = 5;

const API: &str = "v1";
/// The header that carries the caller's directory on a verb's call over the unix socket (the service reads it for the wording of a refusal of a path of a projection).
const CALLER_DIRECTORY_HEADER: &str = "X-Aperas-Caller-Directory";
const PING_TIMEOUT: Duration = Duration::from_millis(300);
const DEFAULT_READY_TIMEOUT_MS: u64 = 180_000;
const STILL_STARTING_NOTE_MS: u64 = 10_000;
const READY_POLL_MS: u64 = 100;

extern "C" {
    fn kill(pid: i32, sig: i32) -> i32;
}

fn is_process_alive(pid: i64) -> bool {
    if pid <= 0 {
        return false;
    }
    // SAFETY: signal 0 only checks that the process exists.
    if unsafe { kill(pid as i32, 0) } == 0 {
        return true;
    }
    // EPERM: it exists and is another user's
    std::io::Error::last_os_error().raw_os_error() == Some(1)
}

fn read_lock(project: &Project) -> Option<Value> {
    let v: Value = serde_json::from_str(&fs::read_to_string(project.run_dir.join("apeironngn.lock")).ok()?).ok()?;
    v.is_object().then_some(v)
}

fn api_path(project: &Project, rest: &str) -> String {
    format!("/{API}/projects/{}/{rest}", http::segment(&project.project_id))
}

fn socket_of(project: &Project) -> std::path::PathBuf {
    project.run_dir.join("apeironngn.sock")
}

fn parsed(answer: &http::Answer) -> Value {
    serde_json::from_slice(&answer.body).unwrap_or(Value::Null)
}

fn error_text(body: &Value, status: u16) -> String {
    body.get("error").and_then(|e| e.get("message")).and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| format!("the service answered {status}"))
}

/// What the service says of itself (`GET …/ping`): `Ok(Some(identity))` when it answers, `Ok(None)` when nothing does (none, or one too busy or too young to), `Err` when one answers and refuses.
fn ping(project: &Project) -> Result<Option<Value>, String> {
    let Ok(answer) = http::call(&socket_of(project), "GET", &api_path(project, "ping"), None, Some(PING_TIMEOUT)) else { return Ok(None) };
    if answer.status == 503 {
        return Ok(None); // the service is starting
    }
    let body = parsed(&answer);
    if answer.status != 200 || body.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(format!("the service in {} refused the ping: {}", project.run_dir.display(), error_text(&body, answer.status)));
    }
    Ok(body.get("result").cloned())
}

const CACHE_FILE: &str = "client-identity.json";

/// The three facts a handshake carries besides the project id and the protocol (`pairs`, `storedShape`, `ops`), as `aperas service status --client-identity` of the Node bundle beside this binary prints them.
fn facts_from_node() -> Result<Value, String> {
    #[cfg(test)]
    if let Some(fake) = tests::FAKE_NODE.with(|f| f.borrow().clone()) {
        tests::NODE_RUNS.with(|n| n.set(n.get() + 1));
        return fake;
    }
    let text = node::run_capture("node", &node::bundle(), &["service".into(), "status".into(), "--client-identity".into()])?;
    let facts: Value = serde_json::from_str(text.trim()).map_err(|_| "[aperas] Node printed no JSON for the identity of this client.".to_string())?;
    if facts.get("pairs").is_some_and(Value::is_array) && facts.get("storedShape").is_some() && facts.get("ops").is_some_and(Value::is_array) {
        Ok(facts)
    } else {
        Err("[aperas] Node printed an identity of this client without its pairs, stored shape and operations.".to_string())
    }
}

/// The key of the cache: the process and the start time of the service the lock names, so that another service (a restart) is another key.
fn cache_key(project: &Project) -> Option<(i64, String)> {
    let lock = read_lock(project)?;
    Some((lock.get("pid").and_then(Value::as_i64)?, lock.get("startedAt").and_then(Value::as_str)?.to_string()))
}

/// The facts of the handshake: from the cache file of the run directory when it is of the service now running, else from Node, which are then cached under that service's key (a write that fails is no failure: the next call asks Node again).
fn facts(project: &Project) -> Result<Value, String> {
    let key = cache_key(project);
    let file = project.run_dir.join(CACHE_FILE);
    if let (Some((pid, started)), Some(cached)) = (&key, fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok())) {
        if cached.get("pid").and_then(Value::as_i64) == Some(*pid) && cached.get("startedAt").and_then(Value::as_str) == Some(started.as_str()) {
            if let Some(f) = cached.get("facts").filter(|f| f.is_object()) {
                return Ok(f.clone());
            }
        }
    }
    let facts = facts_from_node()?;
    if let Some((pid, started)) = key {
        let tmp = project.run_dir.join(format!("{CACHE_FILE}.{}", std::process::id()));
        let entry = json!({ "pid": pid, "startedAt": started, "facts": facts });
        if fs::write(&tmp, entry.to_string()).is_ok() && fs::rename(&tmp, &file).is_err() {
            let _ = fs::remove_file(&tmp);
        }
    }
    Ok(facts)
}

/// Drops the cache: after a refusal, and before a command that may start or restart the service.
pub fn drop_cache(project: &Project) {
    let _ = fs::remove_file(project.run_dir.join(CACHE_FILE));
}

/// The handshake: the project id of this command, its protocol, and the three facts from `facts`. `Err` carries the service's reason for a refusal, and a refusal drops the cache.
fn handshake(project: &Project) -> Result<(), String> {
    let facts = facts(project)?;
    let body = json!({
        "projectId": project.project_id,
        "pairs": facts["pairs"],
        "protocol": PROTOCOL,
        "storedShape": facts["storedShape"],
        "ops": facts["ops"],
    });
    let answer = http::call(&socket_of(project), "POST", &api_path(project, "handshake"), Some(&body.to_string()), None).map_err(|e| format!("the service did not answer the handshake: {e}"))?;
    let parsed = parsed(&answer);
    if answer.status != 200 || parsed.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(error_text(&parsed, answer.status));
    }
    let result = parsed.get("result").unwrap_or(&Value::Null);
    match result.get("status").and_then(Value::as_str) {
        Some("ready") => Ok(()),
        Some("refused") => {
            drop_cache(project);
            Err(result.get("reason").and_then(Value::as_str).unwrap_or("the service refused this command").to_string())
        }
        _ => Err("the service answered the handshake with neither ready nor refused".to_string()),
    }
}

/// One ping and, when the service answers, its handshake: `Ok(true)` ready, `Ok(false)` no answer.
fn ready(project: &Project) -> Result<bool, String> {
    match ping(project)? {
        Some(_) => handshake(project).map(|()| true),
        None => Ok(false),
    }
}

fn ready_timeout_ms() -> u64 {
    match std::env::var("APERAS_READY_TIMEOUT_MS").ok().and_then(|v| v.trim().parse::<f64>().ok()) {
        Some(n) if n.is_finite() && n > 0.0 => n as u64,
        _ => DEFAULT_READY_TIMEOUT_MS,
    }
}

/// Polls while the process the lock names lives, saying every ten seconds that the service is still starting, for `APERAS_READY_TIMEOUT_MS` (default 180 s) at most.
fn wait_for_ready(project: &Project) -> Result<(), String> {
    let started = Instant::now();
    let timeout_ms = ready_timeout_ms();
    let mut next_note = STILL_STARTING_NOTE_MS;
    let status_of = |l: &Value| l.get("status").and_then(Value::as_str).unwrap_or("").to_string();
    let pid_of = |l: &Value| l.get("pid").and_then(Value::as_i64).unwrap_or(0);
    let mut last: Option<Value> = None;
    loop {
        if ready(project)? {
            return Ok(());
        }
        let before = last.take();
        last = read_lock(project);
        let Some(lock) = last.as_ref() else {
            if let Some(b) = before.as_ref().filter(|b| status_of(b) == "ready") {
                return Err(format!("ApeironNgn service (process {}) stopped while it was not answering. Start one with: aperas service start", pid_of(b)));
            }
            return Err("ApeironNgn service ended without becoming ready (see service.log in the run directory)".to_string());
        };
        if !is_process_alive(pid_of(lock)) {
            if status_of(lock) == "ready" {
                return Err(format!("ApeironNgn service (process {}) stopped while it was not answering. Start one with: aperas service start", pid_of(lock)));
            }
            return Err(format!("ApeironNgn service process {} died before it was ready (see service.log in the run directory)", pid_of(lock)));
        }
        let elapsed = started.elapsed().as_millis() as u64;
        if elapsed >= timeout_ms {
            break;
        }
        if elapsed >= next_note {
            let secs = (elapsed as f64 / 1000.0).round() as u64;
            if status_of(lock) == "ready" {
                eprintln!("[aperas service] The service (process {}) is running but busy; still waiting for it to answer ({secs} s)...", pid_of(lock));
            } else {
                eprintln!("[aperas service] Still starting (process {}, {secs} s)...", pid_of(lock));
            }
            next_note += STILL_STARTING_NOTE_MS;
        }
        sleep(Duration::from_millis(READY_POLL_MS));
    }
    let lock = last.unwrap_or(Value::Null);
    let secs = (timeout_ms as f64 / 1000.0 * 10.0).round() / 10.0;
    if status_of(&lock) == "ready" {
        return Err(format!("ApeironNgn service (process {}) is running but busy: it did not answer in {secs} s. It is left running, and it is not stopped; run the command again once it is free, or set APERAS_READY_TIMEOUT_MS (milliseconds) for a longer wait.", pid_of(&lock)));
    }
    Err(format!("ApeironNgn service did not become ready in time: it is still not ready after {secs} s (process {} lives, the lock says \"{}\"). It is left running; try again once it is up, see service.log in the run directory, or set APERAS_READY_TIMEOUT_MS (milliseconds) for a longer wait.", pid_of(&lock), status_of(&lock)))
}

/// One ping and its handshake; a lock whose process lives is waited for, and no lock is no service.
pub fn ensure_running(project: &Project) -> Result<(), String> {
    if ready(project)? {
        return Ok(());
    }
    if read_lock(project).is_some_and(|l| is_process_alive(l.get("pid").and_then(Value::as_i64).unwrap_or(0))) {
        return wait_for_ready(project);
    }
    Err("No ApeironNgn service running. Start one with: aperas service start".to_string())
}

/// What the service answered to a call that asked for ready-made lines.
pub struct Answer {
    pub lines: Vec<String>,
    pub err_lines: Vec<String>,
    pub exit: i32,
    /// The lines to print when the question the answer ends in is answered no.
    pub after_no: Option<Vec<String>>,
    /// The file `project` leaves to the caller: its path, its text and the lines to print after it is written.
    pub write: Option<(String, String, Vec<String>)>,
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default()
}

/// One call of `route` of the project (`POST /v1/projects/<id>/<route>`) with `render: true`. `Err` is the message of an error answer, as the service words it.
pub fn call(project: &Project, route: &str, mut body: Map<String, Value>) -> Result<Answer, String> {
    body.insert("render".into(), Value::Bool(true));
    // The directory the command was called from goes along as a header, so that the service can name the address of a file of a projection that an argument points at; it is no field of the request.
    let caller = crate::config::caller_directory().0.to_string_lossy().into_owned();
    let headers: Vec<(&str, &str)> = if caller.contains(['\r', '\n']) { vec![] } else { vec![(CALLER_DIRECTORY_HEADER, caller.as_str())] };
    let answer = http::call_with_headers(&socket_of(project), "POST", &api_path(project, route), Some(&Value::Object(body).to_string()), None, &headers).map_err(|e| format!("the service did not answer: {e}"))?;
    let body = serde_json::from_slice::<Value>(&answer.body).map_err(|_| format!("the service answered {} with a body that is no JSON", answer.status))?;
    if body.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(error_text(&body, answer.status));
    }
    let write = body.get("write").filter(|w| w.is_object()).map(|w| {
        let s = |k: &str| w.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        (s("file"), s("markdown"), strings(w.get("afterWrite")))
    });
    Ok(Answer {
        lines: strings(body.get("lines")),
        err_lines: strings(body.get("errLines")),
        exit: body.get("exit").and_then(Value::as_i64).unwrap_or(0) as i32,
        after_no: body.get("afterNo").filter(|a| a.is_array()).map(|a| strings(Some(a))),
        write,
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::os::unix::net::UnixListener;
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};
    use std::cell::{Cell, RefCell};

    thread_local! {
        /// What the Node bundle is taken to print in these tests (none: the real one), and how many times it was asked.
        pub(super) static FAKE_NODE: RefCell<Option<Result<Value, String>>> = const { RefCell::new(None) };
        pub(super) static NODE_RUNS: Cell<u32> = const { Cell::new(0) };
    }

    fn node_prints(facts: Result<Value, String>) {
        FAKE_NODE.with(|f| *f.borrow_mut() = Some(facts));
        NODE_RUNS.with(|n| n.set(0));
    }

    fn node_facts() -> Result<Value, String> {
        Ok(json!({ "pairs": [{ "apeiron": "/a", "artifacts": "/b" }], "storedShape": 2, "ops": ["ping", "flush"] }))
    }

    fn lock(project: &Project, pid: u32, started: &str) {
        fs::write(project.run_dir.join("apeironngn.lock"), format!(r#"{{"pid":{pid},"startedAt":"{started}","status":"ready"}}"#)).unwrap();
    }

    /// A service that answers each request with the next of `answers` as `(status, body)` and records the request lines and bodies it was sent.
    pub(crate) fn fake(tag: &str, answers: Vec<(u16, String)>) -> (Project, Arc<Mutex<Vec<String>>>) {
        let dir: PathBuf = std::env::temp_dir().join(format!("aperas-client-svc-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let listener = UnixListener::bind(dir.join("apeironngn.sock")).unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for (status, body) in answers {
                let Ok((mut s, _)) = listener.accept() else { return };
                // the whole request: the head, and the body its Content-Length says
                let mut got: Vec<u8> = Vec::new();
                let mut chunk = [0u8; 4096];
                loop {
                    let text = String::from_utf8_lossy(&got).into_owned();
                    if let Some((head, body)) = text.split_once("\r\n\r\n") {
                        let want = head.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").and_then(|v| v.trim().parse::<usize>().ok())).unwrap_or(0);
                        if body.len() >= want {
                            break;
                        }
                    }
                    match s.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => got.extend_from_slice(&chunk[..n]),
                    }
                }
                log.lock().unwrap().push(String::from_utf8_lossy(&got).into_owned());
                let _ = write!(s, "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
        });
        (Project { project_id: "p.x".into(), run_dir: dir }, seen)
    }

    const IDENTITY: &str = r#"{"ok":true,"result":{"projectId":"p.x","pairs":[{"apeiron":"/a","artifacts":"/b"}],"protocol":5,"storedShape":2,"ops":["ping","flush"]}}"#;

    #[test]
    fn a_service_that_answers_ready_is_used() {
        node_prints(node_facts());
        let (project, seen) = fake("ready", vec![(200, IDENTITY.into()), (200, r#"{"ok":true,"result":{"status":"ready"}}"#.into())]);
        assert_eq!(ensure_running(&project), Ok(()));
        let seen = seen.lock().unwrap();
        assert!(seen[0].starts_with("GET /v1/projects/p.x/ping "));
        assert!(seen[1].starts_with("POST /v1/projects/p.x/handshake "));
        let sent: Value = serde_json::from_str(seen[1].split("\r\n\r\n").nth(1).unwrap()).unwrap();
        assert_eq!(sent, json!({ "projectId": "p.x", "pairs": [{ "apeiron": "/a", "artifacts": "/b" }], "protocol": 5, "storedShape": 2, "ops": ["ping", "flush"] }));
        let _ = fs::remove_dir_all(&project.run_dir);
    }

    #[test]
    fn a_refusal_is_the_reason_the_service_gives() {
        node_prints(node_facts());
        let (project, _) = fake("refused", vec![(200, IDENTITY.into()), (200, r#"{"ok":true,"result":{"status":"refused","kind":"stale","reason":"the caller speaks protocol 4"}}"#.into())]);
        assert_eq!(ensure_running(&project), Err("the caller speaks protocol 4".to_string()));
        let _ = fs::remove_dir_all(&project.run_dir);
    }

    fn answers_ready() -> Vec<(u16, String)> {
        vec![(200, IDENTITY.into()), (200, r#"{"ok":true,"result":{"status":"ready"}}"#.into())]
    }

    #[test]
    fn a_cache_of_the_same_service_is_used_and_node_is_not_run() {
        node_prints(node_facts());
        let (project, _) = fake("hit", [answers_ready(), answers_ready()].concat());
        lock(&project, 4242, "2026-01-01T00:00:00Z");
        assert_eq!(ensure_running(&project), Ok(()));
        assert_eq!(NODE_RUNS.with(Cell::get), 1);
        assert!(project.run_dir.join(CACHE_FILE).exists());
        assert_eq!(ensure_running(&project), Ok(()));
        assert_eq!(NODE_RUNS.with(Cell::get), 1, "the second call came from the cache");
        let _ = fs::remove_dir_all(&project.run_dir);
    }

    #[test]
    fn another_start_of_the_service_asks_node_again() {
        node_prints(node_facts());
        let (project, _) = fake("miss", [answers_ready(), answers_ready(), answers_ready()].concat());
        lock(&project, 4242, "2026-01-01T00:00:00Z");
        assert_eq!(ensure_running(&project), Ok(()));
        lock(&project, 4242, "2026-01-02T00:00:00Z"); // restarted: the same pid, another start time
        assert_eq!(ensure_running(&project), Ok(()));
        lock(&project, 4343, "2026-01-02T00:00:00Z"); // another process
        assert_eq!(ensure_running(&project), Ok(()));
        assert_eq!(NODE_RUNS.with(Cell::get), 3);
        let _ = fs::remove_dir_all(&project.run_dir);
    }

    #[test]
    fn a_refusal_drops_the_cache() {
        node_prints(node_facts());
        let refused = (200, r#"{"ok":true,"result":{"status":"refused","kind":"stale","reason":"old code"}}"#.to_string());
        let (project, _) = fake("drop", vec![(200, IDENTITY.into()), refused]);
        lock(&project, 4242, "2026-01-01T00:00:00Z");
        fs::write(project.run_dir.join(CACHE_FILE), json!({ "pid": 4242, "startedAt": "2026-01-01T00:00:00Z", "facts": node_facts().unwrap() }).to_string()).unwrap();
        assert_eq!(ensure_running(&project), Err("old code".to_string()));
        assert_eq!(NODE_RUNS.with(Cell::get), 0, "the cache was used for the refused call");
        assert!(!project.run_dir.join(CACHE_FILE).exists());
        let _ = fs::remove_dir_all(&project.run_dir);
    }

    #[test]
    fn node_that_cannot_say_the_identity_is_its_message_and_no_cache() {
        node_prints(Err("[aperas] Node boom".to_string()));
        let (project, _) = fake("boom", vec![(200, IDENTITY.into())]);
        lock(&project, 4242, "2026-01-01T00:00:00Z");
        assert_eq!(ensure_running(&project), Err("[aperas] Node boom".to_string()));
        assert!(!project.run_dir.join(CACHE_FILE).exists());
        let _ = fs::remove_dir_all(&project.run_dir);
    }

    #[test]
    fn a_project_the_service_does_not_serve_is_refused_at_the_ping() {
        let (project, _) = fake("mismatch", vec![(404, r#"{"ok":false,"error":{"code":"project_mismatch","message":"This service serves project q.y, not p.x."}}"#.into())]);
        let err = ensure_running(&project).unwrap_err();
        assert!(err.ends_with("refused the ping: This service serves project q.y, not p.x."), "{err}");
        let _ = fs::remove_dir_all(&project.run_dir);
    }

    #[test]
    fn a_service_that_is_starting_is_waited_for() {
        let starting = (503, r#"{"ok":false,"error":{"code":"starting","message":"The service is starting; try again."}}"#.to_string());
        node_prints(node_facts());
        let (project, seen) = fake("starting", vec![starting.clone(), starting, (200, IDENTITY.into()), (200, r#"{"ok":true,"result":{"status":"ready"}}"#.into())]);
        fs::write(project.run_dir.join("apeironngn.lock"), format!(r#"{{"pid":{},"status":"starting"}}"#, std::process::id())).unwrap();
        assert_eq!(ensure_running(&project), Ok(()));
        assert_eq!(seen.lock().unwrap().len(), 4);
        let _ = fs::remove_dir_all(&project.run_dir);
    }

    #[test]
    fn no_socket_and_no_lock_is_no_service() {
        let dir = std::env::temp_dir().join(format!("aperas-client-svc-none-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let project = Project { project_id: "p.x".into(), run_dir: dir.clone() };
        assert_eq!(ensure_running(&project), Err("No ApeironNgn service running. Start one with: aperas service start".to_string()));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_lock_of_a_dead_process_is_no_service() {
        let dir = std::env::temp_dir().join(format!("aperas-client-svc-dead-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("apeironngn.lock"), r#"{"pid":999999999,"status":"ready"}"#).unwrap();
        let project = Project { project_id: "p.x".into(), run_dir: dir.clone() };
        assert_eq!(ensure_running(&project), Err("No ApeironNgn service running. Start one with: aperas service start".to_string()));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_rendered_answer_is_read_and_an_error_answer_is_its_message() {
        let rendered = r#"{"ok":true,"lines":["a","b"],"errLines":["w"],"exit":1,"afterNo":["no"],"write":{"file":"/f","markdown":"m","afterWrite":["done"]}}"#;
        let (project, seen) = fake("render", vec![(200, rendered.into()), (422, r#"{"ok":false,"error":{"code":"refused","message":"nothing there"}}"#.into())]);
        let a = call(&project, "tree", Map::new()).unwrap();
        assert_eq!((a.lines, a.err_lines, a.exit, a.after_no), (vec!["a".to_string(), "b".into()], vec!["w".to_string()], 1, Some(vec!["no".to_string()])));
        assert_eq!(a.write, Some(("/f".to_string(), "m".to_string(), vec!["done".to_string()])));
        assert!(seen.lock().unwrap()[0].ends_with(r#"{"render":true}"#));
        assert_eq!(call(&project, "tree", Map::new()).err(), Some("nothing there".to_string()));
        let _ = fs::remove_dir_all(&project.run_dir);
    }
}
