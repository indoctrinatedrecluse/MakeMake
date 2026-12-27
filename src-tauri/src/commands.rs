use std::process::Command;
use tauri::{AppHandle, Manager, State};

use crate::engine::TorrentEngine;
use crate::models::{
    BackupResult, ClientSettings, ExistingPayload, PeerDetail, SystemStats, TorrentDiskUsage,
    TorrentFilesPayload, TorrentItem, TorrentMetadataPreview, TorrentSnapshot,
};

#[tauri::command]
pub async fn get_torrents(engine: State<'_, TorrentEngine>) -> Result<Vec<TorrentItem>, String> {
    engine.get_torrents().await
}

/// Torrent queue + global counters in one call (what the window polls every second).
///
/// `selected` is the torrent whose payload manifest the details drawer is showing; only that
/// item carries its file list, so a 20 000-file pack no longer travels through IPC on every
/// tick. Everything else uses [`get_torrent_files`].
#[tauri::command]
pub async fn get_snapshot(
    selected: Option<String>,
    engine: State<'_, TorrentEngine>,
) -> Result<TorrentSnapshot, String> {
    engine.get_snapshot(selected).await
}

/// Full payload manifest of one torrent (paths + per-file progress), fetched on demand.
#[tauri::command]
pub async fn get_torrent_files(
    id: String,
    engine: State<'_, TorrentEngine>,
) -> Result<TorrentFilesPayload, String> {
    engine.get_torrent_files(&id).await
}

/// Re-arm a queued magnet whose metadata resolution failed.
#[tauri::command]
pub async fn retry_pending(id: String, engine: State<'_, TorrentEngine>) -> Result<(), String> {
    engine.retry_pending(&id).await
}

#[tauri::command]
pub async fn get_settings(engine: State<'_, TorrentEngine>) -> Result<ClientSettings, String> {
    Ok(engine.get_settings().await)
}

#[tauri::command]
pub async fn update_settings(
    settings: ClientSettings,
    engine: State<'_, TorrentEngine>,
) -> Result<ClientSettings, String> {
    let saved = engine.update_settings(settings).await;
    crate::MINIMIZE_TO_TRAY.store(saved.minimize_to_tray, std::sync::atomic::Ordering::SeqCst);
    if let Err(err) = crate::set_autostart(saved.autostart_enabled) {
        log::warn!("cannot sync the startup entry: {err}");
    }
    Ok(saved)
}

#[tauri::command]
pub async fn start_torrent(
    id: String,
    engine: State<'_, TorrentEngine>,
) -> Result<TorrentItem, String> {
    engine.start_torrent(&id).await
}

#[tauri::command]
pub async fn pause_torrent(
    id: String,
    engine: State<'_, TorrentEngine>,
) -> Result<TorrentItem, String> {
    engine.pause_torrent(&id).await
}

/// Ask the trackers for the swarm size right now (the context menu's "Refresh swarm data").
#[tauri::command]
pub async fn refresh_swarm(id: String, engine: State<'_, TorrentEngine>) -> Result<(), String> {
    engine.refresh_swarm(&id).await;
    Ok(())
}

#[tauri::command]
pub async fn force_recheck(id: String, engine: State<'_, TorrentEngine>) -> Result<(), String> {
    engine.force_recheck(&id).await
}

#[tauri::command]
pub async fn backup_torrent_now(
    id: String,
    engine: State<'_, TorrentEngine>,
) -> Result<BackupResult, String> {
    engine.backup_torrent_now(&id).await
}

#[tauri::command]
pub async fn delete_torrent(
    id: String,
    delete_files: bool,
    engine: State<'_, TorrentEngine>,
) -> Result<(), String> {
    engine.delete_torrent(&id, delete_files).await
}

#[tauri::command]
pub async fn add_torrent(
    preview: TorrentMetadataPreview,
    target_dir: String,
    mode: Option<String>,
    engine: State<'_, TorrentEngine>,
) -> Result<TorrentItem, String> {
    engine.add_torrent(preview, target_dir, mode).await
}

