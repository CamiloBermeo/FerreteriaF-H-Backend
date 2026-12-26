export interface Logger {
  info(message: string): void;
  error(message: string): void;
}

export class ConsoleLogger implements Logger {
  info(message: string): void {
    this.write('info', message);
  }

  error(message: string): void {
    this.write('error', message);
  }

  private write(level: 'info' | 'error', message: string): void {
    const entry = JSON.stringify({
      timestamp: new Date().toISOString(),
      level,
      message,
    });
    if (level === 'error') {
      console.error(entry);
      return;
    }
    console.info(entry);
  }
}
