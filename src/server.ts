import { pathToFileURL } from 'node:url';
import { ApplicationFactory } from './application/app.js';
import { EnvironmentLoader } from './config/environment-loader.js';
import { NodeHttpAdapter } from './shared/http/node-http-adapter.js';
import { ConsoleLogger } from './shared/logging/logger.js';

export class BackendServer {
  static start(): void {
    const logger = new ConsoleLogger();
    const configuration = new EnvironmentLoader().load();
    // Composition root: se construye una sola vez por proceso, antes de aceptar tráfico.
    const application = ApplicationFactory.create(logger, configuration);
    const server = new NodeHttpAdapter(application, logger, {
      corsOrigins: configuration.corsOrigins,
    }).createServer();

    server.listen(configuration.port, configuration.host, () => {
      logger.info(`Servidor HTTP iniciado en ${configuration.host}:${configuration.port}.`);
    });

    const stopServer = (): void => {
      server.close(() => {
        logger.info('Servidor HTTP detenido correctamente.');
      });
    };
    process.once('SIGINT', stopServer);
    process.once('SIGTERM', stopServer);

    server.on('error', () => {
      logger.error('No fue posible iniciar o mantener el servidor HTTP.');
      process.exitCode = 1;
    });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    BackendServer.start();
  } catch (error: unknown) {
    const logger = new ConsoleLogger();
    if (error instanceof Error && error.name === 'EnvironmentConfigurationError') {
      logger.error(error.message);
    } else {
      logger.error('No fue posible iniciar el backend.');
    }
    process.exitCode = 1;
  }
}
