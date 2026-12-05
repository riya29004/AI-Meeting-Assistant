import { useEffect, useState } from 'react';
import { AlertCircle, Check, Circle, Clock3, ListTodo, RefreshCw } from 'lucide-react';
import { getEmployeeTaskAnalytics, type EmployeeTaskAnalytics as Analytics } from '../services/api';

export default function EmployeeAnalytics() {
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    getEmployeeTaskAnalytics().then((result) => {
      if (active) setAnalytics(result);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Could not load your task analytics.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [reloadKey]);

  if (loading) return <p className="workspace-recent-empty">Loading your task analytics…</p>;
  if (error) return <div className="employee-analytics-error" role="alert"><p>{error}</p><button className="small-action-button" onClick={() => setReloadKey((key) => key + 1)}><RefreshCw size={13} /> Try again</button></div>;
  if (!analytics) return null;

  const cards = [
    { label: 'Assigned tasks', value: analytics.assigned, icon: <ListTodo size={16} />, tone: '' },
    { label: 'Open', value: analytics.open, icon: <Circle size={15} />, tone: '' },
    { label: 'Completed', value: analytics.completed, icon: <Check size={16} />, tone: 'complete' },
    { label: 'Overdue', value: analytics.overdue, icon: <AlertCircle size={16} />, tone: analytics.overdue ? 'overdue' : '' },
  ];

  return (
    <section className="employee-analytics" aria-label="Your task analytics">
      <div className="employee-analytics-grid">
        {cards.map((card) => <article className={`employee-metric-card ${card.tone}`} key={card.label}>
          <span className="employee-metric-icon">{card.icon}</span>
          <span className="employee-metric-label">{card.label}</span>
          <strong>{card.value}</strong>
        </article>)}
      </div>
      <section className="employee-progress-card" aria-label="Task completion progress">
        <div className="employee-progress-heading"><div><h2>Completion progress</h2><p>{analytics.completed} of {analytics.assigned} assigned tasks completed</p></div><strong>{analytics.completion_rate}%</strong></div>
        <div className="employee-progress-track"><span style={{ width: `${analytics.completion_rate}%` }} /></div>
        <small><Clock3 size={12} /> Counts are based on confirmed tasks as of {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(`${analytics.as_of}T12:00:00`))}.</small>
      </section>
      {analytics.assigned === 0 && <p className="employee-analytics-empty">Your task analytics will appear here after a manager assigns you a task.</p>}
    </section>
  );
}
