use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentFileItem {
    pub index: usize,
    pub name: String,
    pub path: String,
    pub length: u64,
    pub selected: bool,
    /// BEP-47 padding file: it is never written to disk, so it must not be offered for
    /// selection nor counted when MakeMake inspects an existing payload folder.
    #[serde(default)]
    pub padding: bool,
}

/// What already sits in the folder a torrent is about to be written to.
///
/// MakeMake resolves every torrent to `<download folder>/<torrent name>`, so an existing
/// folder means the user either has an earlier attempt, a complete copy, or an unrelated
/// folder that happens to share the name. The add dialog asks before touching it; when the
/// user confirms, librqbit only has to hash the files that are already there and download
/// the missing pieces instead of starting from zero.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExistingPayload {
    /// Absolute path of the per-torrent folder (`<download folder>/<torrent name>`).
    pub folder: String,
    /// `true` when that folder already exists on disk.
    pub exists: bool,
    /// Payload files (of the current selection) that exist on disk.
    pub files_present: usize,
    /// Payload files (of the current selection) that are already at their full length.
    pub files_complete: usize,
    /// Number of payload files in the current selection.
    pub files_total: usize,
    /// Logical bytes on disk for those files, capped at each file's declared length.
    pub bytes_present: u64,
    /// Declared bytes of the current selection.
    pub bytes_total: u64,
    /// Entries inside the folder that are *not* part of this torrent (capped).
    pub foreign_files: usize,
    /// The swarm is already in the queue, so re-adding it will resume rather than restart.
    pub already_managed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentMetadataPreview {
    pub name: String,
    pub info_hash: String,
    pub total_size: u64,
    pub piece_length: u64,
    pub piece_count: usize,
    pub files: Vec<TorrentFileItem>,
    pub is_magnet: bool,
    pub magnet_uri: Option<String>,
    pub raw_bencode_base64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentItem {
    pub id: String,
    pub name: String,
    pub info_hash: String,
    pub magnet_uri: Option<String>,
    pub total_bytes: u64,
    pub downloaded_bytes: u64,
    pub uploaded_bytes: u64,
    pub download_speed: u64,
    pub upload_speed: u64,
    pub progress: f32,
    pub status: String,
    pub peers_connected: u32,
    pub peers_total: u32,
    /// Peers in librqbit's `connecting` state (handshake in flight).
    #[serde(default)]
    pub peers_connecting: u32,
    /// Peers discovered but not dialled yet.
    #[serde(default)]
    pub peers_queued: u32,
    /// Peers the client gave up on (timeouts, refusals, bans).
    #[serde(default)]
    pub peers_dead: u32,
    /// Seeds in the swarm, as scraped from the torrent's trackers.
    ///
    /// librqbit exposes no seed/leech data at all, so MakeMake scrapes the trackers itself
    /// (see `src/scrape.rs`). `0` with `swarm_sources == 0` means "no tracker answered" —
    /// the UI shows that as unknown rather than as an empty swarm.
    pub seeds_total: u32,
    /// Leechers in the swarm, from the same tracker scrape.
    pub leechers_total: u32,
    /// Trackers that answered the last scrape.
    #[serde(default)]
    pub swarm_sources: u32,
    /// Unix ms of the last scrape attempt (`0` = never attempted).
    #[serde(default)]
    pub swarm_checked_at: i64,
    /// One human sentence explaining exactly what this swarm is doing right now
    /// ("Waiting for peers: 0 connected, 214 known", "Verifying pieces: 42%", …).
    #[serde(default)]
    pub status_detail: String,
    /// Seconds spent running without a single verified new byte (`0` = progress is flowing).
    ///
    /// This is the answer to "it says Downloading, so why is nothing happening?".
    #[serde(default)]
    pub stalled_seconds: i64,
    pub eta_seconds: Option<i64>,
    pub download_dir: String,
    pub files: Vec<TorrentFileItem>,
    pub piece_count: usize,
    pub pieces_completed: usize,
    pub pieces_bitfield: Vec<u8>,
    /// True when the compact map came from librqbit's verified-piece bitfield.
    #[serde(default)]
    pub piece_map_exact: bool,
    /// Per-file downloaded byte counts, in `files` order (straight from librqbit).
    pub file_progress: Vec<u64>,
    /// Announce URLs declared by the torrent metadata.
    pub trackers: Vec<String>,
    pub created_at: i64,
    pub completed_at: Option<i64>,
    pub backed_up: bool,
    pub backup_path: Option<String>,
    pub priority: String,
    /// Last error reported by librqbit for this torrent, if any.
    pub error: Option<String>,
    /// True while the torrent is only queued (a magnet that has not resolved its metadata
    /// yet). Such an item has no librqbit handle behind it.
    #[serde(default)]
    pub resolving: bool,
    /// True while this entry's payload is being erased from disk. The row stays visible (with
    /// a progress counter) until the wipe finishes, so a purge is never a silent no-op.
    #[serde(default)]
    pub deleting: bool,
    /// Number of payload files.
    ///
    /// The file list itself (`files`) is only shipped for the torrent the details drawer has
    /// open: a 20 000-file pack used to be deep-cloned and serialised into every single poll,
    /// which cost megabytes per second of IPC traffic for a list the window was not showing.
    #[serde(default)]
    pub file_count: usize,
    /// Absolute path of the single payload file for single-file torrents (`None` for multi-file
    /// ones).
    ///
    /// Lets the context menu offer "open file" without needing the whole file list.
    #[serde(default)]
    pub primary_path: Option<String>,
    /// A tracker scrape for this torrent is running right now (drives the UI's radar sweep).
    #[serde(default)]
    pub swarm_refreshing: bool,
    /// User-assigned category (persisted per info hash, empty = uncategorised).
    #[serde(default)]
    pub category: String,
    /// Free-form tags persisted per info hash.
    #[serde(default)]
    pub tags: Vec<String>,
    /// Sequential piece order is enabled for this torrent.
    #[serde(default)]
    pub sequential: bool,
    /// Torrent is parked by the "max concurrent downloads" queue, not by the user.
    #[serde(default)]
    pub queue_deferred: bool,
    /// Upload/download ratio (0 when nothing has been downloaded yet).
    #[serde(default)]
    pub ratio: f32,
    /// Seconds spent seeding since completion (0 when not completed).
    #[serde(default)]
    pub seed_time_seconds: i64,
    /// Seeding was stopped automatically by a ratio or time limit.
    #[serde(default)]
    pub seed_limit_reached: bool,
    /// Per-torrent speed caps in bytes/sec (0 = inherit global/unlimited).
    #[serde(default)]
    pub download_limit: u64,
    #[serde(default)]
    pub upload_limit: u64,
}

/// One in-flight or just-finished payload wipe ("Purge Monolith & Files").
///
/// The deletion itself runs on a blocking thread that reports how far it got, because a
/// torrent with 20 000 files takes a while and silently freezing the window (what
/// `librqbit`'s `delete(delete_files = true)` did) is not acceptable.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgeReport {
    pub info_hash: String,
    pub name: String,
    pub dir: String,
    pub files_total: usize,
    pub files_done: usize,
    pub files_removed: usize,
    pub files_failed: usize,
    /// The wipe finished (successfully or not); the UI reports it once and lets it expire.
    pub done: bool,
    /// Set when the wipe could not even start (e.g. the folder vanished).
    pub error: Option<String>,
}

