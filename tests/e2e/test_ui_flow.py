import json
import os
import re
import zipfile
from datetime import datetime
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from playwright.sync_api import expect, sync_playwright

from conftest import (
    ADMIN_PASSWORD,
    ADMIN_USERNAME,
    ARTIFACTS,
    ApiClient,
    ServerHandle,
    create_consent,
    create_instruction,
    create_map_group,
    create_questionnaire,
    create_room,
    create_troop_profile,
    questionnaire_answers,
    reset_database,
    valid_identity_answers,
    wait_until,
)

ROOM_SECTIONS = ["未开放预约", "开放预约", "进行中", "未完全支付", "已归档"]
DETAIL_TABS = ["概览", "预约", "监控", "数据", "付款"]
IDENTITIES = {
    "界面甲": valid_identity_answers("界面甲", phone="13900004441"),
    "界面乙": valid_identity_answers("界面乙", phone="13900004442"),
}


@pytest.fixture
def ui_server():
    reset_database()
    server = ServerHandle(
        env_overrides={
            "SERVE_FRONTEND": "true",
            "JATOS_BASE_URL": "http://127.0.0.1:9000",
            "JATOS_STUDY_CODE": "ui-test",
        }
    )
    server.start()
    yield server
    server.stop()


def _login_and_consent(page, base_url, name, phone):
    page.goto(f"{base_url}/login", wait_until="domcontentloaded")
    page.get_by_test_id("login-name").fill(name)
    page.get_by_test_id("login-phone").fill(phone)
    page.get_by_test_id("login-submit").click()
    expect(page.get_by_test_id("consent-agree")).to_be_visible(timeout=15000)
    page.get_by_test_id("consent-agree").click()
    expect(page.get_by_text("可预约场次")).to_be_visible(timeout=15000)


def _book_room(page, room_id):
    option = page.locator(
        f'[data-testid="room-option"][data-room-id="{room_id}"]'
    )
    expect(option).to_be_enabled(timeout=30000)
    option.click()
    expect(page.get_by_test_id("book-room")).to_be_enabled(timeout=15000)
    page.get_by_test_id("book-room").click()
    expect(page.get_by_test_id("current-booking")).to_contain_text(
        "开始时间", timeout=15000
    )


def _role_marker(page):
    text = page.locator(".exp-hud-role").inner_text()
    assert "○" in text or "◇" in text, text
    return "circle" if "○" in text else "diamond"


def _click_cell(page, index, rows, cols):
    canvas = page.get_by_test_id("game-canvas")
    expect(canvas).to_be_visible(timeout=30000)
    box = canvas.bounding_box()
    assert box is not None
    row, col = divmod(index, cols)
    page.mouse.click(
        box["x"] + (col + 0.5) * box["width"] / cols,
        box["y"] + (row + 0.5) * box["height"] / rows,
    )
    confirm = page.get_by_test_id("confirm-selection")
    expect(confirm).to_be_enabled(timeout=10000)
    confirm.click()


def _submit_round(page_a, page_b, marker_a, marker_b, rows, cols):
    circle_index = 1
    diamond_index = max(2, rows * cols - 2)
    _click_cell(
        page_a,
        circle_index if marker_a == "circle" else diamond_index,
        rows,
        cols,
    )
    _click_cell(
        page_b,
        circle_index if marker_b == "circle" else diamond_index,
        rows,
        cols,
    )


def _expect_hud_label(page_a, page_b, label):
    expect(page_a.locator(".exp-hud-left")).to_contain_text(label, timeout=30000)
    expect(page_b.locator(".exp-hud-left")).to_contain_text(label, timeout=30000)


def _open_nav(page, testid, title):
    page.get_by_test_id(testid).click()
    expect(page.locator("h1.admin-page-title")).to_have_text(title, timeout=15000)


def _submit_questionnaires(server, room_id):
    clients = []
    try:
        for name, phone, tag in (
            ("界面甲", "13400000001", "ui-a"),
            ("界面乙", "13400000002", "ui-b"),
        ):
            client = ApiClient(server.base_url).login_participant(name, phone)
            client.consent()
            client.json(
                "POST",
                "/api/questionnaire/complete",
                json={
                    "roomId": room_id,
                    "answers": questionnaire_answers(
                        IDENTITIES[name], q1="female", q2=f"{name}的问卷回答"
                    ),
                    "jatosWorkerId": f"ui-worker-{tag}",
                    "jatosStudyResultId": f"ui-study-{tag}",
                    "jatosComponentResultId": f"ui-component-{tag}",
                },
            )
            clients.append(client)
    finally:
        for client in clients:
            client.close()


