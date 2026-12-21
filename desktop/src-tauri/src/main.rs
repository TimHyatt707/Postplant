// Postplant desktop app: runs the local service (bundled Node + src/) and shows its
// page in a window. Closing the window keeps it in the tray so folder watching carries on (or quits,
// with "closeToTray": false in the settings); Quit in the tray menu stops the service.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::File;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewWindow, WindowEvent};

const PORT: u16 = 8741;

/// The service we started (none when one was already running, e.g. `pnpm start`).
struct Service(Mutex<Option<Child>>);

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show(app)))
        .manage(Service(Mutex::new(None)))
        .setup(|app| {
            tray(app.handle())?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                if let Err(e) = start(&handle) {
                    if let Some(w) = handle.get_webview_window("main") {
                        let msg = serde_json_string(&e);
                        let _ = w.eval(&format!(
                            "document.getElementById('msg').textContent='Couldn\\'t start the clipper.';document.getElementById('err').textContent={msg};"
                        ));
                    }
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing hides to the tray, so the clipper keeps watching folders and recording,
            // unless the settings say the close button quits.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if close_to_tray(window.app_handle()) {
                    let _ = window.hide();
                } else {
                    window.app_handle().exit(0);
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building the app");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            stop_service(app);
        }
    });
}

fn tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Postplant", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().cloned().expect("app icon"))
        .tooltip("Postplant")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// The "closeToTray" setting from the service's config.json (true when it's missing or unreadable).
fn close_to_tray(app: &AppHandle) -> bool {
    let Ok((data, _)) = folders(app) else { return true };
    let Ok(text) = std::fs::read_to_string(data.join("config.json")) else { return true };
    let flat: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    !flat.contains("\"closeToTray\":false")
}

fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Starts the service unless one is already answering, waits for it, then opens its page.
fn start(app: &AppHandle) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("no window")?;
    if !is_postplant() {
        if port_open() {
            return Err(format!("Another program is using port {PORT}. Close it and start Postplant again."));
        }
        spawn_service(app)?;
        let until = Instant::now() + Duration::from_secs(30);
        while !is_postplant() {
            if Instant::now() > until {
                return Err(format!("The service didn't start. Its log: {}", log_path(app)?.display()));
            }
            if let Some(child) = app.state::<Service>().0.lock().unwrap().as_mut() {
                if let Ok(Some(status)) = child.try_wait() {
                    return Err(format!("The service stopped ({status}). Its log: {}", log_path(app)?.display()));
                }
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    }
    open_page(&window)
}

fn open_page(window: &WebviewWindow) -> Result<(), String> {
    let url = Url::parse(&format!("http://127.0.0.1:{PORT}/")).map_err(|e| e.to_string())?;
    window.navigate(url).map_err(|e| e.to_string())
}

fn spawn_service(app: &AppHandle) -> Result<(), String> {
    let dir = plain(app.path().resource_dir().map_err(|e| e.to_string())?.join("service"));
    let node = dir.join("node.exe");
    if !node.exists() {
        return Err(format!("This build has no service at {}", dir.display()));
    }
    let (data, tools) = folders(app)?;
    if portable_dir().is_none() {
        carry_over_old_data(&data);
    }
    std::fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    let log = File::create(log_path(app)?).map_err(|e| e.to_string())?;
    let err = log.try_clone().map_err(|e| e.to_string())?;

    let mut cmd = Command::new(&node);
    cmd.args(["--max-old-space-size=8000", "src/server.ts", "--no-open"])
        .current_dir(&dir)
        .env("DEMOCLIP_DATA", &data)
        .env("DEMOCLIP_TOOLS", &tools)
        .env("DEMOCLIP_PARENT_PID", std::process::id().to_string())
        // For the updater: which download replaces this copy, and the exe to start again.
        .env("DEMOCLIP_APP_KIND", if portable_dir().is_some() { "portable" } else { "installed" })
        .env("DEMOCLIP_APP_EXE", std::env::current_exe().map(plain).unwrap_or_default())
        .env_remove("DEMOCLIP_PORT")
        .stdin(Stdio::null())
        .stdout(log)
        .stderr(err);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let child = cmd.spawn().map_err(|e| format!("Couldn't start {}: {e}", node.display()))?;
    *app.state::<Service>().0.lock().unwrap() = Some(child);
    Ok(())
}

fn stop_service(app: &AppHandle) {
    if let Some(mut child) = app.state::<Service>().0.lock().unwrap().take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn log_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(folders(app)?.0.join("service.log"))
}

/// The portable app has a portable.txt next to its exe and keeps everything beside it.
fn portable_dir() -> Option<PathBuf> {
    let dir = plain(std::env::current_exe().ok()?.parent()?.to_path_buf());
    dir.join("portable.txt").exists().then_some(dir)
}

/// Settings/state folder and the folder HLAE is installed into.
fn folders(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    if let Some(dir) = portable_dir() {
        return Ok((dir.join("data"), dir.join("tools")));
    }
    let data = plain(app.path().app_data_dir().map_err(|e| e.to_string())?);
    let tools = plain(app.path().app_local_data_dir().map_err(|e| e.to_string())?).join("tools");
    Ok((data, tools))
}

/// On first start, copy settings, watch state and cache from Democlip or its Autoclip predecessor.
fn carry_over_old_data(data: &Path) {
    if data.exists() {
        return;
    }
    let Some(parent) = data.parent() else { return };
    let Some(old) = ["com.cs2tools.democlip", "com.cs2tools.autoclip"]
        .into_iter()
        .map(|id| parent.join(id))
        .find(|dir| dir.join("config.json").is_file())
    else {
        return;
    };
    fn copy(from: &Path, to: &Path) -> std::io::Result<()> {
        std::fs::create_dir_all(to)?;
        for entry in std::fs::read_dir(from)? {
            let entry = entry?;
            let target = to.join(entry.file_name());
            if entry.file_type()?.is_dir() {
                copy(&entry.path(), &target)?;
            } else if entry.file_name() != "service.log" {
                std::fs::copy(entry.path(), target)?;
            }
        }
        Ok(())
    }
    if copy(&old, data).is_err() {
        let _ = std::fs::remove_dir_all(data);
    }
}

fn port_open() -> bool {
    TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], PORT)), Duration::from_millis(300)).is_ok()
}

/// True when the clipper's service answers on the port (ours or one started from source).
fn is_postplant() -> bool {
    let Ok(mut s) = TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], PORT)), Duration::from_millis(300)) else {
        return false;
    };
    let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
    let req = format!("GET /api/status HTTP/1.1\r\nHost: 127.0.0.1:{PORT}\r\nConnection: close\r\n\r\n");
    if s.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut body = String::new();
    let _ = s.read_to_string(&mut body);
    body.starts_with("HTTP/1.1 200") && body.contains("\"product\":\"Postplant\"")
}

/// Drops Windows' \\?\ prefix, which Node's module loader doesn't like.
fn plain(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    match s.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => Path::new(rest).to_path_buf(),
        _ => p,
    }
}

/// A Rust string as a JavaScript string literal.
fn serde_json_string(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => {}
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}
