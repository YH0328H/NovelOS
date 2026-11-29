use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use tauri::ipc::{Channel, JavaScriptChannelId};
use tauri::Manager;

const FRAME_LIMIT: u64 = 2 * 1024 * 1024;
const UNAVAILABLE: &str = "IDENTITY_UNAVAILABLE";
pub type Shared = Arc<Mutex<Host>>;

#[cfg(windows)]
#[path = "backend_job.rs"]
mod backend_job;
#[path = "backend_integrity.rs"]
mod integrity;

pub fn synthetic_mode() -> bool {
    cfg!(debug_assertions)
        && cfg!(feature = "custom-protocol")
        && std::env::args().nth(1).as_deref() == Some("--synthetic-identity")
}

struct Launch {
    python: PathBuf,
    backend: PathBuf,
    profile: PathBuf,
}

impl Launch {
    fn resolve(app: &tauri::AppHandle) -> Result<Self, &'static str> {
        if !synthetic_mode() {
            let root = app.path().resource_dir().map_err(|_| UNAVAILABLE)?;
            let root = root.canonicalize().map_err(|_| UNAVAILABLE)?;
            let backend = root.join("backend");
            integrity::verify(
                &backend,
                include_bytes!(concat!(env!("OUT_DIR"), "/backend-manifest.json")),
            )
            .ok_or(UNAVAILABLE)?;
            let python = backend.join("python.exe");
            if !python.is_file()
                || python.canonicalize().ok().as_ref() != Some(&python)
                || !backend.join("novelos_api/desktop_identity.py").is_file()
            {
                return Err(UNAVAILABLE);
            }
            let data = app.path().app_local_data_dir().map_err(|_| UNAVAILABLE)?;
            std::fs::create_dir_all(&data).map_err(|_| UNAVAILABLE)?;
            let profile = data
                .canonicalize()
                .map_err(|_| UNAVAILABLE)?
                .join("identity");
            std::fs::create_dir_all(&profile).map_err(|_| UNAVAILABLE)?;
            if profile.canonicalize().ok().as_ref() != Some(&profile) {
                return Err(UNAVAILABLE);
            }
            return Ok(Self {
                python,
                backend,
                profile,
            });
        }

        let mut args = std::env::args().skip(2);
        let name = args
            .next()
            .filter(|_| args.next().is_none())
            .ok_or(UNAVAILABLE)?;
        if name.len() != 36 || !name.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
            return Err(UNAVAILABLE);
        }
        let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let root = manifest
            .join("../../../.cache")
            .canonicalize()
            .map_err(|_| UNAVAILABLE)?;
        let proposed = root.join(format!("p2-identity-{name}"));
        let profile = proposed.canonicalize().map_err(|_| UNAVAILABLE)?;
        if profile != proposed || !profile.is_dir() {
            return Err(UNAVAILABLE);
        }
        let backend = manifest
            .join("../../backend")
            .canonicalize()
            .map_err(|_| UNAVAILABLE)?;
        Ok(Self {
            python: backend.join(".venv/Scripts/python.exe"),
            backend,
            profile,
        })
    }
}

struct Pipe {
    child: Child,
    input: Option<ChildStdin>,
    replies: mpsc::Receiver<Value>,
    stream_target: Arc<Mutex<Option<Channel<Value>>>>,
    #[cfg(windows)]
    _job: backend_job::BackendJob,
}

