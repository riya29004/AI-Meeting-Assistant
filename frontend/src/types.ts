export type Route =
  | '/'
  | '/login'
  | '/login/manager'
  | '/login/employee'
  // Backward-compatible aliases for older bookmarks.
  | '/login/admin'
  | '/login/assignee'
  | '/register'
  | '/app'
  | '/meetings'
  | '/upload'
  | '/capture'
  | '/review'
  | '/tasks'
  | '/analytics'
  | '/profile';

export type WorkspaceRole = 'manager' | 'employee';
export type Navigate = (route: Route) => void;
