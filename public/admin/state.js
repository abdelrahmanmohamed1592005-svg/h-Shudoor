export const S = { me: null, company: null, router: null, timer: null, cleanup: null };
const RANK = { employee: 1, manager: 2, hr: 3, admin: 4, developer: 5 };
export const can = (role) => RANK[S.me?.role] >= RANK[role];
