import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth";

const links = [
  { to: "/requests", label: "Заявки" },
  { to: "/bookings", label: "Все записи" },
  { to: "/calendar", label: "Календарь" },
  { to: "/services", label: "Услуги" },
  { to: "/slots/generate", label: "Расписание" },
  { to: "/analytics", label: "Аналитика" },
  { to: "/security", label: "Безопасность" },
  { to: "/privacy", label: "Персональные данные" },
];

export function Layout() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { logout } = useAuth();

  return (
    <div className="layout">
      <header className="topbar">
        <div className="brand" role="img" aria-label="Ла Ви"></div>
        <select aria-label="Раздел" className="mobile-nav" value={pathname} onChange={event=>navigate(event.target.value)}>
          {links.map(l=><option key={l.to} value={l.to}>{l.label}</option>)}
        </select>
        <nav aria-label="Разделы">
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
