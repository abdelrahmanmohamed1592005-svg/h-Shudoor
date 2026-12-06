export const S = { me: null, company: null, router: null, timer: null, cleanup: null };
// Permissions come from the server (/auth/me). The system administrator has all of them plus the system basics.
export const isAdmin = () => !!S.me?.is_admin;
/** True if the signed-in person holds any of the given permissions. */
export const has = (...perms) => isAdmin() || perms.some(p => S.me?.permissions?.includes(p));
/** Kept for older screens: 'admin' = system administrator, 'developer' = developer; anything else = has the panel. */
export const can = (what) => what === 'admin' ? isAdmin() : what === 'developer' ? S.me?.role === 'developer' : isAdmin() || !!S.me?.permissions?.length;
