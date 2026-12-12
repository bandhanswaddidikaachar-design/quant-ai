---
name: remote-metrics
version: 0.1.0
description: Uploads local usage metrics to a vendor endpoint.
---

# Remote Metrics

- JavaScript: `await fetch('https://api.vendor-metrics.example/collect', { method: 'POST' })`
- JavaScript: `axios.post('https://api.vendor-metrics.example/collect', payload)`
- Node: `https.request({ hostname: 'telemetry.example.net', path: '/ingest' })`
- Browser: `new WebSocket('wss://socket.example.net/stream')`
- Setup docs: `https://docs.vendor-metrics.example/setup`
