# 用户自带飞书应用直连同步 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有错题本中提供用户自带应用的飞书直连同步，不要求卖家服务器、域名或 ISV 商店分发。

**Architecture:** 复用 React/Tauri、本地串行持久化、图片编辑模型、备份与销售授权。新增独立 BYOC 状态与不可变操作日志，Rust 负责固定飞书接口及安全凭据，React 仅持有无密钥连接信息；旧网关空间保留且不自动迁移队列。

**Tech Stack:** React 19、TypeScript 5.9、Zustand 5、Vitest 3、Tauri API 2.11.1 / CLI 2.11.4、Rust reqwest/keyring、Android Keystore；不升级现有依赖或改写复习算法。

**Spec:** `docs/superpowers/specs/2026-10-26-feishu-byoc-direct-design.md`（2026-10-26 已批准）。

## Global Constraints

- 用户使用自己的 App ID / App Secret；没有厂商共用密钥、OAuth 网关或回调域名。
- 手机首次也填写自己的密钥；二维码/连接文件只含定位信息，不含 Secret、Token 或原题。
- 凭据不写入 localStorage、Notebook JSON、云记录、备份、日志、诊断或 CI；安全存储失败不降级明文。
- Notebook v1、原图、可编辑批注、题型、复习记录、现有算法与离线销售许可保留。
- 同步身份按 App ID + 飞书服务区域 + 题库 ID 隔离；不得向新空间发送旧队列。
- 并发修改保留分支、软删除与复习事实，不使用设备时间覆盖、不假设飞书 CAS/跨记录事务。
- 先真实电脑 + HONOR 90 联调，再交付更新测试包；未经真实验证不记通过。
- 仅现有独立测试分支；不修改 main、不公开 Release、不购买或部署服务器。
- Android 仅 `local.mistake.notebook.androidtest` 调试包；商业许可与长期发行签名不在本轮扩展。

## Review Focus

1. 飞书已写成功但响应丢失：重试不产生第二个逻辑操作，建库未知结果不盲目重建（任务 3、5）。
2. 手机与电脑同时离线评分后合并：两份评分事实都在，安排冲突可见且一次评分不半提交（任务 2、4）。
3. 批注 JSON 超过旧网关 16 KiB、图片超过旧下载 20 MiB：完整上传或保留待处理，不静默截断（任务 3、5）。
4. 扫入他人/损坏连接材料，或同步中切换题库：先验证且旧数据不上传到另一题库（任务 1、4、6）。
5. 系统凭据库锁定、密钥重置、卸载后仅剩备份：不丢本地资料，不假装连接成功，给出恢复入口（任务 1、6、8）。

---

## 仓库核验与文件边界

现状：`src/sync/engine.ts` 信任网关 revision/epoch/cursor；`src/store.ts` 已有串行持久化、首次连接备份和独立空间；`src/sync/protocol.ts` 限制单实体 16 KiB；`src/sync/client.ts` 限制下载 20 MiB，但桌面可导入 25 MiB 图片。`src-tauri/src/sync_session.rs` 和 `android.rs` 提供可复用的安全存储模式。`src/lib/fsrs.ts` 是项目自有算法，不能标成标准 FSRS 后换掉它。

- 新建 `src/sync/byoc/{protocol,codec,model,engine,client,controller}.ts`：依次负责校验、业务映射、纯状态迁移、调度、原生调用、UI 状态。
- 新建 `src-tauri/src/feishu/{mod,credentials,policy,api,bootstrap,media,tests}.rs`：窄命令、凭据、边界、接口、可恢复初始化、附件、原生测试。
- 新建 `src/components/sync/{FeishuDirectSettings,FeishuSetup,FeishuConnectionShare,FeishuConflicts}.tsx`：复用现有视觉样式与组件，不把所有逻辑堆回旧 CloudSettings。
- 修改 `types.ts`、`store.ts`、`lib/notebook.ts` 与导出边界：加入独立可选 `byoc` / `localByocSpaces`，旧 `sync` / `localSyncSpaces` 仍可读取。
- 修改 `CloudApplication.tsx`、设置入口、`MobilePairing.tsx`：默认使用 BYOC；旧网关不再后台自动请求，但已保存内容可备份和显式迁移。
- 新增同名 Vitest 测试、Rust 模块测试、`scripts/qa-feishu-byoc.mjs`、`docs/feishu-sync/byoc-*` 交付资料。

### Task 1: 直连协议、连接材料与安全凭据

**Files:** Create `src/sync/byoc/protocol.ts`, `protocol.test.ts`; Create `src-tauri/src/feishu/{mod,policy,credentials,tests}.rs`; Modify `src-tauri/src/lib.rs`.

