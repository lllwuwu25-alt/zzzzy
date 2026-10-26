# 错题本

飞书直连内部验收版：每位用户配置自己的自建应用，不需要卖家服务器或域名。参见[配置、迁移与验收说明](docs/feishu-sync/README.md)。当前测试分支不是已通过真实双设备验收的公开销售版本。

一个本地优先的桌面错题整理与复习应用。支持截图收录、可选 DeepSeek 图片识别、连续整理、图片标注、分层题库和自定义复习周期。

图片可以直接从 Finder 或 Windows 资源管理器拖入。批注器支持画笔、荧光笔、文字、箭头、形状、局部擦除、答案遮挡、裁剪、旋转、缩放和平移，所有操作均非破坏式自动保存。

图片默认保存在本机，不自动识别。配置 API 后，点击“AI 辅助识别”即将本题图片发送至 DeepSeek；识别结果由用户核对后采用。复习周期可选择自适应安排，也可为“重来 / 困难 / 良好 / 简单”分别设置固定天数。

## 下载与安装

前往 [Releases 下载页](https://github.com/lllwuwu25-alt/zzzzy/releases)，按照设备选择安装包：

| 你的设备 | 下载这个文件 |
| --- | --- |
| Mac，Apple M1 / M2 / M3 / M4 芯片 | 文件名含 `aarch64` 的 `.dmg` |
| Mac，Intel 芯片 | 文件名含 `x64` 或 `x86_64` 的 `.dmg` |
| Windows 10 / 11 | 文件名含 `x64-setup` 的 `.exe` |

> 普通用户不需要下载 `.tar.gz`、`.sig`、`Source code.zip` 或 `Source code.tar.gz`。

不知道自己的 Mac 是哪种芯片，或遇到系统拦截时，请查看 [完整下载与安装说明](DOWNLOAD.md)。

## 本地开发

需要 Node.js LTS、Rust stable，以及对应系统的 Tauri 开发依赖。

```bash
npm ci
npm run dev
```

启动桌面应用：

```bash
npm run desktop:dev
```

本地构建安装包：

正式构建前必须按 [离线授权说明](LICENSE-GUIDE.md) 配置卖家工具导出的发行公钥。当前公钥留空时会主动阻止正式构建；网页开发预览不受影响。

```bash
npm run desktop:build
```

## GitHub 自动打包

仓库包含 `.github/workflows/release.yml`，会为以下平台生成安装包：

- macOS Apple Silicon
- macOS Intel
- Windows x64

发布新版本时，先同步修改 `package.json`、`src-tauri/Cargo.toml` 和 `src-tauri/tauri.conf.json` 中的版本号，然后任选一种方式：

1. 在 GitHub Actions 中手动运行 `Build desktop installers`。
2. 推送版本标签，例如 `v0.1.0`。

由版本标签触发时，三个安装目标全部构建成功后会自动公开发布；任一目标失败时会保留草稿，不会向用户展示不完整的版本。

macOS 当前使用 ad-hoc 签名，适合内部测试和个人分发；若要面向公众稳定分发，建议配置 Apple Developer ID 与公证。

## 离线设备授权

永久离线激活，每笔购买最多签发两台设备；卖家在独立本地工具中签发，安装包只包含验证公钥。未激活时保留已有资料的查看与完整备份导出。换机需人工处理，旧离线授权无法远程撤销。

卖家初始化、签发、换机、私钥备份与发行配置见 [离线授权使用说明](LICENSE-GUIDE.md)。卖家工具首版是中文菜单终端工具，执行 `npm run license:admin`；请勿把保险库或密码放进源码与 CI。

## 数据

应用不需要登录。绑定本地工作区后，数据会写入用户选择文件夹中的 `notebook.json`，同时保留设备内副本。

网页预览使用浏览器本机的 IndexedDB 保存题目和原图，首次打开会自动迁移旧版 localStorage 中的数据，并保留旧值作为恢复备份。迁移后请继续使用同一个浏览器和预览地址；清理网站数据会删除浏览器中的错题，建议定期在设置中导出备份。
