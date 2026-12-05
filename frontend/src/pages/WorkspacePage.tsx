import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, AudioLines, BarChart3, Check, Copy, Headphones, LoaderCircle, LogOut, RefreshCw, ShieldCheck, Target, UserRound, X } from 'lucide-react';
import CapturePanel from '../components/CapturePanel';
import EmployeeAnalytics from '../components/EmployeeAnalytics';
import ManagerAnalytics from '../components/ManagerAnalytics';
import TaskWorkspace from '../components/TaskWorkspace';
import Logo from '../components/Logo';
import ProfilePage from './ProfilePage';
import { analyzeMeeting, API_BASE, checkBackend, createEmployeeInvitation, getCurrentUserEmail, getMeeting, getProfile, listMeetings, logout, type MeetingRecord, type MeetingStatistics, type MeetingWithTasks } from '../services/api';
import type { Navigate, Route, WorkspaceRole } from '../types';

type BackendStatus = 'checking' | 'online' | 'offline';

export default function WorkspacePage({ route, navigate, role }: {
  route: Route;
  navigate: Navigate;
  role: WorkspaceRole;
}) {
  const [backend, setBackend] = useState<BackendStatus>('checking');
  const [meetings, setMeetings] = useState<MeetingWithTasks[] | null>(null);
  const [statistics, setStatistics] = useState<MeetingStatistics | null>(null);
  const [meetingsLoading, setMeetingsLoading] = useState(true);
  const [apiError, setApiError] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [invitationCode, setInvitationCode] = useState('');
  const [inviteCopied, setInviteCopied] = useState(false);
  const [inviteCopyError, setInviteCopyError] = useState('');
  const [inviteError, setInviteError] = useState('');
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const previousRoute = useRef(route);
  const hasLoadedMeetings = useRef(false);
  const isCapture = route === '/capture' || route === '/upload';
  const pageTitle = getPageTitle(route, role);
  const refreshData = useCallback(async () => { setRefreshKey((key) => key + 1); }, []);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    setLogoutError('');
    try {
      await logout();
      navigate('/login');
    } catch (reason) {
      setLogoutError(reason instanceof Error ? reason.message : 'Could not log out. Please try again.');
      setLoggingOut(false);
    }
  }

  async function handleCreateInvitation() {
    setInviteError('');
    setCreatingInvite(true);
    try {
      const invite = await createEmployeeInvitation();
      setInvitationCode(invite.code);
    } catch (reason) {
      setInviteError(reason instanceof Error ? reason.message : 'Could not create invitation.');
    } finally {
      setCreatingInvite(false);
    }
  }

  async function handleCopyInvitation() {
    setInviteCopyError('');
    try {
      await navigator.clipboard.writeText(invitationCode);
      setInviteCopied(true);
      window.setTimeout(() => setInviteCopied(false), 1800);
    } catch {
      setInviteCopyError('Could not copy the code. Please select and copy it manually.');
    }
  }

  useEffect(() => {
    void getProfile().catch(() => undefined);
  }, []);

  useEffect(() => {
    let active = true;
    if (!hasLoadedMeetings.current) setMeetingsLoading(true);
    setApiError('');
    checkBackend().then(() => {
      if (active) setBackend('online');
      return listMeetings();
    }).then((result) => {
      if (active) {
        setMeetings(result.records as MeetingWithTasks[] | null);
        setStatistics(result.statistics);
      }
    }).catch((reason: unknown) => {
      if (!active) return;
      setBackend('offline');
      setApiError(reason instanceof Error ? reason.message : 'Could not connect to the MeetMind backend.');
    }).finally(() => {
      if (active) {
        hasLoadedMeetings.current = true;
        setMeetingsLoading(false);
      }
    });
    return () => { active = false; };
  }, [refreshKey]);

  useEffect(() => {
    if (route === '/tasks' && previousRoute.current !== route) {
      setRefreshKey((key) => key + 1);
    }
    previousRoute.current = route;
  }, [role, route]);

  useEffect(() => {
    if (route !== '/tasks') return;

    const refreshTasks = () => {
      if (document.visibilityState === 'visible') setRefreshKey((key) => key + 1);
    };
    const interval = window.setInterval(refreshTasks, 15_000);
    window.addEventListener('focus', refreshTasks);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshTasks);
    };
  }, [role, route]);

  useEffect(() => {
    if (role === 'employee' && route !== '/tasks' && route !== '/analytics' && route !== '/profile') navigate('/tasks');
  }, [role, route, navigate]);

  useEffect(() => {
    let active = true;
    getCurrentUserEmail().then((email) => { if (active) setUserEmail(email); }).catch(() => { if (active) setUserEmail(''); });
    return () => { active = false; };
  }, [backend]);

  const isManagerMeetings = role === 'manager' && route === '/meetings';
  const pageHeading = isManagerMeetings ? 'Meetings' : isCapture
    ? 'Capture a meeting.'
    : route === '/meetings'
      ? role === 'manager' ? 'Meetings.' : 'Your meetings.'
      : route === '/review' ? 'Review AI suggestions.'
        : route === '/tasks' ? role === 'manager' ? 'Team tasks.' : 'Your assigned tasks.'
          : route === '/analytics' ? role === 'employee' ? 'Your task analytics.' : 'Workspace analytics.'
            : route === '/profile' ? 'Your profile.'
            : role === 'employee' ? 'Your assigned work.' : 'Meeting workspace.';

  const pageDescription = isManagerMeetings ? 'Your meeting recordings and notes.' : isCapture
    ? 'Capture meeting-tab audio and your microphone separately.'
    : route === '/profile' ? 'Manage your name and optional phone number.'
      : route === '/analytics' && role === 'employee' ? 'Track your assigned, open, completed, and overdue tasks.'
      : role === 'employee' ? 'See your assigned work and progress.'
      : route === '/review' ? 'Check suggested action items before assigning them.'
        : route === '/tasks' ? 'Assign owners, set deadlines, and monitor progress.'
          : route === '/analytics' ? 'Track meeting activity, task completion, overdue work, and employee workload.'
            : 'Manage meetings and the work that follows.';

  return (
    <div className="workspace-shell">
      <aside className="workspace-sidebar">
        <button className="logo-button" onClick={() => navigate('/')} aria-label="MeetMind home"><Logo /></button>
        <div className="workspace-label">{role === 'manager' ? 'MANAGER' : 'EMPLOYEE'}</div>
        {role === 'manager' ? <>
          <button className={isCapture ? 'active' : ''} onClick={() => navigate('/capture')}><AudioLines size={16} /> Capture</button>
          <button className={route === '/meetings' ? 'active' : ''} onClick={() => navigate('/meetings')}><Headphones size={16} /> Meetings</button>
          <button className={route === '/review' ? 'active' : ''} onClick={() => navigate('/review')}><Check size={15} /> Review</button>
          <button className={route === '/tasks' ? 'active' : ''} onClick={() => navigate('/tasks')}><Target size={16} /> Tasks</button>
          <button className={route === '/analytics' ? 'active' : ''} onClick={() => navigate('/analytics')}><BarChart3 size={16} /> Analytics</button>
        </> : <>
          <button className={route === '/tasks' ? 'active' : ''} onClick={() => navigate('/tasks')}><Target size={16} /> My tasks</button>
          <button className={route === '/analytics' ? 'active' : ''} onClick={() => navigate('/analytics')}><BarChart3 size={16} /> Analytics</button>
        </>}
        <button className={route === '/profile' ? 'active' : ''} onClick={() => navigate('/profile')}><UserRound size={16} /> Profile</button>
        <button className="workspace-back" onClick={() => void handleLogout()} disabled={loggingOut}><LogOut size={15} /> {loggingOut ? 'Logging out…' : 'Log out'}</button>
      </aside>

      <main className="workspace-content">
        <header className="workspace-topbar">
          <div className="workspace-breadcrumb"><span>MeetMind</span><span>/</span><b>{pageTitle}</b></div>
          <div className="workspace-topbar-actions">
            {role === 'manager' && <button className="quiet-button" onClick={() => void handleCreateInvitation()} disabled={creatingInvite}>{creatingInvite ? 'Creating invite…' : 'Invite employee'}</button>}
            <div className={`connection ${backend}`}><i />{backend === 'checking' ? 'Connecting' : backend === 'online' ? 'Connected' : 'Offline'}</div>
          </div>
        </header>

        {inviteError && <div className="api-status-message" role="alert">{inviteError}</div>}
        {logoutError && <div className="api-status-message" role="alert">{logoutError}</div>}

        {role === 'manager' && invitationCode && <div className="invite-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setInvitationCode(''); }}>
          <section className="invite-modal" role="dialog" aria-modal="true" aria-labelledby="invite-modal-title">
            <button className="invite-modal-close" aria-label="Close invitation" onClick={() => setInvitationCode('')}><X size={17} /></button>
            <div className="capture-kicker">EMPLOYEE INVITATION</div>
            <h2 id="invite-modal-title">Invite an employee</h2>
            <div className="invite-code-row">
              <div className="invite-code">{invitationCode}</div>
              <button type="button" className="invite-copy-button" onClick={() => void handleCopyInvitation()}>{inviteCopied ? <Check size={15} /> : <Copy size={15} />}{inviteCopied ? 'Copied' : 'Copy'}</button>
            </div>
            {inviteCopyError && <p className="invite-copy-error" role="alert">{inviteCopyError}</p>}
            <p className="invite-help">Share this one-time code with your employee so they can create an account and join your workspace.</p>
            <button type="button" className="primary-button invite-modal-done" onClick={() => setInvitationCode('')}>Done</button>
          </section>
        </div>}

        <div className="workspace-page">
          {backend === 'offline' && <p className="api-status-message" role="status">{apiError || `Backend unavailable: ${API_BASE}`}</p>}
          <div className="workspace-page-heading">
            <div><h1>{pageHeading}</h1><p>{pageDescription}</p></div>
            {role === 'manager' && isManagerMeetings && <button className="primary-button" onClick={() => navigate('/capture')}><AudioLines size={15} /> New meeting</button>}
          </div>

          {isCapture && role === 'manager'
            ? <CapturePanel backendOnline={backend === 'online'} onMeetingComplete={refreshData} />
              : route === '/profile'
                ? <ProfilePage />
              : route === '/review' && role === 'manager'
                ? <TaskWorkspace mode="review" meetings={meetings} loading={meetingsLoading} role={role} email={userEmail} refresh={refreshData} />
                : route === '/tasks'
                  ? <TaskWorkspace mode="tasks" meetings={meetings} loading={meetingsLoading} role={role} email={userEmail} refresh={refreshData} />
              : route === '/analytics'
              ? role === 'employee' ? <EmployeeAnalytics /> : <ManagerAnalytics />
                  : role === 'employee'
                ? <AssigneeOverview route={route} backend={backend} navigate={navigate} />
                : <AdminOverview meetings={meetings} statistics={statistics} meetingsLoading={meetingsLoading} refresh={refreshData} />}
        </div>
      </main>
    </div>
  );
}

