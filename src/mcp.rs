use crate::i18n::{message, tr};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        mpsc,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

const MAX_BYTES: u64 = 4 * 1024 * 1024;
const WAIT: Duration = Duration::from_secs(10);
const MAX_REQUESTS: usize = 8;
const MAX_CLIENTS: usize = 8;
const MAX_ACCEPT_FAILURES: u32 = 100;
struct Pending {
    request: Value,
    expires: Instant,
    taken: bool,
    reply: mpsc::SyncSender<Value>,
}
#[derive(Default)]
pub struct McpState {
    server: Mutex<Option<Server>>,
    pending: Arc<Mutex<HashMap<u64, Pending>>>,
}
struct Server {
    port: u16,
    clients: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
    thread: std::thread::JoinHandle<()>,
}
impl McpState {
    pub fn stop(&self) {
        self.stop_locked(&mut self.server.lock().unwrap());
    }

    fn stop_locked(&self, current: &mut Option<Server>) {
        if let Some(server) = current.take() {
            server.stop.store(true, Ordering::SeqCst);
            let _ = server.thread.join();
        }
        for (_, pending) in self.pending.lock().unwrap().drain() {
            let _ = pending.reply.send(json!({ "error": tr("mcp.closed") }));
        }
    }

    fn status(&self) -> Value {
        let server = self.server.lock().unwrap();
        let Some(server) = server.as_ref().filter(|s| !s.thread.is_finished()) else {
            return json!({ "port": null, "clients": 0, "pending": 0 });
        };
        json!({
            "port": server.port,
            "clients": server.clients.load(Ordering::SeqCst),
            "pending": self.pending.lock().unwrap().len(),
        })
    }
}
fn main_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err(tr("mcp.mainOnly").into());
    }
    Ok(())
}

#[tauri::command]
pub fn mcp_status(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, McpState>,
) -> Result<Value, String> {
    main_window(&window)?;
    Ok(state.status())
}

#[tauri::command]
pub fn mcp_client_script(window: tauri::WebviewWindow) -> Result<String, String> {
    main_window(&window)?;
    let dir = window
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("scripts");
    for file in ["mcp.mjs", "mcp-input.mjs", "mcp-tools.mjs"] {
        if !dir.join(file).is_file() {
            return Err(message("mcp.missingScript", &[("file", &file)]));
        }
    }
    let script = dir.join("mcp.mjs");
    let path = script.to_str().ok_or(tr("mcp.invalidPath"))?;
    // WebView2 resources can have verbatim Windows paths. Node's ESM entry
    // point and client config readers expect ordinary drive or UNC paths.
    #[cfg(windows)]
    if let Some(rest) = path.strip_prefix(r"\\?\") {
        return Ok(match rest.strip_prefix(r"UNC\") {
            Some(share) => format!(r"\\{share}"),
            None => rest.to_owned(),
        });
    }
    Ok(path.to_owned())
}

fn bind_listener(port: u16) -> Result<TcpListener, String> {
    if port == 0 {
        return Err(tr("mcp.portRange").into());
    }
    let listener = TcpListener::bind(("127.0.0.1", port))
        .map_err(|e| message("mcp.portBusy", &[("port", &port), ("error", &e)]))?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    Ok(listener)
}

#[tauri::command]
pub fn set_mcp_enabled(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, McpState>,
    enabled: bool,
    port: Option<u16>,
) -> Result<(), String> {
    main_window(&window)?;
    if !enabled {
        state.stop();
        return Ok(());
    }
    let mut server = state.server.lock().unwrap();
    let port = port.unwrap_or(4174);
    if server
        .as_ref()
        .is_some_and(|s| s.port == port && !s.thread.is_finished())
    {
        return Ok(());
    }
    // Only retire the current session after the replacement port is reserved.
    let listener = bind_listener(port)?;
    state.stop_locked(&mut server);
    let stop = Arc::new(AtomicBool::new(false));
    let server_stop = stop.clone();
    let clients = Arc::new(AtomicUsize::new(0));
    let server_clients = clients.clone();
    let pending = state.pending.clone();
    let app = window.app_handle().clone();
    let thread = std::thread::spawn(move || {
        let active = Arc::new(AtomicUsize::new(0));
        let mut failures = 0;
        while !stop.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((socket, _)) => {
                    failures = 0;
                    if active.load(Ordering::SeqCst)
                        >= MAX_REQUESTS + clients.load(Ordering::SeqCst)
                    {
                        continue;
                    }
                    active.fetch_add(1, Ordering::SeqCst);
                    let (app, pending, stop, active) =
                        (app.clone(), pending.clone(), stop.clone(), active.clone());
                    let clients = clients.clone();
                    std::thread::spawn(move || {
                        serve(socket, &app, &pending, &stop, &clients);
                        active.fetch_sub(1, Ordering::SeqCst);
                    });
                }
                Err(e) => match accept_delay(e.kind(), &mut failures) {
                    Some(delay) => std::thread::sleep(delay),
                    None => break,
                },
            }
        }
        stop.store(true, Ordering::SeqCst);
    });
    *server = Some(Server {
        port,
        clients: server_clients,
        stop: server_stop,
        thread,
    });
    Ok(())
}

