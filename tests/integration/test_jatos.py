import io
import json
import os
import time
import uuid
import zipfile
from datetime import datetime, timezone
from urllib.parse import parse_qs, quote, urlparse

import pytest
from playwright.sync_api import sync_playwright

from PIL import Image

from app.timeutil import week_deadline_utc
from conftest import (
    ID_CARD_SAMPLE,
    PASSPORT_SAMPLE,
    ApiClient,
    ServerHandle,
    WsClient,
    create_consent,
    create_instruction,
    create_map_group,
    create_questionnaire,
    create_room,
    create_troop_profile,
    fetch_all,
    questionnaire_protected_answers,
    reset_database,
    upload_media,
    valid_identity_answers,
    wait_until,
)
from jatos_support import JatosClient, create_test_study, jatos_api_token, jatos_base_url

LOGIN_A = ("JATOS甲", "13500000001")
LOGIN_B = ("JATOS乙", "13500000002")
LOGIN_C = ("导入丙", "13500000003")
LOGIN_D = ("导入丁", "13500000004")
IDENTITY_A = {
    "real_name": "身份甲",
    "alipay_phone": "13900001111",
    "document_type": "id_card",
    "number": ID_CARD_SAMPLE,
}
IDENTITY_B = {
    "real_name": "身份乙",
    "alipay_phone": "13900001112",
    "document_type": "passport",
    "number": PASSPORT_SAMPLE,
}
PROTECTED_IDS = {"real_name", "alipay_phone", "identity_document"}
PROFILE_ROWS = [
    {"soldiersA": 7, "soldiersB": 7},
    {"soldiersA": 8, "soldiersB": 9},
]
FORMAL_TRIALS = 1
TURN_CAP = 2


def _frame_with_title(page):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        for frame in page.frames:
            try:
                if frame.locator('[data-testid="questionnaire-title"]').count() > 0:
                    return frame
            except Exception:
                continue
        page.wait_for_timeout(200)
    raise AssertionError("问卷组件未加载")


def _wait_redirect(page):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if "/complete?room=" in page.url:
            return
        for frame in page.frames:
            if "/complete?room=" in frame.url:
                return
        page.wait_for_timeout(200)
    raise AssertionError(f"问卷提交后未返回平台: {page.url}")


def _submit_questionnaire(browser, url: str, option_index: int, identity: dict) -> None:
    context = browser.new_context()
    page = context.new_page()
    page.goto(url, wait_until="domcontentloaded", timeout=60000)
    frame = _frame_with_title(page)
    assert "后测问卷" in frame.locator('[data-testid="questionnaire-title"]').inner_text()
    frame.locator(f"#q-question-0-option-{option_index}").check()
    frame.locator("#q-question-1-input").fill("体验顺畅")
    frame.locator("#q-question-2-input").fill(identity["real_name"])
    frame.locator("#q-question-3-input").fill(identity["alipay_phone"])
    frame.locator("#q-question-4-type").select_option(identity["document_type"])
    frame.locator("#q-question-4-input").fill(identity["number"])
    frame.locator('[data-testid="questionnaire-submit"]').click()
    _wait_redirect(page)
    context.close()


def _submit_questionnaire_blocked(
    browser, url: str, option_index: int, identity: dict
) -> None:
    context = browser.new_context()
    context.route(
        "**/api/jatos/questionnaire/complete",
        lambda route: route.abort("failed"),
    )
    page = context.new_page()
    page.goto(url, wait_until="domcontentloaded", timeout=60000)
    frame = _frame_with_title(page)
    assert "后测问卷" in frame.locator('[data-testid="questionnaire-title"]').inner_text()
    frame.locator(f"#q-question-0-option-{option_index}").check()
    frame.locator("#q-question-1-input").fill("体验顺畅")
    frame.locator("#q-question-2-input").fill(identity["real_name"])
    frame.locator("#q-question-3-input").fill(identity["alipay_phone"])
    frame.locator("#q-question-4-type").select_option(identity["document_type"])
    frame.locator("#q-question-4-input").fill(identity["number"])
    frame.locator('[data-testid="questionnaire-submit"]').click()
    frame.locator('[data-testid="questionnaire-retry"]').wait_for(
        state="visible", timeout=30000
    )
    context.close()


def _component_url(platform_url: str, server_base_url: str) -> str:
    parsed = urlparse(platform_url)
    assert parsed.path.startswith("/publix/")
    assert "base=" not in parsed.query
    return f"{platform_url}&base={quote(server_base_url, safe='')}"


def _owned_cell(board: dict, role: int) -> int:
    owned = [index for index, owner in enumerate(board["owners"]) if owner == role]
    assert owned, f"玩家 {role} 在棋盘上没有领地"
    return owned[0]


def _receive_phase(ws: WsClient, wanted: set[str]) -> dict:
    for _ in range(300):
        message = ws.recv()
        if message.get("type") in wanted:
            return message
        if message.get("type") == "error":
            raise AssertionError(f"websocket error: {message}")
    raise AssertionError(f"did not receive any of {wanted}")


def _wait_instruction_completed(ws: WsClient) -> None:
    for _ in range(60):
        message = ws.recv()
        if message.get("type") == "instruction_state" and message["instruction"]["completed"]:
            return
        if message.get("type") == "error":
            raise AssertionError(f"websocket error: {message}")
    raise AssertionError("instruction did not complete")


