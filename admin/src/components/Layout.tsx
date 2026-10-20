import { NavLink, Outlet } from "react-router-dom";
import { useAuth } from "../auth";

const links = [
  { to: "/requests", label: "Заявки" },
  { to: "/bookings", label: "Все записи" },
  { to: "/calendar", label: "Календарь" },
  { to: "/services", label: "Услуги" },
  { to: "/slots/generate", label: "Сетка слотов" },
  { to: "/analytics", label: "Аналитика" },
  { to: "/security", label: "Безопасность" },
];

export function Layout() {
  const { logout } = useAuth();

  return (
    <div className="layout">
      <header className="topbar">
        <div className="brand">SlotGuard</div>
        <nav>
          {links.map((l) => (
            <NavLink key={l.to} to={l.to} className={({ isActive }) => (isActive ? "nav-link active" : "nav-link")}>
              {l.label}
            </NavLink>
          ))}
        </nav>
        <button className="btn-secondary" onClick={logout}>
          Выйти
        </button>
      </header>
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}
