import { useEffect, useState } from 'react';
import AuthPage from './pages/AuthPage';
import LandingPage from './pages/LandingPage';
import WorkspacePage from './pages/WorkspacePage';
import { getCurrentUser } from './services/api';
import type { Route, WorkspaceRole } from './types';
import './index.css';

const routes = new Set<Route>([
  '/', '/login', '/login/manager', '/login/employee', '/login/admin', '/login/assignee', '/register',
  '/app', '/meetings', '/upload', '/capture', '/review', '/tasks', '/analytics', '/profile',
]);

function readRoute(): Route | null {
  const path = window.location.pathname as Route;
  return routes.has(path) ? path : null;
}

export default function App() {
  const [route, setRoute] = useState<Route | null>(readRoute);
  const [workspaceRole, setWorkspaceRole] = useState<WorkspaceRole | null>(null);

  function navigate(nextRoute: Route) {
    window.history.pushState({}, '', nextRoute);
    setRoute(nextRoute);
    window.scrollTo({ top: 0 });
  }

  useEffect(() => {
    const handlePopState = () => setRoute(readRoute());
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    const publicRoutes: Route[] = ['/', '/login', '/login/manager', '/login/employee', '/login/admin', '/login/assignee', '/register'];
    if (!route || publicRoutes.includes(route)) {
      setWorkspaceRole(null);
      return;
    }
    let active = true;
    getCurrentUser().then((user) => {
      if (!active) return;
      setWorkspaceRole(user.role);
      if (route === '/app') {
        const destination: Route = user.role === 'employee' ? '/tasks' : '/meetings';
        window.history.replaceState({}, '', destination);
        setRoute(destination);
      }
    }).catch(() => {
      if (!active) return;
      setWorkspaceRole(null);
      window.history.replaceState({}, '', '/login');
      setRoute('/login');
    });
    return () => { active = false; };
  }, [route]);

  if (route === '/') return <LandingPage navigate={navigate} />;
  if (route === '/login') return <AuthPage mode="choose-role" navigate={navigate} />;
  if (route === '/login/manager' || route === '/login/admin') return <AuthPage mode="login" role="manager" navigate={navigate} />;
  if (route === '/login/employee' || route === '/login/assignee') return <AuthPage mode="login" role="employee" navigate={navigate} />;
  if (route === '/register') return <AuthPage mode="register" navigate={navigate} />;
  if (route && workspaceRole) return <WorkspacePage route={route} navigate={navigate} role={workspaceRole} />;
  if (route) return <main className="not-found">Checking your MeetMind account…</main>;

  return <main className="not-found"><h1>Page not found</h1><p>The address may be incorrect or the page may have moved.</p><button onClick={() => navigate('/')}>Return to MeetMind</button></main>;
}