@pytest.mark.e2e
def test_two_browser_contexts_full_participant_flow_and_admin_smoke(ui_server):
    server = ui_server
    admin = ApiClient(server.base_url).login_admin()
    create_consent(admin)
    profile = create_troop_profile(
        admin,
        rows=[
            {"soldiersA": 7, "soldiersB": 7},
            {"soldiersA": 8, "soldiersB": 9},
        ],
        name="界面测试兵力",
    )
    map_group = create_map_group(
        admin,
        profile["id"],
        rows=3,
        cols=4,
        formal_trials=1,
        description="界面测试地图",
        factor_level="界面条件",
        practice_turn_cap=1,
        practice_turn_seconds=15,
        formal_turn_cap=2,
        formal_turn_seconds=15,
        rest_seconds=1,
        randomize_formal=False,
    )
    instruction_1 = create_instruction(
        admin, map_group["id"], 1, "# 玩家1\n\n这是玩家1的指导语。", 0
    )
    instruction_2 = create_instruction(
        admin, map_group["id"], 2, "# 玩家2\n\n这是玩家2的指导语。", 0
    )
    questionnaire = create_questionnaire(admin)
    materials = {
        "map_group_version_id": map_group["id"],
        "instruction_p1": instruction_1["id"],
        "instruction_p2": instruction_2["id"],
        "questionnaire_id": questionnaire["id"],
    }
    create_room(
        admin,
        **materials,
        starts_in_seconds=7200,
        wait_window_seconds=90,
        reconnect_window_seconds=20,
        label="界面草稿房间",
        publish=False,
    )
    create_room(
        admin,
        **materials,
        starts_in_seconds=7200,
        wait_window_seconds=90,
        reconnect_window_seconds=20,
        label="界面关闭预约房间",
    )
    create_room(
        admin,
        **materials,
        starts_in_seconds=7200,
        wait_window_seconds=90,
        reconnect_window_seconds=20,
        label="界面开放房间",
    )
    late_room = create_room(
        admin,
        **materials,
        starts_in_seconds=3,
        wait_window_seconds=300,
        reconnect_window_seconds=20,
        label="界面开始锁定房间",
    )

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            headless=True, channel=os.environ.get("PLAYWRIGHT_CHANNEL", "chrome")
        )
        context_a = browser.new_context(viewport={"width": 1280, "height": 900})
        context_b = browser.new_context(viewport={"width": 1280, "height": 900})
        page_a = context_a.new_page()
        page_b = context_b.new_page()
        _login_and_consent(page_a, server.base_url, "界面甲", "13400000001")
        _login_and_consent(page_b, server.base_url, "界面乙", "13400000002")
        room = create_room(
            admin,
            **materials,
            starts_in_seconds=15,
            wait_window_seconds=90,
            reconnect_window_seconds=20,
            label="界面测试房间",
        )
        page_a.reload(wait_until="domcontentloaded")
        page_b.reload(wait_until="domcontentloaded")
        _book_room(page_a, room["id"])
        _book_room(page_b, room["id"])
        page_a.reload(wait_until="domcontentloaded")
        page_b.reload(wait_until="domcontentloaded")
        expect(page_a.get_by_test_id("current-booking")).to_contain_text(
            "2/2", timeout=15000
        )
        expect(page_b.get_by_test_id("current-booking")).to_contain_text(
            "2/2", timeout=15000
        )

        expect(page_a.get_by_test_id("enter-room")).to_be_visible(timeout=45000)
        expect(page_b.get_by_test_id("enter-room")).to_be_visible(timeout=45000)
        page_a.get_by_test_id("enter-room").click()
        page_b.get_by_test_id("enter-room").click()
        expect(page_a.get_by_test_id("start-matching")).to_be_visible(
            timeout=30000
        )
        expect(page_b.get_by_test_id("start-matching")).to_be_visible(
            timeout=30000
        )
        page_a.get_by_test_id("start-matching").click()
        page_b.get_by_test_id("start-matching").click()

        expect(page_a.get_by_test_id("instruction-content")).to_be_visible(
            timeout=30000
        )
        expect(page_b.get_by_test_id("instruction-content")).to_be_visible(
            timeout=30000
        )
        expect(page_a.get_by_test_id("instruction-content")).to_contain_text(
            "这是玩家"
        )
        expect(page_b.get_by_test_id("instruction-content")).to_contain_text(
            "这是玩家"
        )
        expect(page_a.get_by_test_id("instruction-complete")).to_be_enabled(
            timeout=10000
        )
        expect(page_b.get_by_test_id("instruction-complete")).to_be_enabled(
            timeout=10000
        )
        page_a.get_by_test_id("instruction-complete").click()
        page_b.get_by_test_id("instruction-complete").click()
        page_a.get_by_test_id("enter-game").click()
        page_b.get_by_test_id("enter-game").click()

        expect(page_a.get_by_test_id("game-canvas")).to_be_visible(timeout=30000)
        expect(page_b.get_by_test_id("game-canvas")).to_be_visible(timeout=30000)
        marker_a = _role_marker(page_a)
        marker_b = _role_marker(page_b)
        assert marker_a != marker_b

        _expect_hud_label(page_a, page_b, "练习 1/1")
        for page in (page_a, page_b):
            expect(page.get_by_test_id("trial-info-badge")).to_have_attribute(
                "aria-label",
                "本局初始兵力与每格收益：玩家 A +7，玩家 B +7",
                timeout=20000,
            )
        _submit_round(page_a, page_b, marker_a, marker_b, rows=3, cols=4)
        expect(page_a.get_by_test_id("rest-view")).to_be_visible(timeout=30000)
        expect(page_b.get_by_test_id("rest-view")).to_be_visible(timeout=30000)
        expect(page_a.get_by_test_id("rest-title")).to_have_text("练习结束")
        expect(page_a.get_by_test_id("rest-trial-chip")).to_have_text("练习局")

        expect(page_a.get_by_test_id("rest-ready")).to_be_enabled(timeout=20000)
        expect(page_b.get_by_test_id("rest-ready")).to_be_enabled(timeout=20000)
        page_a.get_by_test_id("rest-ready").click()
        page_b.get_by_test_id("rest-ready").click()

        _expect_hud_label(page_a, page_b, "正式 1/1 · 回合 1/2")
        for page in (page_a, page_b):
            expect(page.get_by_test_id("trial-info-badge")).to_have_attribute(
                "aria-label",
                "本局初始兵力与每格收益：玩家 A +8，玩家 B +9",
                timeout=30000,
            )
        _submit_round(page_a, page_b, marker_a, marker_b, rows=3, cols=4)
        _expect_hud_label(page_a, page_b, "正式 1/1 · 回合 2/2")
        _submit_round(page_a, page_b, marker_a, marker_b, rows=3, cols=4)
        expect(
            page_a.get_by_role("heading", name="请填写后测问卷", exact=True)
        ).to_be_visible(timeout=30000)
        expect(
            page_b.get_by_role("heading", name="请填写后测问卷", exact=True)
        ).to_be_visible(timeout=30000)
        expect(page_a.get_by_test_id("exit-experiment")).to_have_count(0)

        admin_context = browser.new_context(viewport={"width": 1280, "height": 900})
        admin_page = admin_context.new_page()
        admin_page.goto(
            f"{server.base_url}/admin/login", wait_until="domcontentloaded"
        )
        admin_page.get_by_test_id("admin-login-username").fill("admin")
        admin_page.get_by_test_id("admin-login-password").fill(
            "integration-admin-password"
        )
        admin_page.get_by_test_id("admin-login-submit").click()
        expect(admin_page).to_have_url(f"{server.base_url}/admin", timeout=15000)
        expect(admin_page.locator("h1.admin-page-title")).to_have_text("仪表盘")

        _open_nav(admin_page, "nav-participants", "被试名单")
        expect(admin_page.locator("table")).to_contain_text("界面甲")

        _open_nav(admin_page, "nav-troop-profiles", "兵力方案")
        expect(
            admin_page.get_by_test_id(f"troop-profile-version-{profile['id']}")
        ).to_be_visible()
        expect(admin_page.get_by_test_id("troop-profile-create")).to_be_visible()

        _open_nav(admin_page, "nav-map-groups", "地图组")
        admin_page.get_by_test_id(
            f"map-group-version-{map_group['id']}"
        ).click()
        preview_row = admin_page.get_by_test_id("map-group-preview-row")
        expect(preview_row).to_have_value("1")
        expect(preview_row.locator("option")).to_have_text(["练习", "正式 1"])
        badge = admin_page.get_by_test_id("trial-info-badge")
        expect(badge).to_have_attribute(
            "aria-label", "本局初始兵力与每格收益：玩家 A +8，玩家 B +9"
        )
        preview_row.select_option("0")
        expect(badge).to_have_attribute(
            "aria-label", "本局初始兵力与每格收益：玩家 A +7，玩家 B +7"
        )

        admin_page.get_by_role("dialog").get_by_role("button", name="关闭", exact=True).click()
        _open_nav(admin_page, "nav-instructions", "指导语")
        expect(
            admin_page.get_by_test_id(
                f"instruction-version-{instruction_1['id']}"
            )
        ).to_be_visible()
        admin_page.get_by_test_id(
            f"instruction-version-{instruction_1['id']}"
        ).click()
        expect(admin_page.get_by_text("已发布版本只读").first).to_be_visible()

        admin_page.get_by_role("dialog").get_by_role("button", name="关闭", exact=True).click()
        _open_nav(admin_page, "nav-questionnaires", "问卷")
        admin_page.get_by_test_id("questionnaire-create").click()
        protected = admin_page.get_by_test_id("questionnaire-protected-status")
        expect(protected).to_be_visible()
        expect(protected).to_contain_text("缺少受保护字段：真实姓名")
        expect(protected).to_contain_text("缺少受保护字段：支付宝手机号")
        expect(protected).to_contain_text("缺少受保护字段：身份证明")
        publish = admin_page.get_by_test_id("questionnaire-publish")
        expect(publish).to_be_disabled()
        first_type = admin_page.get_by_test_id("questionnaire-question-type-0-0")
        first_type.select_option("real_name")
        first_required = admin_page.get_by_test_id("questionnaire-required-0-0")
        expect(first_required).to_be_checked()
        expect(first_required).to_be_disabled()
        for index_text, question_type in (
            ("1", "alipay_phone"),
            ("2", "identity_document"),
        ):
            admin_page.get_by_test_id("questionnaire-add-question-0").click()
            type_select = admin_page.get_by_test_id(
                f"questionnaire-question-type-0-{index_text}"
            )
            type_select.select_option(question_type)
            required = admin_page.get_by_test_id(
                f"questionnaire-required-0-{index_text}"
            )
            expect(required).to_be_checked()
            expect(required).to_be_disabled()
        expect(admin_page.get_by_text("受保护字段 3/3")).to_be_visible()
        expect(protected).to_have_count(0)
        expect(publish).to_be_enabled()
        duplicate = first_type.locator('option[value="alipay_phone"]')
        expect(duplicate).to_be_disabled()
        expect(duplicate).to_contain_text("已使用")

        admin_page.get_by_role("dialog").get_by_role("button", name="关闭", exact=True).click()
        _open_nav(admin_page, "nav-rooms", "房间")
        section_filter = admin_page.get_by_test_id("room-section-filter")
        expect(admin_page.get_by_test_id("room-section-draft")).to_have_attribute(
            "aria-selected", "true"
        )
        section_tabs = section_filter.get_by_role("tab")
        expect(section_tabs).to_have_count(len(ROOM_SECTIONS))
        for index, label in enumerate(ROOM_SECTIONS):
            tab = section_tabs.nth(index)
            expect(tab).to_contain_text(label)
            expect(tab.locator(".rooms-tab-count")).to_have_text(
                re.compile(r"^\d+$")
            )
        rooms_table = admin_page.locator("table.admin-table")
        expect(
            rooms_table.get_by_role("link", name="界面草稿房间", exact=True)
        ).to_be_visible()
        expect(admin_page.get_by_test_id("room-create")).to_be_visible()
        expect(admin_page.get_by_test_id("room-batch-create")).to_be_visible()

        admin_page.get_by_test_id("room-section-open").click()
        expect(admin_page.get_by_test_id("room-section-open")).to_have_attribute(
            "aria-selected", "true"
        )
        expect(
            rooms_table.get_by_role("link", name="界面开放房间", exact=True)
        ).to_be_visible()
        expect(
            rooms_table.get_by_role("link", name="界面关闭预约房间", exact=True)
        ).to_be_visible()
        expect(admin_page.get_by_test_id("room-create")).to_have_count(0)
        expect(admin_page.get_by_test_id("room-batch-create")).to_have_count(0)
        close_row = admin_page.locator("table.admin-table tr").filter(
            has_text="界面关闭预约房间"
        )
        close_button = close_row.get_by_test_id("room-close-booking")
        expect(close_button).to_be_enabled()
        close_button.click()
        close_dialog = admin_page.get_by_role("dialog", name="关闭预约")
        expect(close_dialog).to_be_visible()
        close_dialog.get_by_role("button", name="关闭预约", exact=True).click()
        expect(
            admin_page.get_by_text("Room 已关闭预约并回到草稿状态")
        ).to_be_visible()
        expect(
            rooms_table.get_by_role("link", name="界面关闭预约房间", exact=True)
        ).to_have_count(0)
        admin_page.get_by_test_id("room-section-draft").click()
        expect(admin_page.get_by_test_id("room-section-draft")).to_have_attribute(
            "aria-selected", "true"
        )
        expect(
            rooms_table.get_by_role("link", name="界面关闭预约房间", exact=True)
        ).to_be_visible()

        rooms_table.get_by_role("link", name="界面草稿房间", exact=True).click()
        expect(admin_page.locator("h1.admin-page-title")).to_have_text("界面草稿房间")
        expect(
            admin_page.locator('[data-testid^="room-tab-"]')
        ).to_have_text(DETAIL_TABS)
        admin_page.get_by_test_id("room-edit").click()
        expect(admin_page.get_by_test_id("room-form-starts-at")).to_be_enabled()
        admin_page.locator("form").get_by_role(
            "button", name="取消", exact=True
        ).click()

        admin_page.goto(
            f"{server.base_url}/admin/rooms?section=open",
            wait_until="domcontentloaded",
        )
        rooms_table.get_by_role("link", name="界面开放房间", exact=True).click()
        admin_page.get_by_test_id("room-edit").click()
        expect(admin_page.get_by_test_id("room-form-starts-at")).to_be_disabled()
        expect(
            admin_page.get_by_text(
                "非草稿房间不可修改开始时间。", exact=False
            ).first
        ).to_be_visible()
        expect(admin_page.get_by_test_id("room-form-map-group")).to_be_enabled()
        expect(admin_page.get_by_test_id("room-edit-save")).to_be_enabled()
        admin_page.locator("form").get_by_role(
            "button", name="取消", exact=True
        ).click()

        wait_until(
            lambda: admin.json(
                "GET", f"/admin/api/rooms/{late_room['id']}"
            )["room"]["status"]
            != "open",
            timeout=30,
        )
        admin_page.goto(
            f"{server.base_url}/admin/rooms?section=in_progress",
            wait_until="domcontentloaded",
        )
        expect(
            rooms_table.get_by_role(
                "link", name="界面开始锁定房间", exact=True
            )
        ).to_be_visible(timeout=15000)
        rooms_table.get_by_role(
            "link", name="界面开始锁定房间", exact=True
        ).click()
        expect(admin_page.locator("h1.admin-page-title")).to_have_text(
            "界面开始锁定房间"
        )
        expect(admin_page.get_by_test_id("room-edit")).to_have_count(0)
        expect(admin_page.get_by_test_id("room-form-starts-at")).to_have_count(0)
        expect(
            admin_page.locator('[data-testid^="room-tab-"]')
        ).to_have_text(DETAIL_TABS)

        _submit_questionnaires(server, room["id"])
        for page in (page_a, page_b):
            expect(
                page.get_by_role("heading", name="实验已完成", exact=True)
            ).to_be_visible(timeout=30000)
            expect(page.get_by_test_id("reward-info")).to_be_visible()
            expect(page.get_by_test_id("rebook")).to_have_count(0)

        _open_nav(admin_page, "nav-payments", "付款")
        expect(admin_page.get_by_test_id("payment-bulk-entry")).to_be_visible()
        expect(admin_page.get_by_test_id("payment-export-list")).to_be_visible()
        expect(
            admin_page.get_by_test_id("payment-export-reimbursement")
        ).to_be_visible()
        payments = admin.json("GET", "/admin/api/payments")["payments"]
        ours = [
            payment
            for payment in payments
            if payment["name"] in IDENTITIES
        ]
        assert len(ours) == 2
        assert all(payment["status"] == "pending" for payment in ours)

        admin_page.get_by_test_id("payment-bulk-entry").click()
        expect(admin_page.locator("h1.admin-page-title")).to_have_text("批量付款")
        expect(admin_page.get_by_test_id("bulk-summary")).to_be_visible()
        expect(admin_page.get_by_test_id("bulk-mark-paid")).to_be_enabled()
        for payment in ours:
            row = admin_page.get_by_test_id(
                f"bulk-payment-row-{payment['id']}"
            )
            checkbox = admin_page.get_by_test_id(
                f"bulk-payment-checkbox-{payment['id']}"
            )
            expect(row).to_contain_text("待支付")
            expect(checkbox).to_be_checked()
            phone = row.locator(".admin-bulk-phone")
            expect(phone).to_have_text(IDENTITIES[payment["name"]]["alipay_phone"])
            assert len(phone.inner_text()) == 11

        admin_page.get_by_test_id("bulk-invert-selection").click()
        for payment in ours:
            expect(
                admin_page.get_by_test_id(
                    f"bulk-payment-checkbox-{payment['id']}"
                )
            ).not_to_be_checked()
        admin_page.get_by_test_id("bulk-select-all-button").click()
        for payment in ours:
            expect(
                admin_page.get_by_test_id(
                    f"bulk-payment-checkbox-{payment['id']}"
                )
            ).to_be_checked()
        admin_page.get_by_test_id("bulk-mark-paid").click()
        bulk_dialog = admin_page.get_by_role("dialog", name="批量标记已支付")
        expect(bulk_dialog).to_be_visible()
        bulk_dialog.get_by_role("button", name="标记已支付", exact=True).click()
        expect(
            admin_page.get_by_text(
                re.compile(r"已标记 \d+ 笔付款为已支付，跳过 0 笔已支付记录")
            )
        ).to_be_visible(timeout=15000)
        for payment in ours:
            expect(
                admin_page.get_by_test_id(
                    f"bulk-payment-row-{payment['id']}"
                )
            ).to_contain_text("已支付")
            expect(
                admin_page.get_by_test_id(
                    f"bulk-payment-checkbox-{payment['id']}"
                )
            ).to_be_disabled()
        expect(admin_page.get_by_test_id("bulk-mark-paid")).to_be_disabled()

        context_a.close()
        context_b.close()
        admin_context.close()
        browser.close()
    admin.close()


