import { createHash, randomUUID } from "node:crypto";

import { z } from "zod";

const maxFileBytes = 25 * 1024 * 1024;
const fileBytes = z
  .instanceof(Uint8Array)
  .refine((bytes) => bytes.byteLength <= maxFileBytes, "File exceeds 25 MiB.");
export const fileObjectKey = z
  .string()
  .regex(/^files\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
export const fileByteLength = z.int().min(0).max(maxFileBytes);

const fileReference = z.object({
  objectKey: fileObjectKey,
  byteLength: fileByteLength,
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
});

export type FileReference = z.infer<typeof fileReference>;

export type FileObjects = {
  put(key: string, bytes: Uint8Array<ArrayBuffer>, sha256: string): Promise<void>;
  get(key: string, byteLength: number): Promise<Uint8Array<ArrayBuffer>>;
  delete(key: string): Promise<void>;
};

export type FileObjectMaintenance = Pick<FileObjects, "delete"> & {
  list(): AsyncIterable<{ key: string; modifiedAt: Date }>;
};

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Objects with no attachment row, old enough that an in-flight upload has finished or been reserved. */
export const orphanedFileMinAgeMs = 24 * 60 * 60 * 1000;

export const orphanedFileKeys = (
  listed: readonly { key: string; modifiedAt: Date }[],
  retained: ReadonlySet<string>,
  now: Date,
  minAgeMs = orphanedFileMinAgeMs,
) =>
  listed.flatMap((object) =>
    fileObjectKey.safeParse(object.key).success &&
    !retained.has(object.key) &&
    now.getTime() - object.modifiedAt.getTime() >= minAgeMs
      ? [object.key]
      : [],
  );

const describedFile = (bytes: Uint8Array) => {
  const body = new Uint8Array(fileBytes.parse(bytes));
  return { body, byteLength: body.byteLength, sha256: digest(body) };
};

export const createFileStorage = (objects: FileObjects) => ({
  /** Names an immutable object without writing it. Persist the reference, then call `putFile`. */
  prepareFile(bytes: Uint8Array): FileReference {
    const described = describedFile(bytes);
    return {
      objectKey: `files/${randomUUID()}`,
      byteLength: described.byteLength,
      sha256: described.sha256,
    };
  },

  /** Writes bytes that match a reference already reserved by the attachment owner. */
  async putFile(reference: FileReference, bytes: Uint8Array) {
    const reserved = fileReference.parse(reference);
    const described = describedFile(bytes);
    if (described.byteLength !== reserved.byteLength || described.sha256 !== reserved.sha256) {
      throw new Error("File bytes do not match the reserved reference.");
    }
    await objects.put(reserved.objectKey, described.body, reserved.sha256);
  },

  async deleteFile(objectKey: string) {
    await objects.delete(fileObjectKey.parse(objectKey));
  },

  /** Creates an immutable object. Prefer `prepareFile` when the reference must exist before the write. */
  async writeFile(bytes: Uint8Array): Promise<FileReference> {
    const described = describedFile(bytes);
    const reference = {
      objectKey: `files/${randomUUID()}`,
      byteLength: described.byteLength,
      sha256: described.sha256,
    };
    await objects.put(reference.objectKey, described.body, reference.sha256);
    return reference;
  },

  /** Read a reference resolved from the owner's authorized attachment record. */
  async readFile(reference: FileReference) {
    const { objectKey, byteLength, sha256 } = fileReference.parse(reference);
    const bytes = await objects.get(objectKey, byteLength);
    if (bytes.byteLength !== byteLength || digest(bytes) !== sha256) {
      throw new Error("Stored file content does not match its reference.");
    }
    return bytes;
  },
});
