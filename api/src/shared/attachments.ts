import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { env } from '../env';
import { prisma } from '../prisma';
import { badRequest } from '../http/kit';
import type { ResolvedUser } from '../permissions/resolve';
import { trashFile } from './recycleBin';

/**
 * One attachment service for every module (model §7).
 *
 * Files are stored on disk under UPLOAD_DIR with a random name; the original
 * filename lives in the database. `capturedAt` is kept because report photos
 * are evidence — a progress or commissioning photo has to carry when it was
 * taken, not when it was uploaded.
 */

fs.mkdirSync(env.uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, env.uploadDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).slice(0, 12);
    cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
  },
});

const ALLOWED = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/csv',
  'text/plain',
  'application/zip',
  'application/vnd.dwg',
  'image/vnd.dwg',
]);

/**
 * Drawing and model files, accepted by EXTENSION (2026-10-09, the CAD job
 * order): a browser sends a SketchUp model, and often an AutoCAD drawing, as
 * `application/octet-stream` or under a vendor type of its own, so a MIME
 * list cannot admit them without admitting everything. Each of these is a
 * document format a viewer opens, never something a browser would run.
 */
const CAD_EXTENSIONS = new Set([
  '.dwg', '.dxf', '.dwt', '.dwf', '.dwfx',
  '.skp', '.layout', '.skb',
  '.rvt', '.rfa', '.ifc', '.nwd', '.nwc',
  '.stp', '.step', '.igs', '.iges', '.stl', '.sat', '.x_t',
  '.3ds', '.obj', '.fbx', '.dae', '.max', '.blend',
  '.rar', '.7z',
]);

export function isCadFile(fileName: string): boolean {
  return CAD_EXTENSIONS.has(path.extname(fileName).toLowerCase());
}

function accept(_req: unknown, file: Express.Multer.File, cb: multer.FileFilterCallback) {
  if (ALLOWED.has(file.mimetype) || isCadFile(file.originalname)) return cb(null, true);
  // A refusal in words (a 400), never "something went wrong": the person
  // must learn which file and why (2026-12-09, help ticket GT-HT-2026-0055).
  cb(badRequest(`${file.originalname} cannot be attached — ${file.mimetype || 'that kind of file'} is not accepted. Save it as a PDF, JPEG or PNG and try again`) as unknown as Error);
}

export const upload = multer({
  storage,
  limits: { fileSize: env.maxUploadMb * 1024 * 1024 },
  fileFilter: accept,
});

/** The same store with the CAD ceiling: a drawing or a model is many times the size of a photo. */
export const cadUpload = multer({
  storage,
  limits: { fileSize: env.maxCadUploadMb * 1024 * 1024 },
  fileFilter: accept,
});

/** Which uploads take the CAD ceiling: the files on a CAD job order, its revisions and its comments, and a Request for Approval's. */
export function isCadEntity(entityType: string): boolean {
  // A Request for Approval (`approved_plan`, 2026-10-13) carries drawings too.
  // A service document (2026-10-20) is often a drawing or a datasheet in a CAD format.
  return entityType === 'cad_job_order' || entityType === 'cad_revision' || entityType === 'cad_comment' || entityType === 'approved_plan' || entityType === 'service_document';
}

export interface SaveAttachmentInput {
  entityType: string;
  entityId: string;
  file: Express.Multer.File;
  uploadedById: string;
  caption?: string;
  capturedAt?: Date;
}

export async function saveAttachment(input: SaveAttachmentInput) {
  return prisma.attachment.create({
    data: {
      entityType: input.entityType,
      entityId: input.entityId,
      fileName: input.file.originalname,
      storedName: input.file.filename,
      mimeType: input.file.mimetype,
      size: input.file.size,
      caption: input.caption ?? null,
      capturedAt: input.capturedAt ?? null,
      uploadedById: input.uploadedById,
    },
  });
}

/**
 * Files a buffer the server made itself (an account picture derived from a
 * face capture), under a random name like an upload's. The file is removed
 * again if the row cannot be written.
 */