function getPageTitle(route: Route, role: WorkspaceRole) {
  if (route === '/capture' || route === '/upload') return 'Capture';
  if (route === '/meetings') return role === 'manager' ? 'Meetings' : 'My meetings';
  if (route === '/review') return 'Review';
  if (route === '/tasks') return role === 'manager' ? 'Tasks' : 'My tasks';
  if (route === '/analytics') return 'Analytics';
  if (route === '/profile') return 'Profile';
  return 'Workspace';
}

function AdminOverview({ meetings, statistics, meetingsLoading, refresh }: {
  meetings: MeetingWithTasks[] | null;
  statistics: MeetingStatistics | null;
  meetingsLoading: boolean;
  refresh: () => Promise<void>;
}) {
  const [selectedMeeting, setSelectedMeeting] = useState<MeetingRecord | null>(null);
  const total = statistics?.total_meetings ?? meetings?.length;
  const processed = statistics?.processed_meetings ?? getProcessedCount(meetings);
  const openTasks = statistics?.open_tasks ?? getOpenTaskCount(meetings);

  return (
    <>
      <dl className="meeting-stats" aria-label="Meeting statistics">
        <Stat label="Total meetings" value={total} />
        <Stat label="Processed meetings" value={processed} />
        <Stat label="Open tasks" value={openTasks} />
      </dl>
      <section className="workspace-recent">
        <div className="workspace-recent-heading"><h2>Recent Meetings</h2></div>
        {meetingsLoading ? <p className="workspace-recent-empty">Loading…</p>
          : meetings === null ? <p className="workspace-recent-empty">Meeting data unavailable.</p>
            : meetings.length === 0 ? <p className="workspace-recent-empty">No meetings yet.</p>
              : <div className="meeting-table-wrap"><table className="meeting-table"><thead><tr><th>Meeting</th><th>Date</th><th>Status</th><th>Tasks</th><th><span className="sr-only">Action</span></th></tr></thead><tbody>{meetings.map((meeting, index) => <tr key={String(meeting.id ?? index)}><td className="meeting-title-cell">{meeting.title || meeting.filename || 'Meeting'}</td><td>{formatMeetingDate(meeting)}</td><td><span className={`meeting-status ${getMeetingStatus(meeting).className}`}>{getMeetingStatus(meeting).label}</span></td><td>{getTaskCount(meeting) ?? '—'}</td><td><button className="meeting-open" onClick={() => setSelectedMeeting(meeting)}>Open</button></td></tr>)}</tbody></table></div>}
      </section>
      {selectedMeeting && <MeetingDetails meeting={selectedMeeting} onClose={() => setSelectedMeeting(null)} onUpdated={refresh} />}
    </>
  );
}

