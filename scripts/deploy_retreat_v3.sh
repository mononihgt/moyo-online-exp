#!/usr/bin/env bash
# From the verified production release 4725de1, update only the Python engine and runtime.
set -euo pipefail
cd "$(dirname "$0")/.."
host=hongkong-debian
rev=$(git rev-parse --short=12 HEAD)
files=(app/constants.py app/game/engine.py app/services/runtime.py)
git diff --quiet HEAD -- "${files[@]}" || { echo '后端文件存在未提交修改'; exit 1; }
git show HEAD:app/constants.py | grep -qx 'ENGINE_VERSION = 3'
stage=$(ssh -o ConnectTimeout=8 "$host" 'umask 077; mkdir -p ~/moyo-deploy; mktemp -d ~/moyo-deploy/retreat-v3.XXXXXXXX')
[[ "$stage" =~ ^/home/admin/moyo-deploy/retreat-v3\.[[:alnum:]]+$ ]]
git archive HEAD "${files[@]}" | ssh "$host" "cd '$stage' && tar xf -"
for file in "${files[@]}"; do
    printf '%s  %s\n' "$(git show "4725de1:$file" | shasum -a 256 | cut -d' ' -f1)" "$file"
done | ssh "$host" "cat > '$stage/base.sha256'"
ssh "$host" "bash -s -- '$stage' '$rev'" <<'REMOTE'
set -euo pipefail
stage=$1
rev=$2
cd /opt/moyo
exec 9> "$HOME/moyo-deploy/retreat.lock"
flock -n 9 || { echo '已有部署正在运行'; exit 1; }
files=(app/constants.py app/game/engine.py app/services/runtime.py)
(cd "$stage"; sha256sum "${files[@]}" > new.sha256)
current=$(docker compose ps -q app </dev/null)
old=$(docker inspect -f '{{.Image}}' "$current")
if sha256sum --status -c "$stage/new.sha256" && docker compose exec -T app sha256sum -c - < "$stage/new.sha256"; then
    curl -fsS https://267656.xyz:8000/healthz
    echo ' 已运行新版，无需重启'
    exit 0
fi
sha256sum -c "$stage/base.sha256"
docker compose exec -T app sha256sum -c - < "$stage/base.sha256"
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
tar cf "$stage/previous.tar" "${files[@]}"
docker tag "$old" "moyo-app:before-$rev"
cat > "$stage/Dockerfile" <<EOF
FROM moyo-app:before-$rev
COPY --chown=1001:1001 app/ /app/app/
LABEL org.opencontainers.image.revision="$rev"
EOF
docker build -q -t "moyo-app:$rev" "$stage" </dev/null
cat > "$stage/verify.py" <<'PY'
from app.constants import ENGINE_VERSION
from app.services.runtime import resolve_turn
from app.game.engine import Board
assert ENGINE_VERSION == 3
result=resolve_turn(Board(2,3,(2,1,2,0,2,0),(5,30,100,0,10,0)),[1],[0,1,4],
    seed=0,base_a_index=1,base_b_index=2,reinforcement_a=[10]*6,reinforcement_b=[10]*6,
    engine_version=ENGINE_VERSION,rules=dict(selectionMode="discrete",selectionLimit=None,
    weightMode=None,logisticsMode="dynamic6"))
assert sum(result.war_lost_p1)==30 and result.logistics_p1==0 and not any(result.soldier_policy_p1)
print("engineVersion=3，包围撤退检查通过")
PY
docker run --rm -i --network none --entrypoint /app/.venv/bin/python "moyo-app:$rev" - < "$stage/verify.py"
check_rooms
rollback() {
    trap - ERR
    echo "部署验证失败，恢复上一版本" >&2
    tar xf "$stage/previous.tar"
    docker tag "$old" moyo-app:latest
    docker compose up -d --no-deps --no-build --wait --wait-timeout 50 app </dev/null
    exit 1
}
trap rollback ERR
for f in "${files[@]}"; do cp "$stage/$f" "$f"; done
docker tag "moyo-app:$rev" moyo-app:latest
docker compose up -d --no-deps --no-build --wait --wait-timeout 50 app </dev/null
docker compose exec -T app sha256sum -c - < "$stage/new.sha256"
docker compose exec -T app /app/.venv/bin/python - < "$stage/verify.py"
curl --retry 3 --retry-delay 1 -fsS https://267656.xyz:8000/healthz
trap - ERR
echo
echo "部署成功 $rev，旧版保存在 $stage"
REMOTE
