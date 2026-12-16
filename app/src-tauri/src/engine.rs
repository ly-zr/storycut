//! Starts and supervises the Python engine (sidecar).
//!
//! The engine is run through `uv`, which on first start downloads a managed Python and installs
//! the locked dependencies into the user's data folder. The engine prints
//! `STORYCUT_ENGINE_READY {"port": N}` on stdout once it accepts connections. It exits by itself
//! when its stdin closes, which also covers the case where this process is killed.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager};

const MAX_RESTARTS: u32 = 3;
const READY_PREFIX: &str = "STORYCUT_ENGINE_READY ";
const STDERR_TAIL: usize = 40;

#[derive(Clone, Serialize, Debug)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum EngineStatus {
    Starting { detail: Option<String> },
    Ready { port: u16, token: String },
    Error { detail: String },
}

struct Inner {
    status: EngineStatus,
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    stopping: bool,
}

pub struct EngineManager {
    token: String,
    inner: Arc<Mutex<Inner>>,
}

impl EngineManager {
    pub fn new() -> Self {
        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        Self {
            token,
            inner: Arc::new(Mutex::new(Inner {
                status: EngineStatus::Starting { detail: None },
                child: None,
                stdin: None,
                stopping: false,
            })),
        }
    }

    fn set_status(&self, status: EngineStatus) {
        self.inner.lock().unwrap().status = status;
    }
}

#[tauri::command]
pub fn engine_status(state: tauri::State<'_, EngineManager>) -> EngineStatus {
    state.inner.lock().unwrap().status.clone()
}

/// Paths and environment for launching the engine.
struct LaunchPlan {
    uv: PathBuf,
    engine_dir: PathBuf,
    data_dir: PathBuf,
    ffmpeg_dir: Option<PathBuf>,
    release: bool,
}

fn resolve_plan(app: &AppHandle) -> Result<LaunchPlan, String> {
    let local_data = app.path().local_data_dir().map_err(|e| e.to_string())?;
    let data_dir = local_data.join("StoryCut");
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .ok_or("cannot locate the executable folder")?;
    let uv_name = if cfg!(windows) { "uv.exe" } else { "uv" };
    let bundled_uv = exe_dir.join(uv_name);

    if cfg!(debug_assertions) {
        // Development: run the engine from the repository with the developer's uv.
        let engine_dir = std::env::var_os("STORYCUT_ENGINE_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../engine"));
        let uv = if bundled_uv.is_file() {
            bundled_uv
        } else {
            PathBuf::from(uv_name)
        };
        return Ok(LaunchPlan {
            uv,
            engine_dir: dunce::canonicalize(&engine_dir)
                .map_err(|e| format!("engine folder {}: {e}", engine_dir.display()))?,
            data_dir,
            ffmpeg_dir: None,
            release: false,
        });
    }

    let resources = app.path().resource_dir().map_err(|e| e.to_string())?;
    let resources = dunce::simplified(&resources).to_path_buf();
    // FFmpeg is not bundled (ADR 0097): the installer puts it into the data folder once, so
    // updates do not ship it again. Installs from before 0.10.2 still have it in resources.
    let ffmpeg_exe = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    let ffmpeg_dir = [data_dir.join("ffmpeg"), resources.join("ffmpeg")]
        .into_iter()
        .find(|dir| dir.join(ffmpeg_exe).is_file());
    Ok(LaunchPlan {
        uv: bundled_uv,
        engine_dir: resources.join("engine"),
        data_dir,
        ffmpeg_dir,
        release: true,
    })
}

/// The python.org Python 3.12 install (signed by the PSF), if present. `STORYCUT_PYTHON`
/// overrides the search.
fn signed_system_python() -> Option<PathBuf> {
    if let Some(custom) = std::env::var_os("STORYCUT_PYTHON") {
        let path = PathBuf::from(custom);
        return path.is_file().then_some(path);
    }
    if !cfg!(windows) {
        return None;
    }
    let roots = ["LOCALAPPDATA", "ProgramFiles"]
        .iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from);
    roots
        .flat_map(|root| {
            [
                root.join("Programs").join("Python").join("Python312"),
                root.join("Python312"),
            ]
        })
        .map(|dir| dir.join("python.exe"))
        .find(|exe| exe.is_file())
}