/// How long to wait before accepting again, or `None` to end the service.
/// A client that disconnects before it is accepted, or a brief shortage of
/// handles, must not end it. Only failures that never stop count as fatal.
fn accept_delay(error: std::io::ErrorKind, failures: &mut u32) -> Option<Duration> {
    if error == std::io::ErrorKind::WouldBlock {
        *failures = 0;
        return Some(Duration::from_millis(20));
    }
    *failures += 1;
    (*failures < MAX_ACCEPT_FAILURES).then_some(Duration::from_millis(50))
}

fn read_request(socket: &mut TcpStream) -> Result<Value, String> {
    // Windows passes the listener's non-blocking mode on to accepted sockets.
    // Timeouts only wait in blocking mode.
    socket
        .set_nonblocking(false)
        .and_then(|_| socket.set_read_timeout(Some(Duration::from_secs(2))))
        .map_err(|e| e.to_string())?;
    read_message(socket)
}

fn read_message(reader: impl Read) -> Result<Value, String> {
    let mut line = Vec::new();
    // The adapter sends one LF after at most 4 MiB of UTF-8 JSON.
    BufReader::new(reader.take(MAX_BYTES + 1))
        .read_until(b'\n', &mut line)
        .map_err(|e| e.to_string())?;
    if line.last() != Some(&b'\n') {
        return Err(tr("mcp.requestLimit").into());
    }
    let request: Value = serde_json::from_slice(&line).map_err(|e| e.to_string())?;
    if !request.is_object()
        || request["name"].as_str().is_none()
        || !request["arguments"].is_object()
        || request
            .as_object()
            .unwrap()
            .keys()
            .any(|key| !["name", "arguments"].contains(&key.as_str()))
    {
        return Err(tr("mcp.invalidRequest").into());
    }
    Ok(request)
}

// The stdio adapter holds this socket open until its client exits. It grants
// no tool access and never consumes an editor request slot while idle.
fn watch_client(socket: &mut TcpStream, stop: &AtomicBool, clients: &AtomicUsize) {
    if socket
        .set_read_timeout(Some(Duration::from_millis(500)))
        .is_err()
        || clients
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |count| {
                (count < MAX_CLIENTS).then_some(count + 1)
            })
            .is_err()
    {
        return;
    }
    while !stop.load(Ordering::SeqCst) {
        match socket.read(&mut [0]) {
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::TimedOut
                        | std::io::ErrorKind::WouldBlock
                        | std::io::ErrorKind::Interrupted
                ) => {}
            _ => break,
        }
    }
    clients.fetch_sub(1, Ordering::SeqCst);
}

fn serve(
    mut socket: TcpStream,
    app: &tauri::AppHandle,
    pending: &Mutex<HashMap<u64, Pending>>,
    stop: &AtomicBool,
    clients: &AtomicUsize,
) {
    let result = (|| -> Result<Value, String> {
        let request = read_request(&mut socket)?;
        if request["name"] == "client_connected" {
            watch_client(&mut socket, stop, clients);
            return Ok(Value::Null);
        }
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let (reply, receive) = mpsc::sync_channel(1);
        {
            let mut queue = pending.lock().unwrap();
            if stop.load(Ordering::SeqCst) {
                return Err(tr("mcp.closed").into());
            }
            queue.insert(
                id,
                Pending {
                    request,
                    expires: Instant::now() + WAIT,
                    taken: false,
                    reply,
                },
            );
        }
        let sent = app
            .get_webview_window("main")
            .ok_or(tr("mcp.editorClosed"))
            .and_then(|window| {
                window
                    .eval(&format!(
                        "window.dispatchEvent(new CustomEvent('plymotion-mcp', {{detail:{id}}}))"
                    ))
                    .map_err(|_| tr("mcp.notifyFailed"))
            });
        let result = if sent.is_ok() {
            receive
                .recv_timeout(WAIT)
                .map_err(|_| tr("mcp.expired").to_string())
        } else {
            Err(sent.unwrap_err().to_string())
        };
        pending.lock().unwrap().remove(&id);
        result
    })()
    .unwrap_or_else(|error| json!({ "error": error }));
    if result.is_null() {
        return;
    }
    let _ = socket.set_write_timeout(Some(Duration::from_secs(2)));
    // Serialize once so large embedded assets and the newline share one write.
    if let Ok(mut bytes) = serde_json::to_vec(&result) {
        bytes.push(b'\n');
        if let Err(error) = socket.write_all(&bytes) {
            eprintln!("{}", message("mcp.responseFailed", &[("error", &error)]));
        }
    }
}

