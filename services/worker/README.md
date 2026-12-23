# 衣序任务执行进程

执行实现位于 `../api/app/worker.py`，与 API 使用同一隔离 Python 环境、同一个 `YIXU_DATA_DIR` 和同一配置。

在项目根目录运行一次任务：

```bash
PYTHONPATH="D:/ccfile/AI_try_on/services/api" services/api/.venv/Scripts/python.exe -m app.worker --once
```

先按 `docs/quickstart.md` 配置 `YIXU_ACCESS_TOKEN` 或 `YIXU_ACCESS_TOKEN_FILE`。持续执行时去掉 `--once`。API 与 worker 分开启动；API 不会在 HTTP 请求中运行 GPU 推理。

- 一次只领取一个任务，用 SQLite 事务和心跳租约避免并发重复提交。
- 已知云任务 ID 在重启后只查询，不重新提交。
- 不确定是否已提交的任务进入 `submission_unknown`，保留预算，必须核对。免费的本机模型没有费用要核对：中断后直接标为 `failed`，可以删除或手动重试，不会自动重提。
- 上装配下装的任务连着调用两次本机模型，先下装、后上装，只保存最后一张图。
- 本地模型没有部署时拒绝生成，不会回传示例图。
- 不会在本地失败时自动切换付费云服务。