impl Pipe {
    fn open(app: &tauri::AppHandle) -> Result<Self, &'static str> {
        let launch = Launch::resolve(app)?;
        #[cfg(windows)]
        let job = backend_job::BackendJob::new().map_err(|_| UNAVAILABLE)?;
        let mut command = Command::new(launch.python);
        command
            .args(["-E", "-s", "-B", "-m", "novelos_api.desktop_identity"])
            .arg(launch.profile)
            .current_dir(launch.backend)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command.spawn().map_err(|_| UNAVAILABLE)?;
        #[cfg(windows)]
        if job.assign(&child).is_err() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(UNAVAILABLE);
        }
        let input = child.stdin.take().expect("configured stdin pipe");
        let output = child.stdout.take().expect("configured stdout pipe");
        let (tx, replies) = mpsc::sync_channel(1);
        let stream_target = Arc::new(Mutex::new(None::<Channel<Value>>));
        let reader_target = Arc::clone(&stream_target);
        std::thread::spawn(move || {
            let mut output = BufReader::new(output);
            loop {
                let mut data = Vec::new();
                match (&mut output)
                    .take(FRAME_LIMIT + 1)
                    .read_until(b'\n', &mut data)
                {
                    Ok(size) if size > 0 && size as u64 <= FRAME_LIMIT && data.ends_with(b"\n") => {
                    }
                    _ => break,
                }
                let Ok(value) = serde_json::from_slice::<Value>(&data) else {
                    break;
                };
                if value.get("stream") == Some(&Value::Bool(true)) {
                    // Only the current invoke's WebView receives streamed content.
                    let channel = reader_target.lock().ok().and_then(|target| target.clone());
                    if let Some(channel) = channel {
                        let _ = channel.send(value);
                    }
                    continue;
                }
                if tx.send(value).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            child,
            input: Some(input),
            replies,
            stream_target,
            #[cfg(windows)]
            _job: job,
        })
    }

    fn call(&mut self, message: Value) -> Result<Value, &'static str> {
        self.call_with_stream(message, None)
    }

    fn call_with_stream(
        &mut self,
        message: Value,
        stream: Option<Channel<Value>>,
    ) -> Result<Value, &'static str> {
        let timeout = match (message["op"].as_str(), message["request"]["op"].as_str()) {
            (Some("begin"), _) => 30,
            (_, Some("backup.create" | "backup.restore" | "project.list")) => 300,
            (_, Some("model.test" | "model.fetchModels" | "model.channelTest")) => 75,
            (_, Some("chat.send" | "director.dispatch")) => 210,
            (_, Some("chat.compact")) => 120,
            _ => 15,
        };
        let input = self.input.as_mut().ok_or(UNAVAILABLE)?;
        let wire = format!("{message}\n");
        if wire.len() as u64 > FRAME_LIMIT {
            return Err("INVALID_REQUEST");
        }
        *self.stream_target.lock().map_err(|_| UNAVAILABLE)? = stream;
        let result = input
            .write_all(wire.as_bytes())
            .map_err(|_| UNAVAILABLE)
            .and_then(|_| {
                self.replies
                    .recv_timeout(Duration::from_secs(timeout))
                    .map_err(|_| UNAVAILABLE)
            });
        *self.stream_target.lock().map_err(|_| UNAVAILABLE)? = None;
        result
    }
}