def _advance_to_questionnaire(
    server, admin, room, participant_a, participant_b
) -> tuple[str, str]:
    for participant in (participant_a, participant_b):
        wait_until(
            lambda participant=participant: (
                participant.json("GET", "/api/my-room")["room"] or {}
            ).get("status") == "waiting",
            timeout=20,
        )
    ws_a = WsClient(server, participant_a.cookie_value("moyo_participant"))
    ws_b = WsClient(server, participant_b.cookie_value("moyo_participant"))
    ws_a.send("enter_room", roomId=room["id"])
    ws_b.send("enter_room", roomId=room["id"])
    ws_a.recv_until("room_state")
    ws_b.recv_until("room_state")
    wait_until(
        lambda: all(
            booking["attendedAt"] is not None
            for booking in admin.json("GET", f"/admin/api/rooms/{room['id']}")["bookings"]
        ),
        timeout=10,
    )
    ws_a.send("start_matching", roomId=room["id"])
    ws_b.send("start_matching", roomId=room["id"])
    instruction_a = ws_a.recv_until("instruction_state")
    instruction_b = ws_b.recv_until("instruction_state")
    role_a = instruction_a["instruction"]["role"]
    role_b = instruction_b["instruction"]["role"]
    assert {role_a, role_b} == {1, 2}
    ws_a.send("instruction_ready", roomId=room["id"])
    ws_b.send("instruction_ready", roomId=room["id"])
    ws_a.recv_until("instruction_state")
    ws_b.recv_until("instruction_state")
    ws_a.send("instruction_complete", roomId=room["id"])
    ws_b.send("instruction_complete", roomId=room["id"])
    _wait_instruction_completed(ws_a)
    _wait_instruction_completed(ws_b)
    ws_a.send("enter_game", roomId=room["id"])
    ws_b.send("enter_game", roomId=room["id"])
    ws_a.recv_until("game_start")
    ws_b.recv_until("game_start")
    total_trials = 1 + FORMAL_TRIALS
    for trial_index in range(total_trials):
        start_a = ws_a.recv_until("trial_start")
        start_b = ws_b.recv_until("trial_start")
        assert start_a["trialIndex"] == trial_index
        assert start_b["trialIndex"] == trial_index
        turn_a = ws_a.recv_until("turn")
        turn_b = ws_b.recv_until("turn")
        for round_number in range(1, TURN_CAP + 1):
            assert turn_a["round"] == round_number
            assert turn_b["round"] == round_number
            ws_a.send(
                "submit_selection",
                roomId=room["id"],
                trialIndex=trial_index,
                round=round_number,
                cells=[_owned_cell(turn_a["board"], role_a)],
                clientMsgId=f"a-{trial_index}-{round_number}-{uuid.uuid4().hex[:8]}",
            )
            ws_b.send(
                "submit_selection",
                roomId=room["id"],
                trialIndex=trial_index,
                round=round_number,
                cells=[_owned_cell(turn_b["board"], role_b)],
                clientMsgId=f"b-{trial_index}-{round_number}-{uuid.uuid4().hex[:8]}",
            )
            result_a = ws_a.recv_until("turn_result")
            result_b = ws_b.recv_until("turn_result")
            assert result_a["round"] == round_number
            assert result_b["round"] == round_number
            if round_number < TURN_CAP:
                turn_a = ws_a.recv_until("turn")
                turn_b = ws_b.recv_until("turn")
        next_a = _receive_phase(ws_a, {"rest", "game_over"})
        next_b = _receive_phase(ws_b, {"rest", "game_over"})
        assert next_a["type"] == next_b["type"]
        if next_a["type"] == "rest":
            ws_a.send("rest_ready", roomId=room["id"])
            ws_b.send("rest_ready", roomId=room["id"])
            continue
        questionnaire_a = ws_a.recv_until("questionnaire_required")
        questionnaire_b = ws_b.recv_until("questionnaire_required")
        ws_a.close()
        ws_b.close()
        return questionnaire_a["url"], questionnaire_b["url"]
    raise AssertionError("对局未进入问卷阶段")


def _room_participant_ids(admin: ApiClient, room_id: str) -> dict[str, str]:
    detail = admin.json("GET", f"/admin/api/rooms/{room_id}")
    return {booking["name"]: booking["participantId"] for booking in detail["bookings"]}


def _json_value(value):
    return json.loads(value) if isinstance(value, str) else value


def _study_results(jatos: JatosClient, study_id: int, expected: int) -> list[dict]:
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        metadata = jatos.results_metadata(study_id)
        results = metadata["data"][0]["studyResults"]
        if len(results) == expected and all(
            result["studyState"] == "FINISHED" for result in results
        ):
            return results
        time.sleep(0.5)
    raise AssertionError("JATOS study result 未按时完成")


def _raw_answers(jatos: JatosClient, study_id: int, expected: int) -> list[dict]:
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        entries = jatos.results_data(study_id)
        if len(entries) == expected:
            return entries
        time.sleep(0.5)
    raise AssertionError("JATOS 原始结果数量不符")


def _assert_no_pii(text: str, values: list[str], location: str) -> None:
    for value in values:
        assert value not in text, f"{location} 包含敏感信息: {value}"


