import { useState } from 'react';
import { captureCallback } from './mcp-oauth';
let result: string | undefined;
function relay() {
  if (result) return result;
  try {
    const captured = captureCallback(window);
    const channel = new BroadcastChannel(captured.channelName);
    channel.postMessage(captured.message);
    channel.close();
    result = 'Authorization response sent. Return to BetterChat.';
  } catch (cause) {
    result =
      cause instanceof Error
        ? cause.message
        : 'Cannot relay MCP authorization. Return to BetterChat.';
  }
  return result;
}
export function McpOAuthCallback() {
  const [message] = useState(relay);
  return (
    <main>
      <h1>MCP authorization</h1>
      <p role="status">{message}</p>
      <p>Return to your original BetterChat tab. You may close this tab.</p>
      <p>
        If authorization failed, open Chat options → Connected tools (MCP),
        select the connection, and choose Authorize MCP to start again.
      </p>
    </main>
  );
}
