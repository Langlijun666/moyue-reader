use reqwest::{redirect, Client, Response, Url};
use std::time::Duration;

const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) \
    AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

#[derive(Clone, Copy)]
pub enum Resource {
    Page,
    Segment,
    Cover,
    Epub,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Store {
    Sudugu,
    Gutenberg,
    Wenku8,
}

impl Store {
    pub fn for_url(url: &Url) -> Option<Self> {
        if url.scheme() != "https" || !url.username().is_empty() ||
            url.password().is_some() || url.port().is_some()
        {
            return None;
        }
        match url.host_str()? {
            "www.sudugu.cc" | "sudugu.cc" => Some(Self::Sudugu),
            "www.gutenberg.org" | "gutenberg.org" | "gutenberg.pglaf.org" | "gutendex.com" => Some(Self::Gutenberg),
            "opds.wol.moe" => Some(Self::Wenku8),
            _ => None,
        }
    }

    fn referer(self) -> &'static str {
        match self {
            Self::Sudugu => "https://www.sudugu.cc/",
            Self::Gutenberg => "https://www.gutenberg.org/",
            Self::Wenku8 => "https://opds.wol.moe/zh_CN/",
        }
    }

    pub fn allows(self, url: &Url, resource: Resource) -> bool {
        if Self::for_url(url) != Some(self) {
            return false;
        }
        let path = url.path();
        match url.host_str() {
            Some("gutendex.com") => return matches!(resource, Resource::Page) && path == "/books/",
            Some("gutenberg.pglaf.org") => return matches!(resource, Resource::Epub) && gutenberg_mirror_epub(path),
            _ => {}
        }
        match (self, resource) {
            (Self::Sudugu, Resource::Page) => true,
            (Self::Sudugu, Resource::Segment) => path == "/modules/article/packdown.php",
            (Self::Sudugu, Resource::Cover) => path.starts_with("/files/"),
            (Self::Gutenberg, Resource::Page) => path.starts_with("/ebooks/"),
            (Self::Gutenberg, Resource::Epub) =>
                (path.starts_with("/ebooks/") || path.starts_with("/cache/epub/")) &&
                path.contains(".epub"),
            (Self::Wenku8, Resource::Page) => path.starts_with("/zh_CN/"),
            (Self::Wenku8, Resource::Epub) => path.starts_with("/zh_CN/epub/") && path.ends_with(".epub"),
            _ => false,
        }
    }
}

fn gutenberg_mirror_epub(path: &str) -> bool {
    let Some((id, file)) = path.strip_prefix("/cache/epub/").and_then(|path| path.split_once('/')) else {
        return false;
    };
    !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_digit()) &&
        [".epub", "-images.epub", "-images-3.epub"].iter()
            .any(|suffix| file == format!("pg{id}{suffix}"))
}

pub async fn get(raw: &str, resource: Resource, timeout: u64) -> Result<(Store, Response), String> {
    let url = Url::parse(raw.trim()).map_err(|_| "书城地址无效".to_string())?;
    let store = Store::for_url(&url)
        .filter(|store| store.allows(&url, resource))
        .ok_or_else(|| "不支持的书城地址".to_string())?;
    let client = Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(timeout))
        .redirect(redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() >= 5 || !store.allows(attempt.url(), resource) {
                attempt.error("书城重定向超出当前来源范围")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|error| format!("无法连接书城：{error}"))?;
    let response = client.get(url)
        .header("referer", store.referer())
        .header("accept-language", "zh-CN,zh;q=0.9")
        .send().await
        .map_err(|error| format!("书城请求失败：{error}"))?;
    if !response.status().is_success() {
        return Err(format!("书城请求失败：HTTP {}", response.status()));
    }
    Ok((store, response))
}

pub fn mime_type(response: &Response) -> &str {
    response.headers().get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .unwrap_or("")
        .trim()
}

pub async fn stream(
    mut response: Response,
    max: u64,
    mut consume: impl FnMut(&[u8], u64, u64) -> Result<(), String>,
) -> Result<u64, String> {
    let total = response.content_length().unwrap_or(0);
    if total > max {
        return Err("文件大小超过下载上限".to_string());
    }
    let mut downloaded = 0u64;
    while let Some(chunk) = response.chunk().await.map_err(|error| format!("下载中断：{error}"))? {
        downloaded = downloaded.saturating_add(chunk.len() as u64);
        if downloaded > max {
            return Err("文件大小超过下载上限".to_string());
        }
        consume(&chunk, downloaded, total)?;
    }
    if downloaded == 0 {
        return Err("下载到的内容为空".to_string());
    }
    Ok(downloaded)
}

pub async fn bytes(response: Response, limit: u64) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    stream(response, limit, |chunk, _, _| {
        bytes.extend_from_slice(chunk);
        Ok(())
    }).await?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restricts_each_store_to_its_download_routes() {
        let allows = |store: Store, address: &str, resource| {
            store.allows(&Url::parse(address).unwrap(), resource)
        };
        assert!(allows(Store::Gutenberg, "https://www.gutenberg.org/ebooks/11.epub3.images", Resource::Epub));
        assert!(allows(Store::Gutenberg, "https://gutendex.com/books/?search=Alice", Resource::Page));
        assert!(allows(Store::Gutenberg, "https://gutenberg.pglaf.org/cache/epub/11/pg11-images-3.epub", Resource::Epub));
        assert!(!allows(Store::Gutenberg, "https://gutendex.com/admin/", Resource::Page));
        assert!(!allows(Store::Gutenberg, "https://gutendex.com/books/", Resource::Epub));
        assert!(!allows(Store::Gutenberg, "https://gutenberg.pglaf.org/cache/epub/11/pg12-images-3.epub", Resource::Epub));
        assert!(!allows(Store::Gutenberg, "https://gutenberg.pglaf.org/cache/epub/11/pg11-images-3.epub", Resource::Page));
        assert!(allows(Store::Wenku8, "https://opds.wol.moe/zh_CN/epub/book.epub", Resource::Epub));
        assert!(allows(Store::Sudugu, "https://www.sudugu.cc/modules/article/packdown.php", Resource::Segment));
        assert!(!allows(Store::Gutenberg, "https://opds.wol.moe/zh_CN/epub/book.epub", Resource::Epub));
        assert!(!allows(Store::Sudugu, "https://www.sudugu.cc/catalog", Resource::Segment));
        assert!(!allows(Store::Gutenberg, "http://www.gutenberg.org/ebooks/11.epub3.images", Resource::Epub));
    }

    #[test]
    fn response_size_is_checked_before_writing_to_the_consumer() {
        let response = Response::from(http::Response::new("abcdef"));
        let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
        runtime.block_on(async {
            let mut consumed = 0;
            let result = stream(response, 4, |chunk, _, _| {
                consumed += chunk.len();
                Ok(())
            }).await;
            assert!(result.is_err());
            assert_eq!(consumed, 0);
            let exact = Response::from(http::Response::new("abcd"));
            assert_eq!(bytes(exact, 4).await.unwrap(), b"abcd");
        });
    }
}