/// Pre-flight for the add dialog: does the per-torrent folder already exist, and how much of
/// the selection is already on disk? `None` when the metadata (and therefore the folder name)
/// is not known yet.
#[tauri::command]
pub async fn inspect_destination(
    preview: TorrentMetadataPreview,
    target_dir: String,
    engine: State<'_, TorrentEngine>,
) -> Result<Option<ExistingPayload>, String> {
    engine.inspect_destination(&preview, &target_dir).await
}

#[tauri::command]
pub async fn parse_magnet_link(
    magnet_uri: String,
    engine: State<'_, TorrentEngine>,
) -> Result<TorrentMetadataPreview, String> {
    engine.parse_magnet_link(&magnet_uri).await
}

#[tauri::command]
pub fn parse_torrent_file(
    file_name: String,
    content_base64: String,
) -> Result<TorrentMetadataPreview, String> {
    TorrentEngine::parse_torrent_file(&file_name, &content_base64)
}

#[tauri::command]
pub async fn open_folder(path: String, engine: State<'_, TorrentEngine>) -> Result<(), String> {
    if !engine.is_managed_path(&path).await {
        return Err("refusing to open a folder outside MakeMake's managed directories".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn get_system_stats(engine: State<'_, TorrentEngine>) -> Result<SystemStats, String> {
    Ok(engine.get_system_stats().await)
}

/// Logical vs. actually allocated bytes of one torrent's payload (sparse-aware).
#[tauri::command]
pub async fn get_torrent_disk_usage(
    id: String,
    engine: State<'_, TorrentEngine>,
) -> Result<TorrentDiskUsage, String> {
    engine.torrent_disk_usage(&id).await
}

#[tauri::command]
pub async fn pause_all(engine: State<'_, TorrentEngine>) -> Result<(), String> {
    engine.pause_all().await
}

#[tauri::command]
pub async fn resume_all(engine: State<'_, TorrentEngine>) -> Result<(), String> {
    engine.resume_all().await
}

#[tauri::command]
pub async fn set_priority(
    id: String,
    priority: String,
    engine: State<'_, TorrentEngine>,
) -> Result<(), String> {
    engine.set_priority(&id, &priority).await
}

#[tauri::command]
pub async fn set_file_selection(
    id: String,
    files: Vec<usize>,
    engine: State<'_, TorrentEngine>,
) -> Result<(), String> {
    engine.set_file_selection(&id, files).await
}

#[tauri::command]
pub async fn get_torrent_peers(
    id: String,
    engine: State<'_, TorrentEngine>,
) -> Result<Vec<PeerDetail>, String> {
    engine.get_torrent_peers(&id).await
}

#[tauri::command]
pub async fn export_torrent(
    id: String,
    path: String,
    engine: State<'_, TorrentEngine>,
) -> Result<BackupResult, String> {
    engine.export_torrent(&id, &path).await
}

#[tauri::command]
pub async fn set_turtle_mode(
    enabled: bool,
    engine: State<'_, TorrentEngine>,
) -> Result<ClientSettings, String> {
    engine.set_turtle_mode(enabled).await
}

/// Open a file or folder in the OS file manager.
#[tauri::command]
pub async fn open_path(path: String, engine: State<'_, TorrentEngine>) -> Result<(), String> {
    if !engine.is_managed_path(&path).await {
        return Err("refusing to open a path outside MakeMake's managed directories".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Show a path inside its parent folder (Explorer "select" behaviour).
#[tauri::command]
pub async fn reveal_path(path: String, engine: State<'_, TorrentEngine>) -> Result<(), String> {
    if !engine.is_managed_path(&path).await {
        return Err("refusing to reveal a path outside MakeMake's managed directories".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(format!("/select,{path}"))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["-R", &path])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        let parent = std::path::Path::new(&path)
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or(path);
        Command::new("xdg-open")
            .arg(parent)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Public TLS/engine options for a network-capable URL (only the local stream bridge).
fn is_local_stream_url(url: &str) -> bool {
    url.starts_with("http://127.0.0.1:") && url.contains("/stream/")
}

/// Update persisted per-torrent metadata (category, tags, sequential order, speed caps).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn update_torrent_meta(
    id: String,
    category: Option<String>,
    tags: Option<Vec<String>>,
    sequential: Option<bool>,
    download_limit: Option<u64>,
    upload_limit: Option<u64>,
    engine: State<'_, TorrentEngine>,
) -> Result<TorrentItem, String> {
    engine
        .update_torrent_meta(
            &id,
            category,
            tags,
            sequential,
            download_limit,
            upload_limit,
        )
        .await
}

/// Replace the user-added tracker list and force a reannounce.
#[tauri::command]
pub async fn set_custom_trackers(
    id: String,
    trackers: Vec<String>,
    engine: State<'_, TorrentEngine>,
) -> Result<TorrentItem, String> {
    engine.set_custom_trackers(&id, trackers).await
}

#[tauri::command]
pub async fn force_reannounce(id: String, engine: State<'_, TorrentEngine>) -> Result<(), String> {
    engine.force_reannounce(&id).await
}

/// Local loopback URL that plays one payload file through librqbit's streaming reader.
#[tauri::command]
pub async fn stream_file(
    id: String,
    file_id: usize,
    engine: State<'_, TorrentEngine>,
) -> Result<String, String> {
    engine.stream_file(&id, file_id).await
}

/// Hand a local stream URL to the OS default media player / browser.
#[tauri::command]
pub async fn open_stream_url(url: String) -> Result<(), String> {
    if !is_local_stream_url(&url) {
        return Err("refusing to open a non-local stream URL".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &url])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn batch_start(ids: Vec<String>, engine: State<'_, TorrentEngine>) -> Result<(), String> {
    let mut failures = Vec::new();
    for id in ids {
        if let Err(err) = engine.start_torrent(&id).await {
            failures.push(err);
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(failures.join("; "))
    }
}

#[tauri::command]
pub async fn batch_pause(ids: Vec<String>, engine: State<'_, TorrentEngine>) -> Result<(), String> {
    let mut failures = Vec::new();
    for id in ids {
        if let Err(err) = engine.pause_torrent(&id).await {
            failures.push(err);
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(failures.join("; "))
    }
}

#[tauri::command]
pub async fn batch_delete(
    ids: Vec<String>,
    delete_files: bool,
    engine: State<'_, TorrentEngine>,
) -> Result<(), String> {
    let mut failures = Vec::new();
    for id in ids {
        if let Err(err) = engine.delete_torrent(&id, delete_files).await {
            failures.push(err);
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(failures.join("; "))
    }
}

#[tauri::command]
pub async fn batch_set_priority(
    ids: Vec<String>,
    priority: String,
    engine: State<'_, TorrentEngine>,
) -> Result<(), String> {
    let mut failures = Vec::new();
    for id in ids {
        if let Err(err) = engine.set_priority(&id, &priority).await {
            failures.push(err);
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(failures.join("; "))
    }
}

#[tauri::command]
pub async fn batch_set_category(
    ids: Vec<String>,
    category: String,
    engine: State<'_, TorrentEngine>,
) -> Result<(), String> {
    let mut failures = Vec::new();
    for id in ids {
        if let Err(err) = engine
            .update_torrent_meta(&id, Some(category.clone()), None, None, None, None)
            .await
        {
            failures.push(err);
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(failures.join("; "))
    }
}

#[tauri::command]
pub async fn batch_add_tags(
    ids: Vec<String>,
    tags: Vec<String>,
    engine: State<'_, TorrentEngine>,
) -> Result<(), String> {
    let items = engine.get_torrents().await?;
    let mut failures = Vec::new();
    for id in ids {
        let mut merged = items
            .iter()
            .find(|item| item.id == id || item.info_hash == id)
            .map(|item| item.tags.clone())
            .unwrap_or_default();
        for tag in &tags {
            let tag = tag.trim().trim_start_matches('#').to_string();
            if !tag.is_empty() && !merged.iter().any(|existing| existing == &tag) {
                merged.push(tag);
            }
        }
        if let Err(err) = engine
            .update_torrent_meta(&id, None, Some(merged), None, None, None)
            .await
        {
            failures.push(err);
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(failures.join("; "))
    }
}

/// Send a native desktop notification (completion, seed limits, ...).
#[tauri::command]
pub fn notify_desktop(app: AppHandle, title: String, body: String) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| e.to_string())
}

/// Keep the Windows "Run at sign-in" entry in sync with the saved preference.
#[tauri::command]
pub async fn sync_autostart(enabled: bool) -> Result<(), String> {
    crate::set_autostart(enabled)
}

/// Parse a `.torrent` file that the OS handed to MakeMake (file association / CLI).
#[tauri::command]
pub fn parse_torrent_file_path(path: String) -> Result<TorrentMetadataPreview, String> {
    let path = std::path::Path::new(&path);
    let is_torrent = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("torrent"))
        .unwrap_or(false);
    if !is_torrent {
        return Err("only .torrent files can be opened from the OS".to_string());
    }
    let metadata =
        std::fs::metadata(path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    if metadata.len() > 32 * 1024 * 1024 {
        return Err("torrent file is too large".to_string());
    }
    let bytes = std::fs::read(path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    let encoded = {
        use base64::engine::general_purpose::STANDARD as BASE64;
        use base64::Engine as _;
        BASE64.encode(bytes)
    };
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("torrent.torrent")
        .to_string();
    TorrentEngine::parse_torrent_file(&name, &encoded)
}

/// Drain arguments queued by the OS (initial launch) or by a second instance handoff.
#[tauri::command]
pub fn take_open_args(state: State<'_, crate::OpenArgsState>) -> Vec<String> {
    let mut guard = match state.0.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    std::mem::take(&mut *guard)
}

fn latest_log_text(app: &AppHandle, tail_lines: usize) -> String {
    let dir = match app.path().app_log_dir() {
        Ok(dir) => dir,
        Err(err) => return format!("log directory unavailable: {err}"),
    };
    let mut candidates: Vec<(std::time::SystemTime, std::path::PathBuf)> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                let modified = entry
                    .metadata()
                    .and_then(|meta| meta.modified())
                    .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                candidates.push((modified, path));
            }
        }
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    let Some((_, path)) = candidates.into_iter().next() else {
        return "No log file has been written yet.".to_string();
    };
    match std::fs::read(&path) {
        Ok(bytes) => {
            let text = String::from_utf8_lossy(&bytes);
            if tail_lines == 0 {
                text.to_string()
            } else {
                let lines: Vec<&str> = text.lines().collect();
                let start = lines.len().saturating_sub(tail_lines);
                lines[start..].join("\n")
            }
        }
        Err(err) => format!("cannot read {}: {err}", path.display()),
    }
}

/// Recent engine/app log output for the in-app diagnostics view.
#[tauri::command]
pub fn read_logs(app: AppHandle, tail_lines: Option<usize>) -> Result<String, String> {
    Ok(latest_log_text(
        &app,
        tail_lines.unwrap_or(1500).clamp(50, 20_000),
    ))
}

/// Write a diagnostics bundle (settings, queue snapshot, log tail, environment) to a file.
#[tauri::command]
pub async fn export_diagnostics(
    app: AppHandle,
    path: String,
    engine: State<'_, TorrentEngine>,
) -> Result<String, String> {
    if path.trim().is_empty() || path.contains('\0') {
        return Err("invalid export path".to_string());
    }
    let snapshot = engine.get_snapshot(None).await?;
    let settings = engine.get_settings().await;
    let log_tail = latest_log_text(&app, 4000);
    let payload = serde_json::json!({
        "generatedAt": chrono::Utc::now().to_rfc3339(),
        "app": "MakeMake",
        "version": env!("CARGO_PKG_VERSION"),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "settings": settings,
        "stats": snapshot.stats,
        "torrents": snapshot.torrents,
        "purges": snapshot.purges,
        "logTail": log_tail,
    });
    let body = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    std::fs::write(&path, body).map_err(|e| format!("cannot write {path}: {e}"))?;
    Ok(path)
}
