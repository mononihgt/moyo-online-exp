import "../admin/admin-extra.css";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  Link,
  Navigate,
  NavLink,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import {
  BookOpen,
  CalendarDays,
  ClipboardList,
  Cpu,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  ScrollText,
  Scale,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  Wallet,
  X,
  Map,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { ApiError } from "../shared/api";
import { adminApi, setUnauthorizedHandler } from "./api";
import { errorMessage } from "./api";
import { LoginPage } from "./pages/LoginPage";
import { DashboardPage } from "./pages/DashboardPage";
import { ParticipantsPage } from "./pages/ParticipantsPage";
import { ConsentPage } from "./pages/ConsentPage";
import { RoomsPage } from "./pages/RoomsPage";
import { RoomDetailPage } from "./pages/RoomDetailPage";
import { InstructionsPage } from "./pages/InstructionsPage";
import { TroopProfilesPage } from "./pages/TroopProfilesPage";
import { GameRuleProfilesPage } from "./pages/GameRuleProfilesPage";
import { MapGroupsPage } from "./pages/MapGroupsPage";
import { QuestionnairesPage } from "./pages/QuestionnairesPage";
import { PaymentsPage } from "./pages/PaymentsPage";
import { BulkPaymentsPage } from "./pages/BulkPaymentsPage";
import { AuditPage } from "./pages/AuditPage";
import { SettingsPage } from "./pages/SettingsPage";
import { HardwarePage } from "./pages/HardwarePage";
import { ErrorNotice, LoadingBlock, UiProvider } from "./ui";
import type { AdminIdentity, AdminMeResponse } from "./types";

interface NavItem {
  key: string;
  label: string;
  to: string;
  icon: LucideIcon;
  end?: boolean;
}

const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: "运行",
    items: [
      { key: "dashboard", label: "仪表盘", to: "/admin", icon: LayoutDashboard, end: true },
      { key: "rooms", label: "房间", to: "/admin/rooms", icon: CalendarDays },
      { key: "participants", label: "被试名单", to: "/admin/participants", icon: Users },
    ],
  },
  {
    label: "实验材料",
    items: [
      { key: "consent", label: "知情同意", to: "/admin/consent", icon: FileText },
      { key: "troop-profiles", label: "兵力方案", to: "/admin/troop-profiles", icon: SlidersHorizontal },
      { key: "game-rule-profiles", label: "游戏规则", to: "/admin/game-rule-profiles", icon: Scale },
      { key: "map-groups", label: "地图组", to: "/admin/map-groups", icon: Map },
      { key: "instructions", label: "指导语", to: "/admin/instructions", icon: BookOpen },
      { key: "questionnaires", label: "问卷", to: "/admin/questionnaires", icon: ClipboardList },
    ],
  },
  {
    label: "结算与系统",
    items: [
      { key: "payments", label: "付款", to: "/admin/payments", icon: Wallet },
      { key: "audit", label: "审计", to: "/admin/audit", icon: ScrollText },
      { key: "settings", label: "设置", to: "/admin/settings", icon: Settings },
      { key: "hardware", label: "硬件管理", to: "/admin/hardware", icon: Cpu },
    ],
  },
];

function topbarCrumb(pathname: string): { label: string; to?: string }[] | null {
  if (pathname === "/admin/payments/bulk") {
    return [{ label: "付款", to: "/admin/payments" }, { label: "批量付款" }];
  }
  if (pathname.startsWith("/admin/rooms/")) {
    return [{ label: "房间", to: "/admin/rooms" }, { label: "房间详情" }];
  }
  return null;
}

function AdminLayout({
  admin,
  onLogout,
  children,
}: {
  admin: AdminIdentity;
  onLogout: () => void;
  children: ReactNode;
}) {
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const crumb = topbarCrumb(location.pathname);

  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  return (
    <div className="admin-root">
      <div className="admin-layout">
        <aside className={`admin-sidebar${drawerOpen ? " open" : ""}`} aria-label="管理端导航">
          <div className="admin-brand">
            <div className="admin-brand-row">
              <span className="admin-brand-mark">
                <ShieldCheck size={19} aria-hidden="true" />
              </span>
              <span>实验平台</span>
            </div>
          </div>
          <nav className="admin-nav">
            {NAV_GROUPS.map((group) => (
              <div className="admin-nav-group" key={group.label}>
                <span className="admin-nav-group-label">{group.label}</span>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.key}
                      to={item.to}
                      end={item.end}
                      className={({ isActive }) => (isActive ? "active" : undefined)}
                      data-testid={`nav-${item.key}`}
                    >
                      <Icon size={17} aria-hidden="true" />
                      {item.label}
                    </NavLink>
                  );
                })}
              </div>
            ))}
          </nav>
        </aside>
        <div
          className={`admin-sidebar-backdrop${drawerOpen ? " open" : ""}`}
          onClick={() => setDrawerOpen(false)}
          aria-hidden="true"
        />
        <div className="admin-main">
          <header className="admin-topbar">
            <div className="admin-topbar-title-group">
              <button
                type="button"
                className="admin-icon-btn admin-mobile-toggle"
                aria-label={drawerOpen ? "关闭菜单" : "打开菜单"}
                onClick={() => setDrawerOpen((value) => !value)}
              >
                {drawerOpen ? <X size={20} /> : <Menu size={20} />}
              </button>
              {crumb ? (
                <nav className="admin-topbar-crumb" aria-label="面包屑">
                  {crumb.map((entry) =>
                    entry.to ? (
                      <Link key={entry.label} to={entry.to}>
                        {entry.label}
                      </Link>
                    ) : (
                      <span key={entry.label}>{entry.label}</span>
                    ),
                  )}
                </nav>
              ) : null}
            </div>
            <div className="admin-topbar-menu">
              <span className="admin-account">
                <span className="admin-account-avatar" aria-hidden="true">
                  {admin.username.slice(0, 1).toUpperCase()}
                </span>
                {admin.username}
              </span>
              <button
                type="button"
                className="admin-btn admin-btn-secondary admin-btn-sm"
                onClick={onLogout}
              >
                <LogOut size={14} />
                退出
              </button>
            </div>
          </header>
          <main className="admin-content">{children}</main>
        </div>
      </div>
    </div>
  );
}