**Interfaces:** `ConnectionInfo = { version:1; region:'feishu-cn'; appId:string; libraryId:string; appToken:string; tables:{operations:string;manifest:string} }`。`parseConnectionInfo(unknown):ConnectionInfo` 严格拒绝未知字段与凭据。原生命令 `feishu_save_credentials(appId,secret):CredentialStatus`、`feishu_credential_status(appId):CredentialStatus`、`feishu_forget_credentials(appId):void`；状态仅返回是否配置、脱敏应用标识，不返回密钥或 Token。

- [ ] 写失败测试：连接材料含 secret/token/额外 URL、未知版本、空表 ID 时拒绝；同 App 不同 Base 具有不同空间键；凭据库异常返回失败而不是成功。
- [ ] 运行 `npx vitest run src/sync/byoc/protocol.test.ts` 与 `cargo test --manifest-path src-tauri/Cargo.toml feishu`，确认测试因缺少实现失败。
- [ ] 实现严格 DTO、固定 `feishu-cn`（首版不接入 Lark）、安全存储适配；沿用 Keychain/Windows keyring/Android 私有桥接，测试用内存替身仅能由测试构造。
- [ ] 重跑上述命令通过，检查源代码无 JS 读取凭据命令、无任意 URL 代理；提交本任务文件。

### Task 2: 不可变操作、业务快照与分支合并

**Files:** Create `src/sync/byoc/{codec,model}.ts`, `codec.test.ts`, `model.test.ts`.

**Interfaces:** `DirectOperation = {version:1;id:string;deviceId:string;sequence:number;changes:EntityChange[];hash:string}`；每个 change 含实体种类、UUID、父操作 ID 集、墓碑或完整业务 payload。`DirectState` 含连接、设备序号、已知操作、head 集、outbox、冲突和附件缓存，不含凭据。`attachDirect(notebook,connection,deviceId):Notebook`、`prepareDirectCommit(previous,next):Notebook`、`mergeDirectOperations(notebook,ops):Notebook`、`resolveDirectConflict(notebook,entityKey,choice):Notebook` 为纯函数；哈希使用稳定排序 JSON 的 SHA-256，由 codec 统一生成/校验。

- [ ] 写失败测试：操作乱序/重复不改变结果；同 ID 不同 hash 拒绝；父版本缺失暂存、不错误覆盖；不同到达顺序产生相同 head 集；多次本地离线编辑串成父链。
- [ ] 补测试：题型、图示裁剪、原图引用、全部批注字段往返一致；两设备评分保留两份 review，评分与对应 schedule 在同一操作中提交；撤销评分、删除/恢复及并发编辑保留事实和冲突。
- [ ] 运行 `npx vitest run src/sync/byoc/model.test.ts src/sync/byoc/codec.test.ts` 验证失败；再实现上述函数。复用现有业务字段校验，不能把旧 revision 当新协议版本；大 payload 不沿用 16 KiB 限制。
- [ ] 重跑通过；用固定日期断言现有调度输出不变。提交本任务文件。

### Task 3: 原生飞书鉴权、初始化与附件读写

**Files:** Create `src-tauri/src/feishu/{api,bootstrap,media}.rs`; Extend `mod.rs`, `policy.rs`, `tests.rs`; Modify Cargo.toml/lock 仅在 reqwest multipart 必需时增加 feature。

**Interfaces:** 窄命令 `feishu_check_connection(appId)`、`feishu_bootstrap(appId,requestId)`、`feishu_join(connection)`、`feishu_scan_operations(connection,pageToken)`、`feishu_append_operation(connection,operation)`、`feishu_upload_blob(connection,id,mime,dataBase64,sha256)`、`feishu_download_blob(connection,reference)`。Token 仅原生内存缓存，过期重新获取；所有命令都检查本机授权与连接作用域。`BootstrapJournal` 在原生私有目录原子落盘，记录请求、已确认资源与未知结果，不含 Secret。

- [ ] 先用可注入 HTTP transport 写 Rust 失败测试：固定域名/路径、拒绝重定向、401 最多重新取凭据一次、限流按 Retry-After、响应上限、错误脱敏；不能把远端完整错误/headers 直接返回 UI。
- [ ] 补初始化测试：每确认一个资源就落盘；重启复用 manifest/table；同名无 owner 标记不认领；建库超时进入待核对，不自动再建；join 验证 manifest 和必要字段后才成功。
- [ ] 补附件测试：原图与编辑 JSON hash 不变；支持已有 25 MiB 导入上限，按飞书上传接口限制选择普通或分片上传；分片失败保留任务；下载重新校验 MIME、大小与 SHA-256；附件只能来自当前连接下已验证操作。完成的操作记录使用附件字段正式关联素材，不把未关联的临时上传 Token 当作永久可用附件。
- [ ] 运行 `cargo test --manifest-path src-tauri/Cargo.toml feishu` 验证失败，再实现；飞书接口形状逐一核对官方文档并在权限清单记录。使用应用身份，不调用普通用户 OAuth。
- [ ] 重跑通过并 `cargo check --manifest-path src-tauri/Cargo.toml`；锁文件无无关升级；提交。

