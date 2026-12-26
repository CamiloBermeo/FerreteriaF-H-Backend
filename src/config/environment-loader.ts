import { accessSync, constants, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface EnvironmentConfig {
  readonly environment: 'dev' | 'prod';
  readonly host: string;
  readonly port: number;
  readonly databaseUrl: string;
  readonly jwtSecret: string;
  readonly corsOrigins: readonly string[];
  readonly proofDirectory: string;
}

export class EnvironmentConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EnvironmentConfigurationError';
  }
}

export class EnvironmentLoader {
  constructor(private readonly environmentDirectory: string = process.cwd()) {}

  load(processEnvironment: NodeJS.ProcessEnv = process.env): EnvironmentConfig {
    const selectedEnvironment = processEnvironment.APP_ACTIV?.trim();
    if (selectedEnvironment !== 'dev' && selectedEnvironment !== 'prod') {
      throw new EnvironmentConfigurationError('APP_ACTIV debe estar definido como dev o prod.');
    }

    const fileName = selectedEnvironment === 'dev' ? '.env.development' : '.env.production';
    const configurationProvidedByDeployment =
      selectedEnvironment === 'prod' &&
      ['HOST', 'PORT', 'DATABASE_URL', 'JWT_SECRET', 'CORS_ORIGINS'].every((key) =>
        Boolean(processEnvironment[key]?.trim()),
      );
    const fileValues = this.readEnvironmentFile(
      join(this.environmentDirectory, fileName),
      configurationProvidedByDeployment,
    );
    const values = { ...fileValues, ...processEnvironment };

    const missing = ['HOST', 'PORT', 'DATABASE_URL', 'JWT_SECRET', 'CORS_ORIGINS'].filter(
      (key) => !values[key]?.trim(),
    );
    if (missing.length > 0) {
      throw new EnvironmentConfigurationError(
        `Faltan variables de entorno requeridas: ${missing.join(', ')}.`,
      );
    }

    const portText = values.PORT?.trim() ?? '';
    const port = Number(portText);
    if (!/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new EnvironmentConfigurationError('PORT debe ser un entero entre 1 y 65535.');
    }

    const databaseUrl = values.DATABASE_URL?.trim() ?? '';
    try {
      const parsedUrl = new URL(databaseUrl);
      if (parsedUrl.protocol !== 'postgres:' && parsedUrl.protocol !== 'postgresql:') {
        throw new Error();
      }
    } catch {
      throw new EnvironmentConfigurationError(
        'DATABASE_URL debe ser una URL válida de PostgreSQL.',
      );
    }

    const jwtSecret = values.JWT_SECRET?.trim() ?? '';
    if (Buffer.byteLength(jwtSecret, 'utf8') < 32) {
      throw new EnvironmentConfigurationError('JWT_SECRET debe tener al menos 32 bytes.');
    }

    const corsOrigins = (values.CORS_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
    if (corsOrigins.length === 0 || corsOrigins.some((origin) => !this.isAllowedOrigin(origin))) {
      throw new EnvironmentConfigurationError(
        'CORS_ORIGINS debe contener orígenes HTTP(S) válidos separados por comas.',
      );
    }

    return {
      environment: selectedEnvironment,
      host: values.HOST?.trim() ?? '',
      port,
      databaseUrl,
      jwtSecret,
      corsOrigins,
      proofDirectory: this.privateDirectory(values.RUTA_COMPROBANTES?.trim() || 'comprobantes'),
    };
  }

  private privateDirectory(configured: string): string {
    const directory = resolve(this.environmentDirectory, configured);
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      accessSync(directory, constants.R_OK | constants.W_OK);
    } catch {
      throw new EnvironmentConfigurationError(
        'RUTA_COMPROBANTES debe ser un directorio con permisos de lectura y escritura.',
      );
    }
    return directory;
  }

  private isAllowedOrigin(origin: string): boolean {
    if (origin === '*' || origin.includes(',')) return false;
    try {
      const parsed = new URL(origin);
      return (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        parsed.origin === origin &&
        parsed.username === '' &&
        parsed.password === ''
      );
    } catch {
      return false;
    }
  }

  private readEnvironmentFile(
    filePath: string,
    allowMissing: boolean,
  ): Record<string, string> {
    let content: string;
    try {
      content = readFileSync(filePath, 'utf8');
    } catch (error: unknown) {
      const fileDoesNotExist =
        error instanceof Error && 'code' in error && error.code === 'ENOENT';
      if (allowMissing && fileDoesNotExist) return {};
      throw new EnvironmentConfigurationError(
        'No se encontró el archivo de configuración del ambiente seleccionado.',
      );
    }

    const values: Record<string, string> = {};
    for (const [index, rawLine] of content.split(/\r?\n/).entries()) {
      const line = rawLine.trim();
      if (line.length === 0 || line.startsWith('#')) continue;

      const separatorIndex = line.indexOf('=');
      if (separatorIndex < 1) {
        throw new EnvironmentConfigurationError(
          `Formato inválido en el archivo de ambiente, línea ${index + 1}.`,
        );
      }

      const key = line.slice(0, separatorIndex).trim();
      if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) {
        throw new EnvironmentConfigurationError(
          `Nombre de variable inválido en el archivo de ambiente, línea ${index + 1}.`,
        );
      }

      let value = line.slice(separatorIndex + 1).trim();
      if (
        value.length >= 2 &&
        ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'")))
      ) {
        value = value.slice(1, -1);
      }
      values[key] = value;
    }
    return values;
  }
}