#[tauri::command]
pub fn take_mcp_request(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, McpState>,
    id: u64,
) -> Result<Option<Value>, String> {
    main_window(&window)?;
    let mut pending = state.pending.lock().unwrap();
    let Some(item) = pending.get_mut(&id) else {
        return Ok(None);
    };
    if item.taken || item.expires <= Instant::now() {
        return Ok(None);
    }
    item.taken = true;
    let remaining = item
        .expires
        .saturating_duration_since(Instant::now())
        .as_millis();
    let deadline = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        + remaining;
    Ok(Some(
        json!({ "id": id, "deadline": deadline as u64, "request": item.request }),
    ))
}

#[tauri::command]
pub fn complete_mcp_request(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, McpState>,
    id: u64,
    response: Value,
) -> Result<(), String> {
    main_window(&window)?;
    if let Some(item) = state.pending.lock().unwrap().remove(&id) {
        let _ = item.reply.send(response);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_listener_refuses_invalid_and_occupied_ports() {
        assert!(bind_listener(0).is_err());
        let busy = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = busy.local_addr().unwrap().port();
        assert!(bind_listener(port).unwrap_err().contains(&port.to_string()));
        drop(busy);
        let listener = bind_listener(port).unwrap();
        assert!(listener.local_addr().unwrap().ip().is_loopback());
    }

    #[test]
    fn only_endless_accept_errors_end_the_service() {
        use std::io::ErrorKind;
        let mut failures = 0;
        for _ in 0..3 {
            for _ in 1..MAX_ACCEPT_FAILURES {
                assert!(accept_delay(ErrorKind::ConnectionReset, &mut failures).is_some());
            }
            // An idle listener proves that it still works.
            assert!(accept_delay(ErrorKind::WouldBlock, &mut failures).is_some());
        }
        for _ in 1..MAX_ACCEPT_FAILURES {
            assert!(accept_delay(ErrorKind::Other, &mut failures).is_some());
        }
        assert_eq!(accept_delay(ErrorKind::Other, &mut failures), None);
    }

    #[test]
    fn requests_wait_for_their_remaining_bytes_even_on_a_non_blocking_socket() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut socket, _) = listener.accept().unwrap();
        // Accepted sockets start out like this on Windows only.
        socket.set_nonblocking(true).unwrap();
        std::thread::scope(|scope| {
            scope.spawn(move || {
                for part in [r#"{"name":"get_project","#, "\"arguments\":{}}\n"] {
                    std::thread::sleep(Duration::from_millis(100));
                    client.write_all(part.as_bytes()).unwrap();
                }
                std::thread::sleep(Duration::from_millis(300));
            });
            assert_eq!(read_request(&mut socket).unwrap()["name"], "get_project");
            // The mode has to last for the idle loop, which reads the same socket.
            socket
                .set_read_timeout(Some(Duration::from_millis(100)))
                .unwrap();
            let start = Instant::now();
            assert!(socket.read(&mut [0]).is_err());
            assert!(start.elapsed() >= Duration::from_millis(80));
        });
    }

    #[test]
    fn idle_client_counts_until_disconnect_or_shutdown() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        for shutdown in [false, true] {
            let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
            let (mut socket, _) = listener.accept().unwrap();
            let stop = AtomicBool::new(false);
            let clients = AtomicUsize::new(0);
            std::thread::scope(|scope| {
                scope.spawn(|| watch_client(&mut socket, &stop, &clients));
                let until = Instant::now() + Duration::from_secs(3);
                while clients.load(Ordering::SeqCst) == 0 && Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(5));
                }
                let connected = clients.load(Ordering::SeqCst);
                if shutdown {
                    stop.store(true, Ordering::SeqCst);
                } else {
                    client.shutdown(std::net::Shutdown::Both).unwrap();
                }
                assert_eq!(connected, 1);
            });
            assert_eq!(clients.load(Ordering::SeqCst), 0);
        }
    }

    #[test]
    fn json_budget_counts_utf8_bytes_excluding_the_newline() {
        let request = r#"{"name":"get_project","arguments":{"label":"中文"}}"#;
        let padding = " ".repeat(MAX_BYTES as usize - request.len());
        let exact = format!("{request}{padding}\n");
        assert_eq!(
            read_message(exact.as_bytes()).unwrap()["name"],
            "get_project"
        );
        let oversized = format!(" {exact}");
        assert!(
            read_message(oversized.as_bytes())
                .unwrap_err()
                .contains("4 MiB")
        );
        assert!(read_message(request.as_bytes()).is_err());
    }
}