def test_independent_material_archive_and_room_map_choice(ui_server):
    admin = ApiClient(ui_server.base_url).login_admin()
    prefix = uuid4().hex[:8]
    troop = create_troop_profile(admin)
    rule = admin.json("POST", "/admin/api/game-rule-profiles", json={
        "name": prefix, "selectionMode": "continuous", "weightMode": "player",
        "logisticsMode": "dynamic6",
    })["gameRuleProfile"]
    admin.json("POST", f"/admin/api/game-rule-profiles/{rule['id']}/publish")
    group = create_map_group(admin, troop["id"], description=prefix)
    first = create_instruction(admin, group["id"], 1, "甲")
    second = create_instruction(admin, group["id"], 2, "乙")
    survey = create_questionnaire(admin)
    room = create_room(admin, group["id"], first["id"], second["id"], survey["id"],
                       starts_in_seconds=3600, publish=False)
    draft = create_troop_profile(admin, publish=False)
    profiles = admin.json("GET", "/admin/api/troop-profiles")["profiles"]
    builtin = next(p for p in profiles if p["builtIn"])
    for version in (draft, next(v for v in builtin["versions"] if v["status"] == "published")):
        assert admin.request("POST", f"/admin/api/materials/troop-profiles/{version['id']}/archive").status_code == 409
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL", "chrome"))
        page = browser.new_page(viewport={"width": 1215, "height": 824})
        page.goto(ui_server.base_url + "/admin/login")
        tid = page.get_by_test_id
        tid("admin-login-username").fill(ADMIN_USERNAME)
        tid("admin-login-password").fill(ADMIN_PASSWORD)
        tid("admin-login-submit").click()
        _open_nav(page, "nav-rooms", "房间")
        tid("room-create").click()
        toggle = page.locator(".map-choice-toggle")
        expect(toggle).to_have_attribute("aria-expanded", "false")
        toggle.click()
        page.locator(".choice-grid button").filter(has_text=prefix).click()
        expect(toggle).to_have_attribute("aria-expanded", "false")
        expect(toggle).to_contain_text(prefix)
        expect(tid("room-form-map-group")).to_have_value(group["id"])
        expect(tid("room-form-instruction-p1")).to_have_value(first["id"])
        for kind, key, version in [
            ("troop-profiles", "troop-profile", troop),
            ("game-rule-profiles", "game-rule", rule),
            ("instructions", "instruction", first),
            ("map-groups", "map-group", group),
            ("questionnaires", "questionnaire", survey),
        ]:
            page.goto(ui_server.base_url + "/admin/" + kind)
            card = tid(f"{key}-version-{version['id']}")
            card.click()
            tid("material-archive").click()
            page.get_by_role("dialog", name="归档材料").get_by_role("button", name="取消").click()
            expect(card).to_have_attribute("data-phase", "published")
            tid("material-archive").click()
            page.get_by_role("button", name="确认归档").click()
            expect(card).to_have_attribute("data-phase", "archived")
            expect(card).to_be_hidden()
            page.get_by_role("button", name="已归档", exact=True).click()
            card.click()
            expect(page.locator(".material-panel")).to_be_visible()
            expect(tid("material-archive")).to_have_count(0)
            assert admin.request("POST", f"/admin/api/materials/{kind}/{version['id']}/archive").status_code == 409
        created_surveys = [create_questionnaire(admin) for _ in range(2)]
        page.goto(ui_server.base_url + "/admin/questionnaires")
        page.get_by_role("button", name="批量归档").click()
        for version in created_surveys:
            tid(f"questionnaire-version-{version['id']}").click()
        expect(page.get_by_text("已选 2 个版本")).to_be_visible()
        expect(page.get_by_role("dialog")).to_have_count(0)
        page.get_by_role("button", name="归档所选（2）").click()
        page.get_by_role("button", name="确认归档").click()
        expect(page.get_by_role("button", name="批量归档")).to_be_disabled()
        browser.close()
    assert admin.json("GET", f"/admin/api/instructions/{second['id']}")["instruction"]["status"] == "archived"
    published = admin.json("POST", f"/admin/api/rooms/{room['id']}/publish")["room"]
    assert published["mapGroup"]["versionId"] == group["id"]
    assert published["instructions"]["player1"]["id"] == first["id"]
    assert published["questionnaire"]["id"] == survey["id"]
    admin.close()


