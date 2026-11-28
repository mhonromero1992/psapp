/*
 * Photos and documents members upload (claims, enrolment). Kept on this server's disk
 * (UPLOAD_DIR; in production a mounted volume or object storage) until PSMBFI's systems fetch
 * them from GET /integration/v1/uploads/:id with the integration key.
 */
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import type { Config } from "../config";
import type { DocumentRef } from "../core/gateway";
import { fail } from "../http/errors";
import type { Stores, StoredUpload } from "../stores";

const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "application/pdf"]);

export class Uploads {
  private readonly dir: string;
  constructor(
    private readonly cfg: Config,
    private readonly stores: Stores,
  ) {
    this.dir = resolve(cfg.uploads.dir);
  }

  async save(file: { filename: string; mimetype: string; file: Readable & { truncated?: boolean } }, ownerId: string | null): Promise<StoredUpload> {
    if (!ALLOWED.has(file.mimetype)) {
      file.file.resume();
      throw fail(415, "validation_failed", "Send a photo (JPEG, PNG, WebP, HEIC) or a PDF.", { field: "file", contentType: file.mimetype });
    }
    await mkdir(this.dir, { recursive: true });
    const id = `UP-${randomBytes(12).toString("hex")}`;
    const path = join(this.dir, id);
    let size = 0;
    file.file.on("data", (chunk: Buffer) => (size += chunk.length));
    await pipeline(file.file, createWriteStream(path));
    if (file.file.truncated) {
      await unlink(path).catch(() => undefined);
      throw fail(413, "validation_failed", `The file is larger than ${Math.round(this.cfg.uploads.maxBytes / 1024 / 1024)} MB.`, { field: "file" });
    }
    const name = (file.filename || "document").replace(/[^\w.\- ()]/g, "_").slice(0, 120);
    const rec: StoredUpload = { id, ownerId, name, contentType: file.mimetype, size, path, createdAt: new Date().toISOString() };
    await this.stores.uploads.put(id, rec);
    return rec;
  }

  /** The upload, if it belongs to this member (or, for ownerId null, to an enrolment applicant). */
  async owned(id: string, ownerId: string | null): Promise<StoredUpload> {
    const rec = await this.stores.uploads.get(id);
    if (!rec || rec.ownerId !== ownerId) throw fail(422, "validation_failed", "A document was not uploaded first, or belongs to someone else.", { uploadId: id });
    return rec;
  }

  get(id: string) {
    return this.stores.uploads.get(id);
  }

  stream(rec: StoredUpload) {
    return createReadStream(rec.path);
  }

  ref(rec: StoredUpload, docId: string, name: string, kind: string): DocumentRef {
    return { docId, name, kind, uploadId: rec.id, contentType: rec.contentType, size: rec.size, downloadUrl: `${this.cfg.publicUrl}/integration/v1/uploads/${rec.id}` };
  }
}
