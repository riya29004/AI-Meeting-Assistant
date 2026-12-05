// Keep the frontend and API on the same local hostname. `localhost` and
// `127.0.0.1` are different cookie sites, so mixing them drops the session
// cookie even when fetch uses `credentials: 'include'`.
const localApiHost = typeof window !== 'undefined' && window.location.hostname === 'localhost'
  ? 'localhost'
  : '127.0.0.1';

export const API_BASE = (import.meta.env.VITE_API_BASE_URL || `http://${localApiHost}:8000`).replace(/\/$/, '');

export function apiFetch(path: string, init: RequestInit = {}) {
  const url = /^https?:\/\//i.test(path) ? path : `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
  return fetch(url, { ...init, credentials: 'include' });
}

export function audioSocketUrl(meetingId: string) {
  const url = new URL(API_BASE);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${url.origin}/api/meetings/${encodeURIComponent(meetingId)}/audio`;
}

export async function authenticate(path: '/api/auth/login' | '/api/auth/register', email: string, password: string, role: 'manager' | 'employee', invitationCode = '') {
  const response = await apiFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, role, ...(invitationCode ? { invitation_code: invitationCode } : {}) }) });
  if (!response.ok) throw await readError(response, path.endsWith('login') ? 'Sign in failed.' : 'Registration failed.');
  return response.json();
}

export async function logout() {
  const response = await apiFetch('/api/auth/logout', { method: 'POST' });
  profileCache = null;
  profileRequest = null;
  if (!response.ok) throw await readError(response, 'Could not log out. Please try again.');
}

export async function getCurrentUser(): Promise<{ id: string; email: string; workspace_id: string; role: 'manager' | 'employee' }> {
  const response = await apiFetch('/api/auth/me');
  if (!response.ok) throw await readError(response, 'Sign in to continue.');
  return response.json();
}

export type UserProfile = { id: string; name: string; email: string; phone: string };

let profileCache: UserProfile | null = null;
let profileRequest: Promise<UserProfile> | null = null;

export async function getProfile(): Promise<UserProfile> {
  if (profileCache) return profileCache;
  if (!profileRequest) {
    profileRequest = apiFetch('/api/auth/profile').then(async (response) => {
      if (!response.ok) throw await readError(response, 'Could not load your profile.');
      profileCache = await response.json() as UserProfile;
      return profileCache;
    }).catch((error: unknown) => {
      profileRequest = null;
      throw error;
    });
  }
  return profileRequest;
}

export async function updateProfile(profile: Pick<UserProfile, 'name' | 'phone'>): Promise<UserProfile> {
  const response = await apiFetch('/api/auth/profile', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  if (!response.ok) throw await readError(response, 'Could not save your profile.');
  profileCache = await response.json() as UserProfile;
  return profileCache;
}

export async function createEmployeeInvitation(): Promise<{ code: string; expires_at: string }> {
  const response = await apiFetch('/api/auth/workspace/invitations', { method: 'POST' });
  if (!response.ok) throw await readError(response, 'Could not create an employee invitation.');
  return response.json();
}

export type WorkspaceEmployee = { id: string; email: string; name?: string };

export async function getWorkspaceEmployees(): Promise<WorkspaceEmployee[]> {
  const response = await apiFetch('/api/auth/workspace/employees');
  if (!response.ok) throw await readError(response, 'Could not load workspace employees.');
  return response.json();
}

export type ContactMessage = { name: string; email: string; subject: string; message: string };

export async function getContactEmail(): Promise<string> {
  const response = await apiFetch('/api/contact/config');
  if (!response.ok) throw await readError(response, 'Contact details are unavailable.');
  const result = await response.json() as { email?: string };
  return result.email || '';
}

export async function sendContactMessage(message: ContactMessage): Promise<string> {
  const response = await apiFetch('/api/contact', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(message),
  });
  if (!response.ok) throw await readError(response, 'We could not send your message. Please try again.');
  const result = await response.json() as { message?: string };
  return result.message || 'Your message has been sent. We’ll get back to you soon.';
}

export type MeetingRecord = {
  id?: string | number;
  title?: string;
  filename?: string;
  status?: string;
  processing_status?: string;
  date?: string;
  meeting_date?: string;
  created_at?: string;
  task_count?: number;
  tasks?: MeetingTask[];
  transcript?: string;
  summary?: string;
  key_points?: string[];
  decisions?: string[];
  error?: string | null;
  started_at?: string | null;
  ended_at?: string | null;
  segments?: { start: number; end: number; speaker?: string | null; text: string }[];
};

export type MeetingTask = {
  id: string;
  meeting_id: string;
  meeting_title?: string;
  title: string;
  assignee: string;
  assignee_user_id?: string | null;
  assignment_email_status?: 'sent' | 'not_configured' | 'failed';
  due_date: string | null;
  status: 'needs_review' | 'pending' | 'completed' | 'rejected';
  source_text?: string;
};

export type TaskChanges = Partial<Pick<MeetingTask, 'title' | 'assignee_user_id' | 'due_date' | 'status'>>;

export type MeetingWithTasks = MeetingRecord & { id: string; tasks?: MeetingTask[] };

export async function getCurrentUserEmail(): Promise<string> {
  const response = await apiFetch('/api/auth/me');
  if (!response.ok) throw await readError(response, 'Sign in to view your workspace tasks.');
  const result = await response.json() as { email?: string };
  return result.email || '';
}

export type MeetingStatistics = { total_meetings?: number; processed_meetings?: number; open_tasks?: number };
export type EmployeeTaskAnalytics = {
  as_of: string;
  assigned: number;
  open: number;
  completed: number;
  overdue: number;
  completion_rate: number;
};
export type ManagerTaskAnalytics = {
  as_of: string;
  meetings: number;
  processed_meetings: number;
  assigned: number;
  open: number;
  completed: number;
  overdue: number;
  needs_review: number;
  completion_rate: number;
  employees: { id: string; name: string; email: string; assigned: number; open: number; completed: number }[];
};
type MeetingsResponse = { meetings?: MeetingRecord[]; statistics?: MeetingStatistics };
export type MeetingsResult = { records: MeetingRecord[] | null; statistics: MeetingStatistics | null };

async function readError(response: Response, fallback: string) {
  const body = await response.json().catch(() => ({})) as { detail?: string };
  return new Error(body.detail || fallback);
}

export async function checkBackend() {
  const response = await apiFetch('/health');
  if (!response.ok) throw await readError(response, 'Backend health check failed.');
}

export async function getEmployeeTaskAnalytics(): Promise<EmployeeTaskAnalytics> {
  const response = await apiFetch('/api/analytics/employee');
  if (!response.ok) throw await readError(response, 'Could not load your task analytics.');
  return response.json();
}

export async function getManagerTaskAnalytics(): Promise<ManagerTaskAnalytics> {
  const response = await apiFetch('/api/analytics/manager');
  if (!response.ok) throw await readError(response, 'Could not load workspace analytics.');
  return response.json();
}

export async function listMeetings(): Promise<MeetingsResult> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await apiFetch('/api/meetings', { signal: controller.signal });
    if (!response.ok) throw await readError(response, 'Could not load meetings.');
    const data = await response.json() as MeetingsResponse | MeetingRecord[];
    if (Array.isArray(data)) return { records: data, statistics: null };
    return {
      records: Array.isArray(data.meetings) ? data.meetings : null,
      statistics: data.statistics ?? null,
    };
  } catch (reason) {
    if (controller.signal.aborted) throw new Error('Loading tasks timed out. Please check the backend connection and retry.');
    throw reason;
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function getMeeting(meetingId: string): Promise<MeetingWithTasks> {
  const response = await apiFetch(`/api/meetings/${encodeURIComponent(meetingId)}`);
  if (!response.ok) throw await readError(response, 'Could not load this meeting.');
  return response.json() as Promise<MeetingWithTasks>;
}

export async function updateMeetingTask(meetingId: string, taskId: string, changes: TaskChanges): Promise<MeetingTask> {
  const response = await apiFetch(`/api/meetings/${encodeURIComponent(meetingId)}/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(changes),
  });
  if (!response.ok) throw await readError(response, 'Could not update the task. Please try again.');
  return response.json() as Promise<MeetingTask>;
}

export async function deleteMeetingTask(meetingId: string, taskId: string): Promise<void> {
  const response = await apiFetch(`/api/meetings/${encodeURIComponent(meetingId)}/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
  if (!response.ok) throw await readError(response, 'Could not delete the completed task. Please try again.');
}

export async function createMeetingTask(meetingId: string, task: { title: string; assignee_user_id: string | null; due_date: string | null }): Promise<MeetingTask> {
  const response = await apiFetch(`/api/meetings/${encodeURIComponent(meetingId)}/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(task),
  });
  if (!response.ok) throw await readError(response, 'Could not create the task. Please try again.');
  return response.json() as Promise<MeetingTask>;
}

export async function analyzeMeeting(meetingId: string): Promise<MeetingWithTasks> {
  const response = await apiFetch(`/api/meetings/${encodeURIComponent(meetingId)}/analyze`, { method: 'POST' });
  if (!response.ok) throw await readError(response, 'Could not analyze this meeting.');
  return response.json() as Promise<MeetingWithTasks>;
}