def _assert_export_boundary(admin: ApiClient, room_id: str, pii_values: list[str]) -> dict:
    export = admin.json("GET", f"/admin/api/rooms/{room_id}/export.json")
    _assert_no_pii(json.dumps(export, ensure_ascii=False), pii_values, "export.json")
    for participant in export["participants"]:
        questionnaire = participant.get("questionnaire") or {}
        answers = questionnaire.get("answers")
        if answers is not None:
            assert PROTECTED_IDS.isdisjoint(answers)
    zip_response = admin.request("GET", f"/admin/api/rooms/{room_id}/analysis.zip")
    assert zip_response.status_code == 200
    archive = zipfile.ZipFile(io.BytesIO(zip_response.content))
    for name in archive.namelist():
        content = archive.read(name).decode("utf-8", errors="ignore")
        _assert_no_pii(content, pii_values, f"analysis.zip:{name}")
    return export


def _assert_canonical_answers(room_id: str, participant_id: str, source: str) -> dict:
    rows = fetch_all(
        "SELECT answers_json, canonical, source, jatos_study_result_id, "
        "jatos_component_result_id FROM questionnaire_responses "
        "WHERE room_id = %s AND participant_id = %s",
        (room_id, participant_id),
    )
    assert len(rows) == 1
    row = rows[0]
    assert bool(row["canonical"]) is True
    assert row["source"] == source
    answers = _json_value(row["answers_json"])
    assert PROTECTED_IDS.isdisjoint(answers)
    return answers


def _assert_identity_encrypted(room_id: str) -> dict[str, dict]:
    rows = fetch_all(
        "SELECT participant_id, real_name_encrypted, alipay_phone_encrypted, "
        "document_type, document_number_encrypted FROM participant_identities WHERE room_id = %s",
        (room_id,),
    )
    assert rows
    by_pid = {row["participant_id"]: row for row in rows}
    for row in rows:
        for column in ("real_name_encrypted", "alipay_phone_encrypted", "document_number_encrypted"):
            assert row[column].startswith("gAAAA")
        assert row["document_type"] in ("id_card", "passport")
    return by_pid


