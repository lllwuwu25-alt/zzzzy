# 用户自带应用：权限与原生边界

核对日期：2026-10-26。接口文档已检查，真实应用审批与调用仍待拥有者在本机执行。

## 后台只配置用户自己的应用

先使用一个专用企业自建应用及应用身份权限 **`bitable:app`**。以下官方接口均列出这一兼容权限；本轮没有拼凑未经端到端核验的细粒度权限组合。企业管理员仍需完成发版审批和应用启用。

| 用途 | 官方接口 | 本版使用方式 |
| --- | --- | --- |
| 获取应用身份凭据 | [tenant_access_token](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/tenant_access_token) | `POST https://accounts.feishu.cn/oauth/v3/token`，`client_credentials`，读取 `access_token` / `expires_in`；凭据只留原生内存，过期重新获取，不使用用户 OAuth 或刷新令牌 |
| 新建/检查 Base | [创建 Base](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app/create) | 应用身份创建专用题库，省略 folder_token，不请求整个个人云盘 |
| 建表/核对字段 | [创建数据表](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table/create) | 创建操作表与 manifest 表，核对名称、字段类型和本题库 owner 标记 |
| 列表/查询/发布 | [新增记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/create) | 每页 100 条；不可变逻辑 ID + 哈希去重，飞书物理记录 ID 不作为产品授权 |
| 上传普通附件 | [上传素材](https://open.feishu.cn/document/server-docs/docs/drive-v1/media/upload_all) | 原字节、不静默压缩，`bitable_file` + 本 Base 的 app_token，正式关联到附件字段 |
| 大图片分片 | [预上传](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/drive-v1/media/upload_prepare)、[分片](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/drive-v1/media/upload_part)、[完成](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/drive-v1/media/upload_finish) | 超过普通上传阈值时按服务端策略分片，验证块数、块大小与最终内容哈希；仍遵守本地 25 MiB 单图上限 |
| 下载原图/操作 JSON | [下载素材](https://open.feishu.cn/document/server-docs/docs/drive-v1/media/download) | 先验证当前 Base 内附件记录，再获取二进制并核对长度、真实类型与 SHA-256；不跟随任意重定向 |

不申请 `offline_access`、用户信息、通讯录、消息或 `drive:drive`。不需要 OAuth 回调 URL、卖家域名或仓库中的 App Secret。

## 原生安全模型

- Secret 只通过一次配置表单送入固定原生命令，之后没有 JS 取回 Secret/Token 的命令。桌面使用系统凭据库，安卓使用 Keystore 加密私有存储；读取失败不降级明文。
- 原生 HTTPS 固定为 `accounts.feishu.cn` 与 `open.feishu.cn`。无用户自定义代理、任意 URL 下载或公用商家凭据。
- 连接文件严格校验版本和字段；混入 Secret、Token、未知 URL 或不支持区域时拒绝。当前只支持中国飞书，不宣称兼容 Lark。
- 本机题库按区域 + App ID + Base + library UUID 分区，异步响应在提交前再核对作用域。旧账户队列不发送到新题库。
- 应用安全存储按应用发行标识和用户 App ID 隔离；具体 Base 的传输能力还必须通过 manifest 和原生连接登记校验。Secret 属于应用级凭据，本身不是某一题库或两台设备的最小权限令牌。
- 飞书应用权限、资源权限、管理员启用状态是不同条件；成功换取 Token 不代表所有数据权限都通过。数据权限会在创建或加入时继续检查。
- `appToken` 是 Base 定位标识，不是 `access_token`；二维码/备份可以含前者，绝不能含后者。

## 错误处理

权限拒绝、结构变化、哈希冲突等情况停止写入；网络和限流采用有上限退避，达到重试上限后暂停。写入结果未知时先按稳定 ID 核对；建库结果不明则阻止盲目再建。云记录不齐、缺少原图或前序版本时不显示“已同步”。诊断仅含协议、阶段、计数和错误编号，不含应用/题库标识或正文。

这不是中央服务授权体系：持有用户自己 Secret 的设备仍可访问其应用资源。设备撤销需用户在飞书处理密钥，不以客户端 UI 代替服务端强制撤销。