function SessionLoading() {
  return (
    <div className="admin-root admin-session-page">
      <div className="admin-session-card">
        <LoadingBlock rows={3} label="正在验证登录状态" />
      </div>
    </div>
  );
}

function SessionError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="admin-root admin-session-page">
      <div className="admin-session-card">
        <div className="admin-card">
          <h1 className="admin-page-title">无法确认登录状态</h1>
          <ErrorNotice message={message} onRetry={onRetry} />
        </div>
      </div>
    </div>
  );
}

function AdminPages() {
  return (
    <Routes>
      <Route index element={<DashboardPage />} />
      <Route path="participants" element={<ParticipantsPage />} />
      <Route path="consent" element={<ConsentPage />} />
      <Route path="rooms" element={<RoomsPage />} />
      <Route path="rooms/:roomId" element={<RoomDetailPage />} />
      <Route path="troop-profiles" element={<TroopProfilesPage />} />
      <Route path="game-rule-profiles" element={<GameRuleProfilesPage />} />
      <Route path="map-groups" element={<MapGroupsPage />} />
      <Route path="instructions" element={<InstructionsPage />} />
      <Route path="questionnaires" element={<QuestionnairesPage />} />
      <Route path="payments" element={<PaymentsPage />} />
      <Route path="payments/bulk" element={<BulkPaymentsPage />} />
      <Route path="audit" element={<AuditPage />} />
      <Route path="settings" element={<SettingsPage />} />
      <Route path="hardware" element={<HardwarePage />} />
      <Route path="*" element={<Navigate to="/admin" replace />} />
    </Routes>
  );
}

export default function AdminApp() {
  const location = useLocation();
  const navigate = useNavigate();
  const loginPath = location.pathname.replace(/\/+$/, "") === "/admin/login";
  const [admin, setAdmin] = useState<AdminIdentity | null>(null);
  const [checking, setChecking] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAdmin(null);
      setChecking(false);
      navigate("/admin/login", { replace: true });
    });
    return () => setUnauthorizedHandler(null);
  }, [navigate]);

  useEffect(() => {
    if (loginPath) {
      setChecking(false);
      return;
    }
    if (admin !== null) {
      setChecking(false);
      return;
    }
    let cancelled = false;
    setChecking(true);
    setSessionError(null);
    adminApi
      .get<AdminMeResponse>("/me")
      .then((response) => {
        if (cancelled) return;
        setAdmin(response.admin);
        setChecking(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setChecking(false);
        if (error instanceof ApiError && error.status === 401) {
          setAdmin(null);
          navigate("/admin/login", { replace: true });
          return;
        }
        setSessionError(errorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [loginPath, admin, navigate, retryNonce]);

  async function handleLogout() {
    try {
      await adminApi.post("/logout");
    } catch {
      // 会话已经失效时仍然返回登录页
    }
    setAdmin(null);
    navigate("/admin/login", { replace: true });
  }

  return (
    <UiProvider>
      {loginPath ? (
        <Routes>
          <Route
            path="login"
            element={
              admin ? (
                <Navigate to="/admin" replace />
              ) : (
                <LoginPage onSuccess={(identity) => setAdmin(identity)} />
              )
            }
          />
          <Route path="*" element={<Navigate to="/admin/login" replace />} />
        </Routes>
      ) : checking ? (
        <SessionLoading />
      ) : sessionError ? (
        <SessionError
          message={sessionError}
          onRetry={() => setRetryNonce((value) => value + 1)}
        />
      ) : admin === null ? (
        <Navigate to="/admin/login" replace />
      ) : (
        <AdminLayout admin={admin} onLogout={handleLogout}>
          <AdminPages />
        </AdminLayout>
      )}
    </UiProvider>
  );
}
