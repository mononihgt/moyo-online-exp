#!/usr/bin/env bash
# From the verified production release f23f544, update only the admin frontend bundle.
set -euo pipefail
cd "$(dirname "$0")/.."
host=hongkong-debian
rev=$(git rev-parse --short=12 HEAD)
base_rev=f23f5449bd61
src_files=(frontend/src/admin/Library.tsx frontend/src/admin/pages/GameRuleProfilesPage.tsx frontend/src/admin/pages/InstructionsPage.tsx frontend/src/admin/pages/MapGroupsPage.tsx frontend/src/admin/pages/QuestionnairesPage.tsx frontend/src/admin/pages/TroopProfilesPage.tsx frontend/src/styles/admin-library.css)
git diff --quiet HEAD -- frontend/src || { echo '前端源码存在未提交修改'; exit 1; }
git show HEAD:frontend/src/admin/Library.tsx | grep -q 'MaterialSelection' || { echo '当前提交缺少材料卡片批量归档改动'; exit 1; }
npm --prefix frontend run build >/dev/null
grep -rq '退出批量归档' frontend/dist/assets/*.js || { echo '前端构建产物缺少批量归档界面'; exit 1; }
stage=$(ssh -o ConnectTimeout=8 "$host" 'umask 077; mkdir -p ~/moyo-deploy; mktemp -d ~/moyo-deploy/materials-batch.XXXXXXXX')
[[ "$stage" =~ ^/home/admin/moyo-deploy/materials-batch\.[[:alnum:]]+$ ]]
tar -C frontend -cf - dist | ssh "$host" "cd '$stage' && mkdir -p frontend && tar -C frontend -xf -"
git archive HEAD frontend/src | ssh "$host" "cd '$stage' && tar -xf -"
ssh "$host" "bash -s -- '$stage' '$rev' '$base_rev'" <<'REMOTE'
set -euo pipefail
stage=$1
rev=$2
base_rev=$3
cd /opt/moyo
exec 9> "$HOME/moyo-deploy/materials-batch.lock"
flock -n 9 || { echo '已有部署正在运行'; exit 1; }
current=$(docker compose ps -q app </dev/null)
old=$(docker inspect -f '{{.Image}}' "$current")
old_rev=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$old" 2>/dev/null || true)
if [ "$old_rev" = "$rev" ]; then
    curl -fsS https://267656.xyz:8000/healthz
    echo ' 已运行新版，无需重启'
    exit 0
fi
if [ "$old_rev" != "$base_rev" ]; then
    echo "当前线上版本 ${old_rev:-未知} 与预期 $base_rev 不一致，已停止更新"
    exit 1
fi
grep -rq '退出批量归档' "$stage/frontend/dist/assets/"*.js || { echo '暂存产物缺少批量归档界面'; exit 1; }
check_rooms() {
    docker compose exec -T app /app/.venv/bin/python - <<'PY'
import asyncio
from sqlalchemy import text
from app.db import init_engine
async def main():
    e=init_engine()
    async with e.connect() as c:
        rows=(await c.execute(text("""SELECT status,starts_at, TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(),starts_at)
            FROM rooms WHERE status NOT IN ('archived','draft') ORDER BY starts_at"""))).all()
        print("未结束场次（UTC）",rows,flush=True)
        if any(status not in ('open','full') or seconds < 90 for status,_,seconds in rows):
            raise SystemExit("有实验进行中或距离开始不足 90 秒，已停止更新")
    await e.dispose()
asyncio.run(main())
PY
}
check_rooms
tar -C /opt/moyo -cf "$stage/previous-src.tar" frontend/src
docker tag "$old" "moyo-app:before-$rev"
cat > "$stage/Dockerfile" <<EOF
FROM moyo-app:before-$rev
USER root
RUN rm -rf /app/frontend/dist
COPY --chown=1001:1001 frontend/dist/ /app/frontend/dist/
USER app
LABEL org.opencontainers.image.revision="$rev"
EOF
docker build -q -t "moyo-app:$rev" "$stage" </dev/null
docker run --rm --network none --entrypoint sh "moyo-app:$rev" -c "grep -rq '退出批量归档' /app/frontend/dist/assets"
check_rooms
rollback() {
    trap - ERR
    echo "部署验证失败，恢复上一版本" >&2
    tar -C /opt/moyo -xf "$stage/previous-src.tar"
    docker tag "$old" moyo-app:latest
    docker compose up -d --no-deps --no-build --wait --wait-timeout 50 app </dev/null
    exit 1
}
trap rollback ERR
cp -a "$stage/frontend/src/." /opt/moyo/frontend/src/
docker tag "moyo-app:$rev" moyo-app:latest
docker compose up -d --no-deps --no-build --wait --wait-timeout 50 app </dev/null
docker compose exec -T app sh -c "grep -rq '退出批量归档' /app/frontend/dist/assets"
asset=$(docker compose exec -T app sh -c 'basename /app/frontend/dist/assets/main-*.js' | head -1 | tr -d '\r')
curl --retry 3 --retry-delay 1 -fsS https://267656.xyz:8000/ | grep -q "/assets/$asset"
curl --retry 3 --retry-delay 1 -fsS "https://267656.xyz:8000/assets/$asset" | grep -q '退出批量归档'
curl --retry 3 --retry-delay 1 -fsS https://267656.xyz:8000/healthz
trap - ERR
echo
echo "部署成功 $rev，旧版保存在 $stage"
REMOTE
