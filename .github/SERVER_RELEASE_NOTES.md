## Tokage Server v{{VERSION}}

压缩包里是无界面的 `tokage` 和构建好的网页 `dist/`。这是服务器版，和桌面安装包的 `v*` Release 分开。

The archive contains the headless `tokage` binary and the built web UI in `dist/`. This server release is separate from the desktop `v*` release.

### 下载 / Downloads

| 平台 (Platform) | 文件 (Archive) |
| :--- | :--- |
| **macOS** Apple Silicon (`ARM64`) | `tokage-server_{{VERSION}}_aarch64-apple-darwin.tar.gz` |
| **Linux** x86_64（Ubuntu 22.04 或更新） | `tokage-server_{{VERSION}}_x86_64-unknown-linux-gnu.tar.gz` |
| **Windows** x64 | `tokage-server_{{VERSION}}_x86_64-pc-windows-msvc.zip` |

校验和见 `SHA256SUMS.txt`。Checksums are in `SHA256SUMS.txt`.

### 启动 / Start

解压后进入该目录。Extract the archive and enter that directory.

```bash
./tokage serve
```

Windows:

```bat
tokage.exe serve
```

页面在 <http://127.0.0.1:8787>。当前目录下的 `dist/` 会自动作为网页目录。The page is at <http://127.0.0.1:8787>. `./dist` is used automatically.

对外监听必须带令牌。A non-loopback bind requires a token:

```bash
./tokage serve --bind 0.0.0.0:8787 --token "$TOKAGE_TOKEN"
```

浏览器打开一次 `http://<host>:8787/?token=...`，令牌会留在这个标签页里。Open that URL once; the token stays in the browser tab.

`--root DIR` 可以重复，用来限制任务能够访问的项目目录。Repeat `--root DIR` to keep project paths inside those directories.

数据目录与桌面版相同（`dev.tokage.app`）。需要分开存放时加上 `--data-dir`。Data uses the same directories as the desktop app. Pass `--data-dir` to choose another one.