def test_admin_selected_room_export_and_publish(ui_server):
    server = ui_server
    admin = ApiClient(server.base_url).login_admin()
    prefix = uuid4().hex[:8]
    profile = create_troop_profile(admin)
    group = create_map_group(admin, profile["id"], rows=7, cols=7, description=prefix)
    first = create_instruction(admin, group["id"], 1, "指导语甲")
    second = create_instruction(admin, group["id"], 2, "指导语乙")
    questionnaire = create_questionnaire(admin)
    rooms = [
        create_room(
            admin, group["id"], first["id"], second["id"], questionnaire["id"],
            starts_in_seconds=7200 + index, label=f"{prefix} 房间 {index}", publish=False,
        )
        for index in range(3)
    ]
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL", "chrome"))
        page = browser.new_page(viewport={"width": 1215, "height": 824})
        page.goto(f"{server.base_url}/admin/login")
        page.get_by_test_id("admin-login-username").fill(ADMIN_USERNAME)
        page.get_by_test_id("admin-login-password").fill(ADMIN_PASSWORD)
        page.get_by_test_id("admin-login-submit").click()
        _open_nav(page, "nav-rooms", "房间")
        for room in rooms[:2]:
            page.get_by_label("选择房间 " + room["internalLabel"], exact=True).check()
        with page.expect_download() as result:
            page.get_by_role("button", name="导出所选分析 ZIP").click()
        zone = ZoneInfo("Asia/Shanghai")
        date = datetime.now(zone).strftime("%Y%m%d")
        assert result.value.suggested_filename == f"Moyo_所选房间_2间_{date}.zip"
        stamp = datetime.fromisoformat(rooms[0]["startsAt"]).astimezone(zone).strftime("%Y%m%d_%H%M")
        name = f"标准_{stamp}_{prefix}_房间_0"
        with zipfile.ZipFile(result.value.path()) as archive:
            manifest = json.loads(archive.read("manifest.json"))
            assert manifest["roomCount"] == 2
            assert {item["roomId"] for item in manifest["rooms"]} == {r["id"] for r in rooms[:2]}
            assert not any(r["id"] in path for r in rooms for path in archive.namelist())
            assert not any(f"{prefix}_房间_2/" in path for path in archive.namelist())
            assert archive.read(f"rooms/{name}/room.json")
            for item in manifest["rooms"]:
                folder = item["folder"]
                single = json.loads(archive.read(f"{folder}/manifest.json"))
                assert single["roomId"] == item["roomId"]
                assert single["rowCounts"] == item["rowCounts"]
                assert single["containsPII"] is False
                assert archive.read(f"{folder}/payment.csv")
        page.get_by_role("button", name="批量开放预约").click()
        page.get_by_role("button", name="确认开放预约").click()
        expect(page.locator(".room-bulk")).to_have_count(0)
        states = [admin.json("GET", f"/admin/api/rooms/{r['id']}")["room"]["status"] for r in rooms]
        assert states == ["open", "open", "draft"]
        with page.expect_download() as combined:
            page.get_by_test_id("room-export-all").click()
        with zipfile.ZipFile(combined.value.path()) as archive:
            summary = json.loads(archive.read("manifest.json"))
            count = summary["roomCount"]
            assert combined.value.suggested_filename == f"Moyo_全部房间_{count}间_{date}.zip"
            assert json.loads(archive.read(f"rooms/{name}/room.json"))["room"]["id"] == rooms[0]["id"]
            assert rooms[2]["id"] not in {item["roomId"] for item in summary["rooms"]}
        page.get_by_test_id("room-section-open").click()
        row = page.get_by_role("row").filter(has_text=rooms[0]["internalLabel"])
        row.locator("summary").click()
        with page.expect_download() as single:
            row.get_by_test_id("room-export-analysis").click()
        assert single.value.suggested_filename == name + ".zip"
        with zipfile.ZipFile(single.value.path()) as archive:
            assert json.loads(archive.read("manifest.json"))["rooms"][0]["folder"] == f"rooms/{name}"
            assert json.loads(archive.read(f"rooms/{name}/room.json"))["room"]["id"] == rooms[0]["id"]
        with page.expect_download() as document:
            row.get_by_test_id("room-export-json").click()
        assert document.value.suggested_filename == name + ".json"
        page.get_by_test_id("room-section-draft").click()
        page.get_by_role("link", name=rooms[2]["internalLabel"], exact=True).click()
        expect(page.get_by_test_id("room-map-preview-canvas")).to_be_visible()
        card = page.locator(".overview-config")
        assert card.evaluate("node => node.scrollWidth <= node.clientWidth")
        page.get_by_test_id("room-tab-monitor").click()
        sections = page.locator(".room-console-grid > details")
        expect(sections).to_have_count(2)
        assert page.get_by_text("Trial 记录", exact=True).bounding_box()["y"] < sections.first.bounding_box()["y"]
        for section in sections.all():
            assert not section.evaluate("node => node.open")
            section.locator("summary").first.click()
            assert section.evaluate("node => node.open")
        browser.close()
    admin.close()


