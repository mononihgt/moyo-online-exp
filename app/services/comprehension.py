from typing import Any

MIN_OPTIONS = 2
MAX_OPTIONS = 6


class ComprehensionValidationError(ValueError):
    pass


def _require_nonempty_string(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ComprehensionValidationError(f"{label} 必须是非空字符串")
    return value.strip()


def validate_comprehension_questions(questions: Any) -> list[dict]:
    if questions is None:
        return []
    if not isinstance(questions, list):
        raise ComprehensionValidationError("理解测验题目必须是数组")
    seen_ids: set[str] = set()
    normalized: list[dict] = []
    for index, question in enumerate(questions):
        label = f"理解测验第 {index + 1} 题"
        if not isinstance(question, dict):
            raise ComprehensionValidationError(f"{label}必须是对象")
        question_id = _require_nonempty_string(question.get("id"), f"{label}的 id")
        if question_id in seen_ids:
            raise ComprehensionValidationError(f"理解测验题目 id 重复: {question_id}")
        seen_ids.add(question_id)
        prompt = _require_nonempty_string(question.get("prompt"), f"{label}的题干")
        options = question.get("options")
        if not isinstance(options, list) or not (MIN_OPTIONS <= len(options) <= MAX_OPTIONS):
            raise ComprehensionValidationError(
                f"{label}的选项必须是 {MIN_OPTIONS} 到 {MAX_OPTIONS} 个"
            )
        normalized_options: list[dict] = []
        seen_values: set[str] = set()
        seen_labels: set[str] = set()
        for option in options:
            if not isinstance(option, dict):
                raise ComprehensionValidationError(f"{label}的选项必须是对象")
            value = _require_nonempty_string(option.get("value"), f"{label}的选项值")
            option_label = _require_nonempty_string(option.get("label"), f"{label}的选项文字")
            if value in seen_values:
                raise ComprehensionValidationError(f"{label}的选项值重复: {value}")
            if option_label in seen_labels:
                raise ComprehensionValidationError(f"{label}的选项文字重复: {option_label}")
            seen_values.add(value)
            seen_labels.add(option_label)
            normalized_options.append({"value": value, "label": option_label})
        correct_value = _require_nonempty_string(question.get("correctValue"), f"{label}的正确答案")
        if correct_value not in seen_values:
            raise ComprehensionValidationError(f"{label}的正确答案必须属于选项")
        item = {
            "id": question_id,
            "prompt": prompt,
            "options": normalized_options,
            "correctValue": correct_value,
        }
        image_asset_id = question.get("imageAssetId")
        if image_asset_id is not None:
            item["imageAssetId"] = _require_nonempty_string(
                image_asset_id, f"{label}的配图资产"
            )
        for key in ("hint", "explanation"):
            value = question.get(key)
            if value is not None:
                item[key] = _require_nonempty_string(value, f"{label}的{key}")
        normalized.append(item)
    return normalized


def comprehension_question_ids(questions: list[dict]) -> list[str]:
    return [question["id"] for question in questions]


def public_questions(questions: list[dict]) -> list[dict]:
    result = []
    for question in questions:
        item = {
            "id": question["id"],
            "prompt": question["prompt"],
            "options": [dict(option) for option in question["options"]],
        }
        if question.get("imageAssetId"):
            item["imageAssetId"] = question["imageAssetId"]
        result.append(item)
    return result


def grade_answers(questions: list[dict], answers: Any) -> tuple[dict, bool]:
    if not isinstance(answers, dict):
        raise ComprehensionValidationError("答案必须是对象")
    expected_ids = comprehension_question_ids(questions)
    unknown = set(answers) - set(expected_ids)
    if unknown:
        raise ComprehensionValidationError("答案包含未知题目")
    results: dict[str, dict] = {}
    graded_answers: dict[str, str] = {}
    for question in questions:
        question_id = question["id"]
        value = answers.get(question_id)
        allowed = {option["value"] for option in question["options"]}
        if value is None or value == "":
            raise ComprehensionValidationError("请回答全部题目后再提交")
        if value not in allowed:
            raise ComprehensionValidationError(f"题目 {question_id} 的选项无效")
        graded_answers[question_id] = value
        results[question_id] = {"correct": value == question["correctValue"]}
    passed = all(item["correct"] for item in results.values())
    return {"answers": graded_answers, "results": results}, passed


def attempt_state(questions: list[dict], attempts: list) -> dict:
    if not questions:
        return {"required": False, "questions": [], "passed": True, "attemptCount": 0, "lastAttempt": None}
    ordered = sorted(attempts, key=lambda item: item.attempt_number)
    passed = any(item.passed for item in ordered)
    state: dict = {
        "required": True,
        "questions": public_questions(questions),
        "passed": passed,
        "attemptCount": len(ordered),
        "lastAttempt": None,
    }
    if ordered:
        last = ordered[-1]
        questions_by_id = {question["id"]: question for question in questions}
        results = {
            question_id: {
                "correct": bool(result.get("correct")),
                **(
                    {"explanation": questions_by_id[question_id]["explanation"]}
                    if result.get("correct")
                    and question_id in questions_by_id
                    and questions_by_id[question_id].get("explanation")
                    else {}
                ),
                **(
                    {"hint": questions_by_id[question_id]["hint"]}
                    if not result.get("correct")
                    and question_id in questions_by_id
                    and questions_by_id[question_id].get("hint")
                    else {}
                ),
            }
            for question_id, result in (last.results_json or {}).items()
        }
        state["lastAttempt"] = {
            "attempt": last.attempt_number,
            "answers": last.answers_json,
            "results": results,
            "passed": last.passed,
        }
    return state


def participant_ready(
    questions: list[dict],
    instruction_completed_at,
    comprehension_passed_at,
) -> bool:
    if instruction_completed_at is None:
        return False
    return not questions or comprehension_passed_at is not None
