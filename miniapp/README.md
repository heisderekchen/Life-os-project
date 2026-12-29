# 爱轻松工作台

在微信开发者工具中打开本目录，选择自己的 AppID，配置 request 合法域名 https://heisderek.com 。仓库仅包含游客配置。

浏览器登录 https://heisderek.com/workbench/mini-connect 后生成一次性连接码，在本人小程序内输入。连接码 90 秒内有效，设备会话最长两小时。原账号退出、授权失效或服务重启后需重新连接。

本地验证使用 `node --test miniapp/tests/native.test.cjs` 和 `TEST_MINI_CLIENT=1 node deploy/standalone/scripts/test-platform-http.mjs`。后者以临时数据库验证任务列表、详情、状态冲突、归档及撤销。
