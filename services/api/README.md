# 衣序私有试穿服务

FastAPI + SQLite WAL。当前可运行API和任务worker；没有自带模型权重，默认云额度0，生成能力不可用时返回明确错误。

## 启动
见项目根目录 [docs/quickstart.md](../../docs/quickstart.md)。必须配置 `YIXU_ACCESS_TOKEN` 或 `YIXU_ACCESS_TOKEN_FILE`，API与worker使用同一 `YIXU_DATA_DIR`。默认仅在loopback运行。

## 代码
- `app/main.py`：受保护的媒体/任务/能力接口。
- `app/jobs.py`：输入/同意校验、事务幂等与预算、取消/删除/恢复查询。
- `app/worker.py`：单任务领取、心跳/租约与远端状态恢复；上装配下装时先换下装再换上装；免费的本机模型中断后标为失败，付费或远端的仍进入待核对。
- `app/media.py`：图片格式/大小/EXIF校验、私有存储，视频需要ffprobe。
- `app/providers.py`：本地照片HTTP适配、FASHN可选照片适配。未实现的视频模式禁用。
- `app/database.py`：schema v10，拒绝较新数据库；保存按账号和版本区分的用户协议确认凭据，请求摘要及预算不会随任务删除被清除。

`requirements.lock`记录本机验证版本；不包含GPU推理依赖。测试中的假provider和MockTransport不访问外部AI，不代表真实试穿效果。

## 当前限制
默认是单家庭口令；账号、配额和加密云存储是可选功能，默认关闭。没有经过独立安全审计。部署到公网前需要额外审查，不能直接暴露ComfyUI或模型端口。真实AI与安卓状态见 [verification.md](../../docs/verification.md)。
