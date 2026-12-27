// The installed app: starts the AgentLore program that lies next to it and shows its page in a window.
// The page gets no rights here. It can only ask for one thing, the folder window of the computer, by going to PICK.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use tauri::{
    webview::{NewWindowResponse, PageLoadEvent},
    AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_dialog::DialogExt;

const PICK: &str = "pick.agentlore.invalid";
/// The program stays open as long as we hold its input. When this window is gone, however that happens, it ends too.
static ENGINE: Mutex<Option<Child>> = Mutex::new(None);
/// The one address that may be shown in the window.
static HOME: OnceLock<Url> = OnceLock::new();

fn engine() -> Result<PathBuf, String> {
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    let file = me.with_file_name(if cfg!(windows) { "agentlore.exe" } else { "agentlore" });
    if file.exists() { Ok(file) } else { Err(format!("A part of AgentLore is missing: {}. Install it again.", file.display())) }
}

fn start() -> Result<Url, String> {
    let mut command = Command::new(engine()?);
    command.args(["app", "--window"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).env_remove("AGENTLORE_VAULT");
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // no black window next to ours
    // The check on GitHub's machines gives it a made-up home folder.
    #[cfg(feature = "check")]
    if let Some(dir) = std::env::var_os("CHECK_DIR").map(PathBuf::from) {
        for name in ["HOME", "USERPROFILE"] {
            command.env(name, &dir);
        }
        command.env("APPDATA", dir.join("r")).env("XDG_CONFIG_HOME", dir.join("c")).env_remove("CODEX_HOME").env_remove("CLAUDE_CONFIG_DIR");
    }
    let mut child = command.spawn().map_err(|e| format!("AgentLore could not start: {e}"))?;
    let mut line = String::new();
    BufReader::new(child.stdout.take().ok_or("no output")?).read_line(&mut line).map_err(|e| e.to_string())?;
    *ENGINE.lock().unwrap() = Some(child);
    address(&line).ok_or_else(|| "AgentLore could not start. Install it again, or tell us on GitHub.".into())
}

/// Only an address on this computer counts.
fn address(line: &str) -> Option<Url> {
    let url: Url = line.trim().parse().ok()?;
    (url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port().is_some()).then_some(url)
}

fn ours(url: &Url, home: Option<&Url>) -> bool {
    url.scheme() == "tauri" || url.as_str() == "about:blank" || url.host_str() == Some("tauri.localhost") || home.is_some_and(|h| h.origin() == url.origin())
}

/// Every other link opens in the browser of the computer.
fn outside(url: &Url) {
    if matches!(url.scheme(), "https" | "http" | "mailto") && url.host_str() != Some(PICK) {
        let _ = open::that_detached(url.as_str());
    }
}

fn pick(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    let tell = move |window: &WebviewWindow, dir: Option<PathBuf>| {
        if let Some(dir) = dir {
            let _ = window.eval(format!("agentlorePicked({})", serde_json::Value::from(dir.to_string_lossy())));
        }
    };
    if cfg!(feature = "check") {
        return tell(&window, std::env::var_os("CHECK_DIR").map(|d| PathBuf::from(d).join("Picked folder")));
    }
    let same = window.clone();
    window.dialog().file().set_parent(&window).pick_folder(move |dir| tell(&same, dir.and_then(|d| d.into_path().ok())));
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("AgentLore")
                .inner_size(1240.0, 820.0)
                .min_inner_size(380.0, 520.0)
                .prevent_overflow() // never taller than the screen
                .center()
                .visible(false) // until there is something to see
                .on_page_load(|window, load| {
                    if load.event() == PageLoadEvent::Finished {
                        let _ = window.show();
                    }
                })
                .on_navigation(move |url| {
                    if url.host_str() == Some(PICK) {
                        pick(&handle);
                        return false;
                    }
                    let ok = ours(url, HOME.get());
                    if !ok {
                        outside(url);
                    }
                    ok
                })
                .on_new_window(|url, _| {
                    outside(&url);
                    NewWindowResponse::Deny
                });
            #[cfg(feature = "check")]
            let window = window.initialization_script(include_str!("../check.js"));
            let window = window.build()?;
            std::thread::spawn(move || match start() {
                Ok(url) => {
                    let _ = HOME.set(url.clone());
                    let _ = window.navigate(url);
                }
                Err(why) => {
                    std::thread::sleep(std::time::Duration::from_millis(600)); // the first page is there by now
                    let _ = window.eval(format!("document.getElementById('text').textContent = {}", serde_json::Value::from(why)));
                    let _ = window.show();
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the window could not open");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses() {
        let home = address("http://127.0.0.1:4123/?key=abc\n").unwrap();
        for bad in ["", "agentlore: no", "https://127.0.0.1:1/", "http://127.0.0.1/", "http://example.com:80/", "http://127.0.0.1.example.com:81/"] {
            assert!(address(bad).is_none(), "{bad}");
        }
        for (u, ok) in [("http://127.0.0.1:4123/", true), ("http://127.0.0.1:4124/", false), ("http://localhost:4123/", false), ("tauri://localhost/", true), ("http://tauri.localhost/", true), ("https://alithm.dev/", false), ("https://pick.agentlore.invalid/", false), ("file:///etc/passwd", false)] {
            assert_eq!(ours(&u.parse().unwrap(), Some(&home)), ok, "{u}");
        }
        assert!(!ours(&home, None));
    }
}
