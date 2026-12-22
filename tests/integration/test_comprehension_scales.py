import io
import json
import uuid
import zipfile
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import pytest
from PIL import Image

from conftest import (
    ApiClient,
    create_consent,
    create_instruction,
    create_map_group,
    create_questionnaire,
    create_room,
    create_troop_profile,
    fetch_all,
    fetch_one,
    questionnaire_protected_answers,
    upload_media,
    valid_identity_answers,
    wait_until,
)

from test_runtime_flows import (
    STAY_ROWS,
    _book,
    _complete_instructions,
    _connect,
    _open_room,
    _play_to_questionnaire,
    _playing_state,
    _recv_while,
    _start_game,
    _start_instructions,
)


COMPREHENSION = [
    {
        "id": "q1",
        "prompt": "对局的目的是",
        "options": [
            {"value": "a", "label": "获得最大的士兵收益"},
            {"value": "b", "label": "占领最多的领地"},
        ],
        "correctValue": "a",
        "explanation": "士兵总量决定收益。",
    },
    {
        "id": "q2",
        "prompt": "如何取消集合区",
        "options": [
            {"value": "a", "label": "鼠标左键"},
            {"value": "b", "label": "鼠标右键"},
        ],
        "correctValue": "a",
        "hint": "请查看操作方法。",
    },
]

PLAYERS = (("测验甲", "13700003001"), ("测验乙", "13700003002"))


def _participants(server):
    clients = []
    for name, phone in PLAYERS:
        client = ApiClient(server.base_url).login_participant(name, phone)
        client.consent()
        clients.append(client)
    return clients


def _setup_room(server, *, scale_pay_cents=0, questionnaire=None, comprehension=True):
    admin = ApiClient(server.base_url).login_admin()
    create_consent(admin)
    if questionnaire is None:
        questionnaire = create_questionnaire(admin)
    profile = create_troop_profile(admin, STAY_ROWS)
    map_group = create_map_group(
        admin,
        profile["id"],
        rows=3,
        cols=3,
        formal_trials=len(STAY_ROWS) - 1,
        scale_pay_cents=scale_pay_cents,
    )
    instruction_1 = create_instruction(
        admin,
        map_group["id"],
        1,
        "玩家1指导语",
        comprehension_questions=COMPREHENSION if comprehension else None,
    )
    instruction_2 = create_instruction(
        admin,
        map_group["id"],
        2,
        "玩家2指导语",
        comprehension_questions=COMPREHENSION if comprehension else None,
    )
    room = create_room(
        admin,
        map_group["id"],
        instruction_1["id"],
        instruction_2["id"],
        questionnaire["id"],
        starts_in_seconds=2,
    )
    return admin, map_group, questionnaire, room


def _submit_quiz(ws, client_msg_id: str, answers: dict, expected_attempts: int) -> dict:
    ws.send("comprehension_submit", clientMsgId=client_msg_id, answers=answers)
    return _recv_while(
        ws,
        lambda message: message.get("type") == "instruction_state"
        and message["instruction"]["comprehension"]["attemptCount"] >= expected_attempts,
        "理解测验提交结果",
    )


def _error_after(ws, message_type: str, **fields) -> dict:
    ws.send(message_type, **fields)
    return _recv_while(
        ws,
        lambda message: message.get("type") == "error",
        "错误消息",
    )


