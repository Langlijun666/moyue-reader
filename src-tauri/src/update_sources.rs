#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Mirror,
    Github,
}

impl Source {
    pub fn label(self) -> &'static str {
        match self {
            Self::Mirror => "国内镜像",
            Self::Github => "GitHub",
        }
    }

    pub fn endpoint(self, online: bool) -> &'static str {
        match (self, online) {
            (Self::Mirror, false) => "https://moyue-release-files.oss-cn-hangzhou.aliyuncs.com/updates/latest.json",
            (Self::Mirror, true) => "https://moyue-release-files.oss-cn-hangzhou.aliyuncs.com/updates/online/latest.json",
            (Self::Github, false) => "https://github.com/Langlijun666/moyue-reader/releases/download/latest-local/latest.json",
            (Self::Github, true) => "https://github.com/Langlijun666/moyue-reader/releases/download/latest-online/latest-online.json",
        }
    }

    pub fn installer(self, online: bool, version: &str) -> Result<String, String> {
        let parts: Vec<_> = version.split('.').collect();
        if parts.len() != 3 || parts.iter().any(|part| part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit())) {
            return Err("更新版本号不符合安装包命名规则".to_string());
        }
        let (edition, name, prefix) = if online {
            ("online", "Moyue.Online", "updates/online")
        } else {
            ("local", "Moyue", "updates")
        };
        let asset = format!("{name}_{version}_x64-setup.exe");
        Ok(match self {
            Self::Mirror => format!("https://moyue-release-files.oss-cn-hangzhou.aliyuncs.com/{prefix}/{asset}"),
            Self::Github => format!("https://github.com/Langlijun666/moyue-reader/releases/download/{edition}-v{version}/{asset}"),
        })
    }
}

pub fn check_order(source: &str) -> &'static [Source] {
    match source {
        "mirror" => &[Source::Mirror],
        "github" => &[Source::Github],
        _ => &[Source::Mirror, Source::Github],
    }
}
