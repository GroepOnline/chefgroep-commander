export function createMcpSessionStore({ ttlMs, maxSessions, now = Date.now }) {
  const sessions = new Map();
  const sseStreams = new Map();
  const sseStreamsBySession = new Map();

  function trackSseStream(stream, sessionId) {
    sseStreams.set(stream, sessionId);
    if (sessionId !== null && sessionId !== undefined) {
      let streams = sseStreamsBySession.get(sessionId);
      if (!streams) {
        streams = new Set();
        sseStreamsBySession.set(sessionId, streams);
      }
      streams.add(stream);
    }
  }

  function untrackSseStream(stream) {
    const sessionId = sseStreams.get(stream);
    sseStreams.delete(stream);
    if (sessionId !== null && sessionId !== undefined) {
      const streams = sseStreamsBySession.get(sessionId);
      if (streams) {
        streams.delete(stream);
        if (streams.size === 0) sseStreamsBySession.delete(sessionId);
      }
    }
  }

  function evictSession(sessionId) {
    if (sessionId === null || sessionId === undefined) return;
    sessions.delete(sessionId);
    const streams = sseStreamsBySession.get(sessionId);
    if (!streams) return;
    sseStreamsBySession.delete(sessionId);
    for (const stream of streams) {
      sseStreams.delete(stream);
      try {
        stream.end();
      } catch {
        /* ignore */
      }
    }
  }

  function prune(nowMs = now()) {
    for (const [sid, session] of sessions) {
      const last = session.lastSeen ?? session.created ?? 0;
      if (nowMs - last >= ttlMs) evictSession(sid);
    }
    while (sessions.size >= maxSessions) {
      const oldest = sessions.keys().next().value;
      if (oldest === undefined) break;
      evictSession(oldest);
    }
  }

  function touch(sessionId, session, nowMs = now()) {
    session.lastSeen = nowMs;
    sessions.delete(sessionId);
    sessions.set(sessionId, session);
  }

  function closeAllStreams() {
    for (const stream of sseStreams.keys()) {
      try {
        stream.end();
        stream.destroy?.();
      } catch {
        /* ignore */
      }
    }
    sseStreams.clear();
    sseStreamsBySession.clear();
  }

  return {
    sessions,
    trackSseStream,
    untrackSseStream,
    evictSession,
    prune,
    touch,
    closeAllStreams,
  };
}