@pytest.mark.jatos
@pytest.mark.integration
def test_real_jatos_protected_answers_and_manual_import():
    jatos = JatosClient()
    study = create_test_study(jatos)
    server = None
    try:
        reset_database()
        server = ServerHandle(
            env_overrides={
                "JATOS_BASE_URL": jatos_base_url(),
                "JATOS_STUDY_CODE": study["code"],
            }
        )
        server.start()
        admin = ApiClient(server.base_url).login_admin()
        create_consent(admin)
        profile = create_troop_profile(admin, PROFILE_ROWS)
        map_group = create_map_group(
            admin,
            profile["id"],
            rows=3,
            cols=3,
            formal_trials=FORMAL_TRIALS,
            practice_turn_cap=TURN_CAP,
            practice_turn_seconds=3,
            formal_turn_cap=TURN_CAP,
            formal_turn_seconds=3,
            rest_seconds=1,
        )
        instruction_a = create_instruction(admin, map_group["id"], 1, "# 玩家1", 0)
        instruction_b = create_instruction(admin, map_group["id"], 2, "# 玩家2", 0)
        questionnaire = create_questionnaire(admin)
        room_real = create_room(
            admin,
            map_group["id"],
            instruction_a["id"],
            instruction_b["id"],
            questionnaire["id"],
            starts_in_seconds=10,
            wait_window_seconds=600,
            reconnect_window_seconds=10,
        )
        room_import = create_room(
            admin,
            map_group["id"],
            instruction_a["id"],
            instruction_b["id"],
            questionnaire["id"],
            starts_in_seconds=10,
            wait_window_seconds=600,
            reconnect_window_seconds=10,
        )

        participant_a = ApiClient(server.base_url).login_participant(*LOGIN_A)
        participant_b = ApiClient(server.base_url).login_participant(*LOGIN_B)
        participant_c = ApiClient(server.base_url).login_participant(*LOGIN_C)
        participant_d = ApiClient(server.base_url).login_participant(*LOGIN_D)
        for participant in (participant_a, participant_b, participant_c, participant_d):
            participant.consent()
        participant_a.json("POST", f"/api/rooms/{room_real['id']}/book")
        participant_b.json("POST", f"/api/rooms/{room_real['id']}/book")
        participant_c.json("POST", f"/api/rooms/{room_import['id']}/book")
        participant_d.json("POST", f"/api/rooms/{room_import['id']}/book")

        url_a, url_b = _advance_to_questionnaire(
            server, admin, room_real, participant_a, participant_b
        )
        parsed_a = urlparse(url_a)
        parsed_b = urlparse(url_b)
        assert parsed_a.path == f"/publix/{study['code']}"
        assert parsed_b.path == f"/publix/{study['code']}"
        query_a = parse_qs(parsed_a.query)
        query_b = parse_qs(parsed_b.query)
        assert query_a["rt"] and query_a["pid"]
        assert query_b["rt"] and query_b["pid"]
        analysis_code_a = query_a["pid"][0]
        analysis_code_b = query_b["pid"][0]

        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                headless=True, channel=os.environ.get("PLAYWRIGHT_CHANNEL", "chrome")
            )
            _submit_questionnaire(
                browser, _component_url(url_a, server.base_url), 0, IDENTITY_A
            )
            _submit_questionnaire(
                browser, _component_url(url_b, server.base_url), 1, IDENTITY_B
            )
            browser.close()

        wait_until(
            lambda: admin.json("GET", f"/admin/api/rooms/{room_real['id']}")["room"]["status"]
            == "archived",
            timeout=30,
        )
        detail_real = admin.json("GET", f"/admin/api/rooms/{room_real['id']}")
        assert detail_real["room"]["archiveReason"] == "completed"
        assert all(
            item["questionnaireStatus"] == "completed" for item in detail_real["participants"]
        )
        assert len(detail_real["payments"]) == 2
        assert all(item["status"] == "pending" for item in detail_real["payments"])
        real_pids = _room_participant_ids(admin, room_real["id"])

        answers_a = _assert_canonical_answers(
            room_real["id"], real_pids[LOGIN_A[0]], "jatos"
        )
        answers_b = _assert_canonical_answers(
            room_real["id"], real_pids[LOGIN_B[0]], "jatos"
        )
        assert answers_a["q1"] == "female"
        assert answers_b["q1"] == "male"
        identity_rows = _assert_identity_encrypted(room_real["id"])
        assert set(identity_rows) == {real_pids[LOGIN_A[0]], real_pids[LOGIN_B[0]]}
        assert identity_rows[real_pids[LOGIN_A[0]]]["document_type"] == "id_card"
        assert identity_rows[real_pids[LOGIN_B[0]]]["document_type"] == "passport"
        assert (
            identity_rows[real_pids[LOGIN_A[0]]]["real_name_encrypted"]
            != IDENTITY_A["real_name"]
        )
        assert (
            identity_rows[real_pids[LOGIN_A[0]]]["document_number_encrypted"]
            != IDENTITY_A["number"]
        )

        participant_names = {
            row["name"]
            for row in fetch_all(
                "SELECT name FROM participants WHERE id IN (%s, %s)",
                (real_pids[LOGIN_A[0]], real_pids[LOGIN_B[0]]),
            )
        }
        assert participant_names == {LOGIN_A[0], LOGIN_B[0]}
        assert IDENTITY_A["real_name"] not in participant_names
        assert IDENTITY_B["real_name"] not in participant_names

        pii_room_real = [
            IDENTITY_A["real_name"],
            IDENTITY_A["alipay_phone"],
            IDENTITY_A["number"],
            IDENTITY_B["real_name"],
            IDENTITY_B["alipay_phone"],
            IDENTITY_B["number"],
        ]
        export_real = _assert_export_boundary(admin, room_real["id"], pii_room_real)
        platform_pairs = {
            (
                str(participant["questionnaire"]["jatosStudyResultId"]),
                str(participant["questionnaire"]["jatosComponentResultId"]),
            )
            for participant in export_real["participants"]
        }
        assert len(platform_pairs) == 2

        study_results = _study_results(jatos, study["study_id"], 2)
        jatos_pairs = {
            (str(result["id"]), str(component["id"]))
            for result in study_results
            for component in result["componentResults"]
            if component["componentState"] == "FINISHED"
        }
        assert jatos_pairs == platform_pairs

        raw_entries = _raw_answers(jatos, study["study_id"], 2)
        assert sorted(entry["answers"]["q1"] for entry in raw_entries) == ["female", "male"]
        assert {entry["analysisCode"] for entry in raw_entries} == {
            analysis_code_a,
            analysis_code_b,
        }
        raw_a = next(
            entry["answers"] for entry in raw_entries if entry["analysisCode"] == analysis_code_a
        )
        # 导入载荷来自 JATOS 原始结果；平台侧保存与导出边界在下方断言。
        assert PROTECTED_IDS <= set(raw_a)

        export_a = next(
            participant
            for participant in export_real["participants"]
            if participant["analysisCode"] == analysis_code_a
        )
        jatos_ids = {
            "jatosWorkerId": export_a["questionnaire"]["jatosWorkerId"],
            "jatosStudyResultId": export_a["questionnaire"]["jatosStudyResultId"],
            "jatosComponentResultId": export_a["questionnaire"]["jatosComponentResultId"],
        }

        url_c, url_d = _advance_to_questionnaire(
            server, admin, room_import, participant_c, participant_d
        )
        assert "/publix/" in urlparse(url_c).path
        assert "/publix/" in urlparse(url_d).path
        import_pids = _room_participant_ids(admin, room_import["id"])
        missing_protected = {
            key: value for key, value in raw_a.items() if key not in PROTECTED_IDS
        }
        missing_payload = {
            "action": "import_jatos_result",
            "participantId": import_pids[LOGIN_D[0]],
            "answers": missing_protected,
            **jatos_ids,
        }
        missing_response = admin.request(
            "POST", f"/admin/api/rooms/{room_import['id']}/actions", json=missing_payload
        )
        assert missing_response.status_code == 400, missing_response.text
        assert "必填题未作答" in missing_response.json()["detail"]
        assert fetch_all(
            "SELECT id FROM payments WHERE room_id = %s AND participant_id = %s",
            (room_import["id"], import_pids[LOGIN_D[0]]),
        ) == []
        assert fetch_all(
            "SELECT id FROM questionnaire_responses WHERE room_id = %s AND participant_id = %s",
            (room_import["id"], import_pids[LOGIN_D[0]]),
        ) == []
        assert (
            admin.json("GET", f"/admin/api/rooms/{room_import['id']}")["room"]["status"]
            == "questionnaire"
        )

        import_payload = {
            "action": "import_jatos_result",
            "participantId": import_pids[LOGIN_C[0]],
            "answers": raw_a,
            **jatos_ids,
        }
        imported = admin.json(
            "POST", f"/admin/api/rooms/{room_import['id']}/actions", json=import_payload
        )
        assert imported["saved"] is True
        assert imported["canonical"] is True
        duplicate = admin.json(
            "POST", f"/admin/api/rooms/{room_import['id']}/actions", json=import_payload
        )
        assert duplicate["saved"] is True
        assert len(
            fetch_all(
                "SELECT id FROM questionnaire_responses WHERE room_id = %s AND participant_id = %s",
                (room_import["id"], import_pids[LOGIN_C[0]]),
            )
        ) == 1
        assert len(
            fetch_all(
                "SELECT id FROM payments WHERE room_id = %s AND participant_id = %s",
                (room_import["id"], import_pids[LOGIN_C[0]]),
            )
        ) == 1
        assert len(
            fetch_all(
                "SELECT id FROM participant_identities WHERE room_id = %s AND participant_id = %s",
                (room_import["id"], import_pids[LOGIN_C[0]]),
            )
        ) == 1
        _assert_canonical_answers(room_import["id"], import_pids[LOGIN_C[0]], "admin")

        imported_d = admin.json(
            "POST",
            f"/admin/api/rooms/{room_import['id']}/actions",
            json={**import_payload, "participantId": import_pids[LOGIN_D[0]]},
        )
        assert imported_d["saved"] is True
        assert imported_d["canonical"] is True
        wait_until(
            lambda: admin.json("GET", f"/admin/api/rooms/{room_import['id']}")["room"]["status"]
            == "archived",
            timeout=30,
        )
        detail_import = admin.json("GET", f"/admin/api/rooms/{room_import['id']}")
        assert detail_import["room"]["archiveReason"] == "completed"
        assert len(detail_import["payments"]) == 2
        _assert_canonical_answers(room_import["id"], import_pids[LOGIN_D[0]], "admin")
        _assert_identity_encrypted(room_import["id"])
        _assert_export_boundary(admin, room_import["id"], pii_room_real)

        all_names = {row["name"] for row in fetch_all("SELECT name FROM participants")}
        assert all_names == {LOGIN_A[0], LOGIN_B[0], LOGIN_C[0], LOGIN_D[0]}
        payment_rows = fetch_all(
            "SELECT room_id, participant_id, status FROM payments ORDER BY room_id"
        )
        assert len(payment_rows) == 4
        assert all(row["status"] == "pending" for row in payment_rows)
    finally:
        if server is not None:
            server.stop()
        jatos.close()


