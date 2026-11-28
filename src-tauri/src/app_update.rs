use crate::update_sources::{check_order, Source};
use serde::Serialize;
use std::sync::{atomic::{AtomicU64, Ordering}, Mutex};
use std::time::{Duration, Instant};
use tauri::Emitter;
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct UpdateStore {
    pending: Mutex<Option<PendingUpdate>>,
    generation: AtomicU64,
}

struct PendingUpdate {
    generation: u64,
    update: Update,
    fallback: Option<Source>,
    bytes: Option<Vec<u8>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    current_version: String,
    body: String,
}

#[derive(Clone, Serialize)]
struct UpdateProgress {
    downloaded: u64,
    total: u64,
    reset: bool,
}

async fn check_source(app: &tauri::AppHandle, source: Source) -> Result<Option<Update>, String> {
    let online = app.config().identifier.ends_with(".online");
    let endpoint = source.endpoint(online).parse().map_err(|_| "更新源地址无效".to_string())?;
    let updater = app.updater_builder().endpoints(vec![endpoint])
        .map_err(|error| error.to_string())?.timeout(Duration::from_secs(8))
        .build().map_err(|error| error.to_string())?;
    let Some(mut update) = updater.check().await.map_err(|error| error.to_string())? else {
        return Ok(None);
    };
    let wanted = source.installer(online, &update.version)?;
    // Rolling GitHub manifests published before channel separation used the
    // OSS URL. Their signature also covers the identical GitHub release asset.
    let original = update.download_url.as_str();
    if original != wanted && !(source == Source::Github &&
        original == Source::Mirror.installer(online, &update.version)?)
    {
        return Err("更新清单中的安装包地址与发行版不匹配".to_string());
    }
    update.download_url = wanted.parse().map_err(|_| "更新包地址无效".to_string())?;
    update.timeout = Some(Duration::from_secs(180));
    Ok(Some(update))
}

#[tauri::command]
pub async fn check_app_update(
    app: tauri::AppHandle,
    source: String,
    store: tauri::State<'_, UpdateStore>,
) -> Result<Option<UpdateInfo>, String> {
    let generation = {
        let mut pending = store.pending.lock().map_err(|error| error.to_string())?;
        *pending = None;
        store.generation.fetch_add(1, Ordering::Relaxed) + 1
    };
    let sources = check_order(&source);
    let mut failures = Vec::new();
    let mut checked = false;
    for &source in sources {
        match check_source(&app, source).await {
            Ok(Some(update)) => {
                let info = UpdateInfo {
                    version: update.version.clone(),
                    current_version: update.current_version.clone(),
                    body: update.body.clone().unwrap_or_default(),
                };
                let mut pending = store.pending.lock().map_err(|error| error.to_string())?;
                if store.generation.load(Ordering::Relaxed) != generation {
                    return Err("更新检查已被替换".to_string());
                }
                *pending = Some(PendingUpdate {
                    generation, update, bytes: None,
                    fallback: sources.iter().copied().find(|&other| other != source),
                });
                return Ok(Some(info));
            }
            Ok(None) => checked = true,
            Err(error) => failures.push(format!("{}：{error}", source.label())),
        }
    }
    if checked { Ok(None) } else { Err(failures.join("；")) }
}

async fn download(app: &tauri::AppHandle, update: &Update) -> Result<Vec<u8>, String> {
    let mut received = 0u64;
    let mut last_emit: Option<Instant> = None;
    let _ = app.emit("moyue-update-progress", UpdateProgress {
        downloaded: 0, total: 0, reset: true,
    });
    update.download(|chunk_length, total| {
        received += chunk_length as u64;
        let total = total.unwrap_or(0);
        if (total > 0 && received >= total) ||
            last_emit.map_or(true, |last| last.elapsed().as_millis() >= 80)
        {
            last_emit = Some(Instant::now());
            let _ = app.emit("moyue-update-progress", UpdateProgress {
                downloaded: received, total, reset: false,
            });
        }
    }, || {}).await.map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn download_app_update(
    app: tauri::AppHandle,
    store: tauri::State<'_, UpdateStore>,
) -> Result<(), String> {
    let (generation, mut update, fallback) = {
        let pending = store.pending.lock().map_err(|error| error.to_string())?;
        let pending = pending.as_ref().ok_or_else(|| "没有可下载的更新".to_string())?;
        (pending.generation, pending.update.clone(), pending.fallback)
    };
    let bytes = match download(&app, &update).await {
        Ok(bytes) => bytes,
        Err(error) => {
            let Some(source) = fallback else { return Err(error); };
            let candidate = match check_source(&app, source).await {
                Ok(Some(candidate)) if candidate.version == update.version => candidate,
                Ok(_) => return Err(format!("{error}；备用源暂无同版本安装包，请重新检查更新")),
                Err(fallback_error) => return Err(format!("{error}；{}：{fallback_error}", source.label())),
            };
            let bytes = download(&app, &candidate).await
                .map_err(|fallback_error| format!("{error}；{}：{fallback_error}", source.label()))?;
            update = candidate;
            bytes
        }
    };
    let mut pending = store.pending.lock().map_err(|error| error.to_string())?;
    let pending = pending.as_mut().filter(|pending| pending.generation == generation)
        .ok_or_else(|| "更新状态已失效".to_string())?;
    pending.update = update;
    pending.bytes = Some(bytes);
    Ok(())
}

#[tauri::command]
pub fn install_app_update(app: tauri::AppHandle, store: tauri::State<'_, UpdateStore>) -> Result<(), String> {
    let (update, bytes) = {
        let mut pending = store.pending.lock().map_err(|error| error.to_string())?;
        let pending = pending.as_mut().ok_or_else(|| "没有可安装的更新".to_string())?;
        let bytes = pending.bytes.take().ok_or_else(|| "更新尚未下载完成".to_string())?;
        (pending.update.clone(), bytes)
    };
    update.install(bytes).map_err(|error| error.to_string())?;
    app.restart();
}
