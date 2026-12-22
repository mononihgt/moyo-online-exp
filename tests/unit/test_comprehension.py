import copy
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.services.comprehension import (
    ComprehensionValidationError,
    attempt_state,
    grade_answers,
    participant_ready,
    public_questions,
    validate_comprehension_questions,
)


def _questions():
    return [
        {
            "id": "q1",
            "prompt": "对局的目的是",
            "options": [
                {"value": "a", "label": "最大士兵收益"},
                {"value": "b", "label": "占领最多领地"},
            ],
            "correctValue": "a",
            "explanation": "士兵总量决定收益。",
        },
        {
            "id": "q2",
            "prompt": "如何选择集合区",
            "options": [
                {"value": "a", "label": "左键选择，左键取消"},
                {"value": "b", "label": "右键选择"},
            ],
            "correctValue": "a",
            "hint": "请查看操作方法。",
        },
    ]


def test_validate_comprehension_questions_accepts_valid_payload():
    assert len(validate_comprehension_questions(_questions())) == 2


def test_validate_comprehension_questions_rejects_duplicate_ids():
    questions = _questions() + [_questions()[0]]
    with pytest.raises(ComprehensionValidationError):
        validate_comprehension_questions(questions)


def test_validate_comprehension_questions_rejects_unknown_answer():
    questions = _questions()
    questions[0] = {**questions[0], "correctValue": "missing"}
    with pytest.raises(ComprehensionValidationError):
        validate_comprehension_questions(questions)


def test_validate_comprehension_questions_rejects_duplicate_labels():
    questions = _questions()
    questions[0] = {
        **questions[0],
        "options": [
            {"value": "a", "label": "相同"},
            {"value": "b", "label": "相同"},
        ],
    }
    with pytest.raises(ComprehensionValidationError):
        validate_comprehension_questions(questions)


def test_public_questions_strip_answers_and_explanations():
    public = public_questions(_questions())
    assert all("correctValue" not in question for question in public)
    assert all("hint" not in question for question in public)
    assert all("explanation" not in question for question in public)


def test_grade_answers_requires_every_question():
    with pytest.raises(ComprehensionValidationError):
        grade_answers(_questions(), {"q1": "a"})


def test_grade_answers_marks_wrong_answers():
    graded, passed = grade_answers(_questions(), {"q1": "a", "q2": "b"})
    assert graded["results"]["q1"]["correct"] is True
    assert graded["results"]["q2"]["correct"] is False
    assert passed is False


def test_grade_answers_passes_when_all_correct():
    graded, passed = grade_answers(_questions(), {"q1": "a", "q2": "a"})
    assert passed is True
    assert graded["answers"] == {"q1": "a", "q2": "a"}


def test_attempt_state_explains_only_correct_and_hints_only_wrong():
    attempts = [
        SimpleNamespace(
            attempt_number=1,
            answers_json={"q1": "a", "q2": "b"},
            results_json={"q1": {"correct": True}, "q2": {"correct": False}},
            passed=False,
        )
    ]
    state = attempt_state(_questions(), attempts)
    assert state["required"] is True
    assert state["passed"] is False
    assert state["attemptCount"] == 1
    results = state["lastAttempt"]["results"]
    assert results["q1"]["explanation"] == "士兵总量决定收益。"
    assert "hint" not in results["q1"]
    assert results["q2"]["hint"] == "请查看操作方法。"
    assert "explanation" not in results["q2"]


def test_attempt_state_without_quiz_is_not_required():
    state = attempt_state([], [])
    assert state["required"] is False
    assert state["passed"] is True


def test_participant_ready_requires_reading_and_quiz():
    assert participant_ready([], object(), None) is True
    assert participant_ready([], None, None) is False
    questions = _questions()
    assert participant_ready(questions, object(), None) is False
    assert participant_ready(questions, object(), object()) is True


def test_builtin_comprehension_preset_resolves_role_answers():
    preset_dir = (
        Path(__file__).resolve().parents[2] / "app" / "comprehension_presets"
    )
    payload = json.loads(
        (preset_dir / "horizontal_a.json").read_text(encoding="utf-8")
    )
    assert len(payload["questions"]) == 9
    assert [q.get("imageFile") for q in payload["questions"][4:6]] == ["q7.png", "q8.png"]
    for role, expected_shape in ((1, "circle"), (2, "diamond")):
        questions = copy.deepcopy(payload["questions"])
        for question in questions:
            correct_by_role = question.pop("correctByRole", None)
            if correct_by_role is not None:
                question["correctValue"] = correct_by_role[str(role)]
            image_file = question.get("imageFile")
            if image_file:
                assert (preset_dir / "images" / "horizontal_a" / image_file).exists()
        validated = validate_comprehension_questions(questions)
        by_id = {question["id"]: question for question in validated}
        assert by_id["q7"]["correctValue"] == "circle"
        assert by_id["q8"]["correctValue"] == "diamond"
        assert by_id["q9"]["correctValue"] == expected_shape