@pytest.mark.integration
def test_comprehension_quiz_required_before_game(server):
    _, _, _, room = _setup_room(server)
    participant_a, participant_b = _participants(server)
    _book(SimpleNamespace(room=room), participant_a, participant_b)
    ws_a, ws_b, _waiting_a, _waiting_b = _open_room(server, participant_a, participant_b)
    _start_instructions(ws_a, ws_b)
    _complete_instructions(ws_a, ws_b)

    error = _error_after(ws_a, "enter_game")
    assert error["code"] == "instruction_incomplete"

    state = _submit_quiz(ws_a, "quiz-wrong-1", {"q1": "a", "q2": "b"}, 1)
    comprehension = state["instruction"]["comprehension"]
    assert comprehension["passed"] is False
    assert comprehension["lastAttempt"]["results"]["q1"]["correct"] is True
    assert comprehension["lastAttempt"]["results"]["q1"]["explanation"] == "士兵总量决定收益。"
    assert comprehension["lastAttempt"]["results"]["q2"]["correct"] is False
    assert comprehension["lastAttempt"]["results"]["q2"]["hint"] == "请查看操作方法。"
    assert all("correctValue" not in question for question in comprehension["questions"])
    assert all("hint" not in question for question in comprehension["questions"])
    assert all("explanation" not in question for question in comprehension["questions"])

    ws_a.send(
        "comprehension_submit",
        clientMsgId="quiz-wrong-1",
        answers={"q1": "a", "q2": "b"},
    )
    ws_a.recv_until("room_state")

    def attempts_count() -> int:
        row = fetch_one(
            "SELECT COUNT(*) AS total FROM comprehension_attempts WHERE room_id = %s",
            (room["id"],),
        )
        return int(row["total"])

    wait_until(lambda: attempts_count() == 1, timeout=10)

    _submit_quiz(ws_a, "quiz-correct-2", {"q1": "a", "q2": "a"}, 2)
    _submit_quiz(ws_b, "quiz-correct-b", {"q1": "a", "q2": "a"}, 1)

    ws_a.send("enter_game")
    ws_b.send("enter_game")
    state_a = _playing_state(ws_a)
    _playing_state(ws_b)
    assert state_a["status"] == "playing"
    assert attempts_count() == 3
    passed = fetch_all(
        "SELECT comprehension_passed_at FROM room_participants WHERE room_id = %s",
        (room["id"],),
    )
    assert all(row["comprehension_passed_at"] is not None for row in passed)

    admin = ApiClient(server.base_url).login_admin()
    export = admin.json("GET", f"/admin/api/rooms/{room['id']}/export.json")
    for role in ("player1", "player2"):
        questions = export["instructions"][role]["comprehensionQuestions"]
        assert [question["correctValue"] for question in questions] == ["a", "a"]
    attempt_counts = sorted(
        participant["instruction"]["comprehension"]["attemptCount"]
        for participant in export["participants"]
        if participant["instruction"] is not None
    )
    assert attempt_counts == [1, 2]


@pytest.mark.integration
def test_comprehension_state_survives_restart(server):
    _, _, _, room = _setup_room(server)
    participant_a, participant_b = _participants(server)
    _book(SimpleNamespace(room=room), participant_a, participant_b)
    ws_a, ws_b, _waiting_a, _waiting_b = _open_room(server, participant_a, participant_b)
    _start_instructions(ws_a, ws_b)
    _complete_instructions(ws_a, ws_b)
    _submit_quiz(ws_a, "quiz-before-restart", {"q1": "a", "q2": "b"}, 1)
    ws_a.close()
    ws_b.close()

    server.restart()

    ws_a, snapshot_a = _connect(server, participant_a)
    comprehension = snapshot_a["instruction"]["comprehension"]
    assert snapshot_a["status"] == "instructions"
    assert comprehension["attemptCount"] == 1
    assert comprehension["passed"] is False
    assert comprehension["lastAttempt"]["results"]["q2"]["hint"] == "请查看操作方法。"

    ws_b, _snapshot_b = _connect(server, participant_b)
    _submit_quiz(ws_a, "quiz-after-restart", {"q1": "a", "q2": "a"}, 2)
    _submit_quiz(ws_b, "quiz-b-after-restart", {"q1": "a", "q2": "a"}, 1)
    ws_a.send("enter_game")
    ws_b.send("enter_game")
    assert _playing_state(ws_a)["status"] == "playing"


