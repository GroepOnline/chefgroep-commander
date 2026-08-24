import { newId } from '../../protocol/src/index.js';

let cached = null;

export function getLocalIdentity() {
  if (!cached) {
    cached = {
      device_id: process.env.COMMANDER_DEVICE_ID || newId('dev'),
      session_id: process.env.COMMANDER_SESSION_ID || newId('ses'),
      host: process.env.COMMANDER_HOST || 'local',
    };
  }
  return { ...cached };
}

export function resetIdentityForTests() {
  cached = null;
}
