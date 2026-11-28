use crate::{epub_split, open_external_url, store_http::{self, Resource, Store}};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager};

const MAX_BOOK: u64 = 512 * 1024 * 1024;
const MAX_SEGMENT: u64 = 80 * 1024 * 1024;
type Cancel = Box<dyn Fn() + Send>;

#[derive(Default)]
pub struct StoreDownloads(Mutex<HashMap<String, Cancel>>);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StoreProgress {
    job_id: String,
    downloaded: u64,
    total: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteImage {
    mime_type: String,
    data_base64: String,
}

fn store_job_path(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    if id.len() != 32 || !id.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()) {
        return Err("书城任务编号无效".to_string());
    }
    let root = app.path().app_local_data_dir().map_err(|error| error.to_string())?;
    let downloads = root.join("book-downloads");
    fs::create_dir_all(&downloads).map_err(|error| format!("无法创建下载目录：{error}"))?;
    let canonical = |path: &Path| fs::canonicalize(path).map_err(|error| error.to_string());
    if canonical(&downloads)? != canonical(&root)?.join("book-downloads") {
        return Err("下载目录位置无效".to_string());
    }
    let directory = downloads.join(id);
    match fs::symlink_metadata(&directory) {
        Ok(metadata) if !metadata.is_dir() || canonical(&directory)? != canonical(&downloads)?.join(id) =>
            Err("下载任务目录位置无效".to_string()),
        Ok(_) => Ok(directory),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(directory),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
pub async fn fetch_store_page(url: String) -> Result<String, String> {
    let (_, response) = store_http::get(&url, Resource::Page, 30).await?;
    let bytes = store_http::bytes(response, 8 * 1024 * 1024).await?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command]
pub async fn fetch_store_segment(url: String, remaining_bytes: u64) -> Result<String, String> {
    if remaining_bytes == 0 {
        return Err("整本书超过导入上限".to_string());
    }
    let (_, response) = store_http::get(&url, Resource::Segment, 180).await?;
    if store_http::mime_type(&response) != "application/octet-stream" {
        return Err("这本书暂时不能整本下载，请稍后再试或到原站阅读".to_string());
    }
    let bytes = store_http::bytes(response, MAX_SEGMENT.min(remaining_bytes)).await?;
    Ok(STANDARD.encode(bytes))
}

#[tauri::command]
pub async fn fetch_store_cover(url: String) -> Result<RemoteImage, String> {
    let (_, response) = store_http::get(&url, Resource::Cover, 30).await?;
    let mime_type = store_http::mime_type(&response).to_owned();
    if !mime_type.starts_with("image/") {
        return Err("封面不是图片".to_string());
    }
    let bytes = store_http::bytes(response, 6 * 1024 * 1024).await?;
    Ok(RemoteImage { mime_type, data_base64: STANDARD.encode(bytes) })
}

#[tauri::command]
pub fn open_store_page(url: String) -> Result<(), String> {
    let url = reqwest::Url::parse(url.trim()).map_err(|_| "书城地址无效".to_string())?;
    if !Store::Sudugu.allows(&url, Resource::Page) {
        return Err("不支持的书城地址".to_string());
    }
    open_external_url(url.as_str())
}

async fn save_epub(
    app: tauri::AppHandle,
    id: String,
    url: String,
    directory: PathBuf,
) -> Result<String, String> {
    let (store, response) = store_http::get(&url, Resource::Epub, 300).await?;
    let mime = store_http::mime_type(&response);
    if !matches!(mime, "application/epub+zip" | "application/zip" | "application/octet-stream")
        && !(matches!(store, Store::Gutenberg) && mime.is_empty())
    {
        return Err("书源暂时未返回 EPUB 文件".to_string());
    }
    let partial = directory.join("book.part");
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&partial)
        .map_err(|error| format!("无法创建 EPUB 文件：{error}"))?;
    let mut last_reported = 0u64;
    let size = store_http::stream(response, MAX_BOOK, |chunk, downloaded, total| {
        file.write_all(chunk).map_err(|error| format!("无法写入 EPUB：{error}"))?;
        if downloaded - last_reported >= 1024 * 1024 || downloaded == total {
            last_reported = downloaded;
            let _ = app.emit("store-download-progress", StoreProgress {
                job_id: id.clone(), downloaded, total,
            });
        }
        Ok(())
    }).await?;
    file.flush().map_err(|error| error.to_string())?;
    drop(file);
    let mut magic = [0; 4];
    fs::File::open(&partial).and_then(|mut file| file.read_exact(&mut magic))
        .map_err(|error| format!("无法读取 EPUB：{error}"))?;
    if &magic != b"PK\x03\x04" {
        return Err("书源返回的文件不是 EPUB".to_string());
    }
    let path = directory.join("book.epub");
    fs::rename(&partial, &path).map_err(|error| format!("无法保存 EPUB：{error}"))?;
    let _ = app.emit("store-download-progress", StoreProgress {
        job_id: id, downloaded: size, total: size,
    });
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn download_store_epub(
    app: tauri::AppHandle,
    jobs: tauri::State<'_, StoreDownloads>,
    url: String,
    job_id: String,
) -> Result<String, String> {
    let directory = store_job_path(&app, &job_id)?;
    let task = {
        let mut active = jobs.0.lock().map_err(|error| error.to_string())?;
        fs::create_dir(&directory).map_err(|error| format!("无法创建下载任务：{error}"))?;
        let task = tauri::async_runtime::spawn(save_epub(app, job_id.clone(), url, directory.clone()));
        let abort = task.inner().abort_handle();
        active.insert(job_id.clone(), Box::new(move || abort.abort()));
        task
    };
    let result = task.await.map_err(|_| "EPUB 下载已取消或中断".to_string()).and_then(|result| result);
    let mut active = jobs.0.lock().map_err(|error| error.to_string())?;
    if result.is_err() {
        let _ = fs::remove_dir_all(&directory);
    }
    active.remove(&job_id);
    result
}

#[tauri::command]
pub fn cancel_store_download(jobs: tauri::State<'_, StoreDownloads>, job_id: String) -> Result<(), String> {
    if let Some(cancel) = jobs.0.lock().map_err(|error| error.to_string())?.get(&job_id) {
        cancel();
    }
    Ok(())
}

#[tauri::command]
pub async fn split_downloaded_epub(
    app: tauri::AppHandle,
    jobs: tauri::State<'_, StoreDownloads>,
    job_id: String,
) -> Result<Vec<epub_split::SplitVolumeInfo>, String> {
    let directory = store_job_path(&app, &job_id)?;
    let task = {
        let mut active = jobs.0.lock().map_err(|error| error.to_string())?;
        if active.contains_key(&job_id) {
            return Err("下载任务仍在处理".to_string());
        }
        let original = directory.join("book.epub");
        let split_dir = directory.join("volumes");
        fs::create_dir(&split_dir).map_err(|error| format!("无法创建分卷目录：{error}"))?;
        // A blocking split completes before its directory becomes eligible for cleanup.
        active.insert(job_id.clone(), Box::new(|| {}));
        tauri::async_runtime::spawn_blocking(move || {
            epub_split::split_epub(&original, &split_dir, 120 * 1024 * 1024)
        })
    };
    let result = task.await.map_err(|error| format!("分卷任务失败：{error}"));
    jobs.0.lock().map_err(|error| error.to_string())?.remove(&job_id);
    result?
}

#[tauri::command]
pub fn finish_store_download(
    app: tauri::AppHandle,
    jobs: tauri::State<'_, StoreDownloads>,
    job_id: String,
) -> Result<(), String> {
    let directory = store_job_path(&app, &job_id)?;
    let active = jobs.0.lock().map_err(|error| error.to_string())?;
    if active.contains_key(&job_id) {
        return Err("下载任务仍在处理".to_string());
    }
    match fs::remove_dir_all(directory) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("无法清理下载任务：{error}")),
    }
}