@pytest.mark.integration
def test_instruction_copy_and_preset_materialize(server):
    admin = ApiClient(server.base_url).login_admin()
    create_consent(admin)
    profile = create_troop_profile(admin, STAY_ROWS)
    map_group = create_map_group(admin, profile["id"], formal_trials=len(STAY_ROWS) - 1)
    instruction = create_instruction(
        admin, map_group["id"], 1, "玩家1指导语", comprehension_questions=COMPREHENSION
    )

    copied = admin.json(
        "POST",
        f"/admin/api/instructions/{instruction['id']}/copy",
        json={"mapGroupVersionId": map_group["id"], "role": 2},
    )["instruction"]
    assert copied["name"].endswith("-B")
    assert copied["status"] == "draft"
    assert copied["contentMarkdown"] == "玩家1指导语"
    assert [question["id"] for question in copied["comprehensionQuestions"]] == ["q1", "q2"]

    presets = admin.json("GET", "/admin/api/questionnaire-presets")["presets"]
    keys = {preset["key"] for preset in presets}
    assert keys == {"svo_primary", "rmet_adult_zh"}

    first = admin.json(
        "POST", "/admin/api/questionnaire-presets/rmet_adult_zh/materialize", json={}
    )
    second = admin.json(
        "POST", "/admin/api/questionnaire-presets/rmet_adult_zh/materialize", json={}
    )
    assert len(first["pages"]) == 37
    assert len(first["glossary"]) >= 90
    assert len(second["pages"]) == 37
    for first_page, second_page in zip(first["pages"], second["pages"]):
        first_question = first_page["questions"][0]
        second_question = second_page["questions"][0]
        assert first_question["imageAssetId"] == second_question["imageAssetId"]
        assert len(first_question["options"]) == 4
        assert first_question["answerKey"] in {
            option["value"] for option in first_question["options"]
        }

    svo = admin.json(
        "POST", "/admin/api/questionnaire-presets/svo_primary/materialize", json={}
    )
    assert len(svo["pages"]) == 1
    assert len(svo["pages"][0]["questions"]) == 7
    assert svo["pages"][0]["questions"][0]["example"] is True

    comprehension_presets = admin.json("GET", "/admin/api/comprehension-presets")[
        "presets"
    ]
    assert [preset["key"] for preset in comprehension_presets] == ["horizontal_a"]
    role_a = admin.json(
        "POST",
        "/admin/api/comprehension-presets/horizontal_a/materialize",
        json={"role": 1},
    )
    role_b = admin.json(
        "POST",
        "/admin/api/comprehension-presets/horizontal_a/materialize",
        json={"role": 2},
    )
    role_a_repeat = admin.json(
        "POST",
        "/admin/api/comprehension-presets/horizontal_a/materialize",
        json={"role": 1},
    )
    assert len(role_a["questions"]) == 9
    by_id_a = {question["id"]: question for question in role_a["questions"]}
    by_id_b = {question["id"]: question for question in role_b["questions"]}
    assert by_id_a["q7"]["correctValue"] == "circle"
    assert by_id_a["q8"]["correctValue"] == "diamond"
    assert by_id_a["q9"]["correctValue"] == "circle"
    assert by_id_b["q9"]["correctValue"] == "diamond"
    assert by_id_a["q7"]["imageAssetId"] == by_id_b["q7"]["imageAssetId"]
    assert (
        by_id_a["q7"]["imageAssetId"]
        == role_a_repeat["questions"][4]["imageAssetId"]
    )
    assert by_id_a["q8"]["imageAssetId"] == role_a_repeat["questions"][5]["imageAssetId"]
    materialized = create_instruction(
        admin,
        map_group["id"],
        2,
        "玩家2指导语",
        comprehension_questions=role_b["questions"],
    )
    assert materialized["comprehensionQuestions"][8]["correctValue"] == "diamond"


@pytest.mark.integration
def test_scale_fee_requires_scale_questionnaire(server):
    admin = ApiClient(server.base_url).login_admin()
    create_consent(admin)
    questionnaire = create_questionnaire(admin)
    profile = create_troop_profile(admin, STAY_ROWS)
    map_group = create_map_group(
        admin,
        profile["id"],
        formal_trials=len(STAY_ROWS) - 1,
        scale_pay_cents=1000,
    )
    instruction_1 = create_instruction(admin, map_group["id"], 1, "玩家1指导语")
    instruction_2 = create_instruction(admin, map_group["id"], 2, "玩家2指导语")
    response = admin.request(
        "POST",
        "/admin/api/rooms",
        json={
            "internalLabel": "量表费校验",
            "startsAt": "2030-01-01T10:00:00Z",
            "mapGroupVersionId": map_group["id"],
            "instructionVersionP1Id": instruction_1["id"],
            "instructionVersionP2Id": instruction_2["id"],
            "questionnaireVersionId": questionnaire["id"],
            "waitWindowSeconds": 30,
            "reconnectWindowSeconds": 5,
        },
    )
    assert response.status_code == 400
    assert "量表费" in response.json()["detail"]


def _scale_schema(image_asset_id: str) -> dict:
    return {
        "title": "后测问卷",
        "glossary": [{"term": "快乐", "english": "happy", "chineseNote": "高兴"}],
        "pages": [
            {
                "id": "scale",
                "title": "量表",
                "description": "请完成下面的题目。",
                "audience": "formal",
                "questions": [
                    {
                        "id": "svo1",
                        "type": "svo_slider",
                        "label": "第 1 题",
                        "required": True,
                        "selfValues": [85, 76, 68, 59, 50, 41, 33, 24, 15],
                        "otherValues": [15, 19, 24, 28, 33, 37, 41, 46, 50],
                    },
                    {
                        "id": "rmet1",
                        "type": "rmet_item",
                        "label": "选择最符合图中人物心理状态的词",
                        "required": True,
                        "imageAssetId": image_asset_id,
                        "options": [
                            {"value": "快乐", "label": "快乐"},
                            {"value": "安慰", "label": "安慰"},
                            {"value": "愤怒", "label": "愤怒"},
                            {"value": "无聊", "label": "无聊"},
                        ],
                        "answerKey": "快乐",
                        "genderKey": "male",
                    },
                ],
            },
            {
                "id": "pay",
                "questions": [
                    {"id": "real_name", "type": "real_name", "label": "真实姓名", "required": True},
                    {
                        "id": "alipay_phone",
                        "type": "alipay_phone",
                        "label": "支付宝手机号",
                        "required": True,
                    },
                    {
                        "id": "identity_document",
                        "type": "identity_document",
                        "label": "身份证明",
                        "required": True,
                    },
                ],
            },
        ],
    }


