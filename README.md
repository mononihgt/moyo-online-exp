# Moyo 双人战争游戏实验平台

Moyo 是一个自托管的在线行为实验平台。两名参与者在约定时间进入同一房间，阅读各自的指导语，完成理解测验和实时对局，最后填写后测问卷并查看报酬。

主试可以配置地图、兵力和游戏规则，开放预约，监控对局并核对付款。每个房间在进入指导语阶段时保存实验配置，便于研究者结合逐回合数据复查实验过程。

## 本地运行

准备 Python 3.12、uv、Node.js 20+、npm 和 MariaDB 10.11。按照[开发指南](docs/DEVELOPMENT.md#本地开发)创建本地数据库并配置 `.env`，然后在仓库根目录执行

```bash
uv sync
uv run alembic upgrade head
npm --prefix frontend ci
npm --prefix frontend run build
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1
```

打开 [管理端](http://127.0.0.1:8000/admin/login)配置实验材料和房间。参与者从[登录页](http://127.0.0.1:8000/login)预约场次。完整后测流程需要配置 JATOS 3.11.x。

## 项目文档

- [开发指南与实验规则](docs/DEVELOPMENT.md)涵盖代码目录、游戏机制、测试和数据导出。
- [JATOS 测试指南](docs/JATOS_TESTING.md)介绍问卷组件和结果同步的验证流程。
- [部署与运维](DEPLOYMENT.md)介绍 Docker Compose、HTTPS、备份与升级。房间连接与计时任务由单个 Uvicorn worker 管理。