/// One UI poll: the whole queue plus the global counters, in a single round trip.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentSnapshot {
    pub torrents: Vec<TorrentItem>,
    pub stats: SystemStats,
    /// Payload wipes currently running or recently finished.
    #[serde(default)]
    pub purges: Vec<PurgeReport>,
}

/// How much of a torrent's payload actually exists on disk.
///
/// `logical_bytes` is what the torrent declares (the sum of `File::len()`), while
/// `allocated_bytes` is what the filesystem reserved for those files. MakeMake pre-creates
/// payload files as *sparse*, so a freshly added torrent reports the full logical length and
/// almost no allocation, and the gap closes as pieces are written.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentDiskUsage {
    /// Files of this torrent that exist on disk.
    pub files: usize,
    /// Sum of the logical file lengths (i.e. downloaded bytes once complete).
    pub logical_bytes: u64,
    /// Bytes the filesystem actually reserved for those files.
    pub allocated_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientSettings {
    /// Empty string means "unset" — MakeMake then asks for a location every time.
    pub default_download_dir: String,
    /// When true the native folder picker is shown for every new torrent.
    #[serde(default = "default_true")]
    pub always_ask_download_dir: bool,
    pub auto_backup_enabled: bool,
    pub backup_interval_hours: u32,
    pub backup_dir: String,
    pub move_completed_torrent_enabled: bool,
    pub completed_torrent_dir: String,
    pub max_download_speed: u64,
    pub max_upload_speed: u64,
    /// Alternate (turtle) throttle limits, applied while `turtle_mode_enabled` is true.
    #[serde(default)]
    pub turtle_mode_enabled: bool,
    #[serde(default = "default_turtle_download")]
    pub turtle_download_speed: u64,
    #[serde(default = "default_turtle_upload")]
    pub turtle_upload_speed: u64,
    /// Keep seeding once a download finishes.
    #[serde(default = "default_true")]
    pub seed_after_complete: bool,
    pub listen_port: u16,
    pub enable_sound_fx: bool,
    /// Show the ambient looping backdrop video.
    #[serde(default = "default_true")]
    pub bg_video_enabled: bool,
    pub theme: String,
    /// Re-start the torrents that were active when the app was last closed.
    ///
    /// MakeMake always pauses every swarm before exiting (so no partially written
    /// piece is ever committed); this flag decides whether those swarms are
    /// re-armed on the next launch or left dormant.
    #[serde(default = "default_true")]
    pub resume_on_launch: bool,
    /// Maximum simultaneous downloading torrents (0 = unlimited).
    #[serde(default)]
    pub max_concurrent_downloads: u32,
    /// Stop seeding once uploaded/downloaded reaches this ratio (0 = no limit).
    #[serde(default)]
    pub seed_ratio_limit: f32,
    /// Stop seeding after this many minutes (0 = no limit).
    #[serde(default)]
    pub seed_time_limit_minutes: u32,
    /// DHT participation (applied on the next launch).
    #[serde(default = "default_true")]
    pub dht_enabled: bool,
    /// Tracker communication (applied on the next launch).
    #[serde(default = "default_true")]
    pub trackers_enabled: bool,
    /// Optional SOCKS5 proxy URL, e.g. socks5://127.0.0.1:9050 (next launch).
    #[serde(default)]
    pub proxy_url: String,
    /// Per-torrent peer connection cap (0 = engine default, next launch).
    #[serde(default)]
    pub peer_limit: u32,
    /// Download pieces in file order by default for new torrents.
    #[serde(default)]
    pub sequential_download: bool,
    /// Keep MakeMake in the system tray when the window is minimised/closed.
    #[serde(default)]
    pub minimize_to_tray: bool,
    /// Send a desktop notification when a download completes.
    #[serde(default = "default_true")]
    pub notify_on_complete: bool,
    /// Launch MakeMake when the user signs in (Windows Run key).
    #[serde(default)]
    pub autostart_enabled: bool,
}

