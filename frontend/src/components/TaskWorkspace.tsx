import { useEffect, useState, type FormEvent } from 'react';
import { Check, Circle, LoaderCircle, Plus, RefreshCw, Save, Trash2, X } from 'lucide-react';
import { analyzeMeeting, createMeetingTask, deleteMeetingTask, getWorkspaceEmployees, updateMeetingTask, type MeetingTask, type MeetingWithTasks, type TaskChanges, type WorkspaceEmployee } from '../services/api';
import type { WorkspaceRole } from '../types';

type WorkspaceMode = 'review' | 'tasks';

export default function TaskWorkspace({ mode, meetings, loading, role, email, refresh }: {
  mode: WorkspaceMode;
  meetings: MeetingWithTasks[] | null;
  loading: boolean;
  role: WorkspaceRole;
  email: string;
  refresh: () => Promise<void>;
}) {
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [analyzingId, setAnalyzingId] = useState('');
  const [creating, setCreating] = useState(false);
  const [employees, setEmployees] = useState<WorkspaceEmployee[]>([]);
  useEffect(() => {
    if (role !== 'manager') return;
    getWorkspaceEmployees().then(setEmployees).catch((reason: unknown) => {
      setActionError(reason instanceof Error ? reason.message : 'Could not load workspace employees.');
    });
  }, [role]);
  const allTasks = (meetings || []).flatMap((meeting) => (meeting.tasks || []).map((task) => ({
    ...task,
    meeting_id: task.meeting_id || String(meeting.id),
    meeting_title: meeting.title || 'Meeting',
  })));
  const pendingReview = allTasks.filter((task) => task.status === 'needs_review');
  // Employee task ownership and confirmation filtering are enforced by the API.
  const visibleTasks = role === 'manager' ? allTasks.filter((task) => Boolean(task.assignee_user_id)) : allTasks;
  const meetingsToAnalyze = (meetings || []).filter((meeting) =>
    Boolean(meeting.id && meeting.transcript?.trim()) && !(meeting.tasks || []).some((task) => task.status === 'needs_review'),
  );

  async function updateTask(task: MeetingTask, changes: TaskChanges) {
    setActionError('');
    setNotice('');
    const updated = await updateMeetingTask(task.meeting_id, task.id, changes);
    const emailMessage = assignmentEmailMessage(updated.assignment_email_status);
    if (emailMessage) setNotice(emailMessage);
    await refresh();
  }

  async function removeCompletedTask(task: MeetingTask) {
    setActionError('');
    setNotice('');
    await deleteMeetingTask(task.meeting_id, task.id);
    setNotice('Completed task deleted. Its completion remains in employee analytics.');
    await refresh();
  }

  async function runAnalysis(meeting: MeetingWithTasks) {
    if (!meeting.id) return;
    setAnalyzingId(meeting.id);
    setActionError('');
    setNotice('');
    try {
      await analyzeMeeting(meeting.id);
      setNotice(`Analysis finished for “${meeting.title || 'Meeting'}”.`);
      await refresh();
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : 'Could not analyze this meeting.');
    } finally {
      setAnalyzingId('');
    }
  }

  async function addTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const data = new FormData(formElement);
    const meetingId = String(data.get('meeting_id') || '');
    const title = String(data.get('title') || '').trim();
    if (!meetingId || !title || creating) return;
    setCreating(true);
    setActionError('');
    setNotice('');
    try {
      const created = await createMeetingTask(meetingId, {
        title,
        assignee_user_id: String(data.get('assignee_user_id') || '') || null,
        due_date: String(data.get('due_date') || '') || null,
      });
      formElement.reset();
      const emailMessage = assignmentEmailMessage(created.assignment_email_status);
      setNotice(created.status === 'pending'
        ? emailMessage || 'Task assigned and added to the employee task list.'
        : 'Task added to Review. Assign an employee and confirm it when it is ready to track.');
      await refresh();
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : 'Could not create the task.');
    } finally {
      setCreating(false);
    }
  }

  return (
    <section className="task-workspace" aria-label={mode === 'review' ? 'Review suggested tasks' : 'Workspace tasks'}>
      {actionError && <p className="task-feedback error" role="alert">{actionError}</p>}
      {notice && <p className="task-feedback success" role="status">{notice}</p>}
      {loading ? <p className="workspace-recent-empty">Loading tasks…</p> : meetings === null ? <p className="workspace-recent-empty">Task data is unavailable. Check your connection and try again.</p> : mode === 'review' ? (
        <>
          <div className="task-section-heading"><div><h2>Suggested tasks to review</h2><p>Review AI suggestions, edit details, then confirm or reject each task. Suggestions expire after 24 hours.</p></div><span className="task-count">{pendingReview.length} to review</span></div>
          {pendingReview.length > 0 ? <div className="task-card-list">
            {pendingReview.map((task) => <ReviewTaskCard key={task.id} task={task} employees={employees} onError={setActionError} onNotice={setNotice} onRefresh={refresh} />)}
          </div> : <div className="task-empty-state"><span className="pipeline-placeholder-icon"><Check size={17} /></span><div><b>Nothing to review</b><small>New AI suggestions will appear here after meeting analysis.</small></div></div>}
          {meetingsToAnalyze.length > 0 && <div className="analyze-meeting-list">
            <div className="task-section-heading"><div><h2>Analyze a meeting</h2><p>Run analysis on a saved transcript to generate review suggestions.</p></div></div>
            {meetingsToAnalyze.map((meeting) => <div className="analyze-meeting-row" key={meeting.id}>
              <div><b>{meeting.title || 'Meeting'}</b><small>{meeting.status ? `Status: ${meeting.status}` : 'Transcript available'}</small></div>
              <button className="small-action-button" disabled={Boolean(analyzingId)} onClick={() => void runAnalysis(meeting)}>{analyzingId === meeting.id ? <LoaderCircle size={13} className="spin" /> : <RefreshCw size={13} />} Analyze</button>
            </div>)}
          </div>}
        </>
      ) : (
        <>
          {role === 'manager' && meetings.some((meeting) => Boolean(meeting.id)) && <form className="create-task-form" onSubmit={(event) => void addTask(event)}>
            <div className="task-section-heading"><div><h2>Add a task</h2><p>Assigned tasks become active immediately. Unassigned tasks go to Review.</p></div></div>
            <div className="create-task-fields">
              <label>Meeting<select name="meeting_id" required defaultValue=""><option value="" disabled>Select a meeting</option>{meetings.filter((meeting) => meeting.id).map((meeting) => <option key={meeting.id} value={meeting.id}>{meeting.title || 'Meeting'}</option>)}</select></label>
              <label>Task title<input name="title" required maxLength={300} placeholder="What needs to be done?" /></label>
              <label>Assign to<select name="assignee_user_id" defaultValue=""><option value="">Unassigned</option>{employees.map((employee) => <option key={employee.id} value={employee.id}>{employee.name || employee.email}</option>)}</select>{employees.length === 0 && <small>No employees are linked to this workspace yet.</small>}</label>
              <label>Due date<input name="due_date" type="date" /><small>Type a date or use the calendar icon.</small></label>
              <button className="small-action-button" type="submit" disabled={creating}>{creating ? <LoaderCircle size={13} className="spin" /> : <Plus size={13} />} Add task</button>
            </div>
          </form>}
          <div className="task-section-heading task-list-heading"><div><h2>{role === 'employee' ? 'Tasks assigned to you' : 'Assigned tasks'}</h2><p>{role === 'employee' ? `Showing tasks assigned to ${email || 'your account'}.` : 'Showing tasks assigned to workspace employees.'}</p></div><span className="task-count">{visibleTasks.length} task{visibleTasks.length === 1 ? '' : 's'}</span></div>
          {visibleTasks.length > 0 ? <div className="task-card-list">
            {visibleTasks.map((task) => <EditableTaskCard key={task.id} task={task} onSave={updateTask} onDelete={removeCompletedTask} employeeMode={role === 'employee'} employees={employees} />)}
          </div> : <div className="task-empty-state"><span className="pipeline-placeholder-icon"><Circle size={16} /></span><div><b>{role === 'employee' ? 'No tasks assigned yet' : 'No assigned tasks yet'}</b><small>{role === 'employee' ? 'Tasks assigned to your account will appear here.' : 'Tasks assigned to workspace employees will appear here.'}</small></div></div>}
        </>
      )}
    </section>
  );
}

