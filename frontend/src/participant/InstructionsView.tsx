import { useEffect, useRef, useState } from "react";

import type {
  ComprehensionQuestion,
  ComprehensionResult,
  InstructionState,
  PartnerState,
} from "../shared/types";
import { ROLE_LABELS } from "./apiTypes";
import { ExitControl } from "./ExitControl";
import {
  INSTRUCTION_PARTNER_OFFLINE,
  INSTRUCTION_SELF_DISCONNECTED,
} from "./flowCopy";
import { formatClock } from "./time";

const ALL_ANSWERED_ERROR = "请回答全部题目后再提交。";

export function InstructionsView({
  instruction,
  partner,
  connectionActive,
  actionPending,
  submitPending,
  exitPending,
  canExit,
  onComplete,
  onSubmitComprehension,
  onEnterGame,
  onExit,
}: {
  instruction: InstructionState;
  partner: PartnerState;
  connectionActive: boolean;
  actionPending: boolean;
  submitPending: boolean;
  exitPending: boolean;
  canExit: boolean;
  onComplete: () => void;
  onSubmitComprehension: (answers: Record<string, string>) => void;
  onEnterGame: () => void;
  onExit: () => void;
}) {
  const [elapsed, setElapsed] = useState(instruction.connectedSeconds);
  const comprehension = instruction.comprehension;
  const [view, setView] = useState<"reading" | "quiz">("reading");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [quizError, setQuizError] = useState<string | null>(null);
  const quizRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setElapsed(instruction.connectedSeconds);
  }, [instruction.connectedSeconds]);

  useEffect(() => {
    if (instruction.completed && comprehension.required && !comprehension.passed) {
      setView("quiz");
    }
  }, [instruction.completed, comprehension.required, comprehension.passed]);

  useEffect(() => {
    const last = comprehension.lastAttempt;
    if (last === null) return;
    setAnswers((current) => ({ ...current, ...last.answers }));
    const firstWrong = comprehension.questions.find(
      (question) => last.results[question.id]?.correct === false,
    );
    if (firstWrong) {
      setQuizError(`有 ${countWrong(comprehension.questions, last.results)} 道题回答错误，请修改后重新提交。`);
      window.requestAnimationFrame(() => focusQuestion(firstWrong.id));
    } else {
      setQuizError(null);
    }
  }, [comprehension.attemptCount]);

  const clockActive = connectionActive && partner.online;

  useEffect(() => {
    if (!clockActive || instruction.completed) return;
    const timer = window.setInterval(() => {
      setElapsed((current) => current + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [clockActive, instruction.completed]);

  const remaining = Math.max(0, instruction.minReadingSeconds - elapsed);
  const canComplete = instruction.completed || remaining === 0;
  const bothReady = instruction.bothReady || (instruction.ready && instruction.partnerReady);
  const partnerReading = partner.online ? "另一名参与者正在阅读" : INSTRUCTION_PARTNER_OFFLINE;
  const partnerStatus = instruction.partnerCompleted
    ? instruction.partnerComprehensionRequired && !instruction.partnerReady
      ? "另一名参与者正在答题"
      : instruction.partnerComprehensionRequired
        ? "另一名参与者已通过理解测验"
        : "另一名参与者已完成阅读"
    : partnerReading;
  const selfStatus = !instruction.completed
    ? remaining > 0
      ? `请继续阅读，剩余 ${formatClock(remaining)}`
      : "已满足最短阅读时间"
    : comprehension.required && !comprehension.passed
      ? "请完成理解测验"
      : "你已完成阅读";

  const lastAttempt = comprehension.lastAttempt;
  const lockedResults = lastAttempt?.results ?? {};
  const answeredCount = comprehension.questions.filter((question) =>
    Boolean(answers[question.id]),
  ).length;

  function focusQuestion(questionId: string) {
    const target = quizRef.current?.querySelector<HTMLElement>(
      `[data-question-id="${questionId}"] input`,
    );
    target?.focus();
  }

  function selectAnswer(questionId: string, value: string) {
    if (lockedResults[questionId]?.correct) return;
    setAnswers((current) => ({ ...current, [questionId]: value }));
    setQuizError(null);
  }

  function submitQuiz() {
    if (submitPending || comprehension.passed) return;
    const unanswered = comprehension.questions.find((question) => !answers[question.id]);
    if (unanswered) {
      setQuizError(ALL_ANSWERED_ERROR);
      focusQuestion(unanswered.id);
      return;
    }
    const payload: Record<string, string> = {};
    for (const question of comprehension.questions) {
      payload[question.id] = answers[question.id];
    }
    setQuizError(null);
    onSubmitComprehension(payload);
  }

  const showQuizView = view === "quiz" && instruction.completed && comprehension.required;

  return (
    <div className="exp-instructions">
      <header className="exp-instructions-header">
        <div>
          <p className="exp-kicker">实验指导语</p>
          <h1 className="exp-instruction-title">
            {showQuizView ? "理解测验" : "指导语"}
          </h1>
          <p className="p-muted exp-role-line">
            你是{ROLE_LABELS[instruction.role]}。棋盘上你的棋子使用
            {instruction.role === 1 ? "圆形" : "菱形"}标记，另一名参与者使用
            {instruction.role === 1 ? "菱形" : "圆形"}标记。
          </p>
        </div>
        <div className="exp-instructions-side">
          {canExit ? (
            <ExitControl onConfirm={onExit} disabled={exitPending} />
          ) : null}
          <div className="exp-reading-status" role="status">
            <div>
              最短阅读时间：{formatClock(instruction.minReadingSeconds)}
            </div>
            <div>{selfStatus}</div>
            <div>{partnerStatus}</div>
            {!connectionActive ? (
              <div className="exp-reading-paused">
                {INSTRUCTION_SELF_DISCONNECTED}
              </div>
            ) : null}
          </div>
        </div>
      </header>

      {showQuizView ? (
        <div className="exp-quiz" data-testid="comprehension-quiz" ref={quizRef}>
          <div className="exp-quiz-bar">
            <p className="p-muted exp-quiz-intro">
              全部回答正确后才能进入实验。答错的题目可以修改后重新提交。答对的题目会锁定并显示答案解释。
            </p>
            <button
              type="button"
              className="p-btn p-btn-secondary"
              data-testid="comprehension-show-reading"
              onClick={() => setView("reading")}
            >
              查看指导语
            </button>
          </div>

          {comprehension.passed ? (
            <p className="exp-quiz-passed" role="status">
              全部回答正确。{instruction.partnerReady ? "" : "等待另一名参与者完成。"}
            </p>
          ) : null}
          {quizError !== null ? (
            <p className="exp-quiz-error" role="alert">
              {quizError}
            </p>
          ) : null}

          <div className="exp-quiz-questions">
            {comprehension.questions.map((question, index) => {
              const result: ComprehensionResult | undefined = lockedResults[question.id];
              const locked = result?.correct === true;
              return (
                <fieldset
                  key={question.id}
                  className={`exp-quiz-card${locked ? " exp-quiz-card-locked" : ""}`}
                  data-question-id={question.id}
                  aria-describedby={result ? `quiz-result-${question.id}` : undefined}
                >
                  <legend className="exp-quiz-prompt">
                    {index + 1}. {question.prompt}
                  </legend>
                  {question.imageAssetId ? (
                    <img
                      className="exp-quiz-image"
                      src={`/media/${question.imageAssetId}`}
                      alt={`第 ${index + 1} 题配图`}
                    />
                  ) : null}
                  <div className="exp-quiz-options">
                    {question.options.map((option) => (
                      <label
                        key={option.value}
                        className={`exp-quiz-option${answers[question.id] === option.value ? " selected" : ""}`}
                      >
                        <input
                          type="radio"
                          name={`comprehension-${question.id}`}
                          value={option.value}
                          checked={answers[question.id] === option.value}
                          disabled={locked || comprehension.passed || submitPending}
                          onChange={() => selectAnswer(question.id, option.value)}
                        />
                        <span>{option.label}</span>
                      </label>
                    ))}
                  </div>
                  {result ? (
                    <p
                      className={`exp-quiz-result${result.correct ? " correct" : " wrong"}`}
                      id={`quiz-result-${question.id}`}
                    >
                      {result.correct ? "回答正确" : "回答错误，请重新阅读指导语后修改。"}
                      {result.correct && result.explanation ? ` ${result.explanation}` : null}
                      {!result.correct && result.hint ? ` ${result.hint}` : null}
                    </p>
                  ) : null}
                </fieldset>
              );
            })}
          </div>

          <div className="exp-quiz-actions">
            {comprehension.passed ? (
              <span className="p-muted">
                你已通过理解测验（第 {comprehension.attemptCount} 次提交）。
              </span>
            ) : (
              <button
                type="button"
                className="p-btn p-btn-primary"
                data-testid="comprehension-submit"
                disabled={submitPending || exitPending}
                onClick={submitQuiz}
              >
                {submitPending ? "正在提交…" : "提交答案"}
              </button>
            )}
            <span className="p-muted">
              已作答 {answeredCount} / {comprehension.questions.length} 题
            </span>
          </div>
        </div>
      ) : (
        <>
          <article
            className="exp-instruction-content"
            data-testid="instruction-content"
            dangerouslySetInnerHTML={{ __html: instruction.contentHtml }}
          />

          <div className="exp-instruction-actions">
            <button
              type="button"
              className="p-btn p-btn-primary"
              data-testid="instruction-complete"
              disabled={
                !canComplete || instruction.completed || actionPending || exitPending
              }
              onClick={onComplete}
              aria-describedby="reading-remaining"
            >
              {instruction.completed
                ? "阅读已完成"
                : remaining > 0
                  ? `阅读完成（剩余 ${formatClock(remaining)}）`
                  : comprehension.required
                    ? "阅读完成，开始答题"
                    : "阅读完成"}
            </button>
            <span className="p-muted" id="reading-remaining">
              {instruction.completed
                ? comprehension.required && !comprehension.passed
                  ? "请完成理解测验。"
                  : instruction.partnerCompleted
                    ? "双方均已完成阅读。"
                    : "等待另一名参与者完成阅读。"
                : remaining > 0
                  ? `至少还需阅读 ${formatClock(remaining)}。`
                  : "现在可以确认完成阅读。"}
            </span>
            {instruction.completed && comprehension.required && !comprehension.passed ? (
              <button
                type="button"
                className="p-btn p-btn-secondary"
                data-testid="comprehension-return"
                onClick={() => setView("quiz")}
              >
                返回答题
              </button>
            ) : null}
          </div>
        </>
      )}

      {bothReady ? (
        <div className="exp-enter-card">
          <h2 className="p-section-title">
            {comprehension.required ? "双方已完成阅读和理解测验" : "双方已完成阅读"}
          </h2>
          <p className="p-muted">
            {instruction.bothEnterRequested
              ? "双方均已确认进入，正在开始实验…"
              : "确认后将进入实验。若浏览器仍未全屏，点击时会再次尝试进入全屏。"}
          </p>
          <button
            type="button"
            className="p-btn p-btn-primary"
            data-testid="enter-game"
            disabled={instruction.enterRequested || actionPending || exitPending}
            onClick={onEnterGame}
          >
            {instruction.enterRequested ? "已确认，等待另一名参与者" : "进入实验"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function countWrong(
  questions: { id: string }[],
  results: Record<string, ComprehensionResult>,
): number {
  return questions.filter((question) => results[question.id]?.correct === false).length;
}
