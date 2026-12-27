mod commands;
mod engine;
mod models;
mod scrape;
mod sparse;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use engine::TorrentEngine;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};

/// How often the engine writes a durability checkpoint (resume intent + state file).
const CHECKPOINT_INTERVAL: Duration = Duration::from_secs(15);

/// Upper bound on the graceful shutdown sequence. Pausing a handful of swarms takes
/// milliseconds; this only exists so a wedged tracker can never trap the app open.
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(8);

/// Upper bound on the seal attempted from inside the panic hook. The process is already
/// dying at that point, so this is the last chance to flush resume data, not a wait.
const PANIC_SEAL_TIMEOUT: Duration = Duration::from_secs(5);

/// The engine, reachable from the panic hook (which cannot touch Tauri state).
static ENGINE: OnceLock<TorrentEngine> = OnceLock::new();

/// Thread that called `run()`: a panic there is fatal (the event loop is gone), while a panic
/// in a background task only needs the session sealed.
static MAIN_THREAD: OnceLock<std::thread::ThreadId> = OnceLock::new();

/// Mirrors `ClientSettings::minimize_to_tray` so the synchronous close handler can decide
/// whether the X button hides the window or exits.
static MINIMIZE_TO_TRAY: AtomicBool = AtomicBool::new(false);

/// Set right before a deliberate process exit (tray "Quit"); lets the close path run the
/// normal graceful seal instead of hiding to the tray again.
static ALLOW_EXIT: AtomicBool = AtomicBool::new(false);

/// OS-open requests (`.torrent` files, magnet links) waiting for the frontend to pick up.
pub struct OpenArgsState(pub Mutex<Vec<String>>);

/// Make a crash as safe as a clean exit.
///
/// A panic normally unwinds without pausing anything, which is precisely the state resume
/// data is written from. The hook therefore:
///
/// 1. logs the panic (so it lands in the log file next to the launches);
/// 2. tries to seal the session — pause every swarm, flush resume data — in a *separate*
///    thread (the panicking one may be a runtime worker, where blocking is not allowed),
///    waiting at most [`PANIC_SEAL_TIMEOUT`];
/// 3. exits the process when the panic came from the main thread, because the event loop
///    cannot recover. A background panic leaves the app running, with everything safely
///    paused.
///
/// The run marker stays on disk either way, so the next launch knows the exit was abrupt and
/// re-verifies the `.torrent` archive vault.
fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        previous(info);
        log::error!("fatal: {info}");

        let fatal = MAIN_THREAD
            .get()
            .map(|main| *main == std::thread::current().id())
            .unwrap_or(false);

        if let Some(engine) = ENGINE.get().cloned() {
            let (done, finished) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build();
                if let Ok(runtime) = runtime {
                    let _ = runtime.block_on(async {
                        tokio::time::timeout(PANIC_SEAL_TIMEOUT, engine.shutdown()).await
                    });
                }
                let _ = done.send(());
            });
            // Bounded wait: the seal gets a real chance without hanging the crash path.
            let _ = finished.recv_timeout(PANIC_SEAL_TIMEOUT);
        }

        if fatal {
            std::process::exit(101);
        }
    }));
}

fn state_dir_path() -> std::path::PathBuf {
    dirs::config_dir()
        .map(|path| path.join("MakeMake"))
        .unwrap_or_else(|| std::path::PathBuf::from(".").join("MakeMake"))
}

fn handoff_path() -> std::path::PathBuf {
    state_dir_path().join("open-request.args")
}

/// Only the arguments we know how to open: magnet links and `.torrent` files.
fn collect_open_args(args: &[String]) -> Vec<String> {
    args.iter()
        .filter_map(|arg| {
            let arg = arg.trim().trim_matches('"');
            if arg.is_empty() || arg.starts_with('-') {
                return None;
            }
            let lower = arg.to_ascii_lowercase();
            if lower.starts_with("magnet:") || lower.ends_with(".torrent") {
                Some(arg.to_string())
            } else {
                None
            }
        })
        .collect()
}

fn write_handoff(args: &[String]) {
    use std::io::Write;
    let dir = state_dir_path();
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(handoff_path())
    {
        for arg in args {
            let _ = writeln!(file, "{arg}");
        }
        let _ = writeln!(file, "--activate");
    }
}

fn drain_handoff() -> (bool, Vec<String>) {
    let path = handoff_path();
    if !path.exists() {
        return (false, Vec::new());
    }
    let content = std::fs::read_to_string(&path).unwrap_or_default();
    let _ = std::fs::remove_file(&path);
    let mut activate = false;
    let mut args = Vec::new();
    for line in content.lines() {
        let line = line.trim();
        if line == "--activate" {
            activate = true;
        } else if !line.is_empty() && !line.starts_with("--") {
            args.push(line.to_string());
        }
    }
    (activate, args)
}

