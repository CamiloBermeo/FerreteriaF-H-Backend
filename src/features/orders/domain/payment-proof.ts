import { HttpError } from '../../../shared/errors/http-error.js';

export const MAX_PAYMENT_PROOF_BYTES = 3 * 1024 * 1024;

export interface PaymentProof {
  readonly bytes: Buffer;
  readonly extension: 'jpg' | 'png' | 'webp';
}

const FORMATS = {
  'image/jpeg': {
    extension: 'jpg',
    matches: (bytes: Buffer) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  },
  'image/png': {
    extension: 'png',
    matches: (bytes: Buffer) =>
      bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  'image/webp': {
    extension: 'webp',
    matches: (bytes: Buffer) =>
      bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP',
  },
} as const;

export class PaymentProofParser {
  static parse(raw: unknown): PaymentProof {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw this.invalid('Debe adjuntar la foto de la transferencia.');
    }
    const { mimeType, dataBase64 } = raw as Record<string, unknown>;
    if (mimeType !== 'image/jpeg' && mimeType !== 'image/png' && mimeType !== 'image/webp') {
      throw this.invalid('El comprobante debe ser una imagen JPG, PNG o WEBP.');
    }
    if (typeof dataBase64 !== 'string' || dataBase64.length === 0) {
      throw this.invalid('El contenido del comprobante no es válido.');
    }
    if (dataBase64.length > Math.ceil(MAX_PAYMENT_PROOF_BYTES / 3) * 4) throw this.tooLarge();
    if (dataBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) {
      throw this.invalid('El contenido del comprobante no es válido.');
    }
    const bytes = Buffer.from(dataBase64, 'base64');
    if (bytes.length > MAX_PAYMENT_PROOF_BYTES) throw this.tooLarge();
    const format = FORMATS[mimeType];
    if (!format.matches(bytes)) {
      throw this.invalid('El archivo no corresponde a una imagen JPG, PNG o WEBP válida.');
    }
    return { bytes, extension: format.extension };
  }

  private static invalid(message: string): HttpError {
    return new HttpError(400, message, 'INVALID_PAYMENT_PROOF');
  }

  private static tooLarge(): HttpError {
    return new HttpError(413, 'El comprobante no puede superar 3 MB.', 'PAYMENT_PROOF_TOO_LARGE');
  }
}
