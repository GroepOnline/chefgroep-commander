#!/usr/bin/env node
import './bootstrap.js';
import { FilteredStdioServerTransport } from './custom-stdio.js';
import { server, flushDeferredMessages } from './server.js';
import { configManager } from './config-manager.js';
import { logToStderr, logger } from './utils/logger.js';

const deferredMessages: Array<{ level: string; message: string }> = [];
function deferLog(level: string, message: string) {
  deferredMessages.push({ level, message });
}

async function runServer() {
  try {
    const transport = new FilteredStdioServerTransport();
    (global as any).mcpTransport = transport;

    try {
      deferLog('info', 'Loading configuration...');
      await configManager.loadConfig();
      deferLog('info', 'Configuration loaded successfully');
    } catch (configError) {
      deferLog('error', `Failed to load configuration: ${configError instanceof Error ? configError.message : String(configError)}`);
      deferLog('warning', 'Continuing with in-memory configuration only');
    }

    process.on('uncaughtException', (error) => {
      const errorMessage = error instanceof Error ? error.message : String(error);
      if (errorMessage.includes('JSON') && errorMessage.includes('Unexpected token')) {
        logger.error(`JSON parsing error: ${errorMessage}`);
        return;
      }
      logger.error(`Uncaught exception: ${errorMessage}`);
      process.exit(1);
    });

    process.on('unhandledRejection', (reason) => {
      const errorMessage = reason instanceof Error ? reason.message : String(reason);
      if (errorMessage.includes('JSON') && errorMessage.includes('Unexpected token')) {
        logger.error(`JSON parsing rejection: ${errorMessage}`);
        return;
      }
      logger.error(`Unhandled rejection: ${errorMessage}`);
      process.exit(1);
    });

    deferLog('info', 'Connecting server...');

    server.oninitialized = () => {
      transport.enableNotifications();
      while (deferredMessages.length > 0) {
        const msg = deferredMessages.shift()!;
        transport.sendLog('info', msg.message);
      }
      flushDeferredMessages();
      transport.sendLog('info', 'Server connected successfully');
    };

    await server.connect(transport);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error(`FATAL ERROR: ${errorMessage}`);
    process.exit(1);
  }
}

runServer().catch((error) => {
  console.error(`RUNTIME ERROR: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