def test_admin_archived_cards_scroll_to_oldest_version(ui_server):
    server = ui_server
    admin = ApiClient(server.base_url).login_admin()
    rows = [
        {"soldiersA": 10, "soldiersB": 10},
        {"soldiersA": 10, "soldiersB": 10},
    ]
    oldest_version = None
    for _ in range(24):
        version = create_troop_profile(admin, rows, name="长列表方案")
        if oldest_version is None:
            oldest_version = version
    assert oldest_version is not None

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            headless=True, channel=os.environ.get("PLAYWRIGHT_CHANNEL", "chrome")
        )
        page = browser.new_page(viewport={"width": 1280, "height": 720})
        page.goto(f"{server.base_url}/admin/login", wait_until="domcontentloaded")
        page.get_by_test_id("admin-login-username").fill("admin")
        page.get_by_test_id("admin-login-password").fill(
            "integration-admin-password"
        )
        page.get_by_test_id("admin-login-submit").click()
        expect(page).to_have_url(f"{server.base_url}/admin", timeout=15000)

        _open_nav(page, "nav-troop-profiles", "兵力方案")
        oldest = page.get_by_test_id(
            f"troop-profile-version-{oldest_version['id']}"
        )
        expect(oldest).to_be_hidden()
        page.get_by_role("button", name="已归档", exact=True).click()
        page.get_by_role("searchbox", name="搜索兵力方案").fill("长列表方案")
        expect(oldest).to_be_visible()
        expect(page.locator(".admin-version-item:visible")).to_have_count(23)
        expect(oldest).not_to_be_in_viewport()
        oldest.scroll_into_view_if_needed()
        expect(oldest).to_be_in_viewport()
        oldest_box = oldest.bounding_box()
        assert oldest_box is not None
        assert oldest_box["y"] >= 0
        assert oldest_box["y"] + oldest_box["height"] <= 720
        oldest.click()
        expect(page.locator(".material-panel .admin-card-head .admin-card-title").first).to_contain_text(
            "长列表方案 · 第 1 版"
        )
        page.get_by_role("dialog").get_by_role("button", name="关闭", exact=True).click()
        page.get_by_role("button", name="返回材料库").click()
        expect(oldest).to_be_hidden()

        _open_nav(page, "nav-rooms", "房间")
        with page.expect_download() as download_info:
            page.get_by_test_id("room-export-all").click()
        download = download_info.value
        date = datetime.now(ZoneInfo("Asia/Shanghai")).strftime("%Y%m%d")
        assert download.suggested_filename == f"Moyo_全部房间_0间_{date}.zip"
        target = ARTIFACTS / "e2e-all-rooms.zip"
        download.save_as(target)
        try:
            with zipfile.ZipFile(target) as archive:
                manifest = json.loads(
                    archive.read("manifest.json").decode("utf-8")
                )
            assert manifest["roomCount"] == 0
        finally:
            target.unlink(missing_ok=True)

        browser.close()
    admin.close()