@pytest.mark.jatos
@pytest.mark.integration
def test_real_jatos_auto_sync_started_result():
    jatos = JatosClient()
    study = create_test_study(jatos)
    server = None
    try:
        reset_database()
        server = ServerHandle(
            env_overrides={
                "JATOS_BASE_URL": jatos_base_url(),
                "JATOS_STUDY_CODE": study["code"],
                "JATOS_STUDY_ID": "",
                "JATOS_API_TOKEN": jatos_api_token(),
                "JATOS_SYNC_INTERVAL_SECONDS": "1",
            }
        )
        server.start()
        admin = ApiClient(server.base_url).login_admin()
        create_consent(admin)
        profile = create_troop_profile(admin, PROFILE_ROWS)
        map_group = create_map_group(
            admin,
            profile["id"],
            rows=3,
            cols=3,
            formal_trials=FORMAL_TRIALS,
            practice_turn_cap=TURN_CAP,
            practice_turn_seconds=3,
            formal_turn_cap=TURN_CAP,
            formal_turn_seconds=3,
            rest_seconds=1,
        )
        instruction_a = create_instruction(admin, map_group["id"], 1, "# 玩家1", 0)
        instruction_b = create_instruction(admin, map_group["id"], 2, "# 玩家2", 0)
        questionnaire = create_questionnaire(admin)
        room = create_room(
            admin,
            map_group["id"],
            instruction_a["id"],
            instruction_b["id"],
            questionnaire["id"],
            starts_in_seconds=10,
            wait_window_seconds=600,
            reconnect_window_seconds=10,
        )
        participant_a = ApiClient(server.base_url).login_participant(*LOGIN_A)
        participant_b = ApiClient(server.base_url).login_participant(*LOGIN_B)
        for participant in (participant_a, participant_b):
            participant.consent()
        participant_a.json("POST", f"/api/rooms/{room['id']}/book")
        participant_b.json("POST", f"/api/rooms/{room['id']}/book")

        url_a, url_b = _advance_to_questionnaire(
            server, admin, room, participant_a, participant_b
        )
        analysis_code_b = parse_qs(urlparse(url_b).query)["pid"][0]

        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                headless=True, channel=os.environ.get("PLAYWRIGHT_CHANNEL", "chrome")
            )
            _submit_questionnaire(
                browser, _component_url(url_a, server.base_url), 0, IDENTITY_A
            )
            _submit_questionnaire_blocked(
                browser, _component_url(url_b, server.base_url), 1, IDENTITY_B
            )
            browser.close()

        study_result_b, component_result_b = jatos.wait_for_component_data(
            study["study_id"], analysis_code_b
        )
        assert study_result_b["studyState"] != "FINISHED"
        assert study_result_b["urlQueryParameters"]["pid"] == analysis_code_b
        assert "rt" in study_result_b["urlQueryParameters"]
        raw_b = jatos.results_data_v1(component_result_b["id"])
        assert raw_b["analysisCode"] == analysis_code_b
        assert PROTECTED_IDS <= set(raw_b["answers"])

        pids = _room_participant_ids(admin, room["id"])
        b_pid = pids[LOGIN_B[0]]
        assert (
            fetch_all(
                "SELECT id FROM questionnaire_responses WHERE room_id = %s AND participant_id = %s",
                (room["id"], b_pid),
            )
            == []
        )
        assert len(
            fetch_all(
                "SELECT id FROM questionnaire_responses WHERE room_id = %s",
                (room["id"],),
            )
        ) == 1
        settings_before = admin.json("GET", "/admin/api/settings")
        assert settings_before["jatosSync"]["configured"] is False
        assert settings_before["jatosSync"]["status"] == "disabled"

        before_enable = datetime.now(timezone.utc).replace(tzinfo=None)
        admin.json(
            "PATCH",
            "/admin/api/settings",
            json={"jatosStudyId": str(study["study_id"])},
        )
        wait_until(
            lambda: admin.json("GET", f"/admin/api/rooms/{room['id']}")["room"]["status"]
            == "archived",
            timeout=30,
        )
        detail = admin.json("GET", f"/admin/api/rooms/{room['id']}")
        assert detail["room"]["archiveReason"] == "completed"
        assert all(
            item["questionnaireStatus"] == "completed" for item in detail["participants"]
        )
        assert len(detail["payments"]) == 2
        assert all(item["status"] == "pending" for item in detail["payments"])

        _assert_canonical_answers(room["id"], b_pid, "jatos_sync")
        _assert_canonical_answers(room["id"], pids[LOGIN_A[0]], "jatos")
        response_ids = fetch_all(
            "SELECT jatos_study_result_id, jatos_component_result_id "
            "FROM questionnaire_responses WHERE room_id = %s AND participant_id = %s",
            (room["id"], b_pid),
        )
        assert response_ids == [
            {
                "jatos_study_result_id": str(study_result_b["id"]),
                "jatos_component_result_id": str(component_result_b["id"]),
            }
        ]
        completed_row = fetch_all(
            "SELECT completed_at FROM room_participants WHERE room_id = %s AND participant_id = %s",
            (room["id"], b_pid),
        )[0]
        assert completed_row["completed_at"] < before_enable
        payment_row = fetch_all(
            "SELECT deadline_at FROM payments WHERE room_id = %s AND participant_id = %s",
            (room["id"], b_pid),
        )[0]
        assert payment_row["deadline_at"] == week_deadline_utc(
            completed_row["completed_at"], "Asia/Shanghai"
        )
        _assert_identity_encrypted(room["id"])
        _assert_export_boundary(
            admin,
            room["id"],
            [
                IDENTITY_A["real_name"],
                IDENTITY_A["alipay_phone"],
                IDENTITY_A["number"],
                IDENTITY_B["real_name"],
                IDENTITY_B["alipay_phone"],
                IDENTITY_B["number"],
            ],
        )
        wait_until(
            lambda: (admin.json("GET", "/admin/api/settings")["jatosSync"] or {}).get(
                "status"
            )
            == "ok",
            timeout=30,
        )
        settings_after = admin.json("GET", "/admin/api/settings")
        assert settings_after["jatosSync"]["configured"] is True
        assert settings_after["jatosSync"]["lastSuccessAt"] is not None

        time.sleep(2.5)
        assert len(
            fetch_all(
                "SELECT id FROM questionnaire_responses WHERE room_id = %s",
                (room["id"],),
            )
        ) == 2
        assert len(
            fetch_all("SELECT id FROM payments WHERE room_id = %s", (room["id"],))
        ) == 2
    finally:
        if server is not None:
            server.stop()
        jatos.close()