export async function saveAttachmentBytes(input: {
  entityType: string;
  entityId: string;
  bytes: Buffer;
  fileName: string;
  mimeType: string;
  uploadedById: string;
  caption?: string;
}) {
  const storedName = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${path.extname(input.fileName).slice(0, 12)}`;
  const file = attachmentPath(storedName);
  fs.writeFileSync(file, input.bytes);
  try {
    return await prisma.attachment.create({
      data: {
        entityType: input.entityType,
        entityId: input.entityId,
        fileName: input.fileName,
        storedName,
        mimeType: input.mimeType,
        size: input.bytes.length,
        caption: input.caption ?? null,
        uploadedById: input.uploadedById,
      },
    });
  } catch (err) {
    fs.rmSync(file, { force: true });
    throw err;
  }
}

export function attachmentPath(storedName: string): string {
  // Guard against a stored name escaping the upload directory.
  const resolved = path.resolve(env.uploadDir, storedName);
  if (!resolved.startsWith(path.resolve(env.uploadDir))) {
    throw badRequest('Invalid attachment path');
  }
  return resolved;
}

/**
 * The files of records about to be deleted — rows and bytes. Called AFTER the
 * records' own transaction has committed, so a refused delete keeps its files.
 */
export async function deleteAttachmentsOf(entityType: string, entityIds: string[]): Promise<void> {
  if (!entityIds.length) return;
  const rows = await prisma.attachment.findMany({ where: { entityType, entityId: { in: entityIds } }, select: { id: true } });
  for (const r of rows) await deleteAttachment(r.id);
}

/**
 * Face samples and clock captures are never kept in the recycle bin: their
 * removal is a person's or HR's deliberate act on biometric evidence.
 */
const NEVER_TRASHED = new Set(['face_enrollment', 'attendance']);

export async function deleteAttachment(id: string): Promise<void> {
  const row = await prisma.attachment.findUnique({ where: { id } });
  if (!row) return;
  await prisma.attachment.delete({ where: { id } });
  try {
    // The recycle bin keeps the row (its trigger); the bytes wait in the trash
    // so a restore finds them (shared/recycleBin.ts).
    if (NEVER_TRASHED.has(row.entityType)) fs.unlinkSync(attachmentPath(row.storedName));
    else trashFile(row.storedName);
  } catch {
    /* the row is gone; a stray file on disk is not worth failing the request */
  }
}

/*
  Who may read, or add to, the files on a record.

  The attachment routes are generic — one pair of URLs for every entity type —
  so on their own they only know that the caller is signed in. That was enough
  while every attached record was one a colleague could open anyway; it stops
  being enough for an evaluation, a clearance or a training certificate, where
  the file IS the sensitive part. The module that owns such a record registers
  the same visibility rule its own detail route applies, and the attachment
  routes ask it before listing, serving or accepting a file. A type nobody
  registered keeps the old behaviour: any signed-in user.
*/
export type AttachmentGuard = (user: ResolvedUser, entityId: string) => Promise<boolean>;

const guards = new Map<string, AttachmentGuard>();
const writeGuards = new Map<string, AttachmentGuard>();
const addGuards = new Map<string, AttachmentGuard>();

/**
 * `guard` answers reading (listing, serving) and — unless `write` is given —
 * adding and removing too. `write` is for a record whose files are managed by
 * its own routes: the generic upload and DELETE ask it instead, and a super
 * admin does not pass over it, because it is a rule about the route rather
 * than about rights (a face sample's photo is removed with its sample, never
 * on its own).
 *
 * `add` (2026-12-09) answers ADDING a file where it differs from removing
 * one: a reimbursement waiting for approval takes another receipt, but none
 * is taken away from what the approver was shown. Without it, adding asks
 * `write` (else the guard) as removing does.
 */
export function registerAttachmentGuard(
  entityType: string,
  guard: AttachmentGuard,
  options: { write?: AttachmentGuard; add?: AttachmentGuard } = {},
): void {
  guards.set(entityType, guard);
  if (options.write) writeGuards.set(entityType, options.write);
  else writeGuards.delete(entityType);
  if (options.add) addGuards.set(entityType, options.add);
  else addGuards.delete(entityType);
}

/**
 * Another door to READ a type's files (2026-12-02): a document that stands on
 * them — the commission on its invoices' and collections' papers — lets its
 * own readers open them, beside the type's guard. Read only; writing is the
 * type's own guard alone.
 */
const extraReaders = new Map<string, AttachmentGuard[]>();
export function registerAttachmentReader(entityType: string, reader: AttachmentGuard): void {
  extraReaders.set(entityType, [...(extraReaders.get(entityType) ?? []), reader]);
}

export async function mayAccessAttachments(
  user: ResolvedUser,
  entityType: string,
  entityId: string,
  mode: 'read' | 'write' | 'add' = 'read',
): Promise<boolean> {
  const add = mode === 'add' ? addGuards.get(entityType) : undefined;
  if (add) return add(user, entityId);
  const write = mode !== 'read' ? writeGuards.get(entityType) : undefined;
  if (write) return write(user, entityId);
  const guard = guards.get(entityType);
  if (!guard || user.isSuperAdmin) return true;
  if (await guard(user, entityId)) return true;
  if (mode === 'read') for (const reader of extraReaders.get(entityType) ?? []) if (await reader(user, entityId)) return true;
  return false;
}