function Stat({ label, value }: { label: string; value?: number }) {
  return <div className="meeting-stat"><dt>{label}</dt><dd>{value ?? '—'}</dd></div>;
}

function getProcessedCount(meetings: MeetingRecord[] | null) {
  if (!meetings) return undefined;
  if (meetings.length === 0) return 0;
  if (meetings.some((meeting) => !meeting.status && !meeting.processing_status)) return undefined;
  return meetings.filter((meeting) => ['completed', 'processed', 'complete'].includes((meeting.processing_status || meeting.status || '').toLowerCase())).length;
}

function getOpenTaskCount(meetings: MeetingRecord[] | null) {
  if (!meetings?.length || meetings.some((meeting) => !Array.isArray(meeting.tasks) || meeting.tasks.some((task) => !task.status))) return undefined;
  return meetings.reduce((count, meeting) => count + (meeting.tasks?.filter((task) => task.status?.toLowerCase() !== 'completed').length ?? 0), 0);
}

function getTaskCount(meeting: MeetingRecord) {
  return Array.isArray(meeting.tasks) ? meeting.tasks.length : meeting.task_count;
}

function formatMeetingDate(meeting: MeetingRecord) {
  const value = meeting.meeting_date || meeting.date || meeting.created_at;
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? '—' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date);
}