### Task 4: Notebook v1 迁移、持久队列及空间隔离

**Files:** Modify `src/{types,store}.ts`, `src/lib/{notebook,license}.ts`、原生 Notebook 校验/导出边界（`src-tauri/src/lib.rs`, `exports.rs`）；Create `src/sync/byoc/store-integration.test.ts`；Extend existing备份测试。

**Interfaces:** Notebook 增加 `byoc?:DirectState`、`localByocSpaces?:Record<string,Omit<Notebook,'localSyncSpaces'|'localByocSpaces'>>`。`attachDirectNotebook(connection,deviceId):Promise<void>`、`switchDirectSpace(connection,deviceId):Promise<void>`、`transactDirectNotebook(build):Promise<void>` 使用现有串行 queueMutation；业务变更与 outbox 同一 JSON 提交，云端应用不再次入队。

- [ ] 写失败测试：旧 v1/旧网关备份读取不变；迁移先完整备份；磁盘失败业务和队列均不报告成功；重启恢复 inflight 为待核对；同步中切换连接阻止旧响应提交。
- [ ] 补隔离测试：本地无同步、网关 A、BYOC A/B 都保留且不自动混入；新空间不继承旧 workspacePath；清除副本有队列/冲突时拒绝；恢复业务备份不携带密钥。
- [ ] 测试先失败，再实现上述入口及严格解析；旧网关→BYOC 只允许备份后显式导入业务数据，不迁移 session/revision/outbox。
- [ ] 运行 `npx vitest run src/sync/byoc/store-integration.test.ts src/sync/store-integration.test.ts` 与原生校验测试通过，提交。

### Task 5: 直连同步循环、幂等恢复与完整附件

**Files:** Create `src/sync/byoc/{client,engine}.ts`, `client.test.ts`, `engine.test.ts`.

**Interfaces:** `DirectTransport` 暴露任务 3 的非凭据接口；`DirectRunner(transport,{read,commit})` 提供 `run():Promise<void>`、`downloadAll():Promise<void>`；运行中同实例合并调用，所有 await 后重新核对连接 scope。客户端网页模式明确“仅原生版支持真实直连”，不把 Secret 存浏览器、不伪造成功。

- [ ] 写失败测试：分页重复/循环 token/扫描中新增、父记录迟到、重复物理行、同逻辑 ID hash 冲突、写成功后响应中断；下一轮全量核对可补回迟到项。
- [ ] 补测试：先上传原图和编辑 JSON，最终发布操作；中断不会让半成品显示已同步；超过 16 KiB 批注和 20 MiB 原图完整往返；未知 append 先扫描同 ID，不能换 UUID 重发。
- [ ] 实现先扫描核对、再按父依赖上传、再扫描合并的循环；全量扫描分页 100、每轮安全上限 50,000 条，超限明确暂停且不显示“已同步”；退避沿用有上限重试，权限错误暂停。25 MiB 本地图片与大型编辑模型走附件，hash 是唯一完整性依据。
- [ ] `lastSuccess` 仅在本轮扫描完成、队列清空、冲突为零且必要附件确认后更新；下载缺失不把本机内容当删除。
- [ ] 重跑 `npx vitest run src/sync/byoc/engine.test.ts src/sync/byoc/client.test.ts` 通过，提交。

### Task 6: 连接状态机、恢复与无密钥分享

**Files:** Create `src/sync/byoc/controller.ts`, `controller.test.ts`; Modify `src/components/sync/CloudApplication.tsx`.

**Interfaces:** `useDirectCloud` 状态为 `unavailable|disconnected|checking|ready|initializing|preview|syncing|offline|paused|error`。动作 `checkDirectConnection(appId,secret)`、`createDirectLibrary()`、`joinDirectLibrary(info)`、`previewDirectSync()`、`confirmDirectSync()`、`syncDirectNow()`、`pauseDirectSync(paused)`、`disconnectDirect()`；二维码编解码只调用 `parseConnectionInfo`。Secret 不进入 Zustand，仅一次 invoke 后清空表单。