/// Returns `true` when this process owns the single-instance mutex (or on non-Windows).
#[cfg(windows)]
fn acquire_single_instance() -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE};
    use windows::Win32::System::Threading::CreateMutexW;

    let name: Vec<u16> = "Local\\org.makemake.app.singleton"
        .encode_utf16()
        .chain(Some(0))
        .collect();
    match unsafe { CreateMutexW(None, false, PCWSTR(name.as_ptr())) } {
        Ok(handle) => {
            let already = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
            if already {
                let _ = unsafe { CloseHandle(handle) };
                false
            } else {
                // The handle is intentionally never closed: it stays owned for the
                // lifetime of the process and keeps the mutex alive.
                let _keep: HANDLE = handle;
                true
            }
        }
        Err(_) => true,
    }
}

#[cfg(not(windows))]
fn acquire_single_instance() -> bool {
    true
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Keep the Windows "Run at sign-in" entry in sync with the saved preference.
pub(crate) fn set_autostart(enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        if enabled {
            let exe = std::env::current_exe()
                .map_err(|e| format!("cannot resolve the MakeMake executable: {e}"))?;
            let value = format!("\"{}\"", exe.display());
            let output = std::process::Command::new("reg")
                .args([
                    "add", RUN_KEY, "/v", "MakeMake", "/t", "REG_SZ", "/d", &value, "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| format!("cannot update the startup entry: {e}"))?;
            if !output.status.success() {
                return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
            }
        } else {
            let _ = std::process::Command::new("reg")
                .args(["delete", RUN_KEY, "/v", "MakeMake", "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = enabled;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = MAIN_THREAD.set(std::thread::current().id());
    install_panic_hook();

    let raw_args: Vec<String> = std::env::args().skip(1).collect();
    let initial_open_args = collect_open_args(&raw_args);
    if !acquire_single_instance() {
        // Hand the request (and a "show yourself" signal) to the running instance.
        write_handoff(&initial_open_args);
        return;
    }

    let engine = TorrentEngine::new();
    let _ = ENGINE.set(engine.clone());

    tauri::Builder::default()
        .manage(engine)
        .manage(OpenArgsState(Mutex::new(initial_open_args)))
        .invoke_handler(tauri::generate_handler![
            commands::get_torrents,
            commands::get_snapshot,
            commands::get_torrent_files,
            commands::retry_pending,
            commands::get_settings,
            commands::update_settings,
            commands::start_torrent,
            commands::pause_torrent,
            commands::refresh_swarm,
            commands::force_recheck,
            commands::backup_torrent_now,
            commands::delete_torrent,
            commands::add_torrent,
            commands::inspect_destination,
            commands::parse_magnet_link,
            commands::parse_torrent_file,
            commands::open_folder,
            commands::get_system_stats,
            commands::get_torrent_disk_usage,
            commands::pause_all,
            commands::resume_all,
            commands::set_priority,
            commands::set_file_selection,
            commands::get_torrent_peers,
            commands::export_torrent,
            commands::set_turtle_mode,
            commands::open_path,
            commands::reveal_path,
            commands::update_torrent_meta,
            commands::set_custom_trackers,
            commands::force_reannounce,
            commands::stream_file,
            commands::open_stream_url,
            commands::batch_start,
            commands::batch_pause,
            commands::batch_delete,
            commands::batch_set_priority,
            commands::batch_set_category,
            commands::batch_add_tags,
            commands::notify_desktop,
            commands::sync_autostart,
            commands::parse_torrent_file_path,
            commands::take_open_args,
            commands::read_logs,
            commands::export_diagnostics,
        ])
        .setup(|app| {
            app.handle().plugin(tauri_plugin_dialog::init())?;
            app.handle().plugin(tauri_plugin_notification::init())?;
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
            app.handle().plugin(
                tauri_plugin_log::Builder::default()
                    .level(log::LevelFilter::Debug)
                    .build(),
            )?;

            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();

                #[cfg(debug_assertions)]
                {
                    if std::env::var("MAKEMAKE_DEVTOOLS").is_ok() {
                        let _ = window.open_devtools();
                    }
                }
            }

            // System tray: show, bulk pause/resume, and a quit path that still seals the session.
            let show_item = MenuItem::with_id(app, "show", "Show MakeMake", true, None::<&str>)?;
            let pause_item =
                MenuItem::with_id(app, "pause-all", "Pause All Swarms", true, None::<&str>)?;
            let resume_item =
                MenuItem::with_id(app, "resume-all", "Resume All Swarms", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit MakeMake", true, None::<&str>)?;
            let tray_menu =
                Menu::with_items(app, &[&show_item, &pause_item, &resume_item, &quit_item])?;
            let mut tray_builder = TrayIconBuilder::with_id("makemake-tray")
                .tooltip("MakeMake // Rapa Nui Swarm Engine")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => show_main_window(app),
                    "pause-all" => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let engine = app.state::<TorrentEngine>();
                            if let Err(err) = engine.pause_all().await {
                                log::warn!("tray pause-all failed: {err}");
                            }
                        });
                    }
                    "resume-all" => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let engine = app.state::<TorrentEngine>();
                            if let Err(err) = engine.resume_all().await {
                                log::warn!("tray resume-all failed: {err}");
                            }
                        });
                    }
                    "quit" => {
                        ALLOW_EXIT.store(true, Ordering::SeqCst);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _tray = tray_builder.build(app)?;

            // Durability loop: snapshot which swarms are live so even a hard kill
            // (power loss, task manager) knows what to re-arm on the next launch.
            let startup = app.state::<TorrentEngine>();
            if startup.crashed_last_run() {
                log::warn!(
                    "previous run ended without sealing its session: restored swarms are \
                     re-armed and the missing .torrent archives are rewritten"
                );
            }
            let settings_engine = app.state::<TorrentEngine>().inner().clone();
            tauri::async_runtime::spawn(async move {
                let settings = settings_engine.get_settings().await;
                MINIMIZE_TO_TRAY.store(settings.minimize_to_tray, Ordering::SeqCst);
                if let Err(err) = set_autostart(settings.autostart_enabled) {
                    log::warn!("cannot sync the startup entry: {err}");
                }
            });

            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let engine = handle.state::<TorrentEngine>();
                let mut ticker = tokio::time::interval(CHECKPOINT_INTERVAL);
                ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                loop {
                    ticker.tick().await;
                    if engine.is_shutting_down() {
                        break;
                    }
                    engine.checkpoint().await;
                }
            });

            // Handoff poll: a second instance leaves `.torrent`/magnet arguments in a file;
            // surface the window and pass them to the frontend.
            let handoff_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_millis(400));
                ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                loop {
                    ticker.tick().await;
                    let engine = handoff_handle.state::<TorrentEngine>();
                    if engine.is_shutting_down() {
                        break;
                    }
                    drop(engine);
                    let (activate, args) = drain_handoff();
                    if activate || !args.is_empty() {
                        show_main_window(&handoff_handle);
                    }
                    if !args.is_empty() {
                        {
                            let state = handoff_handle.state::<OpenArgsState>();
                            let mut guard = state
                                .0
                                .lock()
                                .unwrap_or_else(|poisoned| poisoned.into_inner());
                            guard.extend(args.iter().cloned());
                        }
                        let _ = handoff_handle.emit("open-external", args);
                    }
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            // Every ordinary exit path (title-bar X, Alt+F4, tray/OS close request) goes
            // through here: sleep the swarms, flush resume data, then actually quit.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if MINIMIZE_TO_TRAY.load(Ordering::SeqCst) && !ALLOW_EXIT.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                    return;
                }

                let app = window.app_handle().clone();
                let engine = app.state::<TorrentEngine>();

                if !engine.begin_shutdown() {
                    // Shutdown already in flight — swallow the duplicate request.
                    api.prevent_close();
                    return;
                }
                api.prevent_close();
                drop(engine);

                // Hide instantly so the close feels immediate while the seal runs.
                let _ = window.hide();

                let app_task = app.clone();
                tauri::async_runtime::spawn(async move {
                    let engine = app_task.state::<TorrentEngine>();
                    match tokio::time::timeout(SHUTDOWN_TIMEOUT, engine.shutdown()).await {
                        Ok(Ok(())) => log::info!("session sealed cleanly"),
                        Ok(Err(err)) => log::warn!("shutdown reported an error: {err}"),
                        Err(_) => log::warn!("shutdown timed out; forcing exit"),
                    }
                    drop(engine);
                    app_task.exit(0);
                });
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building makemake application")
        .run(|app, event| {
            // `ExitRequested` is the path the window-close handler above cannot see: an OS
            // shutdown/logoff, `app.exit()` from anywhere else, or the final window being
            // destroyed. Without this the process could die with every swarm still live.
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                let engine = app.state::<TorrentEngine>();
                if !engine.begin_shutdown() {
                    // Already sealing (or sealed): let the exit through.
                    return;
                }
                api.prevent_exit();
                drop(engine);

                let app_task = app.clone();
                tauri::async_runtime::spawn(async move {
                    let engine = app_task.state::<TorrentEngine>();
                    match tokio::time::timeout(SHUTDOWN_TIMEOUT, engine.shutdown()).await {
                        Ok(Ok(())) => log::info!("session sealed on exit request"),
                        Ok(Err(err)) => log::warn!("exit-time shutdown reported an error: {err}"),
                        Err(_) => log::warn!("exit-time shutdown timed out; forcing exit"),
                    }
                    drop(engine);
                    app_task.exit(0);
                });
            }
        });
}
