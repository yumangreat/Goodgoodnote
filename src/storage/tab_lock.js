import { uid } from './db_schema.js';

const CHANNEL_NAME = 'notesheet_tab_lock_v1';
const LEASE_TTL_MS = 6500;
const HEARTBEAT_MS = 2200;

/**
 * 同一ノートを複数タブ/Split View 2窓で同時編集した際の後勝ち上書き消失を防ぐ。
 */
export function createTabLock() {
  const tabId = uid('tab');
  let channel = null;
  let activeNotebookId = null;
  let isOwner = false;
  let isReadOnlyConflict = false;
  let heartbeatTimer = null;
  let onConflictChange = null;
  const peers = new Map(); // notebookId -> { tabId, acquiredAt, lastSeen }

  function ensureChannel() {
    if (channel) return channel;
    if (typeof BroadcastChannel === 'undefined') return null;
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event) => {
      const msg = event.data;
      if (!msg || msg.tabId === tabId) return;
      handleMessage(msg);
    };
    return channel;
  }

  function post(msg) {
    const ch = ensureChannel();
    if (!ch) return;
    try {
      ch.postMessage({ ...msg, tabId, ts: Date.now() });
    } catch (_) {
      // BroadcastChannel 例外時は静かに無視
    }
  }

  function notifyConflict(conflict) {
    if (isReadOnlyConflict !== conflict) {
      isReadOnlyConflict = conflict;
      if (onConflictChange) onConflictChange(conflict);
    }
  }

  function handleMessage(msg) {
    const { type, notebookId, acquiredAt } = msg;
    if (type === 'RELEASE') {
      const p = peers.get(notebookId);
      if (p && p.tabId === msg.tabId) peers.delete(notebookId);
      if (notebookId === activeNotebookId && isReadOnlyConflict) {
        isOwner = true;
        notifyConflict(false);
        post({ type: 'CLAIM', notebookId, acquiredAt: Date.now() });
      }
      return;
    }

    if (type === 'HEARTBEAT' || type === 'CLAIM') {
      peers.set(notebookId, { tabId: msg.tabId, acquiredAt: acquiredAt || Date.now(), lastSeen: Date.now() });
      if (notebookId === activeNotebookId) {
        if (type === 'CLAIM' && msg.force) {
          isOwner = false;
          notifyConflict(true);
        } else if (isOwner && type === 'CLAIM') {
          // 既に編集権を保持中なら後発へ通知
          post({ type: 'OWNER_ACK', notebookId, acquiredAt: Date.now() });
        }
      }
      return;
    }

    if (type === 'OWNER_ACK' && notebookId === activeNotebookId) {
      peers.set(notebookId, { tabId: msg.tabId, acquiredAt: acquiredAt || 0, lastSeen: Date.now() });
      isOwner = false;
      notifyConflict(true);
    }

    if (type === 'QUERY' && notebookId === activeNotebookId && isOwner) {
      post({ type: 'OWNER_ACK', notebookId, acquiredAt: Date.now() });
    }
  }

  function prunePeers() {
    const now = Date.now();
    for (const [nbId, info] of peers.entries()) {
      if (now - info.lastSeen > LEASE_TTL_MS) {
        peers.delete(nbId);
      }
    }
  }

  function acquire(notebookId, listener) {
    release();
    onConflictChange = listener || null;
    activeNotebookId = notebookId;
    isOwner = true;
    notifyConflict(false);

    ensureChannel();
    prunePeers();
    post({ type: 'QUERY', notebookId });

    heartbeatTimer = setInterval(() => {
      prunePeers();
      if (activeNotebookId && isOwner) {
        post({ type: 'HEARTBEAT', notebookId: activeNotebookId });
      }
    }, HEARTBEAT_MS);

    return {
      isReadOnly: () => isReadOnlyConflict,
      tabId,
    };
  }

  function forceTakeover() {
    if (!activeNotebookId) return;
    isOwner = true;
    notifyConflict(false);
    post({ type: 'CLAIM', notebookId: activeNotebookId, force: true, acquiredAt: Date.now() });
  }

  function release() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (activeNotebookId && isOwner) {
      post({ type: 'RELEASE', notebookId: activeNotebookId });
    }
    activeNotebookId = null;
    isOwner = false;
    isReadOnlyConflict = false;
    onConflictChange = null;
  }

  return {
    acquire,
    forceTakeover,
    release,
    isReadOnly: () => isReadOnlyConflict,
  };
}