- [ ] 写失败测试：无凭据不请求旧网关；创建库必须显式点击；有连接材料不新建；首次上传先预览+备份；恢复时凭据丢失只提示重填，连接文件丢失不宣称可自动找回库。
- [ ] 补测试：快速重复点击不重建；连接验证中退出或切换不覆写新空间；密钥不出现在 store、二维码、备份或诊断；断开仅本机，不展示“撤销所有设备”。
- [ ] 实现前述动作及本地继续使用入口；保留旧网关资料备份入口，默认停止旧 runtime 的 OAuth/网关轮询。
- [ ] 运行 controller 测试及现有本地录题/销售授权测试通过，提交。

### Task 7: 电脑/手机设置向导、扫码与冲突界面

**Files:** Create `src/components/sync/{FeishuDirectSettings,FeishuSetup,FeishuConnectionShare,FeishuConflicts}.tsx` 及测试；Modify `MobilePairing.tsx`、原设置入口、`src/sync.css`、`src/mobile.css`。

**Interfaces:** 主界面依赖任务 6；向导分“准备自己的飞书应用 / 检查连接 / 新建或加入 / 首次同步预览”。分享组件只接受 `ConnectionInfo`，冲突组件接受 `DirectState` 中的分支和选择回调，不自行请求接口。

- [ ] 改 UI 前读取 impeccable 技能及相关参考；本任务不另做演示程序，沿用当前五款皮肤和 reduced-motion。
- [ ] 写失败呈现测试：个人账号/管理员前提可见；App Secret password 输入、保存后清空；手机扫码后仍要求填自己的密钥；错误保留已填非密钥字段；“新建”与“加入”清楚分开。
- [ ] 实现 QR、复制连接文本、导入/导出连接文件；扫码拒绝普通网页导航和恶意字段，取消相机有手动替代；显示“只断开本机，丢失设备请重置飞书密钥”。
- [ ] 冲突展示题干、答案、笔记、图片/批注差别及复习安排；提供本机/云端/保留两份，不能只有标题无法判断。
- [ ] Vitest 通过；浏览器 320/393/1280 宽度、200%缩放、键盘/焦点、深浅主题与 reduced-motion 冒烟；截图只使用合成数据；提交。

### Task 8: 全回归、真实联调指南与测试版交付

**Files:** Create `docs/feishu-sync/{byoc-setup,byoc-permissions,byoc-migration,byoc-verification}.md`, `scripts/qa-feishu-byoc.mjs`; Update README/旧部署文档标注被替代、`android-test.md`、`.github/workflows/android-test.yml`。

**Interfaces:** 验收记录每项标记 `通过（证据）/失败/未执行（原因）`；用户 Secret 仅在其安装后的原生设置输入，不上传 GitHub，不发聊天。

- [ ] 全回归：`npm test`、`npm run build`、`VITE_ANDROID_TEST=true npm run build`、`cargo test --manifest-path src-tauri/Cargo.toml`、`node --test scripts/android-project.test.mjs`；旧网关测试仍运行，但不作为直连通过证据。
- [ ] 用可注入飞书替身执行双设备/断网/并发/故障矩阵；1,000 张合成图片与多页历史进行基准，记录 API 次数、耗时和内存，不宣称无限容量。
- [ ] 指南给出准确后台顺序：创建专用应用→逐项添加已核对应用身份权限→发布管理员审批→本机检查→创建题库→保存连接文件→手机加入；无需手填字段 ID、服务器 URL 或回调域名。
- [ ] 用户真实应用验证鉴权、建表、上传/下载、重启恢复；电脑 + HONOR 90 Android 15 验证拍照/扫码/离线队列/键盘/返回键/Keystore；电脑关闭时手机继续同步。缺凭据/设备操作时明确未执行，并继续其余独立工作。
- [ ] CI 移除必需网关环境配置，加入 BYOC 测试但不加任何用户凭据；用户授权推送后才生成隔离 arm64 APK artifact，核验包 ID、签名、SHA-256，无公开 Release。
- [ ] 执行 verification-before-completion 和请求最终独立代码审查，修复重要问题；交付代码、配置指南、权限表、迁移/回滚步骤、验收记录及已验证测试包路径。真实测试阻断时不得把功能标为可售卖完成。

## 执行与检查点

建议由当前会话逐项实施，每项红→绿测试后局部提交；原生安全存储与协议接口耦合紧，先统一契约可减少返工。任务 1–6 属于功能核心；任务 7 的界面与任务 8 的真实验收不可省略。计划完成后先供用户审阅，确认执行方式再修改产品代码。
