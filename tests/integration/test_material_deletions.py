import pytest

from conftest import (
    ApiClient,
    create_instruction,
    create_map_group,
    create_questionnaire,
    create_troop_profile,
)


def _delete(admin: ApiClient, path: str):
    return admin.request("DELETE", path)


@pytest.mark.integration
def test_material_draft_deletion(server):
    admin = ApiClient(server.base_url).login_admin()

    consent_draft = admin.json(
        "POST", "/admin/api/consent-versions", json={"markdown": "# 草稿同意书"}
    )
    admin.json("DELETE", f"/admin/api/consent-versions/{consent_draft['id']}")
    versions = admin.json("GET", "/admin/api/consent-versions")["versions"]
    assert all(version["id"] != consent_draft["id"] for version in versions)

    consent_published = admin.json(
        "POST", "/admin/api/consent-versions", json={"markdown": "# 正式同意书"}
    )
    admin.json("POST", f"/admin/api/consent-versions/{consent_published['id']}/publish")
    assert (
        _delete(admin, f"/admin/api/consent-versions/{consent_published['id']}").status_code
        == 409
    )

    profile_draft = create_troop_profile(admin, publish=False)
    admin.json("DELETE", f"/admin/api/troop-profiles/{profile_draft['id']}")
    profiles = admin.json("GET", "/admin/api/troop-profiles")["profiles"]
    assert all(profile["id"] != profile_draft["profileId"] for profile in profiles)

    profile_published = create_troop_profile(admin, publish=True)
    assert (
        _delete(admin, f"/admin/api/troop-profiles/{profile_published['id']}").status_code
        == 409
    )

    map_group_published = create_map_group(
        admin, profile_published["id"], publish=True
    )
    map_group_draft = create_map_group(admin, profile_published["id"], publish=False)
    admin.json("DELETE", f"/admin/api/map-groups/{map_group_draft['id']}")
    map_groups = admin.json("GET", "/admin/api/map-groups")["mapGroups"]
    assert all(group["id"] != map_group_draft["id"] for group in map_groups)
    assert (
        _delete(admin, f"/admin/api/map-groups/{map_group_published['id']}").status_code
        == 409
    )

    instruction_published = create_instruction(
        admin, map_group_published["id"], 1, "# 玩家 A 指导语"
    )
    instruction_draft = create_instruction(
        admin, map_group_published["id"], 1, "# 玩家 A 新草稿", publish=False
    )
    admin.json("DELETE", f"/admin/api/instructions/{instruction_draft['id']}")
    instructions = admin.json("GET", "/admin/api/instructions")["instructions"]
    assert all(
        instruction["id"] != instruction_draft["id"] for instruction in instructions
    )
    assert any(
        instruction["id"] == instruction_published["id"] for instruction in instructions
    )
    assert (
        _delete(admin, f"/admin/api/instructions/{instruction_published['id']}").status_code
        == 409
    )

    questionnaire_published = create_questionnaire(admin, publish=True)
    questionnaire_draft = create_questionnaire(admin, publish=False)
    admin.json("DELETE", f"/admin/api/questionnaires/{questionnaire_draft['id']}")
    questionnaires = admin.json("GET", "/admin/api/questionnaires")["questionnaires"]
    assert all(
        questionnaire["id"] != questionnaire_draft["id"]
        for questionnaire in questionnaires
    )
    assert (
        _delete(
            admin, f"/admin/api/questionnaires/{questionnaire_published['id']}"
        ).status_code
        == 409
    )

    audit = admin.json("GET", "/admin/api/audit?limit=50")["entries"]
    actions = {entry["action"] for entry in audit}
    assert {
        "consent_version_deleted",
        "troop_profile_deleted",
        "map_group_deleted",
        "instruction_deleted",
        "questionnaire_deleted",
    } <= actions


@pytest.mark.integration
def test_archive_linked_instructions_and_atomic_batch(server):
    admin = ApiClient(server.base_url).login_admin()
    profile = create_troop_profile(admin)
    maps = [create_map_group(admin, profile["id"], description=f"测试地图{i}") for i in range(3)]
    guides = [create_instruction(admin, group["id"], role, "# 说明")
              for group in maps for role in (1, 2)]
    draft = create_instruction(admin, maps[0]["id"], 1, "# 草稿", publish=False)
    path = "/admin/api/materials/map-groups"
    admin.json("POST", f"{path}/{maps[0]['id']}/archive")
    ids = [group["id"] for group in maps]
    assert admin.request("POST", path + "/archive", json={"versionIds": ids}).status_code == 409
    statuses = {v["id"]: v["status"] for v in admin.json("GET", "/admin/api/instructions")["instructions"]}
    assert statuses[draft["id"]] == "draft"
    assert [statuses[v["id"]] for v in guides] == ["archived"] * 2 + ["published"] * 4
    result = admin.json("POST", path + "/archive", json={"versionIds": ids[1:]})
    assert result == {"archived": 2, "linkedInstructions": 4}
