# 发布与 OSS 镜像

## 自动发布

推送 `local-v*` 或 `online-v*` 标签后，Release 工作流会分别发布 Local 或 Online Windows 安装包。也可以从 GitHub Actions 手动运行 Release，填写对应的 `edition` 和 `version`。

Release 先运行 CI 回归检查。两版前端与原生检查全部通过后才会开始打包和上传。

1. 构建 Windows NSIS 安装包
2. 上传 GitHub Release
3. 更新 GitHub 的发行版专用清单，安装包指向对应的 GitHub Release
4. 向 OSS 上传同一安装包及签名，再更新指向 OSS 安装包的 `latest.json`
5. 通过 Tauri 签名保证 OSS 文件没有被篡改

### 一次性配置

在阿里云创建 RAM 用户，只授予这个 Bucket 的上传权限：

```json
{
  "Version": "1",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["oss:PutObject"],
      "Resource": ["acs:oss:*:*:moyue-release-files/updates/*"]
    }
  ]
}
```

不要使用主账号 AccessKey。

在 GitHub 仓库 Settings → Secrets and variables → Actions 添加：

```text
ALIYUN_OSS_ACCESS_KEY_ID
ALIYUN_OSS_ACCESS_KEY_SECRET
TAURI_SIGNING_PRIVATE_KEY
TAURI_SIGNING_PRIVATE_KEY_PASSWORD
```

### 发布

先更新 `CHANGELOG.md`、README 下载链接和 `versions/` 下对应的版本记录。将发布提交同步到 `main`，再从该提交创建标签。工作流使用标签中的版本号同步安装包版本。

```powershell
$version = "0.34.9"
git tag "local-v$version"
git tag "online-v$version"
git push --atomic origin "local-v$version" "online-v$version"
```

两个工作流成功后，确认对应 GitHub Release 含安装包、签名和更新清单，并检查两个 OSS 清单中的版本号与安装包下载地址。 [Local 清单](https://moyue-release-files.oss-cn-hangzhou.aliyuncs.com/updates/latest.json) · [Online 清单](https://moyue-release-files.oss-cn-hangzhou.aliyuncs.com/updates/online/latest.json)

## 语音模型

语音引擎和模型文件很大，不需要每次发版都上传。

只有更新模型时才手动替换：

```text
tts/sherpa-onnx.tar.bz2
tts/vits-melo-tts-zh_en.tar.bz2
```

替换后同步更新 Rust 里的 SHA256 常量。

## 网站

网站源码在 `site/`。

推送 `main` 且 `site/**` 有变化时，GitHub Actions 会自动部署 GitHub Pages：

```text
https://langlijun666.github.io/moyue-reader/
```

下载按钮优先读取 OSS 清单。清单不可用时，从 GitHub Release 查找对应版本的安装包。
