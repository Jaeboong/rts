import './style.css';
import {
  applyDirective,
  applyExchange,
  applyInflight,
  applySnapshot,
  applyTickSnapshot,
  initLayout,
  setConnected,
  type InspectorState,
} from './render';
import {
  CHANNEL_NAME,
  type InspectorMessage,
} from './types';

const root = document.getElementById('ai-inspector-root');
if (!root) {
  throw new Error('ai-inspector: #ai-inspector-root not found in ai.html');
}

const state = initLayout(root);

if (typeof globalThis.BroadcastChannel !== 'function') {
  setConnected(state, false);
  state.footer.textContent =
    'channel: rts2-ai-inspector · BroadcastChannel unsupported in this browser';
} else {
  start(state);
}

function start(state: InspectorState): void {
  const channel = new BroadcastChannel(CHANNEL_NAME);

  const onMessage = (e: MessageEvent<InspectorMessage>): void => {
    setConnected(state, true);
    const msg = e.data;
    switch (msg.kind) {
      case 'snapshot':
        applySnapshot(state, msg);
        break;
      case 'exchange':
        applyExchange(state, msg);
        break;
      case 'directive':
        applyDirective(state, msg);
        break;
      case 'inflight':
        applyInflight(state, msg);
        break;
      case 'tickSnapshot':
        applyTickSnapshot(state, msg);
        break;
      case 'snapshot-request':
        break;
    }
  };
  channel.addEventListener('message', onMessage);

  const requestSnapshot = (): void => {
    channel.postMessage({ kind: 'snapshot-request' });
  };
  // Initial pull. The game tab may not be open yet; if not, this is a no-op
  // until a future game-tab open responds with its first message and we
  // re-request below.
  requestSnapshot();
  // Re-request periodically until we see a real reply, to handle the case
  // where the inspector tab opens before the game tab.
  let connected = false;
  const markConnected = (e: MessageEvent<InspectorMessage>): void => {
    if (e.data.kind !== 'snapshot-request') connected = true;
  };
  channel.addEventListener('message', markConnected);
  const reconnectId = window.setInterval(() => {
    if (!connected) requestSnapshot();
  }, 2000);

  window.addEventListener('beforeunload', () => {
    window.clearInterval(reconnectId);
    channel.removeEventListener('message', onMessage);
    channel.removeEventListener('message', markConnected);
    channel.close();
  });
}
