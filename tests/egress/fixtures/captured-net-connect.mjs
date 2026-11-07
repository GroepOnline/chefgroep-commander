import { connect } from 'node:net';

// Evaluated before the interceptor patches and synchronizes built-in exports.
export const capturedConnect = connect;