def _png_bytes() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (32, 24), (200, 200, 200)).save(buffer, format="PNG")
    return buffer.getvalue()


@pytest.mark.integration
def test_scale_questionnaire_completion_pays_scale_fee(server):
    admin = ApiClient(server.base_url).login_admin()
    image = upload_media(
        admin,
        _png_bytes(),
        filename="eyes.png",
        kind="questionnaire-image",
    )
    questionnaire = create_questionnaire(admin, schema=_scale_schema(image["id"]))
    _, map_group, _, room = _setup_room(
        server,
        scale_pay_cents=1000,
        questionnaire=questionnaire,
        comprehension=False,
    )
    participant_a, participant_b = _participants(server)
    from test_runtime_flows import RoomSetup

    setup = RoomSetup(
        room=room,
        map_group=map_group,
        instruction_1={},
        instruction_2={},
        questionnaire=questionnaire,
        troop_rows=STAY_ROWS,
        rows=3,
        cols=3,
        spawns={"A": 0, "B": 8},
    )
    game = _start_game(server, setup, participant_a, participant_b)
    journey = _play_to_questionnaire(game)

    token = parse_qs(urlparse(journey.required_a["url"]).query)["rt"][0]
    context = ApiClient(server.base_url).json(
        "GET", f"/api/jatos/questionnaire?token={token}"
    )
    assert context["questionnaireKind"] == "formal"
    schema = context["questionnaire"]["schema"]
    rmet = schema["pages"][0]["questions"][1]
    assert "answerKey" not in rmet
    assert "genderKey" not in rmet
    assert rmet["imageUrl"].startswith("http")
    assert "token=" in rmet["imageUrl"]
    assert "<p>" in schema["pages"][0]["descriptionHtml"]

    media_response = ApiClient(server.base_url).request(
        "GET", f"/api/jatos/questionnaire/media/{image['id']}?token={token}"
    )
    assert media_response.status_code == 200

    identity = valid_identity_answers("量表甲", phone=PLAYERS[0][1])
    client = ApiClient(server.base_url)
    result = client.json(
        "POST",
        "/api/jatos/questionnaire/complete",
        json={
            "token": token,
            "answers": {
                "svo1": 4,
                "rmet1": {"state": "快乐", "gender": "male"},
                **questionnaire_protected_answers(identity),
            },
            "jatosWorkerId": "worker-1",
            "jatosStudyResultId": f"study-{uuid.uuid4().hex[:8]}",
            "jatosComponentResultId": f"component-{uuid.uuid4().hex[:8]}",
        },
    )
    assert result["saved"] is True
    payment = fetch_one(
        "SELECT base_pay_cents, performance_pay_cents, scale_pay_cents, total_cents "
        "FROM payments WHERE room_id = %s AND participant_id = %s",
        (
            setup.room["id"],
            participant_a.json("GET", "/api/me")["me"]["id"],
        ),
    )
    assert payment["scale_pay_cents"] == 1000
    assert payment["total_cents"] == (
        payment["base_pay_cents"] + payment["performance_pay_cents"] + 1000
    )

    export = admin.json("GET", f"/admin/api/rooms/{setup.room['id']}/export.json")
    exported_payment = next(
        item
        for item in export["payments"]
        if item["analysisCode"] is not None
    )
    assert exported_payment["scalePayCents"] == 1000
    assert exported_payment["totalCents"] == payment["total_cents"]

    archive = admin.request("GET", f"/admin/api/rooms/{setup.room['id']}/analysis.zip")
    assert archive.status_code == 200
    with zipfile.ZipFile(io.BytesIO(archive.content)) as bundle:
        names = set(bundle.namelist())
        participants_csv = bundle.read("participants.csv").decode("utf-8-sig")
        payment_csv = bundle.read("payment.csv").decode("utf-8-sig")
        media_manifest = json.loads(bundle.read("media/manifest.json"))
    assert "comprehensionAttempts" in participants_csv.splitlines()[0]
    assert "comprehensionPassedAt" in participants_csv.splitlines()[0]
    assert "scalePayCents" in payment_csv.splitlines()[0]
    media_ids = {entry["assetId"] for entry in media_manifest["assets"]}
    assert image["id"] in media_ids
    assert "media/manifest.json" in names


