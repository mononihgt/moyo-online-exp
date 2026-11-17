import json
from pathlib import Path

import pytest

from app.services.questionnaires import (
    QuestionnaireValidationError,
    participant_schema,
    questionnaire_has_scale_questions,
    questionnaire_media_ids,
    split_protected_answers,
    validate_answers,
    validate_questionnaire_schema,
)

SELF_VALUES = [85, 76, 68, 59, 50, 41, 33, 24, 15]
OTHER_VALUES = [15, 19, 24, 28, 33, 37, 41, 46, 50]


def _rmet_options():
    return [
        {"value": "快乐", "label": "快乐"},
        {"value": "安慰", "label": "安慰"},
        {"value": "愤怒", "label": "愤怒"},
        {"value": "无聊", "label": "无聊"},
    ]


def _schema(protected_on_scale: bool = False) -> dict:
    scale_questions = [
        {
            "id": "svo1",
            "type": "svo_slider",
            "label": "第 1 题",
            "required": True,
            "selfValues": SELF_VALUES,
            "otherValues": OTHER_VALUES,
        },
        {
            "id": "rmet1",
            "type": "rmet_item",
            "label": "眼区测验",
            "required": True,
            "imageAssetId": "asset-1",
            "options": _rmet_options(),
            "answerKey": "快乐",
            "genderKey": "male",
        },
    ]
    if protected_on_scale:
        scale_questions.append(
            {"id": "real_name_scale", "type": "real_name", "label": "姓名", "required": True}
        )
    return {
        "title": "后测问卷",
        "glossary": [
            {"term": "快乐", "english": "happy", "chineseNote": "高兴"},
            {"term": "安慰", "english": "comforting", "chineseNote": "安抚"},
        ],
        "pages": [
            {
                "id": "scale",
                "title": "资源分配",
                "description": "请完成下面的题目。",
                "audience": "formal",
                "questions": scale_questions,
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


def _answers() -> dict:
    return {
        "svo1": 0,
        "rmet1": {"state": "快乐", "gender": "male"},
        "real_name": "张三",
        "alipay_phone": "13800138000",
        "identity_document": {"documentType": "id_card", "number": "110105199003074472"},
    }


def test_validate_questionnaire_accepts_scale_questions_and_glossary():
    validate_questionnaire_schema(_schema(), require_protected=True)


def test_svo_values_must_be_nine_non_negative_integers():
    schema = _schema()
    schema["pages"][0]["questions"][0]["selfValues"] = SELF_VALUES[:8]
    with pytest.raises(QuestionnaireValidationError):
        validate_questionnaire_schema(schema)


def test_rmet_requires_exactly_four_options():
    schema = _schema()
    schema["pages"][0]["questions"][1]["options"] = _rmet_options()[:3]
    with pytest.raises(QuestionnaireValidationError):
        validate_questionnaire_schema(schema)


def test_rmet_answer_key_must_belong_to_options():
    schema = _schema()
    schema["pages"][0]["questions"][1]["answerKey"] = "不存在"
    with pytest.raises(QuestionnaireValidationError):
        validate_questionnaire_schema(schema)


def test_rmet_gender_key_must_be_known():
    schema = _schema()
    schema["pages"][0]["questions"][1]["genderKey"] = "unknown"
    with pytest.raises(QuestionnaireValidationError):
        validate_questionnaire_schema(schema)


def test_protected_question_cannot_be_on_formal_page():
    with pytest.raises(QuestionnaireValidationError):
        validate_questionnaire_schema(_schema(protected_on_scale=True))


def test_glossary_terms_must_be_unique():
    schema = _schema()
    schema["glossary"].append({"term": "快乐", "english": "happy"})
    with pytest.raises(QuestionnaireValidationError):
        validate_questionnaire_schema(schema)


def test_svo_zero_and_rmet_object_are_valid_answers():
    validate_answers(_schema(), _answers())


def test_rmet_requires_both_state_and_gender_on_submit():
    answers = _answers()
    answers["rmet1"] = {"state": "快乐"}
    with pytest.raises(QuestionnaireValidationError):
        validate_answers(_schema(), answers)


def test_rmet_partial_answer_is_allowed_in_draft_mode():
    answers = _answers()
    answers["rmet1"] = {"state": "快乐"}
    validate_answers(_schema(), answers, enforce_required=False)


def test_svo_position_out_of_range_is_rejected():
    answers = _answers()
    answers["svo1"] = 9
    with pytest.raises(QuestionnaireValidationError):
        validate_answers(_schema(), answers)


def test_technical_abort_skips_formal_pages():
    answers = {
        "real_name": "张三",
        "alipay_phone": "13800138000",
        "identity_document": {"documentType": "id_card", "number": "110105199003074472"},
    }
    validate_answers(_schema(), answers, kind="technical_abort")


def test_technical_abort_rejects_answers_from_formal_pages():
    answers = _answers()
    with pytest.raises(QuestionnaireValidationError):
        validate_answers(_schema(), answers, kind="technical_abort")


def test_technical_abort_split_returns_identity_only():
    answers = {
        "real_name": "张三",
        "alipay_phone": "13800138000",
        "identity_document": {"documentType": "id_card", "number": "110105199003074472"},
    }
    sanitized, identity = split_protected_answers(
        _schema(), answers, enforce_required=True, kind="technical_abort"
    )
    assert sanitized == {}
    assert identity["real_name"] == "张三"


def test_participant_schema_strips_answers_and_formal_pages():
    schema = participant_schema(_schema(), "technical_abort")
    assert [page["id"] for page in schema["pages"]] == ["pay"]
    full = participant_schema(_schema(), "formal")
    rmet = full["pages"][0]["questions"][1]
    assert "answerKey" not in rmet
    assert "genderKey" not in rmet


def test_questionnaire_media_ids_collect_rmet_images():
    assert questionnaire_media_ids(_schema()) == {"asset-1"}


def test_questionnaire_has_scale_questions():
    assert questionnaire_has_scale_questions(_schema()) is True
    schema = _schema()
    schema["pages"][0]["questions"] = [
        {"id": "q1", "type": "text", "label": "意见", "required": False}
    ]
    assert questionnaire_has_scale_questions(schema) is False


def test_builtin_scale_presets_are_valid():
    preset_dir = Path(__file__).resolve().parents[2] / "app" / "scale_presets"
    protected_page = {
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
    }
    for filename in ("svo_primary.json", "rmet_adult_zh.json"):
        payload = json.loads((preset_dir / filename).read_text(encoding="utf-8"))
        pages = json.loads(json.dumps(payload["pages"]))
        for page in pages:
            for question in page["questions"]:
                image_file = question.pop("imageFile", None)
                if image_file is not None:
                    question["imageAssetId"] = f"asset-{image_file}"
        schema = {
            "title": "后测问卷",
            "glossary": payload.get("glossary", []),
            "pages": [*pages, protected_page],
        }
        validate_questionnaire_schema(schema, require_protected=True)


def test_builtin_rmet_presets_reference_existing_images():
    preset_dir = Path(__file__).resolve().parents[2] / "app" / "scale_presets"
    payload = json.loads((preset_dir / "rmet_adult_zh.json").read_text(encoding="utf-8"))
    image_files = {
        question["imageFile"]
        for page in payload["pages"]
        for question in page["questions"]
        if question.get("imageFile")
    }
    assert len(image_files) == 37
    for filename in image_files:
        assert (preset_dir / "rmet_images" / filename).exists()
