# Kikoeta 歌词回写改造方案（基于作品文件接口）

> 背景：上游 `Number178/kikoeru-express` 在 PR #140 的评审中明确指出：
> 1. `POST /api/media/save-lrc/:id` 是旧时期没有文件接口时的妥协，不再扩展它，也不新增专用回写接口，直接复用现有 `/api/files/:id/*`。
> 2. 写入位置必须由用户决定，不再强制写入固定子目录 `kikoeta.lrc/` 或 `.kikoeta.lrc` 后缀；外部客户端可提供默认路径，但用户必须能自行修改。
> 3. 写回的歌词就是普通本地歌词文件，不再新增 `writeback` 歌词类型，也不改动 `db.ts` 扩展状态位。
> 4. 不再专门为歌词回写新增配置项、16 位密钥及独立鉴权逻辑；如收紧权限，统一加在 `/api/files/:id/*` 上。

## 1. 服务端改动范围

服务端不新增路由、不修改 `save-lrc` / `config` / `db.ts` / `lyric_status`，仅在现有作品文件管理接口 `/api/files/:id/*` 上做两项通用增强：

1. **上传冲突策略（`POST /api/files/:id/upload`）**：
   - 增加可选表单字段 `onConflict`：`rename`（默认，保持旧行为）/ `overwrite`（覆盖同名普通文件，拒绝覆盖目录与符号链接）/ `error`（同名时记入 `errors`，不修改原文件）。
   - 非法值返回 HTTP 400。
   - 上传成功后仍沿用 `finalizeChange` 自动重扫 `memo.isContainLyric`、`t_work.lyric_status`（`local`）与 `t_track`，客户端无需额外触发扫描。
2. **文件写接口角色校验（`src/routes/workFiles.ts`）**：
   - 开启 `config.auth` 时，7 个写接口（`rename`、`mkdir`、`move`、`copy`、`delete`、`upload`、`fix-gbk`）统一校验 `req.user.group`，仅允许 `user` 与 `administrator`，`guest` 返回 HTTP 403。
   - `requireWorkFileWriteRole` 置于 `uploadMiddleware` 之前，避免未授权请求先落盘临时文件。
   - 只读接口（`tree`、`download`、`content`）保持不变。

## 2. 外部客户端（Kikoeta）接入约定

1. **能力探测**：请求 `GET /api/caniuse?apiName=work_files` 确认 `supported: true`；再请求 `GET /api/files/:id/tree` 检查 `writable: true`（远程只读库直接跳过或提示）。
2. **路径由用户决定**：在客户端展示目标作品的目录树，允许用户自行选择写入目录与文件名（可预填默认位置如音轨所在目录 + `<音轨名>.lrc`，但必须可改）。
3. **写入文件**：目标子目录不存在时先调用 `POST /api/files/:id/mkdir`，再调用 `POST /api/files/:id/upload` 上传普通 `.lrc` 文件，按用户意图选择 `onConflict`（`rename` / `overwrite` / `error`）。
4. **状态同步**：`upload` 响应返回时服务端已完成 `memo`、`lyric_status=local` 与 `t_track` 对账，普通 `.lrc` 可立即被 `query-lrc` / `check-lrc` 匹配。

## 3. 回退与清理内容

- 删除旧回写专用文件：`src/auth/kikoetaWriteback.ts`、`src/filesystem/kikoetaLyrics.ts` 及对应 5 个测试文件。
- 还原 `src/app.ts`、`src/config.ts`、`src/routes/config.ts`、`src/routes/media.ts`、`src/database/db.ts`、`src/database/schema.ts`、`src/routes/metadata.ts`、`src/filesystem/utils.ts`、`src/filesystem/workScanQueue.ts`、`test/routes/media-lyric.test.ts`、`test/unit/dbMetadata.test.ts` 与 `.ai/knownledge/服务器总体架构.md` 至基线 `3e524e4`。
- `kikoeru-quasar` 同步撤回设置页「Kikoeta 歌词回写」配置卡片与「回传歌词」标签筛选。

## 4. 测试覆盖

- `test/routes/workFiles.test.ts`：
  - 上传普通 `.lrc` 后自动更新 `memo.isContainLyric = true`、`lyric_status = 'local'`、`t_track` 并可被 `GET /api/media/query-lrc/:id/:seq` 匹配；
  - `onConflict` 的 `rename` / `error` / `overwrite`（含同名目录拒绝覆盖）与非法值 400 校验。
- `test/routes/workFiles-auth.test.ts`：
  - 开启 `auth: true` 时，`guest` 可读 `tree`/`content`/`download`，调用全部 7 个写接口均返回 403 且不会写入文件；`user` 与 `administrator` 可正常写入。
