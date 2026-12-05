import { useEffect, useState } from 'react';
import { AlertCircle, Check, Circle, Clock3, ListTodo, RefreshCw, Users } from 'lucide-react';
import { getManagerTaskAnalytics, type ManagerTaskAnalytics as Analytics } from '../services/api';

export default function ManagerAnalytics() {
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    getManagerTaskAnalytics().then((result) => {
      if (active) setAnalytics(result);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Could not load workspace analytics.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [reloadKey]);

  if (loading) return <p className="workspace-recent-empty">Loading workspace analytics…</p>;
  if (error) return <div className="employee-analytics-error" role="alert"><p>{error}</p><button className="small-action-button" onClick={() => setReloadKey((key) => key + 1)}><RefreshCw size={13} /> Try again</button></div>;
  if (!analytics) return null;

  const cards = [
    { label: 'Meetings', value: analytics.meetings, icon: <Users size={16} /> },
    { label: 'Processed', value: analytics.processed_meetings, icon: <Check size={16} /> },
    { label: 'Assigned tasks', value: analytics.assigned, icon: <ListTodo size={16} /> },
    { label: 'Open', value: analytics.open, icon: <Circle size={15} /> },
    { label: 'Completed', value: analytics.completed, icon: <Check size={16} /> },
    { label: 'Overdue', value: analytics.overdue, icon: <AlertCircle size={16} /> },
  ];

  return (
    <section className="manager-analytics" aria-label="Workspace analytics">
      <div className="manager-analytics-toolbar"><span>Workspace data as of {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(`${analytics.as_of}T12:00:00`))}</span><button className="small-action-button secondary" onClick={() => setReloadKey((key) => key + 1)}><RefreshCw size={13} /> Refresh</button></div>
      <div className="manager-analytics-grid">
        {cards.map((card) => <article className="employee-metric-card" key={card.label}>
          <span className="employee-metric-icon">{card.icon}</span>
          <span className="employee-metric-label">{card.label}</span>
          <strong>{card.value}</strong>
        </article>)}
      </div>
      <section className="employee-progress-card" aria-label="Workspace task progress">
        <div className="employee-progress-heading"><div><h2>Task completion</h2><p>{analytics.completed} of {analytics.assigned} assigned tasks completed · {analytics.needs_review} awaiting review</p></div><strong>{analytics.completion_rate}%</strong></div>
        <div className="employee-progress-track"><span style={{ width: `${analytics.completion_rate}%` }} /></div>
        <small><Clock3 size={12} /> Deleted completed tasks remain included in these totals.</small>
      </section>
      <section className="workspace-recent manager-team-analytics">
        <div className="workspace-recent-heading"><h2>Employee workload</h2></div>
        {analytics.employees.length ? <div className="meeting-table-wrap"><table className="meeting-table"><thead><tr><th>Employee</th><th>Assigned</th><th>Open</th><th>Completed</th></tr></thead><tbody>
          {analytics.employees.map((employee) => <tr key={employee.id}><td className="meeting-title-cell"><span>{employee.name}</span><small>{employee.email}</small></td><td>{employee.assigned}</td><td>{employee.open}</td><td>{employee.completed}</td></tr>)}
        </tbody></table></div> : <p className="workspace-recent-empty">Invite employees to see workload analytics.</p>}
      </section>
    </section>
  );
}
