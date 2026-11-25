# Gate A：桌面作者身份与会话

2026-11-20 · P2-03 · **合成环境内部测试通过；正式部署未验收。**

## 决策与协议

Windows Tauri 宿主启动固定路径下的 Python 后端身份进程，使用继承的标准输入和输出作为私有管道，不开启 HTTP 认证端点。包内页面通过唯一的 `desktop_identity` IPC 命令发起 `begin`、`status`、`renew` 或 `logout`。Tauri 权限只授予本地应用页面；命令再核对打包协议、页面来源与宿主提供的 WebView 标签。Vite 开发来源不具备该身份权限。WebView 只得到 `active` 与 `expiresIn` 或固定错误，不接收令牌、作者 ID、可授予权限或文件路径。宿主和子进程之间是最长 4096 字节的换行 JSON，动作和字段白名单化；无 HTTP 签发、浏览器存储、通用请求转发或 UI 指定权限。

作者 UUID 在当前 Windows 用户的本机档案持久化；重新启动时恢复同一 UUID，但窗口重新建立新会话。每个窗口使用独立的 256 位随机短期凭据，宿主在内存持有，后端保存摘要。15 分钟租约，续期换密、旧凭据失效，同一租约链最长 8 小时；过期、主动注销、窗口销毁、宿主或子进程退出都会终止会话。宿主收不到子进程回复时清空本地凭据并关闭通道，下次显式开始重建。SQLite 审计记录启动、签发、续期、撤销、检测到过期、拒绝和正常关闭，不含凭据。强制终止不能保证记下正常关闭事件。业务授权辅助方法要求后端提供精确命令/Project/Branch 授权，读不授写；未接正式业务请求。

## 文件与实测

- `apps/backend/novelos_api/desktop_identity.py` 和 `tests/test_desktop_session.py`：缺失、伪造、过期、撤销；跨窗口凭据重放、跨作品/分支授权、无写权限、异常子进程退出与旧凭据失效。测试还确认持久作者 UUID 不变。
- `apps/desktop/src-tauri/src/{main,identity}.rs`、`build.rs`、`tauri.conf.json`、`capabilities/desktop-identity.json`、Cargo 清单/锁：窗口绑定和宿主进程。锁只把现有 `serde_json` 提升为直接依赖。`cargo build --offline --locked --features custom-protocol`、同特性的 `cargo clippy ... -- -D warnings` 退出 `0`。
- `apps/desktop/scripts/smoke-desktop-identity.mjs`、`test/desktop-boundary.test.mjs`：真实 WebView2 两个窗口分别建立会话，一窗注销不影响另一窗，应用重启后两窗均未复用旧会话，页面未收到凭据；进程退出 `0`、诊断端口关闭。早期探针曾因 PowerShell 退出判断、页面初始化等待失败，可复跑脚本修正后通过。应用未接工作区或实际作品写入。

## 风险与审查点

正式路径要求可信部署资源中具备 `backend/python.exe` 和后端模块；缺失则不可用。目前没有签名安装器或正式运行时部署验证，真实 WebView2 使用独立合成目录和锁定开发运行时。当前信任 Windows 用户、应用目录权限及宿主和运行时供应链，不承诺防御同一用户有能力修改二进制、读进程内存或接管进程的情形，也不把本机 IP 当认证。Gate C 请审查部署权限、依赖完整性、多实例身份政策和后续正式请求的完整授权流程；不得暴露通用代理或将凭据交给页面。
