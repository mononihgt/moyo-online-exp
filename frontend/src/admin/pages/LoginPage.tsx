import { useState } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { adminApi, errorMessage } from "../api";
import type { AdminIdentity, AdminMeResponse } from "../types";
import { Field, InlineNotice } from "../ui";
import "../admin-dashboard.css";

export function LoginPage({ onSuccess }: { onSuccess: (admin: AdminIdentity) => void }) {
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!username.trim() || !password) {
      setError("请输入用户名和密码");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const response = await adminApi.post<AdminMeResponse>("/login", {
        username: username.trim(),
        password,
      });
      onSuccess(response.admin);
      navigate("/admin", { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="admin-login-page">
      <form className="admin-login-card" onSubmit={handleSubmit}>
        <h1 className="admin-login-title">实验平台管理端</h1>
        <Field label="用户名" htmlFor="admin-username">
          <input
            id="admin-username"
            className="admin-input"
            autoComplete="username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            data-testid="admin-login-username"
          />
        </Field>
        <Field label="密码" htmlFor="admin-password">
          <input
            id="admin-password"
            className="admin-input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            data-testid="admin-login-password"
          />
        </Field>
        {error ? (
          <div role="alert">
            <InlineNotice tone="error">{error}</InlineNotice>
          </div>
        ) : null}
        <button
          type="submit"
          className="admin-btn admin-btn-primary admin-login-submit"
          disabled={submitting}
          aria-busy={submitting}
          data-testid="admin-login-submit"
        >
          {submitting ? <Loader2 size={16} className="admin-spin" /> : null}
          {submitting ? "登录中" : "登录"}
        </button>
      </form>
    </div>
  );
}
