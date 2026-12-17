import { HttpError } from './errors.js';

export type Group = 'volunteer' | 'coordinator' | 'caretaker' | 'donor';

export interface Principal {
  userId: string;
  groups: Group[];
  displayName?: string;
  /** Caretakers are linked to exactly one (fake seed) shelter. */
  shelterId?: string;
}

export function requireGroup(p: Principal | undefined, g: Group): Principal {
  if (!p) throw new HttpError(401, 'UNAUTHENTICATED');
  if (!p.groups.includes(g)) throw new HttpError(403, 'FORBIDDEN');
  return p;
}
