// The page side of the Colibri bridge.
//
//   page -> Colibri: window.quartz.send(obj)   (wry's window.ipc.postMessage, as JSON text)
//   Colibri -> page: window.quartz.receive(text)   (called by the shell with a JSON string)
(function () {
  const log = document.getElementById("log");
  const tickCount = document.getElementById("tick-count");
  let pings = 0;

  function show(line) {
    log.textContent += line + "\n";
    log.scrollTop = log.scrollHeight;
  }

  window.quartz = {
    send(obj) {
      window.ipc.postMessage(JSON.stringify(obj));
    },
    receive(text) {
      const msg = JSON.parse(text);
      switch (msg.type) {
        case "hello":
          show("connected to Colibri");
          // Self-test: Colibri asks for an automatic ping so a round trip can be checked headless.
          if (msg.selftest) ping();
          break;
        case "pong":
          show("pong " + msg.n + " (Colibri clock " + msg.at.toFixed(3) + ")");
          break;
        case "tick":
          tickCount.textContent = msg.count;
          break;
        default:
          show("unknown message: " + text);
      }
    },
  };

  function ping() {
    pings += 1;
    show("ping " + pings);
    window.quartz.send({ type: "ping", n: pings });
  }

  document.getElementById("ping").addEventListener("click", ping);
  // Tell Colibri the page is ready to be talked to.
  window.quartz.send({ type: "ready" });
})();