function ReviewTaskCard({ task, employees, onError, onNotice, onRefresh }: {
  task: MeetingTask;
  employees: WorkspaceEmployee[];
  onError: (error: string) => void;
  onNotice: (notice: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const [title, setTitle] = useState(task.title);
  const [assigneeUserId, chooseAssignee] = useTaskAssignee(task, employees);
  const [dueDate, setDueDate] = useState(task.due_date?.slice(0, 10) || '');
  const [busy, setBusy] = useState(false);

  async function decide(status: 'pending' | 'rejected') {
    if (busy) return;
    if (status === 'pending' && !title.trim()) { onError('Add a task title before confirming it.'); return; }
    if (status === 'pending' && !assigneeUserId) { onError('Choose an employee before confirming this task.'); return; }
    setBusy(true);
    onError('');
    onNotice('');
    try {
      const changes: TaskChanges = status === 'pending'
        ? { title: title.trim(), assignee_user_id: assigneeUserId, due_date: dueDate || null, status }
        : { status };
      const updated = await updateMeetingTask(task.meeting_id, task.id, changes);
      const emailMessage = assignmentEmailMessage(updated.assignment_email_status);
      onNotice(status === 'pending' ? emailMessage || 'Task confirmed and added to the employee task list.' : 'Suggestion rejected.');
      await onRefresh();
    } catch (reason) {
      onError(reason instanceof Error ? reason.message : 'Could not update this suggestion.');
    } finally {
      setBusy(false);
    }
  }

  return <form className="workspace-task-card" onSubmit={(event) => { event.preventDefault(); void decide('pending'); }}>
    <div className="workspace-task-context"><b>{task.meeting_title}</b>{task.source_text && <small>“{task.source_text}”</small>}</div>
    <div className="workspace-task-fields">
      <label>Task<input required maxLength={300} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
      <label>Assign to<select required value={assigneeUserId} onChange={(event) => chooseAssignee(event.target.value)}><option value="">Choose an employee</option>{employees.map((employee) => <option key={employee.id} value={employee.id}>{employee.name || employee.email}</option>)}</select>{employees.length === 0 && <small>No employees are linked to this workspace yet.</small>}</label>
      <label>Due date<input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} /><small>Type a date or use the calendar icon.</small></label>
    </div>
    <div className="workspace-task-actions"><button className="small-action-button secondary" type="button" disabled={busy} onClick={() => void decide('rejected')}><X size={13} /> Reject</button><button className="small-action-button" type="submit" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" /> : <Check size={13} />} Confirm task</button></div>
  </form>;
}

function assignmentEmailMessage(status?: MeetingTask['assignment_email_status']) {
  if (status === 'sent') return 'Task assigned and email sent to the employee.';
  if (status === 'not_configured') return 'Task assigned, but email was not sent. Configure the SMTP settings in backend/.env.';
  if (status === 'failed') return 'Task assigned, but the email could not be sent. Check the backend log and SMTP settings.';
  return '';
}

function useTaskAssignee(task: MeetingTask, employees: WorkspaceEmployee[]) {
  const [assigneeUserId, setAssigneeUserId] = useState(task.assignee_user_id || '');
  const [managerChanged, setManagerChanged] = useState(Boolean(task.assignee_user_id));
  useEffect(() => {
    if (managerChanged || assigneeUserId) return;
    const inferred = inferEmployeeFromTranscript(`${task.assignee || ''} ${task.source_text || ''}`, employees);
    if (inferred) setAssigneeUserId(inferred);
  }, [assigneeUserId, employees, managerChanged, task.assignee, task.source_text]);
  function chooseAssignee(id: string) {
    setManagerChanged(true);
    setAssigneeUserId(id);
  }
  return [assigneeUserId, chooseAssignee] as const;
}

function inferEmployeeFromTranscript(source: string, employees: WorkspaceEmployee[]): string {
  const transcriptWords = new Set(source.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
  const matches = employees.filter((employee) => {
    const emailName = employee.email.split('@', 1)[0].replace(/[._+-]+/g, ' ');
    const aliases = `${employee.name || ''} ${emailName}`.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    return aliases.some((alias) => alias.length > 2 && transcriptWords.has(alias));
  });
  return matches.length === 1 ? matches[0].id : '';
}

function EditableTaskCard({ task, onSave, onDelete, employeeMode, employees }: { task: MeetingTask; onSave: (task: MeetingTask, changes: TaskChanges) => Promise<void>; onDelete: (task: MeetingTask) => Promise<void>; employeeMode: boolean; employees: WorkspaceEmployee[] }) {
  const [title, setTitle] = useState(task.title);
  const [assigneeUserId, chooseAssignee] = useTaskAssignee(task, employees);
  const [dueDate, setDueDate] = useState(task.due_date?.slice(0, 10) || '');
  const [status, setStatus] = useState<MeetingTask['status']>(task.status);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !title.trim()) return;
    setBusy(true);
    setFeedback('');
    try {
      await onSave(task, employeeMode ? { status } : { title: title.trim(), assignee_user_id: assigneeUserId || null, due_date: dueDate || null, status });
      setFeedback('Saved');
    } catch (reason) {
      setFeedback(reason instanceof Error ? reason.message : 'Could not save changes.');
    } finally {
      setBusy(false);
    }
  }

  async function removeTask() {
    if (busy || !window.confirm('Delete this completed task? Its completion will remain in analytics.')) return;
    setBusy(true);
    setFeedback('');
    try {
      await onDelete(task);
    } catch (reason) {
      setFeedback(reason instanceof Error ? reason.message : 'Could not delete this task.');
    } finally {
      setBusy(false);
    }
  }

  return <form className="workspace-task-card editable-task-card" onSubmit={(event) => void save(event)}>
    <div className="workspace-task-context"><b>{task.meeting_title}</b>{!employeeMode && task.source_text && <small>“{task.source_text}”</small>}</div>
    <div className="workspace-task-fields">
      {employeeMode ? <div className="employee-task-details"><b>{task.title}</b><small>Due Date: {formatTaskDueDate(task.due_date)}</small></div> : <>
        <label>Task<input required maxLength={300} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <label>Assign to<select value={assigneeUserId} onChange={(event) => chooseAssignee(event.target.value)}><option value="">Unassigned</option>{employees.map((employee) => <option key={employee.id} value={employee.id}>{employee.name || employee.email}</option>)}</select>{employees.length === 0 && <small>No employees are linked to this workspace yet.</small>}</label>
        <label>Due date<input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} /><small>Type a date or use the calendar icon.</small></label>
      </>}
      <label>Status<select value={status} onChange={(event) => setStatus(event.target.value as MeetingTask['status'])}>{employeeMode ? <><option value="pending">Pending</option><option value="completed">Completed</option></> : <><option value="needs_review">Needs review</option><option value="pending">Pending</option><option value="completed">Completed</option><option value="rejected">Rejected</option></>}</select></label>
    </div>
    <div className="workspace-task-actions"><small className={feedback.includes('Could not') ? 'task-inline-error' : 'task-inline-note'} role="status">{feedback}</small>{!employeeMode && task.status === 'completed' && <button className="small-action-button secondary" type="button" disabled={busy} onClick={() => void removeTask()}><Trash2 size={13} /> Delete</button>}<button className="small-action-button" type="submit" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" /> : <Save size={13} />} Save changes</button></div>
  </form>;
}

function formatTaskDueDate(value: string | null) {
  const date = value?.slice(0, 10);
  if (!date) return 'date not set';
  const [year, month, day] = date.split('-');
  return year && month && day ? `${day}-${month}-${year}` : 'date not set';
}