impl Drop for Pipe {
    fn drop(&mut self) {
        drop(self.input.take());
        for _ in 0..20 {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub struct Host {
    pipe: Option<Pipe>,
    credentials: HashMap<String, String>,
}

impl Host {
    pub fn new() -> Self {
        Self {
            pipe: None,
            credentials: HashMap::new(),
        }
    }

    pub fn forget(&mut self, window: &str) {
        if self.credentials.contains_key(window) {
            let _ = self.request(None, window, "logout");
        }
    }

    fn workspace(
        &mut self,
        window: &str,
        request: Value,
        stream: Option<Channel<Value>>,
    ) -> Result<Value, &'static str> {
        let restores_workspace = request["op"] == "backup.restore";
        let token = self.credentials.get(window).ok_or("SESSION_REQUIRED")?;
        let message =
            json!({"window": window, "op": "workspace", "credential": token, "request": request});
        let result = self
            .pipe
            .as_mut()
            .ok_or(UNAVAILABLE)?
            .call_with_stream(message, stream);
        if result == Err(UNAVAILABLE) {
            self.credentials.clear();
            self.pipe = None;
        }
        let reply = result?;
        if reply["ok"] == true {
            if restores_workspace {
                self.credentials.clear();
            }
            return Ok(reply["data"].clone());
        }
        Err(match reply["error"].as_str() {
            Some("CONFLICT") => "CONFLICT",
            Some("NOT_FOUND") => "NOT_FOUND",
            Some("FORBIDDEN") => "FORBIDDEN",
            Some("INVALID_REQUEST") => "INVALID_REQUEST",
            Some("STORAGE_UNAVAILABLE") => "STORAGE_UNAVAILABLE",
            Some("CONNECTOR_UNAVAILABLE") => "CONNECTOR_UNAVAILABLE",
            Some("CONNECTOR_TOOL_CHANGED") => "CONNECTOR_TOOL_CHANGED",
            Some("CONNECTOR_ALREADY_SUBMITTED") => "CONNECTOR_ALREADY_SUBMITTED",
            Some("MODEL_BUSY") => "MODEL_BUSY",
            Some("MODEL_PREVIEW_CANCELLED") => "MODEL_PREVIEW_CANCELLED",
            Some("MODEL_SHARED_BUDGET") => "MODEL_SHARED_BUDGET",
            Some("WORKFLOW_CAPABILITY_RESTRICTED") => "WORKFLOW_CAPABILITY_RESTRICTED",
            Some("AGENT_DEFINITION_CHANGED") => "AGENT_DEFINITION_CHANGED",
            Some("MODEL_AUTHORIZATION_CHANGED") => "MODEL_AUTHORIZATION_CHANGED",
            Some("MODEL_UNAVAILABLE") => "MODEL_UNAVAILABLE",
            Some("MODEL_AUTH") => "MODEL_AUTH",
            Some("MODEL_RATE_LIMIT") => "MODEL_RATE_LIMIT",
            Some("MODEL_OUTPUT_TRUNCATED") => "MODEL_OUTPUT_TRUNCATED",
            Some("MODEL_INVALID_RESPONSE") => "MODEL_INVALID_RESPONSE",
            Some("MODEL_EVIDENCE_MISMATCH") => "MODEL_EVIDENCE_MISMATCH",
            Some("MODEL_REMOTE_DISABLED") => "MODEL_REMOTE_DISABLED",
            Some("MODEL_LOCAL_UNREACHABLE") => "MODEL_LOCAL_UNREACHABLE",
            Some("MODEL_LOCAL_NOT_INSTALLED") => "MODEL_LOCAL_NOT_INSTALLED",
            Some("MODEL_LOCAL_CONTEXT_REQUIRED") => "MODEL_LOCAL_CONTEXT_REQUIRED",
            Some("CONTINUITY_INPUT_LIMIT") => "CONTINUITY_INPUT_LIMIT",
            Some("WORKFLOW_QUALITY") => "WORKFLOW_QUALITY",
            Some("WORKFLOW_SOURCE_CHANGED") => "WORKFLOW_SOURCE_CHANGED",
            Some("WORKFLOW_CONTEXT_LIMIT") => "WORKFLOW_CONTEXT_LIMIT",
            Some("KNOWLEDGE_PACK_NO_VERIFIED_SOURCES") => "KNOWLEDGE_PACK_NO_VERIFIED_SOURCES",
            Some("WORKFLOW_KNOWLEDGE_PACK_EMPTY") => "WORKFLOW_KNOWLEDGE_PACK_EMPTY",
            _ => {
                if let Some(removed) = self.credentials.remove(window) {
                    let logout = json!({"window": window, "op": "logout", "credential": removed});
                    let revoke_ok = self
                        .pipe
                        .as_mut()
                        .and_then(|pipe| pipe.call(logout).ok())
                        .is_some();
                    if !revoke_ok {
                        self.credentials.clear();
                        self.pipe = None;
                    }
                }
                "SESSION_REJECTED"
            }
        })
    }

    fn request(
        &mut self,
        app: Option<&tauri::AppHandle>,
        window: &str,
        action: &str,
    ) -> Result<Value, &'static str> {
        let credential = self.credentials.get(window);
        let op = match (action, credential) {
            ("begin", None) => "begin",
            ("begin" | "status", Some(_)) => "status",
            ("renew", Some(_)) => "renew",
            ("logout", Some(_)) => "logout",
            ("status" | "logout", None) => return Ok(json!({"active": false, "expiresIn": 0})),
            ("renew", None) => return Err("SESSION_REQUIRED"),
            _ => return Err("IDENTITY_ACTION_DENIED"),
        };
        let mut message = json!({"window": window, "op": op});
        if let Some(token) = credential {
            message["credential"] = json!(token);
        }
        if self.pipe.is_none() && op == "begin" {
            self.pipe = Some(Pipe::open(app.ok_or(UNAVAILABLE)?)?);
        }
        let result = self.pipe.as_mut().ok_or(UNAVAILABLE)?.call(message);
        if result.is_err() {
            self.credentials.clear();
            self.pipe = None;
        }
        let reply = result?;
        if reply["ok"] != true {
            self.credentials.remove(window);
            return Err("SESSION_REJECTED");
        }
        if op == "logout" {
            self.credentials.remove(window);
        }
        if op == "begin" || op == "renew" {
            let token = reply["credential"].as_str().ok_or(UNAVAILABLE)?;
            self.credentials.insert(window.into(), token.into());
        }
        Ok(json!({"active": op != "logout", "expiresIn": reply["ttl"].as_u64().unwrap_or(0)}))
    }
}

#[tauri::command]
pub async fn desktop_identity(
    webview: tauri::WebviewWindow,
    state: tauri::State<'_, Shared>,
    action: String,
    request: Option<Value>,
    stream: Option<String>,
) -> Result<Value, &'static str> {
    let url = webview.url().map_err(|_| "IDENTITY_ORIGIN_DENIED")?;
    if !cfg!(feature = "custom-protocol")
        || url.scheme() != "http"
        || url.host_str() != Some("tauri.localhost")
        || url.port().is_some()
    {
        return Err("IDENTITY_ORIGIN_DENIED");
    }
    let label = webview.label().to_owned();
    let app = webview.app_handle().clone();
    let stream = match stream {
        Some(id)
            if action == "workspace"
                && matches!(
                    request.as_ref().and_then(|value| value["op"].as_str()),
                    Some("chat.send" | "director.dispatch")
                ) =>
        {
            let id = id
                .parse::<JavaScriptChannelId>()
                .map_err(|_| "INVALID_REQUEST")?;
            Some(id.channel_on(webview.as_ref().clone()))
        }
        Some(_) => return Err("INVALID_REQUEST"),
        None => None,
    };
    let shared = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut host = shared.lock().map_err(|_| UNAVAILABLE)?;
        match (action.as_str(), request) {
            ("workspace", Some(request)) => host.workspace(&label, request, stream),
            ("workspace", None) | (_, Some(_)) => Err("INVALID_REQUEST"),
            (_, None) => host.request(Some(&app), &label, &action),
        }
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}
