# 发布与变更登记

日常任务完成代码修改、必要验证和源码同步后，只给实际改动的发布单元追加简短中文说明。保留原有内容，使用稳定任务 ID、真实提交和测试证据。需要时运行本机开发构建。正式打包、分发、部署、升级版本号和写发布历史均须用户明确确认。

从工作区根目录运行 `python -X utf8 web/deploy/version_manager/client.py append mp --id 任务编号 --note "更新说明" --commit 仓库=完整SHA --evidence "验证结果"`。多仓提交可重复传入 `--commit`。登记失败保留 outbox，使用 `client.py replay` 重放。项目键、兼容登记和恢复见工作区 `web/deploy/version_manager/README.md`。交付时列出登记 ID、测试、未提交项和发布状态。

本地编译使用原微信开发者工具。开发版上传、平台审核通过和正式上线分别依据平台回执记录。