@pytest.mark.jatos
@pytest.mark.integration
def test_real_jatos_auto_sync_technical_abort():
    jatos = JatosClient()
    study = create_test_study(jatos)
    server = None
    try:
        reset_database()
        server = ServerHandle(
            env_overrides={
                "JATOS_BASE_URL": jatos_base_url(),
                "JATOS_STUDY_CODE": study["code"],
                "JATOS_STUDY_ID": "",
                "JATOS_API_TOKEN": jatos_api_token(),
                "JATOS_SYNC_INTERVAL_SECONDS": "1",
            }
        )
        server.start()
        admin = ApiClient(server.base_url).login_admin()
        create_consent(admin)
        profile = create_troop_profile(admin, PROFILE_ROWS)
        map_group = create_map_group(
            admin,
            profile["id"],
            rows=3,
            cols=3,
            formal_trials=FORMAL_TRIALS,
            practice_turn_cap=TURN_CAP,
            practice_turn_seconds=3,
            formal_turn_cap=TURN_CAP,
            formal_turn_seconds=3,
            rest_seconds=1,
        )
        instruction_a = create_instruction(admin, map_group["id"], 1, "# 玩家1", 0)
        instruction_b = create_instruction(admin, map_group["id"], 2, "# 玩家2", 0)
        questionnaire = create_questionnaire(admin)
        room = create_room(
            admin,
            map_group["id"],
            instruction_a["id"],
            instruction_b["id"],
            questionnaire["id"],
            starts_in_seconds=10,
            wait_window_seconds=600,
            reconnect_window_seconds=2,
        )
        participant_a = ApiClient(server.base_url).login_participant(*LOGIN_A)
        participant_b = ApiClient(server.base_url).login_participant(*LOGIN_B)
        for participant in (participant_a, participant_b):
            participant.consent()
        participant_a.json("POST", f"/api/rooms/{room['id']}/book")
        participant_b.json("POST", f"/api/rooms/{room['id']}/book")
        for participant in (participant_a, participant_b):
            wait_until(
                lambda participant=participant: (
                    participant.json("GET", "/api/my-room")["room"] or {}
                ).get("status")
                == "waiting",
                timeout=20,
            )
        ws_a = WsClient(server, participant_a.cookie_value("moyo_participant"))
        ws_b = WsClient(server, participant_b.cookie_value("moyo_participant"))
        ws_a.send("enter_room", roomId=room["id"])
        ws_b.send("enter_room", roomId=room["id"])
        ws_a.recv_until("room_state")
        ws_b.recv_until("room_state")
        wait_until(
            lambda: all(
                booking["attendedAt"] is not None
                for booking in admin.json("GET", f"/admin/api/rooms/{room['id']}")["bookings"]
            ),
            timeout=10,
        )
        ws_a.send("start_matching", roomId=room["id"])
        ws_b.send("start_matching", roomId=room["id"])
        ws_a.recv_until("instruction_state")
        ws_b.recv_until("instruction_state")
        ws_b.close()
        archived = ws_a.recv_until("room_archived", timeout=20)
        assert archived["reason"] == "technical_abort"
        ws_a.close()

        me_a = participant_a.json("GET", "/api/me")["me"]
        me_b = participant_b.json("GET", "/api/me")["me"]
        resend = admin.json(
            "POST",
            f"/admin/api/rooms/{room['id']}/actions",
            json={"action": "resend_questionnaire"},
        )
        links = {link["participantId"]: link["url"] for link in resend["links"]}
        assert set(links) == {me_a["id"], me_b["id"]}
        analysis_code_b = parse_qs(urlparse(links[me_b["id"]]).query)["pid"][0]

        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                headless=True, channel=os.environ.get("PLAYWRIGHT_CHANNEL", "chrome")
            )
            _submit_questionnaire(
                browser, _component_url(links[me_a["id"]], server.base_url), 0, IDENTITY_A
            )
            _submit_questionnaire_blocked(
                browser, _component_url(links[me_b["id"]], server.base_url), 1, IDENTITY_B
            )
            browser.close()

        wait_for_b = jatos.wait_for_component_data(
            study["study_id"], analysis_code_b
        )
        assert wait_for_b[0]["studyState"] != "FINISHED"
        assert (
            fetch_all(
                "SELECT id FROM questionnaire_responses WHERE room_id = %s AND participant_id = %s",
                (room["id"], me_b["id"]),
            )
            == []
        )

        before_enable = datetime.now(timezone.utc).replace(tzinfo=None)
        admin.json(
            "PATCH",
            "/admin/api/settings",
            json={"jatosStudyId": str(study["study_id"])},
        )
        wait_until(
            lambda: len(
                fetch_all(
                    "SELECT id FROM payments WHERE room_id = %s AND participant_id = %s",
                    (room["id"], me_b["id"]),
                )
            )
            == 1,
            timeout=30,
        )
        detail = admin.json("GET", f"/admin/api/rooms/{room['id']}")
        assert detail["room"]["archiveReason"] == "technical_abort"
        assert len(detail["payments"]) == 2
        payment_b = next(
            item for item in detail["payments"] if item["participantId"] == me_b["id"]
        )
        assert payment_b["showupPayCents"] == 1000
        assert payment_b["basePayCents"] == 0
        assert payment_b["performancePayCents"] == 0
        assert payment_b["totalCents"] == 1000
        assert payment_b["status"] == "pending"
        _assert_canonical_answers(room["id"], me_b["id"], "jatos_sync")
        _assert_identity_encrypted(room["id"])
        completed_row = fetch_all(
            "SELECT completed_at FROM room_participants WHERE room_id = %s AND participant_id = %s",
            (room["id"], me_b["id"]),
        )[0]
        assert completed_row["completed_at"] < before_enable
        payment_row = fetch_all(
            "SELECT deadline_at FROM payments WHERE room_id = %s AND participant_id = %s",
            (room["id"], me_b["id"]),
        )[0]
        assert payment_row["deadline_at"] == week_deadline_utc(
            completed_row["completed_at"], "Asia/Shanghai"
        )
        me_b_after = participant_b.json("GET", "/api/me")["me"]
        assert me_b_after["status"] == "eligible"
        assert me_b_after["isCompleted"] is False
        assert me_b_after["hasPayment"] is True
        assert me_b_after["canBook"] is False
    finally:
        if server is not None:
            server.stop()
        jatos.close()


