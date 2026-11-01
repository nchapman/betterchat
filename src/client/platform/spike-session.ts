function key(serverUrl: string, serverId: string) {
  return `betterchat.spike.${serverUrl}.${serverId}`;
}

// Only an ephemeral conversation ID is stored, never credentials or transcripts.
export function readSpikeConversation(serverUrl: string, serverId: string) {
  try {
    return window.sessionStorage.getItem(key(serverUrl, serverId));
  } catch {
    return null;
  }
}
export function saveSpikeConversation(
  serverUrl: string,
  serverId: string,
  id: string,
) {
  try {
    window.sessionStorage.setItem(key(serverUrl, serverId), id);
  } catch {
    /* Current-session chat still works without storage. */
  }
}