fn build_command(plan: &LaunchPlan, token: &str) -> Command {
    let mut cmd = Command::new(&plan.uv);
    cmd.arg("run").arg("--project").arg(&plan.engine_dir);
    if plan.release {
        cmd.args(["--frozen", "--no-dev"]);
        // The install folder is read-only: keep Python, the venv and caches in user data.
        cmd.env("UV_PROJECT_ENVIRONMENT", plan.data_dir.join("venv"))
            .env("UV_PYTHON_INSTALL_DIR", plan.data_dir.join("python"))
            .env("UV_CACHE_DIR", plan.data_dir.join("uv-cache"))
            .env("UV_NO_CONFIG", "1");
        // Windows Smart App Control blocks the unsigned Python builds uv downloads, so prefer
        // the signed python.org interpreter when it is installed.
        match signed_system_python() {
            Some(python) => {
                eprintln!("engine: using system Python {}", python.display());
                cmd.env("UV_PYTHON", python)
                    .env("UV_PYTHON_PREFERENCE", "system");
            }
            None => {
                cmd.env("UV_PYTHON_PREFERENCE", "only-managed");
            }
        }
    }
    cmd.args(["python", "-m", "storycut_engine", "--watch-stdin"])
        .current_dir(&plan.engine_dir)
        .env("PYTHONPATH", &plan.engine_dir)
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONUTF8", "1")
        .env("STORYCUT_TOKEN", token)
        .env("STORYCUT_DATA_DIR", &plan.data_dir)
        .env("STORYCUT_LOG_DIR", plan.data_dir.join("logs"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = &plan.ffmpeg_dir {
        cmd.env("STORYCUT_FFMPEG_DIR", dir);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

pub fn start(app: AppHandle) {
    thread::spawn(move || supervise(app));
}

fn supervise(app: AppHandle) {
    let manager = app.state::<EngineManager>();
    let plan = match resolve_plan(&app) {
        Ok(plan) => plan,
        Err(e) => {
            log::error!("engine: {e}");
            manager.set_status(EngineStatus::Error { detail: e });
            return;
        }
    };
    log::info!(
        "engine: uv={} engine_dir={} data_dir={}",
        plan.uv.display(),
        plan.engine_dir.display(),
        plan.data_dir.display()
    );

    let mut restarts = 0;
    loop {
        let started = Instant::now();
        let tail = run_once(&plan, &manager);
        if manager.inner.lock().unwrap().stopping {
            return;
        }
        // A crash after a long healthy run should not count against the restart limit.
        if started.elapsed() > Duration::from_secs(300) {
            restarts = 0;
        }
        restarts += 1;
        let tail_text = tail.into_iter().collect::<Vec<_>>().join("\n");
        if restarts > MAX_RESTARTS {
            log::error!("engine: giving up after {MAX_RESTARTS} restarts");
            manager.set_status(EngineStatus::Error { detail: tail_text });
            return;
        }
        log::warn!("engine: exited unexpectedly, restarting ({restarts}/{MAX_RESTARTS})");
        manager.set_status(EngineStatus::Starting { detail: None });
        thread::sleep(Duration::from_secs(1));
    }
}

/// Runs the engine until it exits; returns the last lines it wrote to stderr.
fn run_once(plan: &LaunchPlan, manager: &EngineManager) -> VecDeque<String> {
    let tail = Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_TAIL)));
    let mut child = match build_command(plan, &manager.token).spawn() {
        Ok(child) => child,
        Err(e) => {
            let msg = format!("cannot start {}: {e}", plan.uv.display());
            log::error!("engine: {msg}");
            thread::sleep(Duration::from_secs(1));
            return VecDeque::from([msg]);
        }
    };
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    {
        let mut inner = manager.inner.lock().unwrap();
        inner.stdin = child.stdin.take();
        inner.child = Some(child);
    }

    // stderr: forward to our log; while starting, show the latest line (e.g. uv install progress).
    let err_reader = {
        let tail = Arc::clone(&tail);
        let inner = Arc::clone(&manager.inner);
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                log::info!("[engine] {line}");
                let mut t = tail.lock().unwrap();
                if t.len() == STDERR_TAIL {
                    t.pop_front();
                }
                t.push_back(line.clone());
                drop(t);
                let mut guard = inner.lock().unwrap();
                if let EngineStatus::Starting { .. } = guard.status {
                    guard.status = EngineStatus::Starting { detail: Some(line) };
                }
            }
        })
    };

    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        if let Some(json) = line.strip_prefix(READY_PREFIX) {
            match serde_json::from_str::<serde_json::Value>(json)
                .ok()
                .and_then(|v| v.get("port").and_then(|p| p.as_u64()))
            {
                Some(port) => {
                    log::info!("engine: ready on port {port}");
                    manager.set_status(EngineStatus::Ready {
                        port: port as u16,
                        token: manager.token.clone(),
                    });
                }
                None => log::error!("engine: malformed ready line: {line}"),
            }
        } else {
            log::info!("[engine stdout] {line}");
        }
    }
    let _ = err_reader.join();

    let child = manager.inner.lock().unwrap().child.take();
    if let Some(mut child) = child {
        let status = child.wait();
        log::info!("engine: exited with {status:?}");
    }
    let lines = tail.lock().unwrap().clone();
    lines
}

/// Stops the engine: close its stdin (it exits by itself), then kill it if it lingers.
pub fn shutdown(app: &AppHandle) {
    let manager = app.state::<EngineManager>();
    let mut inner = manager.inner.lock().unwrap();
    inner.stopping = true;
    inner.stdin = None;
    if let Some(child) = inner.child.as_mut() {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            thread::sleep(Duration::from_millis(100));
        }
        log::warn!("engine: did not stop in time, killing it");
        let _ = child.kill();
    }
}
