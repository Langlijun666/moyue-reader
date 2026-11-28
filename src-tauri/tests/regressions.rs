//! Run the core Rust regressions without loading a WebView or starting Tauri.
#![allow(dead_code)]

#[path = "../src/backup_files.rs"]
mod backup_files;
#[path = "../src/store_http.rs"]
mod store_http;
#[path = "../src/update_sources.rs"]
mod update_sources;
