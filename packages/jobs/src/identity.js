import { newId } from '../../protocol/src/index.js';

let cached = null;

export class IdentityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'IdentityError';
  }
}

export function getLocalIdentity() {
  if (!cached) {
    const device_id = process.env.COMMANDER_DEVICE_ID;
    if (!device_id) {
      throw new IdentityError('COMMANDER_DEVICE_ID is required');
    }
    cached = {
      device_id,
      session_id: process.env.COMMANDER_SESSION_ID || newId('ses'),
      host: process.env.COMMANDER_HOST || 'local',
    };
  }
  return { ...cached };
}

export function resetIdentityForTests() {
  cached = null;
}
