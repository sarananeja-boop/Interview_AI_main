"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Logo from "@/app/components/Logo";
import { getUser, logout } from "@/lib/api";
import "./app-sidebar.css";

export type SidebarPageKey =
  | "dashboard"
  | "news"
  | "practice"
  | "personas"
  | "setup"
  | "history"
  | "review";

interface SidebarUser {
  name?: string;
  email?: string;
}

interface AppSidebarProps {
  activePage: SidebarPageKey;
  ctaLabel?: string;
  ctaHref?: string;
  user?: SidebarUser | null;
}

export default function AppSidebar({
  activePage,
  ctaLabel = "New Mock Interview",
  ctaHref = "/interview/setup",
  user,
}: AppSidebarProps) {
  const router = useRouter();
  const [storedUser, setStoredUser] = useState<SidebarUser | null>(null);

  useEffect(() => {
    if (!user) {
      setStoredUser(getUser());
    }
  }, [user]);

  const resolvedUser = user ?? storedUser;

  return (
    <nav className="sidebar app-sidebar no-print">
      <div className="sidebar-header">
        <Logo width={36} height={36} showText={true} />
      </div>

      <button className="sidebar-cta" onClick={() => router.push(ctaHref)}>
        <span className="material-symbols-outlined filled" style={{ fontSize: 18 }}>
          add
        </span>
        {ctaLabel}
      </button>

      <div className="sidebar-nav">
        <div className="sidebar-nav-label">Menu</div>
        <Link
          className={`nav-item ${activePage === "dashboard" ? "nav-item-active" : ""}`}
          href="/dashboard"
        >
          <span className="material-symbols-outlined filled" style={{ fontSize: 20 }}>
            space_dashboard
          </span>
          Dashboard
        </Link>
        <Link
          className={`nav-item ${activePage === "news" ? "nav-item-active" : ""}`}
          href="/dashboard/news"
        >
          <span className="material-symbols-outlined filled" style={{ fontSize: 20 }}>
            article
          </span>
          Daily News
        </Link>
        <Link
          className={`nav-item ${activePage === "practice" ? "nav-item-active" : ""}`}
          href="/dashboard/practice"
        >
          <span className="material-symbols-outlined filled" style={{ fontSize: 20 }}>
            fitness_center
          </span>
          Practice Drills
        </Link>
        <Link
          className={`nav-item ${activePage === "personas" ? "nav-item-active" : ""}`}
          href="/dashboard/personas"
        >
          <span className="material-symbols-outlined" style={{ fontSize: 20 }}>
            folder_shared
          </span>
          Personas
        </Link>
        <Link
          className={`nav-item ${activePage === "setup" ? "nav-item-active" : ""}`}
          href="/interview/setup"
        >
          <span className="material-symbols-outlined" style={{ fontSize: 20 }}>
            psychology
          </span>
          New Interview
        </Link>
        {activePage === "review" && (
          <Link className="nav-item nav-item-active" href="#">
            <span className="material-symbols-outlined filled" style={{ fontSize: 20 }}>
              analytics
            </span>
            Report
          </Link>
        )}
        <Link
          className={`nav-item ${activePage === "history" ? "nav-item-active" : ""}`}
          href="/dashboard/history"
        >
          <span className="material-symbols-outlined filled" style={{ fontSize: 20 }}>
            history_edu
          </span>
          Interview History
        </Link>
      </div>

      <div className="sidebar-footer">
        {resolvedUser && (resolvedUser.name || resolvedUser.email) && (
          <div className="sidebar-user">
            <div className="user-avatar">
              {resolvedUser.name?.[0]?.toUpperCase() || "U"}
            </div>
            <div className="user-info">
              <div className="user-name">{resolvedUser.name || "User"}</div>
              {resolvedUser.email && (
                <div className="user-email">{resolvedUser.email}</div>
              )}
            </div>
          </div>
        )}
        <button className="nav-item logout-btn" onClick={() => logout()}>
          <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
            logout
          </span>
          Log Out
        </button>
      </div>
    </nav>
  );
}
