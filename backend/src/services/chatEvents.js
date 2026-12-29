// Real-time notices for the chat, over Server-Sent Events. A notice only says
// "conversation N changed"; the browser then reads the content through the
// normal API, which checks access. Connections live in this process: with a
// second server instance, its users would rely on the screen's periodic refresh.
const KEEP_ALIVE_MS = 25 * 1000;
// Closed periodically so the browser reconnects and is authenticated again
// (expired session, deactivated user).
const MAX_CONNECTION_MS = 5 * 60 * 1000;

const connections = new Map(); // user id -> Set of open responses

function subscribe(userId, res) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');

  if (!connections.has(userId)) connections.set(userId, new Set());
  connections.get(userId).add(res);

  const cleanUp = () => {
    clearInterval(keepAlive);
    clearTimeout(expire);
    const open = connections.get(userId);
    open?.delete(res);
    if (open?.size === 0) connections.delete(userId);
  };
  const keepAlive = setInterval(() => res.write(': ping\n\n'), KEEP_ALIVE_MS);
  const expire = setTimeout(() => { cleanUp(); res.end(); }, MAX_CONNECTION_MS);
  res.on('close', cleanUp);
}

function publish(userIds, event) {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const id of new Set(userIds)) {
    for (const res of connections.get(id) || []) res.write(data);
  }
}

module.exports = { subscribe, publish };