function getMeetingStatus(meeting: MeetingRecord) {
  const status = (meeting.processing_status || meeting.status || '').toLowerCase();
  if (!status) return { label: '—', className: 'unknown' };
  const label = status.replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
  return { label, className: status.replace(/[^a-z0-9-]/g, '-') };
}

function MeetingDetails({ meeting, onClose, onUpdated }: { meeting: MeetingRecord; onClose: () => void; onUpdated: () => Promise<void> }) {
  const [details, setDetails] = useState<MeetingRecord>(meeting);
  const [loading, setLoading] = useState(Boolean(meeting.id));
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!meeting.id) return;
    let active = true;
    setLoading(true);
    getMeeting(String(meeting.id)).then((result) => {
      if (active) setDetails(result);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Could not load this meeting.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [meeting.id]);

  async function retryAnalysis() {
    if (!details.id || retrying) return;
    setRetrying(true);
    setError('');
    try {
      const updated = await analyzeMeeting(String(details.id));
      setDetails(updated);
      await onUpdated();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not retry AI analysis.');
    } finally {
      setRetrying(false);
    }
  }

  const tasks = details.tasks || [];
  const canRetry = Boolean(details.transcript?.trim()) && (!details.summary?.trim() || Boolean(details.error));

  return <div className="meeting-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="meeting-modal meeting-detail-modal" role="dialog" aria-modal="true" aria-labelledby="meeting-modal-title">
      <button className="meeting-modal-close" onClick={onClose} aria-label="Close meeting details"><X size={16} /></button>
      <h2 id="meeting-modal-title">{details.title || details.filename || 'Meeting'}</h2>
      <dl className="meeting-detail-meta"><div><dt>Date</dt><dd>{formatMeetingDate(details)}</dd></div><div><dt>Status</dt><dd>{getMeetingStatus(details).label}</dd></div><div><dt>Tasks</dt><dd>{tasks.length}</dd></div></dl>
      {loading ? <p className="workspace-recent-empty">Loading saved meeting results…</p> : <>
        {error && <p className="meeting-detail-error" role="alert">{error}</p>}
        {details.error && <p className="meeting-detail-error">{details.error}</p>}
        {canRetry && <button className="small-action-button meeting-analysis-retry" disabled={retrying} onClick={() => void retryAnalysis()}>{retrying ? <LoaderCircle size={13} className="spin" /> : <RefreshCw size={13} />} {retrying ? 'Analyzing…' : 'Retry AI analysis'}</button>}
        <div className="meeting-detail-section"><h3>AI summary</h3><p>{details.summary || 'No AI summary has been saved for this meeting yet.'}</p></div>
        {Boolean(details.key_points?.length) && <div className="meeting-detail-section"><h3>Key points</h3><ul>{details.key_points?.map((point, index) => <li key={index}>{point}</li>)}</ul></div>}
        {Boolean(details.decisions?.length) && <div className="meeting-detail-section"><h3>Decisions</h3><ul>{details.decisions?.map((decision, index) => <li key={index}>{decision}</li>)}</ul></div>}
        <div className="meeting-detail-section"><h3>Suggested tasks</h3>{tasks.length ? <ul className="meeting-detail-tasks">{tasks.map((task) => <li key={task.id}><span><b>{task.title}</b><small>{task.assignee || 'Unassigned'} · {task.due_date || 'No due date'}</small></span><em className={`meeting-task-status ${task.status}`}>{task.status.replace('_', ' ')}</em></li>)}</ul> : <p>No tasks have been generated for this meeting yet.</p>}</div>
        <div className="meeting-detail-section"><h3>Transcript</h3>{details.transcript?.trim() ? <pre className="meeting-detail-transcript">{details.transcript}</pre> : <p>No transcript is available.</p>}</div>
      </>}
    </section>
  </div>;
}