@pytest.mark.jatos
@pytest.mark.integration
def test_real_jatos_scale_questionnaire_and_images():
    jatos = JatosClient()
    study = create_test_study(jatos)
    server = None
    try:
        reset_database()
        server = ServerHandle(
            env_overrides={
                "JATOS_BASE_URL": jatos_base_url(),
                "JATOS_STUDY_CODE": study["code"],
            }
        )
        server.start()
        admin = ApiClient(server.base_url).login_admin()
        create_consent(admin)
        buffer = io.BytesIO()
        Image.new("RGB", (48, 32), (180, 180, 180)).save(buffer, format="PNG")
        image = upload_media(
            admin, buffer.getvalue(), filename="eyes.png", kind="questionnaire-image"
        )
        schema = {
            "title": "后测问卷",
            "glossary": [
                {"term": "快乐", "english": "happy", "chineseNote": "高兴"},
                {"term": "安慰", "english": "comforting", "chineseNote": "安抚"},
            ],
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
                            "label": "第 1 题：请选择你的分配方式",
                            "required": True,
                            "selfValues": [85, 76, 68, 59, 50, 41, 33, 24, 15],
                            "otherValues": [15, 19, 24, 28, 33, 37, 41, 46, 50],
                        },
                        {
                            "id": "rmet1",
                            "type": "rmet_item",
                            "label": "选择最符合图中人物心理状态的词",
                            "required": True,
                            "imageAssetId": image["id"],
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
                        {
                            "id": "real_name",
                            "type": "real_name",
                            "label": "真实姓名",
                            "required": True,
                        },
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
        questionnaire = create_questionnaire(admin, schema=schema)
        profile = create_troop_profile(admin, PROFILE_ROWS)
        map_group = create_map_group(
            admin,
            profile["id"],
            rows=3,
            cols=3,
            formal_trials=FORMAL_TRIALS,
            practice_turn_cap=TURN_CAP,
            practice_turn_seconds=3,
            formal_turn_cap=TURN_CAP,
            formal_turn_seconds=3,
            rest_seconds=1,
            scale_pay_cents=1000,
        )
        instruction_a = create_instruction(admin, map_group["id"], 1, "# 玩家1", 0)
        instruction_b = create_instruction(admin, map_group["id"], 2, "# 玩家2", 0)
        room = create_room(
            admin,
            map_group["id"],
            instruction_a["id"],
            instruction_b["id"],
            questionnaire["id"],
            starts_in_seconds=10,
            wait_window_seconds=600,
            reconnect_window_seconds=10,
        )
        participant_a = ApiClient(server.base_url).login_participant(*LOGIN_A)
        participant_b = ApiClient(server.base_url).login_participant(*LOGIN_B)
        for participant in (participant_a, participant_b):
            participant.consent()
        participant_a.json("POST", f"/api/rooms/{room['id']}/book")
        participant_b.json("POST", f"/api/rooms/{room['id']}/book")

        url_a, _url_b = _advance_to_questionnaire(
            server, admin, room, participant_a, participant_b
        )
        identity = valid_identity_answers("量表甲", phone=LOGIN_A[1])
        token_a = parse_qs(urlparse(url_a).query)["rt"][0]
        context_payload = ApiClient(server.base_url).json(
            "GET", f"/api/jatos/questionnaire?token={token_a}"
        )
        page_question_ids = [
            [question["id"] for question in page["questions"]]
            for page in context_payload["questionnaire"]["schema"]["pages"]
        ]
        assert page_question_ids == [
            ["svo1", "rmet1"],
            ["real_name", "alipay_phone", "identity_document"],
        ]
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(channel="chrome", headless=True)
            context = browser.new_context()
            page = context.new_page()
            page.goto(
                _component_url(url_a, server.base_url),
                wait_until="domcontentloaded",
                timeout=60000,
            )
            frame = _frame_with_title(page)
            counter = frame.locator('[data-testid="questionnaire-page-counter"]')
            counter.wait_for(timeout=30000)
            assert "第 1 / 2 页" in counter.inner_text()

            frame.locator(".q-svo-column").nth(4).click()
            assert "你获得 50，对方获得 33" in frame.locator(".q-svo-choice").inner_text()

            frame.locator(".q-rmet-pos-0").click()
            frame.locator(".q-rmet-gender-option").first.click()
            assert frame.locator('input[name="svo1-slider"]:checked').count() == 1
            assert frame.locator('input[name="rmet1-state"]:checked').count() == 1
            assert frame.locator('input[name="rmet1-gender"]:checked').count() == 1
            image_source = frame.locator(".q-rmet-image").get_attribute("src")
            assert image_source is not None
            assert page.request.get(image_source).status == 200
            frame.locator(".q-rmet-glossary summary").click()
            assert "快乐" in frame.locator(".q-rmet-glossary").inner_text()

            frame.locator('[data-testid="questionnaire-next"]').click()
            frame.locator(
                '[data-testid="questionnaire-page-counter"][data-page-index="1"]'
            ).wait_for(timeout=5000)
            assert "第 2 / 2 页" in counter.inner_text()
            frame.locator("#q-question-2-input").fill(identity["real_name"])
            frame.locator("#q-question-3-input").fill(identity["alipay_phone"])
            frame.locator("#q-question-4-type").select_option("id_card")
            frame.locator("#q-question-4-input").fill(identity["id_card"])
            frame.locator('[data-testid="questionnaire-submit"]').click()
            _wait_redirect(page)
            context.close()
            browser.close()

        payment = fetch_all(
            "SELECT scale_pay_cents, base_pay_cents, performance_pay_cents, total_cents "
            "FROM payments WHERE room_id = %s",
            (room["id"],),
        )
        assert len(payment) == 1
        row = payment[0]
        assert row["scale_pay_cents"] == 1000
        assert row["total_cents"] == (
            row["base_pay_cents"] + row["performance_pay_cents"] + 1000
        )
        answers = _assert_canonical_answers(
            room["id"],
            participant_a.json("GET", "/api/me")["me"]["id"],
            "jatos",
        )
        assert answers["svo1"] == 4
        assert answers["rmet1"] == {"state": "快乐", "gender": "male"}
        _assert_no_pii(
            json.dumps(answers, ensure_ascii=False),
            ["真实姓名", identity["real_name"], identity["alipay_phone"]],
            "问卷答案",
        )
    finally:
        if server is not None:
            server.stop()
        jatos.close()
