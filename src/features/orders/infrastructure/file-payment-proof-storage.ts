import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PaymentProofStorage } from '../application/payment-proof-storage.js';

const FILE_NAME = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(jpg|png|webp)$/;

export class FilePaymentProofStorage implements PaymentProofStorage {
  constructor(private readonly directory: string) {}

  async save(bytes: Buffer, extension: string): Promise<string> {
    const name = `${randomUUID()}.${extension}`;
    await mkdir(this.directory, { recursive: true });
    await writeFile(this.path(name), bytes, { flag: 'wx', mode: 0o600 });
    return name;
  }

  async read(name: string): Promise<Buffer | null> {
    try {
      return await readFile(this.path(name));
    } catch (error: unknown) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async delete(name: string): Promise<void> {
    await rm(this.path(name), { force: true });
  }

  /** Solo acepta nombres generados aquí: impide salir del directorio. */
  private path(name: string): string {
    if (!FILE_NAME.test(name)) throw new Error('Nombre de comprobante inválido.');
    return join(this.directory, name);
  }
}