fn default_true() -> bool {
    true
}

fn default_turtle_download() -> u64 {
    512 * 1024
}

fn default_turtle_upload() -> u64 {
    64 * 1024
}

impl ClientSettings {
    /// Limits that are actually applied to the live session right now.
    pub fn effective_limits(&self) -> (u64, u64) {
        if self.turtle_mode_enabled {
            (self.turtle_download_speed, self.turtle_upload_speed)
        } else {
            (self.max_download_speed, self.max_upload_speed)
        }
    }
}

/// One connected swarm peer, straight from librqbit's live peer registry.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerDetail {
    pub address: String,
    pub state: String,
    pub client: Option<String>,
    pub connection: Option<String>,
    pub downloaded_bytes: u64,
    pub uploaded_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupResult {
    pub success: bool,
    pub path: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemStats {
    pub global_download_speed: u64,
    pub global_upload_speed: u64,
    pub total_active_peers: u32,
    pub dht_nodes: u32,
    pub total_torrents: usize,
    pub active_torrents: usize,
    pub paused_torrents: usize,
    pub completed_torrents: usize,
    pub total_downloaded_all_time: u64,
    /// Total bytes uploaded this session.
    #[serde(default)]
    pub total_uploaded_all_time: u64,
    /// Global upload/download ratio.
    #[serde(default)]
    pub global_ratio: f32,
    /// Torrents librqbit restored from its session database on this launch.
    pub restored_torrents: u32,
    /// Of those, the ones MakeMake re-armed automatically.
    pub resumed_torrents: u32,
    /// Unix ms of the last durable state checkpoint written to disk.
    pub checkpoint_at: i64,
    /// Bytes available to the user on the volume that holds the download directory.
    #[serde(default)]
    pub disk_free_bytes: u64,
    /// Total size of that volume.
    #[serde(default)]
    pub disk_total_bytes: u64,
    /// The previous run ended without sealing the session (crash, power loss, kill).
    /// The next launch re-arms the restored swarms and re-writes any missing
    /// `.torrent` archive, so the vault can never be left incomplete.
    #[serde(default)]
    pub crashed_last_run: bool,
}

/// Payload file manifest of one torrent, fetched on demand.
///
/// The window polls [`TorrentItem`]s once a second, and the file list of a large pack is by
/// far the heaviest part of that payload. It is therefore only included for the torrent the
/// details drawer has open; anything else asks for it explicitly with `get_torrent_files`
/// (switching the selection, opening the Files tab, "Select files…").
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentFilesPayload {
    pub files: Vec<TorrentFileItem>,
    /// Per-file downloaded bytes, in `files` order (straight from librqbit).
    pub file_progress: Vec<u64>,
}
