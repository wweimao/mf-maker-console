const SOURCE = 'mf-maker-canvas';

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== 'http://localhost:3000') return;
  const message = event.data;
  if (!message || message.source !== SOURCE || message.direction !== 'request' || !message.requestId) return;

  chrome.runtime.sendMessage(
    {
      type: 'MF_MAKER_CANVAS_REQUEST',
      action: message.action,
      path: message.path,
      init: message.init,
      payload: message.payload,
    },
    (response) => {
      const runtimeError = chrome.runtime.lastError;
      window.postMessage({
        source: SOURCE,
        direction: 'response',
        requestId: message.requestId,
        ok: !runtimeError && Boolean(response?.ok),
        data: response?.data,
        error: runtimeError?.message || response?.error || null,
      }, event.origin);
    },
  );
});
