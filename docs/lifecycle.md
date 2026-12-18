# 生命周期清理策略

平台把可再生文件和用户/审批事实分开管理。默认策略如下：

- 项目临时目录 `.studio-tmp`、`.studio-home`、`.studio-cache`、`.studio-render`：任务结束立即清理。
- 项目 `previews/`：保留最近 3 个视频预览；`review/`、源码、关键帧、审批快照和 `output/final.mp4` 永不由自动清理删除。
- 共享 Remotion bundle：保留最近 2 个源码指纹版本。
- `data/library` 公共素材库：不按时间自动删除；素材必须通过用户显式删除，或先变成 `rejected` 再由后续人工清理。因为它包含跨项目可复用资产和授权证据。
- `data/studio.db`：不通过文件清理；项目删除必须走 Store 级联删除并拒绝删除活动任务。

先查看预计释放空间：

```sh
npm run cleanup:lifecycle
```

确认后执行：

```sh
npm run cleanup:lifecycle -- --apply
```

清理脚本默认 dry-run，`--apply` 是唯一会删除可再生缓存和旧预览的入口。
