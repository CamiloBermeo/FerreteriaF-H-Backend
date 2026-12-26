export interface PaymentProofStorage {
  /** Guarda el archivo con un nombre aleatorio y lo devuelve. */
  save(bytes: Buffer, extension: string): Promise<string>;
  read(name: string): Promise<Buffer | null>;
  delete(name: string): Promise<void>;
}