function AssigneeOverview({ route, backend, navigate }: { route: Route; backend: BackendStatus; navigate: Navigate }) {
  const meetingsPage = route === '/meetings';
  return <section className="assignee-dashboard"><div className="assignee-welcome"><span className="assignee-welcome-icon">{meetingsPage ? <Headphones size={17} /> : <Target size={17} />}</span><div><h2>{meetingsPage ? 'Meetings shared with you' : 'Your assigned tasks'}</h2><p>{meetingsPage ? 'Review the meeting details relevant to your work.' : 'Track deadlines and update your task progress.'}</p></div></div><div className="assignee-empty"><strong>{backend === 'checking' ? 'Connecting to your workspace…' : meetingsPage ? 'No assigned meetings to show' : 'No tasks assigned to you yet'}</strong><span>{backend === 'online' ? 'The current backend does not provide assignee-specific data.' : 'Check the backend connection and try again.'}</span></div><div className="assignee-shortcuts">{!meetingsPage && <button onClick={() => navigate('/tasks')}><Target size={14} /> My tasks <ArrowRight size={13} /></button>}<button onClick={() => navigate('/meetings')}><Headphones size={14} /> My meetings <ArrowRight size={13} /></button></div></section>;
}

function WorkspacePlaceholder({ route, role }: { route: Route; role: WorkspaceRole }) {
  const content = role === 'employee' && route === '/tasks'
    ? { eyebrow: 'MY TASKS', title: 'Your assigned tasks', body: 'See task details, deadlines, and update the status of work assigned to you.', missing: 'The backend does not yet provide authentication or an assignee-specific task endpoint.' }
    : route === '/review'
      ? { eyebrow: 'ACTION ITEMS', title: 'Review suggested tasks', body: 'Confirm, edit, or reject AI suggestions before the Admin assigns them.', missing: 'The backend does not yet provide transcript, AI analysis, or review endpoints.' }
      : route === '/tasks'
        ? { eyebrow: 'TASK MANAGEMENT', title: 'Team tasks', body: 'Assign owners, set deadlines, and monitor progress across meetings.', missing: 'The backend does not yet provide user, task, status, or reminder endpoints.' }
        : { eyebrow: 'ANALYTICS', title: 'Meeting and task activity', body: 'Review meeting duration, completion, overdue tasks, and workload from actual data.', missing: 'The backend does not yet provide analytics data or Power BI configuration.' };

  return <section className="pipeline-placeholder"><span className="capture-kicker">{content.eyebrow}</span><h2>{content.title}</h2><p>{content.body}</p><div className="pipeline-placeholder-state"><span className="pipeline-placeholder-icon"><ShieldCheck size={18} /></span><div><strong>Waiting for backend support</strong><small>{content.missing}</small></div></div></section>;
}
