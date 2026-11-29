import type { Request } from 'express';
import { prisma } from '../prisma';

/**
 * A login for someone OUTSIDE the company (2026-11-29, the owner's call: "Gas
 * Ion is the sister company; one employee wants access to the inventory to
 * check if there is stock they can purchase from Gruntech").
 *
 * `User.isExternal`. Such a login is not an employee and holds no role: it
 * holds exactly ONE right, whatever Admin › Roles says, and may call only the
 * routes that right's screen needs. The lock is here, in `authenticate`, not
 * in each route — most of G-CORE's pickers and reference lists answer anyone
 * signed in, and "anyone" was always a colleague until now.
 */
export const EXTERNAL_RIGHT = 'gchain.stock_availability.view_all';

/** Where an outside login lands, and the only screen it opens. */
export const EXTERNAL_HOME = '/g-chain/stock-availability';

/** Whole routers an outside login may call. */
const OPEN_PREFIXES = [
  '/api/auth', // who am I, my password, my photo
  '/api/stock-availability',
  '/api/notifications',
  '/api/saved-filters/stock-availability', // the list's own saved views
  '/api/pdf/tickets', // a ticket is redeemed on its own path, which comes back through here
];
const OPEN_EXACT = ['/api/company/logo'];

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}-`);

/** Whether an outside login may make this request. */
export async function externalMay(req: Request, userId: string): Promise<boolean> {
  const path = req.originalUrl.split('?')[0].replace(/\/+$/, '');
  if (OPEN_EXACT.includes(path)) return req.method === 'GET';
  if (OPEN_PREFIXES.some((p) => under(path, p))) return true;
  // A stored file: a product's picture, or a file they uploaded themselves (their account photo).
  const file = /^\/api\/attachments\/file\/([^/]+)$/.exec(path);
  if (file && req.method === 'GET') {
    const row = await prisma.attachment.findUnique({ where: { id: file[1] }, select: { entityType: true, uploadedById: true } });
    return !!row && (row.entityType === 'item_photo' || row.uploadedById === userId);
  }
  return false;
}

export const EXTERNAL_REFUSAL = 'This login opens Stock Availability only';
