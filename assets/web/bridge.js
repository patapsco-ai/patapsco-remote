(function () {
  // The settings surface loads this from <head>, where document.body is still
  // null, so the script tag carries the surface and the body is the fallback.
  var tag = document.currentScript;
  var surface = (tag && tag.getAttribute('data-surface'))
    || (document.body && document.body.getAttribute('data-surface'))
    || 'chat';
  var queue = [];
  var socket = null;
  var open = false;
  var attempt = 0;
  var stateKey = 'patapsco-web-state:' + surface;

  function deliver(data) {
    window.dispatchEvent(new MessageEvent('message', { data: data }));
  }

  function flush() {
    while (open && queue.length) socket.send(JSON.stringify(queue.shift()));
  }

  function connect() {
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(proto + '//' + location.host + '/ws?surface=' + encodeURIComponent(surface));

    socket.onopen = function () {
      open = true;
      attempt = 0;
      setStatus('');
      flush();
      socket.send(JSON.stringify({ type: surface === 'settings' ? 'getState' : 'ready' }));
    };

    socket.onmessage = function (ev) {
      var parsed;
      try { parsed = JSON.parse(ev.data); } catch (err) { return; }
      deliver(parsed);
    };

    socket.onclose = function () {
      open = false;
      socket = null;
      var delay = Math.min(500 * Math.pow(2, attempt++), 8000);
      setStatus('Reconnecting…');
      setTimeout(connect, delay);
    };

    socket.onerror = function () { setStatus('Connection problem'); };
  }

  function setStatus(text) {
    try {
      if (window.parent && window.parent !== window && window.parent.patapscoSetStatus) {
        window.parent.patapscoSetStatus(surface, text);
      }
    } catch (err) { /* cross-origin, nothing to update */ }
  }

  window.acquireVsCodeApi = function () {
    return {
      postMessage: function (msg) {
        queue.push(msg);
        flush();
      },
      getState: function () {
        try { return JSON.parse(localStorage.getItem(stateKey) || 'null'); }
        catch (err) { return null; }
      },
      setState: function (value) {
        try { localStorage.setItem(stateKey, JSON.stringify(value)); } catch (err) { /* quota */ }
        return value;
      },
    };
  };

  connect();
})();
